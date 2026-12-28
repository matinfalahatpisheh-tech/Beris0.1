import { describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

const seen: { inTransaction: boolean[]; db: DatabaseSync | null } = { inTransaction: [], db: null };

vi.mock('../../db.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../db.ts')>();
  return {
    ...actual,
    getInternalBusinessSnapshot: () => {
      seen.inTransaction.push(Boolean(seen.db?.isTransaction));
      const base: Record<string, unknown> = {
        business: { id: 'biz_1', name: 'Test', settings: {} },
      };
      return new Proxy(base, { get: (t, k) => (k in t ? t[k as string] : []) });
    },
  };
});

import { runMigrations } from '../../migrations.ts';
import { retryAiMissionTx } from '../workCenterService.ts';

describe('retryAiMissionTx', () => {
  it('builds the workspace snapshot outside the write transaction', () => {
    const db = new DatabaseSync(':memory:');
    seen.db = db;
    runMigrations(db);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
       VALUES ('biz_1', 'Test', 'medical', 'Owner', '{}', 1, ?)`
    ).run(now);
    db.prepare(
      `INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at)
       VALUES ('u_owner', 'biz_1', 'Owner', '0912', 'hash', 'owner', ?)`
    ).run(now);
    db.prepare(
      `INSERT INTO automations (id, business_id, title, prompt_text, trigger_type, action_summary, enabled, created_at)
       VALUES ('auto_1', 'biz_1', 'کمبود', 'p', 'low_stock', 'a', 1, ?)`
    ).run(now);
    db.prepare(
      `INSERT INTO ai_missions (id, business_id, agent_name, mission_type, title, goal, initiated_by_user_id,
         initiated_by_name, status, source_automation_id, started_at_iso, updated_at_iso)
       VALUES ('ms_1', 'biz_1', 'a', 'automation', 'm', 'g', 'u_owner', 'Owner', 'failed', 'auto_1', ?, ?)`
    ).run(now, now);

    const res = retryAiMissionTx(db, { userId: 'u_owner', businessId: 'biz_1', name: 'Owner', role: 'owner' }, 'ms_1');
    expect(res.mission.status).toBe('completed');
    expect(seen.inTransaction.length).toBeGreaterThan(0);
    expect(seen.inTransaction.every((v) => v === false)).toBe(true);
  });
});
