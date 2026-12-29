// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiTimeoutError,
  fetchApiJson,
  flushOfflineMutationQueue,
  MAX_OFFLINE_REPLAY_RETRIES,
  mutateApiJson,
} from '../apiClient.ts';
import { enqueueOfflineMutation, getOfflineQueue, getSyncConflicts, type OfflineScope } from '../offline.ts';

const scope: OfflineScope = { businessId: 'biz_q', userId: 'usr_q' };

function response(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function enqueue(description: string) {
  const queue = enqueueOfflineMutation({ url: `/api/x/${description}`, method: 'POST', body: { description }, description }, scope);
  return queue[queue.length - 1];
}

describe('offline queue replay failure handling', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it.each([400, 403, 404, 422])('moves a permanently rejected item (%i) to the failed list and keeps replaying later items', async (status) => {
    const bad = enqueue('bad');
    enqueue('good');
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith('/bad') ? response({ error: 'داده نامعتبر است.' }, status) : response({ ok: true })
    );
    vi.stubGlobal('fetch', fetchMock);
    const onConflictItem = vi.fn();

    const synced = await flushOfflineMutationQueue({ token: 't', scope, onConflictItem });

    expect(synced).toBe(1);
    expect(getOfflineQueue(scope)).toHaveLength(0);
    expect(getSyncConflicts(scope)).toMatchObject([
      { mutation: { id: bad.id }, errorMessage: 'داده نامعتبر است.', kind: 'failed', httpStatus: status },
    ]);
    expect(onConflictItem).toHaveBeenCalledTimes(1);
  });

  it('stops at the first transient failure so later items are not sent out of order', async () => {
    const first = enqueue('first');
    const second = enqueue('second');
    const fetchMock = vi.fn(async () => response({ error: 'down' }, 503));
    vi.stubGlobal('fetch', fetchMock);

    await flushOfflineMutationQueue({ token: 't', scope });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getOfflineQueue(scope).map((q) => [q.id, q.retries])).toEqual([
      [first.id, 1],
      [second.id, 0],
    ]);
    expect(getSyncConflicts(scope)).toHaveLength(0);
  });

  it('pauses on 401 (session expired) without using up an attempt, however often it happens', async () => {
    const item = enqueue('auth');
    const later = enqueue('later');
    const fetchMock = vi.fn(async () => response({ error: 'unauthorized' }, 401));
    vi.stubGlobal('fetch', fetchMock);

    for (let i = 0; i < MAX_OFFLINE_REPLAY_RETRIES + 1; i++) {
      await flushOfflineMutationQueue({ token: 't', scope });
    }

    expect(fetchMock).toHaveBeenCalledTimes(MAX_OFFLINE_REPLAY_RETRIES + 1);
    expect(getOfflineQueue(scope).map((q) => [q.id, q.retries])).toEqual([
      [item.id, 0],
      [later.id, 0],
    ]);
    expect(getSyncConflicts(scope)).toHaveLength(0);
  });

  it('caps transient retries and then surfaces the item as failed', async () => {
    const item = enqueue('flaky');
    vi.stubGlobal('fetch', vi.fn(async () => response({ error: 'هنوز در دسترس نیست' }, 503)));
    const onConflictItem = vi.fn();

    for (let i = 0; i < MAX_OFFLINE_REPLAY_RETRIES; i++) {
      await flushOfflineMutationQueue({ token: 't', scope, onConflictItem });
    }

    expect(getOfflineQueue(scope)).toHaveLength(0);
    expect(getSyncConflicts(scope)).toMatchObject([
      { mutation: { id: item.id }, kind: 'failed', httpStatus: 503, errorMessage: 'هنوز در دسترس نیست' },
    ]);
    expect(onConflictItem).toHaveBeenCalledTimes(1);
  });
});

describe('API request timeout', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function hangingFetch() {
    return vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        })
    );
  }

  it('aborts mutateApiJson after the timeout with a readable error and keeps the idempotency key', async () => {
    vi.useFakeTimers();
    const fetchMock = hangingFetch();
    vi.stubGlobal('fetch', fetchMock);
    const pending = mutateApiJson({ url: '/api/x', method: 'POST', token: 't', body: {}, idempotencyKey: 'idem_1', timeoutMs: 1000 });
    const assertion = expect(pending).rejects.toBeInstanceOf(ApiTimeoutError);
    await vi.advanceTimersByTimeAsync(1001);
    await assertion;
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe('idem_1');
  });

  it('applies a default timeout to fetchApiJson', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());
    const pending = fetchApiJson({ url: '/api/x', token: 't' });
    const assertion = expect(pending).rejects.toBeInstanceOf(ApiTimeoutError);
    await vi.advanceTimersByTimeAsync(30_001);
    await assertion;
  });

  it('still honours a caller-supplied signal (AbortError, not a timeout)', async () => {
    vi.stubGlobal('fetch', hangingFetch());
    const controller = new AbortController();
    const pending = fetchApiJson({ url: '/api/x', token: 't', signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('returns the parsed body when the server answers in time', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ id: 'ok' })));
    await expect(mutateApiJson({ url: '/api/x', method: 'POST', token: 't', body: {} })).resolves.toEqual({ id: 'ok' });
  });
});
