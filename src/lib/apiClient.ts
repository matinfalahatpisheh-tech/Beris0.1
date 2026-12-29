import { safeReadJson } from './http.ts';
import {
  clearOfflineQueueItem,
  createClientIdempotencyKey,
  getOfflineQueue,
  incrementOfflineRetry,
  recordSyncConflict,
  type OfflineScope,
  type QueuedMutation,
  type SyncConflictItem,
} from './offline.ts';

export class ConflictHttpError extends Error {
  serverVersion?: number;
  serverRecord?: unknown;
  /** The whole error body, for conflicts the user can resolve from the form. */
  payload?: Record<string, unknown>;
  constructor(message: string, serverVersion?: number, serverRecord?: unknown, payload?: Record<string, unknown>) {
    super(message);
    this.serverVersion = serverVersion;
    this.serverRecord = serverRecord;
    this.payload = payload;
  }
}

export const createIdempotencyKey = createClientIdempotencyKey;

/** Default network timeout for JSON API calls (ms). */
export const DEFAULT_API_TIMEOUT_MS = 30_000;

/** Timeout for bulk imports and backups. Must stay above the server-side deadlines. */
export const SLOW_API_TIMEOUT_MS = 150_000;

/** The model runs on the business's own computer and may take minutes over a document (the server allows 280 s). */
export const AI_API_TIMEOUT_MS = 300_000;

const SLOW_API_PATH_PREFIXES = [
  '/api/onboarding/import',
  '/api/backup',
  '/api/enterprise/treasury/statements',
];

export function defaultApiTimeoutFor(url: string): number {
  const path = url.replace(/^https?:\/\/[^/]+/i, '');
  if (path.startsWith('/api/ai/')) return AI_API_TIMEOUT_MS;
  return SLOW_API_PATH_PREFIXES.some((prefix) => path.startsWith(prefix))
    ? SLOW_API_TIMEOUT_MS
    : DEFAULT_API_TIMEOUT_MS;
}

export class ApiTimeoutError extends Error {
  constructor(message = 'پاسخی از سرور در زمان مقرر دریافت نشد؛ اتصال را بررسی و دوباره تلاش کنید.') {
    super(message);
    this.name = 'ApiTimeoutError';
  }
}

/**
 * Combine an optional caller signal with a timeout. A caller abort is propagated
 * unchanged (callers can keep ignoring their own AbortError); a timeout surfaces
 * as ApiTimeoutError.
 */
async function runWithTimeout<T>(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
  run: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort(callerSignal.reason);
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : undefined;
  try {
    return await run(controller.signal);
  } catch (err) {
    if (timedOut && !callerSignal?.aborted) {
      throw new ApiTimeoutError();
    }
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}

export interface FetchApiJsonOptions {
  url: string;
  token: string | null;
  signal?: AbortSignal;
  /** Overrides DEFAULT_API_TIMEOUT_MS; 0 disables the timeout. */
  timeoutMs?: number;
}

export async function fetchApiJson<T = Record<string, unknown>>({
  url,
  token,
  signal,
  timeoutMs = defaultApiTimeoutFor(url),
}: FetchApiJsonOptions): Promise<T> {
  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return runWithTimeout(signal, timeoutMs, async (combinedSignal) => {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: combinedSignal,
    });
    return safeReadJson<T>(res, 'دریافت اطلاعات انجام نشد');
  });
}

export interface MutateApiJsonOptions {
  url: string;
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  token: string | null;
  body?: unknown;
  expectedVersion?: number;
  idempotencyKey?: string;
  signal?: AbortSignal;
  /** Overrides DEFAULT_API_TIMEOUT_MS; 0 disables the timeout. */
  timeoutMs?: number;
}

export async function mutateApiJson<T = Record<string, unknown>>({
  url,
  method,
  token,
  body,
  expectedVersion,
  idempotencyKey,
  signal,
  timeoutMs = defaultApiTimeoutFor(url),
}: MutateApiJsonOptions): Promise<T> {
  const payload =
    body && typeof body === 'object' && expectedVersion !== undefined
      ? { ...(body as Record<string, unknown>), expectedVersion }
      : body;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }

  return runWithTimeout(signal, timeoutMs, async (combinedSignal) => {
    const res = await fetch(url, {
      method,
      headers,
      body: payload !== undefined ? JSON.stringify(payload) : undefined,
      signal: combinedSignal,
    });

    if (res.status === 409) {
      const data = await res.json().catch(() => ({}));
      throw new ConflictHttpError(
        data.error || 'تضاد نسخه (Sync Conflict)',
        data.serverVersion,
        data.serverRecord,
        data
      );
    }

    return safeReadJson<T>(res, 'عملیات انجام نشد');
  });
}

