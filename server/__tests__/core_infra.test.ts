import { describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from '../migrations.ts';
import { createRateLimiter } from '../middleware/security.ts';
import { apiErrorHandler } from '../middleware/errorHandler.ts';
import { validateSessionIdentityInDb } from '../auth.ts';
import { executeIdempotentMutation, purgeExpiredIdempotencyRecords } from '../services/transaction.ts';

function memDb() {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  return db;
}

function fakeRes() {
  const res: { statusCode: number; body: unknown; status: (c: number) => typeof res; json: (b: unknown) => typeof res } = {
    statusCode: 200,
    body: undefined,
    status(c) {
      res.statusCode = c;
      return res;
    },
    json(b) {
      res.body = b;
      return res;
    },
  };
  return res;
}

describe('rate limiter', () => {
  it('blocks after maxRequests and releases after the window, without touching the db', () => {
    vi.useFakeTimers();
    try {
      const limiter = createRateLimiter({ windowMs: 1000, maxRequests: 2, message: 'slow down' });
      const hit = (ip: string, path = '/x') => {
        const res = fakeRes();
        const next = vi.fn();
        limiter({ ip, path } as never, res as never, next);
        return { res, next };
      };
      expect(hit('1.1.1.1').next).toHaveBeenCalled();
      expect(hit('1.1.1.1').next).toHaveBeenCalled();
      const blocked = hit('1.1.1.1');
      expect(blocked.next).not.toHaveBeenCalled();
      expect(blocked.res.statusCode).toBe(429);
      expect(hit('2.2.2.2').next).toHaveBeenCalled();
      vi.advanceTimersByTime(1001);
      expect(hit('1.1.1.1').next).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses the route pattern so varying ids share one bucket', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 1, message: 'no' });
    const call = (id: string) => {
      const res = fakeRes();
      const next = vi.fn();
      limiter({ ip: '9.9.9.9', path: `/api/s/${id}`, route: { path: '/api/s/:id' } } as never, res as never, next);
      return { res, next };
    };
    expect(call('a').next).toHaveBeenCalled();
    expect(call('b').res.statusCode).toBe(429);
  });
});

describe('413 message', () => {
  it('reports the limit that was actually exceeded', () => {
    const res = fakeRes();
    apiErrorHandler({ type: 'entity.too.large', limit: 1024 * 1024 }, {} as never, res as never, vi.fn());
    expect(res.statusCode).toBe(413);
    expect((res.body as { error: string }).error).toContain('۱ مگابایت');

    const res16 = fakeRes();
    apiErrorHandler({ type: 'entity.too.large' }, {} as never, res16 as never, vi.fn());
    expect((res16.body as { error: string }).error).toContain('۱۶ مگابایت');
  });
});

describe('validateSessionIdentityInDb (cached statements)', () => {
  it('keeps accept/reject semantics across repeated calls', () => {
    const db = memDb();
    const now = new Date().toISOString();
    const future = new Date(Date.now() + 3600_000).toISOString();
    db.prepare(
      `INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
       VALUES ('b1', 'B', 'x', 'o', '{}', 1, ?)`
    ).run(now);
    db.prepare(
      `INSERT INTO users (id, business_id, name, role, password_hash, phone_or_email, created_at) VALUES ('u1', 'b1', 'U', 'owner', 'h', 'u@x', ?)`
    ).run(now);
    db.prepare(
      `INSERT INTO user_sessions (id, user_id, business_id, token_jti, expires_at, created_at) VALUES ('s1','u1','b1','jti1',?,?)`
    ).run(future, now);
    const payload = { userId: 'u1', businessId: 'b1', role: 'owner', jti: 'jti1' } as never;
    expect(validateSessionIdentityInDb(db, payload).ok).toBe(true);
    expect(validateSessionIdentityInDb(db, payload).ok).toBe(true);
    expect(validateSessionIdentityInDb(db, { userId: 'u1', businessId: 'b1', role: 'accountant', jti: 'jti1' } as never).ok).toBe(false);
    db.prepare("UPDATE user_sessions SET revoked_at = ? WHERE token_jti = 'jti1'").run(now);
    const revoked = validateSessionIdentityInDb(db, payload);
    expect(revoked.ok).toBe(false);
    // A token whose session was never stored is refused, whoever it names (finding 2.16).
    expect(validateSessionIdentityInDb(db, { userId: 'ghost', businessId: 'b1', role: 'owner', jti: 'nope' } as never).ok).toBe(false);
    expect(validateSessionIdentityInDb(db, { userId: 'u1', businessId: 'b1', role: 'owner', jti: 'nope' } as never).ok).toBe(false);
    expect(validateSessionIdentityInDb(db, { userId: 'u1', businessId: 'b1', role: 'owner' } as never).ok).toBe(false);
    db.prepare("UPDATE user_sessions SET revoked_at = NULL WHERE token_jti = 'jti1'").run();
    db.prepare("DELETE FROM users WHERE id = 'u1'").run();
    expect(validateSessionIdentityInDb(db, payload).ok).toBe(false);
  });
});

describe('idempotency record purge', () => {
  it('deletes records older than 7 days at most once per hour', () => {
    const db = memDb();
    const insert = db.prepare(
      `INSERT INTO idempotency_records (business_id, idempotency_key, method, path, status_code, response_json, created_at)
       VALUES ('b1', ?, 'POST', '/p', 200, '{}', ?)`
    );
    const now = Date.now();
    insert.run('old', new Date(now - 8 * 86400_000).toISOString());
    insert.run('fresh', new Date(now - 1 * 86400_000).toISOString());

    purgeExpiredIdempotencyRecords(db, now);
    const keys = () =>
      (db.prepare('SELECT idempotency_key k FROM idempotency_records ORDER BY k').all() as Array<{ k: string }>).map((r) => r.k);
    expect(keys()).toEqual(['fresh']);

    insert.run('old2', new Date(now - 9 * 86400_000).toISOString());
    purgeExpiredIdempotencyRecords(db, now + 60_000); // throttled
    expect(keys()).toEqual(['fresh', 'old2']);
    purgeExpiredIdempotencyRecords(db, now + 61 * 60_000);
    expect(keys()).toEqual(['fresh']);
  });

  it('never throws into the request and still replays', () => {
    const db = memDb();
    const run = () =>
      executeIdempotentMutation(db, {
        businessId: 'b1',
        idempotencyKey: 'k1',
        method: 'POST',
        path: '/p',
        execute: () => ({ statusCode: 201, body: { ok: true } }),
      });
    expect(run().replayed).toBe(false);
    db.exec('DROP TABLE idempotency_records');
    expect(() => purgeExpiredIdempotencyRecords(db, Date.now() + 10 * 3600_000)).not.toThrow();
  });
});
