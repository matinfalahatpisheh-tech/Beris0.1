import { useCallback, useRef, useState } from 'react';
import { createIdempotencyKey } from '../../lib/apiClient.ts';

/** The request may or may not have reached the server, so a retry must reuse the same key. */
function isUnansweredFailure(err: unknown): boolean {
  if (err instanceof TypeError) return true; // fetch network failure
  const name = typeof err === 'object' && err !== null ? (err as { name?: string }).name : undefined;
  return name === 'ApiTimeoutError' || name === 'AbortError';
}

/**
 * Guards write actions against double submits.
 *
 * - `run(id, task)` ignores a second call for the same `id` while one is in flight.
 * - The idempotency key handed to `task` is created once per attempt and reused until the
 *   server answered (success or an error response); after a timeout / network failure the
 *   next click retries with the same key so the server can de-duplicate.
 * - Errors from `task` are rethrown so the caller keeps its own error handling.
 */
export function useAsyncAction() {
  const inFlight = useRef(new Set<string>());
  const keys = useRef(new Map<string, string>());
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());

  const run = useCallback(
    async <T,>(id: string, task: (idempotencyKey: string) => Promise<T>): Promise<T | undefined> => {
      if (inFlight.current.has(id)) return undefined;
      inFlight.current.add(id);
      setBusyIds(new Set(inFlight.current));
      let key = keys.current.get(id);
      if (!key) {
        key = createIdempotencyKey();
        keys.current.set(id, key);
      }
      try {
        const result = await task(key);
        keys.current.delete(id);
        return result;
      } catch (err) {
        if (!isUnansweredFailure(err)) keys.current.delete(id);
        throw err;
      } finally {
        inFlight.current.delete(id);
        setBusyIds(new Set(inFlight.current));
      }
    },
    []
  );

  const isBusy = useCallback((id: string) => busyIds.has(id), [busyIds]);

  return { run, isBusy, anyBusy: busyIds.size > 0 };
}