/** Max transient replay failures before a queued mutation is moved to the failed list. */
export const MAX_OFFLINE_REPLAY_RETRIES = 5;

/**
 * 4xx responses (except 401 session expiry, 408 timeout, 409 conflict, 429 rate limit)
 * will never succeed on replay.
 */
function isPermanentReplayFailure(status: number): boolean {
  return status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 409 && status !== 429;
}

async function readReplayErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown };
    return typeof data?.error === 'string' && data.error ? data.error : fallback;
  } catch {
    return fallback;
  }
}

export interface FlushOfflineQueueOptions {
  token: string;
  scope?: OfflineScope;
  onSyncedItem?: (item: QueuedMutation, remainingCount: number) => void;
  onConflictItem?: (conflicts: SyncConflictItem[], remainingCount: number) => void;
}

export async function flushOfflineMutationQueue({
  token,
  scope,
  onSyncedItem,
  onConflictItem,
}: FlushOfflineQueueOptions): Promise<number> {
  const queue = getOfflineQueue(scope);
  if (queue.length === 0) return 0;

  let syncedCount = 0;
  for (const item of queue) {
    try {
      const payload =
        item.body && typeof item.body === 'object' && item.expectedVersion !== undefined
          ? { ...(item.body as Record<string, unknown>), expectedVersion: item.expectedVersion }
          : item.body;

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      };
      if (item.idempotencyKey) {
        headers['Idempotency-Key'] = item.idempotencyKey;
      }

      const res = await fetch(item.url, {
        method: item.method,
        headers,
        body: payload !== undefined ? JSON.stringify(payload) : undefined,
      });

      if (res.ok) {
        await safeReadJson(res).catch(() => ({}));
        const remaining = clearOfflineQueueItem(item.id, scope);
        onSyncedItem?.(item, remaining.length);
        syncedCount++;
      } else if (res.status === 409) {
        const data = await res.json().catch(() => ({}));
        const conflicts = recordSyncConflict(
          {
            mutation: item,
            errorMessage: data.error || 'تضاد نسخه در همگام‌سازی آفلاین',
            serverVersion: data.serverVersion,
            serverRecord: data.serverRecord,
            detectedAt: new Date().toISOString(),
          },
          scope
        );
        const remaining = clearOfflineQueueItem(item.id, scope);
        onConflictItem?.(conflicts, remaining.length);
      } else if (isPermanentReplayFailure(res.status)) {
        // Never retried: surface it to the user in the conflicts/failed list.
        const errorMessage = await readReplayErrorMessage(
          res,
          `ارسال تغییر آفلاین توسط سرور رد شد (کد ${res.status}).`
        );
        const conflicts = recordSyncConflict(
          {
            mutation: item,
            errorMessage,
            kind: 'failed',
            httpStatus: res.status,
            detectedAt: new Date().toISOString(),
          },
          scope
        );
        const remaining = clearOfflineQueueItem(item.id, scope);
        onConflictItem?.(conflicts, remaining.length);
      } else if (res.status === 401) {
        // The session ended, not the change: keep the queue as it is until the person signs in again.
        break;
      } else {
        // Transient failure (5xx/408/429): keep order by stopping here.
        const updated = incrementOfflineRetry(item.id, scope).find((q) => q.id === item.id);
        if ((updated?.retries ?? 0) >= MAX_OFFLINE_REPLAY_RETRIES) {
          const errorMessage = await readReplayErrorMessage(
            res,
            `ارسال تغییر آفلاین پس از ${MAX_OFFLINE_REPLAY_RETRIES} تلاش ناموفق ماند (کد ${res.status}).`
          );
          const conflicts = recordSyncConflict(
            {
              mutation: updated ?? item,
              errorMessage,
              kind: 'failed',
              httpStatus: res.status,
              detectedAt: new Date().toISOString(),
            },
            scope
          );
          const remaining = clearOfflineQueueItem(item.id, scope);
          onConflictItem?.(conflicts, remaining.length);
        }
        break;
      }
    } catch {
      break;
    }
  }
  return syncedCount;
}
