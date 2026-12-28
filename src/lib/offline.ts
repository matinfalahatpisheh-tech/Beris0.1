export interface OfflineScope {
  businessId: string;
  userId: string;
}

export interface QueuedMutation {
  id: string;
  idempotencyKey?: string;
  url: string;
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  expectedVersion?: number;
  description: string;
  retries?: number;
  createdAt: string;
}

export interface SyncConflictItem {
  mutation: QueuedMutation;
  errorMessage: string;
  /** 'conflict' (409, default when absent) or 'failed' (permanent rejection / retries exhausted). */
  kind?: 'conflict' | 'failed';
  httpStatus?: number;
  serverVersion?: number;
  serverRecord?: unknown;
  detectedAt: string;
}

// v3 entries are keyed by business AND user. v2 entries were per business only;
// they are never read (another user's data) and are removed opportunistically.
const CACHE_KEY_PREFIX = 'bahar_workspace_cache_v3_';
const LEGACY_CACHE_KEY_PREFIX = 'bahar_workspace_cache_v2_';
const QUEUE_KEY = 'bahar_offline_mutation_queue_v2';
const CONFLICTS_KEY = 'bahar_offline_conflicts_v1';

function scopedKey(base: string, scope?: OfflineScope): string {
  if (!scope?.businessId || !scope?.userId) return base;
  return `${base}_${scope.businessId}_${scope.userId}`;
}

export function createClientIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `idem_${crypto.randomUUID()}`;
  }
  return `idem_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function workspaceCacheKey(scope: OfflineScope): string | null {
  if (!scope?.businessId || !scope?.userId) return null;
  return `${CACHE_KEY_PREFIX}${scope.businessId}_${scope.userId}`;
}

function removeStorageKey(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Storage unavailable (private mode / blocked): nothing to clean.
  }
}

/** Large base64 fields that must never be persisted in the offline workspace cache. */
function stripLargeBinaryFields<T>(snapshot: T): T {
  if (!snapshot || typeof snapshot !== 'object') return snapshot;
  const source = snapshot as Record<string, unknown>;
  const stripList = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map((item) => {
          if (!item || typeof item !== 'object' || !('imageDataUrl' in item)) return item;
          const { imageDataUrl: _omit, ...rest } = item as Record<string, unknown>;
          return rest;
        })
      : value;
  // Shallow copy: the in-memory snapshot (with images) is never mutated.
  return {
    ...source,
    products: stripList(source.products),
    reviewQueue: stripList(source.reviewQueue),
  } as T;
}

/**
 * Persist a size-reduced copy of the workspace snapshot for one business + user.
 * Product/OCR images are stripped from the cached copy only. If the write fails
 * (quota, serialization) the entry is removed so a stale snapshot is never served.
 */
export function saveWorkspaceCache(scope: OfflineScope, snapshot: unknown): void {
  const key = workspaceCacheKey(scope);
  if (!key) return;
  // Legacy per-business entries (shared by every user of the device) are dropped.
  removeStorageKey(LEGACY_CACHE_KEY_PREFIX + scope.businessId);
  try {
    localStorage.setItem(key, JSON.stringify(stripLargeBinaryFields(snapshot)));
  } catch {
    removeStorageKey(key);
  }
}

export function loadWorkspaceCache<T>(scope: OfflineScope): T | null {
  const key = workspaceCacheKey(scope);
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

/**
 * Remove cached workspace snapshots. With a scope only that business + user entry
 * is removed; without one every cached snapshot (including legacy keys) is cleared,
 * e.g. on logout.
 */
export function clearWorkspaceCache(scope?: OfflineScope): void {
  if (scope) {
    const key = workspaceCacheKey(scope);
    if (key) removeStorageKey(key);
    return;
  }
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && (key.startsWith(CACHE_KEY_PREFIX) || key.startsWith(LEGACY_CACHE_KEY_PREFIX))) {
        keys.push(key);
      }
    }
    keys.forEach(removeStorageKey);
  } catch {
    // Storage unavailable.
  }
}

export function getOfflineQueue(scope?: OfflineScope): QueuedMutation[] {
  try {
    const raw = localStorage.getItem(scopedKey(QUEUE_KEY, scope));
    return raw ? (JSON.parse(raw) as QueuedMutation[]) : [];
  } catch {
    return [];
  }
}

export function enqueueOfflineMutation(
  item: Omit<QueuedMutation, 'id' | 'createdAt' | 'retries'>,
  scope?: OfflineScope
): QueuedMutation[] {
  const queue = getOfflineQueue(scope);
  const next: QueuedMutation[] = [
    ...queue,
    {
      ...item,
      idempotencyKey: item.idempotencyKey || createClientIdempotencyKey(),
      retries: 0,
      id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      createdAt: new Date().toISOString(),
    },
  ];
  try {
    localStorage.setItem(scopedKey(QUEUE_KEY, scope), JSON.stringify(next));
  } catch {
    // Ignore
  }
  return next;
}

export function clearOfflineQueueItem(id: string, scope?: OfflineScope): QueuedMutation[] {
  const next = getOfflineQueue(scope).filter((item) => item.id !== id);
  try {
    localStorage.setItem(scopedKey(QUEUE_KEY, scope), JSON.stringify(next));
  } catch {
    // Ignore
  }
  return next;
}

export function incrementOfflineRetry(id: string, scope?: OfflineScope): QueuedMutation[] {
  const next = getOfflineQueue(scope).map((item) =>
    item.id === id ? { ...item, retries: (item.retries ?? 0) + 1 } : item
  );
  try {
    localStorage.setItem(scopedKey(QUEUE_KEY, scope), JSON.stringify(next));
  } catch {
    // Ignore
  }
  return next;
}

export function getSyncConflicts(scope?: OfflineScope): SyncConflictItem[] {
  try {
    const raw = localStorage.getItem(scopedKey(CONFLICTS_KEY, scope));
    return raw ? (JSON.parse(raw) as SyncConflictItem[]) : [];
  } catch {
    return [];
  }
}

export function recordSyncConflict(
  conflict: SyncConflictItem,
  scope?: OfflineScope
): SyncConflictItem[] {
  const list = getSyncConflicts(scope);
  const next = [conflict, ...list.filter((c) => c.mutation.id !== conflict.mutation.id)];
  try {
    localStorage.setItem(scopedKey(CONFLICTS_KEY, scope), JSON.stringify(next));
  } catch {
    // Ignore
  }
  return next;
}

export function dismissSyncConflict(mutationId: string, scope?: OfflineScope): SyncConflictItem[] {
  const next = getSyncConflicts(scope).filter((c) => c.mutation.id !== mutationId);
  try {
    localStorage.setItem(scopedKey(CONFLICTS_KEY, scope), JSON.stringify(next));
  } catch {
    // Ignore
  }
  return next;
}
