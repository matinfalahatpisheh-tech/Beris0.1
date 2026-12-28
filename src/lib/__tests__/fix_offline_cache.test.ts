// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearWorkspaceCache, loadWorkspaceCache, saveWorkspaceCache } from '../offline.ts';

const userA = { businessId: 'biz_1', userId: 'usr_a' };
const userB = { businessId: 'biz_1', userId: 'usr_b' };

function snapshot() {
  return {
    business: { id: 'biz_1', name: 'فروشگاه' },
    products: [
      { id: 'prd_1', name: 'کالا', imageDataUrl: 'data:image/png;base64,AAAA' },
      { id: 'prd_2', name: 'بدون تصویر' },
    ],
    reviewQueue: [{ id: 'rev_1', title: 'فاکتور', imageDataUrl: 'data:image/jpeg;base64,BBBB' }],
    invoices: [{ id: 'inv_1' }],
  };
}

describe('workspace offline cache', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('keys the cache by business AND user', () => {
    saveWorkspaceCache(userA, snapshot());
    expect(loadWorkspaceCache(userA)).not.toBeNull();
    expect(loadWorkspaceCache(userB)).toBeNull();
    expect(loadWorkspaceCache({ businessId: 'biz_2', userId: 'usr_a' })).toBeNull();
  });

  it('ignores (and removes) legacy per-business cache entries', () => {
    localStorage.setItem('bahar_workspace_cache_v2_biz_1', JSON.stringify({ business: { id: 'biz_1' } }));
    expect(loadWorkspaceCache(userA)).toBeNull();
    saveWorkspaceCache(userA, snapshot());
    expect(localStorage.getItem('bahar_workspace_cache_v2_biz_1')).toBeNull();
  });

  it('strips base64 images from the cached copy only', () => {
    const snap = snapshot();
    saveWorkspaceCache(userA, snap);
    const cached = loadWorkspaceCache<ReturnType<typeof snapshot>>(userA)!;
    expect(cached.products[0]).toEqual({ id: 'prd_1', name: 'کالا' });
    expect(cached.products[1]).toEqual({ id: 'prd_2', name: 'بدون تصویر' });
    expect(cached.reviewQueue[0]).toEqual({ id: 'rev_1', title: 'فاکتور' });
    expect(cached.invoices).toEqual([{ id: 'inv_1' }]);
    // In-memory snapshot is untouched.
    expect(snap.products[0].imageDataUrl).toBe('data:image/png;base64,AAAA');
    expect(snap.reviewQueue[0].imageDataUrl).toBe('data:image/jpeg;base64,BBBB');
  });

  it('removes the entry when a write fails so a stale snapshot is never served', () => {
    saveWorkspaceCache(userA, snapshot());
    expect(loadWorkspaceCache(userA)).not.toBeNull();
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key.startsWith('bahar_workspace_cache_v3_')) throw new DOMException('full', 'QuotaExceededError');
      return original.call(this, key, value);
    });
    saveWorkspaceCache(userA, { ...snapshot(), invoices: [{ id: 'inv_new' }] });
    expect(loadWorkspaceCache(userA)).toBeNull();
  });

  it('clears one scope, or every cached snapshot (logout)', () => {
    saveWorkspaceCache(userA, snapshot());
    saveWorkspaceCache(userB, snapshot());
    localStorage.setItem('bahar_workspace_cache_v2_biz_9', '{}');
    localStorage.setItem('bahar_offline_mutation_queue_v2', '[]');

    clearWorkspaceCache(userA);
    expect(loadWorkspaceCache(userA)).toBeNull();
    expect(loadWorkspaceCache(userB)).not.toBeNull();

    clearWorkspaceCache();
    expect(loadWorkspaceCache(userB)).toBeNull();
    expect(localStorage.getItem('bahar_workspace_cache_v2_biz_9')).toBeNull();
    // Unrelated keys (offline queue) are kept.
    expect(localStorage.getItem('bahar_offline_mutation_queue_v2')).toBe('[]');
  });
});
