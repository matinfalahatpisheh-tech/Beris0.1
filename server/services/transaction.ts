import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getRequestContext } from './requestContext.ts';

let txDepth = 0;

/**
 * Executes a synchronous database mutation atomically.
 * Uses BEGIN IMMEDIATE at top level (serializing write contention cleanly in SQLite WAL)
 * and SAVEPOINT for nested calls so composition never fails.
 */
export function runInTransaction<T>(db: DatabaseSync, fn: () => T): T {
  const isOuter = txDepth === 0;
  const spName = isOuter ? '' : `sp_tx_${txDepth}`;

  if (isOuter) {
    db.exec('BEGIN IMMEDIATE');
  } else {
    db.exec(`SAVEPOINT ${spName}`);
  }
  txDepth += 1;

  try {
    const result = fn();
    txDepth -= 1;
    if (isOuter) {
      db.exec('COMMIT');
    } else {
      db.exec(`RELEASE SAVEPOINT ${spName}`);
    }
    return result;
  } catch (err) {
    txDepth = Math.max(0, txDepth - 1);
    try {
      if (isOuter) {
        db.exec('ROLLBACK');
      } else {
        db.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
        db.exec(`RELEASE SAVEPOINT ${spName}`);
      }
    } catch {
      // Ignore rollback cleanup errors if connection already aborted
    }
    throw err;
  }
}

export interface IdempotentExecutionResult<T> {
  statusCode: number;
  body: T;
  replayed: boolean;
}

const KEY_REUSED_FA =
  'این عملیات پیش‌تر با اطلاعات دیگری ثبت شده است. صفحه را تازه کنید و در صورت نیاز دوباره انجام دهید.';

function requestHash(body: unknown): string | null {
  if (body === undefined) return null;
  return crypto.createHash('sha256').update(JSON.stringify(body) ?? '').digest('hex');
}

/**
 * Ensures financial/inventory mutations with the same Idempotency-Key within the same business,
 * HTTP method, and path execute at most once inside an atomic BEGIN IMMEDIATE transaction.
 *
 * The stored answer belongs to the person and the request that produced it: the same key from
 * somebody else, or with other contents, gets 409 and never the first answer. The person and the
 * body come from the request unless the caller names them.
 */
export function executeIdempotentMutation<T>(
  db: DatabaseSync,
  params: {
    businessId: string;
    idempotencyKey?: string | null;
    method: string;
    path: string;
    userId?: string;
    requestBody?: unknown;
    execute: () => { statusCode?: number; body: T };
  }
): IdempotentExecutionResult<T> {
  const cleanKey = params.idempotencyKey?.trim();
  if (!cleanKey) {
    const res = runInTransaction(db, params.execute);
    return { statusCode: res.statusCode ?? 200, body: res.body, replayed: false };
  }

  const request = getRequestContext();
  const userId = params.userId ?? request?.userId ?? null;
  const bodyHash = requestHash('requestBody' in params ? params.requestBody : request?.requestBody);

  const outcome = runInTransaction(db, () => {
    const existing = db
      .prepare(
        `SELECT status_code, response_json, user_id, request_hash
         FROM idempotency_records
         WHERE business_id = ? AND idempotency_key = ? AND method = ? AND path = ?`
      )
      .get(params.businessId, cleanKey, params.method.toUpperCase(), params.path) as
      | { status_code: number; response_json: string; user_id: string | null; request_hash: string | null }
      | undefined;

    if (existing) {
      // Rows written before the person and the contents were recorded cannot be compared.
      const otherPerson = existing.user_id !== null && existing.user_id !== userId;
      const otherRequest = existing.request_hash !== null && existing.request_hash !== bodyHash;
      if (otherPerson || otherRequest) {
        return { statusCode: 409, body: { error: KEY_REUSED_FA } as T, replayed: false };
      }
      return {
        statusCode: existing.status_code,
        body: JSON.parse(existing.response_json) as T,
        replayed: true,
      };
    }

    const res = params.execute();
    const statusCode = res.statusCode ?? 200;

    if (statusCode >= 200 && statusCode < 300) {
      db.prepare(
        `INSERT INTO idempotency_records (business_id, idempotency_key, method, path, status_code, response_json, created_at, user_id, request_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        params.businessId,
        cleanKey,
        params.method.toUpperCase(),
        params.path,
        statusCode,
        JSON.stringify(res.body),
        new Date().toISOString(),
        userId,
        bodyHash
      );
    }

    return {
      statusCode,
      body: res.body,
      replayed: false,
    };
  });
  purgeExpiredIdempotencyRecords(db);
  return outcome;
}

const IDEMPOTENCY_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const IDEMPOTENCY_PURGE_INTERVAL_MS = 60 * 60 * 1000;
const lastIdempotencyPurgeAt = new WeakMap<DatabaseSync, number>();

/**
 * Lazily deletes idempotency records older than 7 days, at most once per hour per database.
 * Runs only outside any open transaction and never throws into the request.
 */
export function purgeExpiredIdempotencyRecords(db: DatabaseSync, nowMs: number = Date.now()): void {
  if (txDepth > 0) return;
  const last = lastIdempotencyPurgeAt.get(db) ?? 0;
  if (nowMs - last < IDEMPOTENCY_PURGE_INTERVAL_MS) return;
  lastIdempotencyPurgeAt.set(db, nowMs);
  try {
    db.prepare('DELETE FROM idempotency_records WHERE created_at < ?').run(
      new Date(nowMs - IDEMPOTENCY_RETENTION_MS).toISOString()
    );
  } catch {
    // Best-effort housekeeping only.
  }
}
