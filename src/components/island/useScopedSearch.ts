import { useEffect, useState } from 'react';
import { fetchApiJson } from '../../lib/apiClient.ts';
import type { GlobalSearchResponse } from './searchTypes.ts';

/**
 * Server-scoped record search used by the island (moved from the old top GlobalSearchBar).
 * Same behaviour as before: 2-character minimum, 220 ms debounce, AbortController per query,
 * a small in-memory cache (30 s TTL, 20 entries) that is cleared whenever the auth token changes,
 * and recent searches stored per business + user in localStorage.
 */

const RECENT_STORAGE_PREFIX = 'beris.recent.search.';
const MAX_RECENT = 5;
const SEARCH_CACHE_MAX = 20;
const SEARCH_CACHE_TTL_MS = 30_000;
export const SEARCH_DEBOUNCE_MS = 220;

const searchCache = new Map<string, { at: number; payload: GlobalSearchResponse }>();
let searchCacheToken: string | null | undefined;

function readSearchCache(key: string): GlobalSearchResponse | null {
  const hit = searchCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > SEARCH_CACHE_TTL_MS) {
    searchCache.delete(key);
    return null;
  }
  return hit.payload;
}

function writeSearchCache(key: string, payload: GlobalSearchResponse) {
  searchCache.delete(key);
  searchCache.set(key, { at: Date.now(), payload });
  while (searchCache.size > SEARCH_CACHE_MAX) {
    const oldest = searchCache.keys().next().value;
    if (oldest === undefined) break;
    searchCache.delete(oldest);
  }
}

export function loadRecentSearches(scopeKey: string): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(`${RECENT_STORAGE_PREFIX}${scopeKey}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean).slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

export function saveRecentSearch(scopeKey: string, query: string): string[] {
  const clean = query.trim();
  if (!clean || clean.length < 2) return loadRecentSearches(scopeKey);
  const existing = loadRecentSearches(scopeKey).filter((q) => q !== clean);
  const next = [clean, ...existing].slice(0, MAX_RECENT);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(`${RECENT_STORAGE_PREFIX}${scopeKey}`, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  }
  return next;
}

export function clearRecentSearches(scopeKey: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(`${RECENT_STORAGE_PREFIX}${scopeKey}`);
  } catch {
    // Ignore storage errors
  }
}

export interface ScopedSearchState {
  data: GlobalSearchResponse | null;
  loading: boolean;
  error: string | null;
}

/**
 * Debounced, abortable, cached `/api/search` query. `enabled` is false while the island is closed:
 * closing aborts the in-flight request and clears the spinner.
 */
export function useScopedSearch(
  query: string,
  enabled: boolean,
  authToken: string | null | undefined,
  scopeKey: string,
  errorFallback: string
): ScopedSearchState {
  const [data, setData] = useState<GlobalSearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const trimmed = query.trim();
    if (!enabled || !authToken || trimmed.length < 2) {
      if (trimmed.length < 2) {
        setData(null);
        setError(null);
      }
      // A request aborted by closing the panel must not leave the spinner on.
      setLoading(false);
      return;
    }

    if (searchCacheToken !== authToken) {
      searchCache.clear();
      searchCacheToken = authToken;
    }
    const cacheKey = `${scopeKey}|${trimmed}`;
    const cached = readSearchCache(cacheKey);
    if (cached) {
      setData(cached);
      setError(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const payload = await fetchApiJson<GlobalSearchResponse>({
          url: `/api/search?q=${encodeURIComponent(trimmed)}&limit=28`,
          token: authToken,
          signal: controller.signal,
        });
        writeSearchCache(cacheKey, payload);
        setData(payload);
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : errorFallback);
        setData(null);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, enabled, authToken, scopeKey, errorFallback]);

  return { data, loading, error };
}
