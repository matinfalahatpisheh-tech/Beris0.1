// @vitest-environment jsdom
// Rewritten for the bottom island: the search logic moved from the top GlobalSearchBar into
// island/useScopedSearch.ts and is driven by BerisIsland. The three fixes stay covered:
// spinner cleared when the panel closes mid-request, debounced parent notification, in-memory cache.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPermissionsForRole } from '../../navigation/navigationRegistry.ts';
import { BerisIsland, type BerisIslandProps } from '../island/BerisIsland.tsx';

const LABEL = 'جست‌وجو یا پرسش از بریس';

function renderIsland(overrides: Partial<BerisIslandProps>) {
  return render(
    <BerisIsland
      roleId="admin"
      navPermissions={getPermissionsForRole('admin')}
      onNavigate={vi.fn()}
      onAsk={vi.fn()}
      {...overrides}
    />
  );
}

function pendingFetch() {
  return vi.fn((_url: unknown, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () =>
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      );
    })
  );
}

describe('Island search fixes', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('clears the loading spinner (and aborts the request) when the panel closes during a request', async () => {
    const fetchMock = pendingFetch();
    vi.stubGlobal('fetch', fetchMock);
    renderIsland({ authToken: 'tok-a', businessId: 'b1', userId: 'u1' });
    const input = screen.getByRole('combobox', { name: LABEL });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'رضایی' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(screen.queryByTestId('island-search-loading')).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(input, { key: 'Escape' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(screen.queryByTestId('island-search-loading')).toBeNull();
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.signal?.aborted).toBe(true);
  });

  it('notifies the parent debounced, not on every keystroke', async () => {
    const onSearchQueryChange = vi.fn();
    renderIsland({ onSearchQueryChange, authToken: null });
    const input = screen.getByRole('combobox', { name: LABEL }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'ab' } });
    fireEvent.change(input, { target: { value: 'abc' } });
    expect(input.value).toBe('abc');
    expect(onSearchQueryChange).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(onSearchQueryChange).toHaveBeenCalledTimes(1);
    expect(onSearchQueryChange).toHaveBeenCalledWith('abc');
  });

  it('serves a repeated query from the in-memory cache', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({ query: 'q', total: 0, truncated: false, countsByCategory: {}, results: [], groups: [] }),
    }) as unknown as Response);
    vi.stubGlobal('fetch', fetchMock);
    renderIsland({ authToken: 'tok-cache', businessId: 'b9', userId: 'u9' });
    const input = screen.getByRole('combobox', { name: LABEL });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'کش' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(input, { key: 'Escape' });
    fireEvent.focus(input);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('lists server results under «نتایج» and opens the selected record', async () => {
    const onOpenSearchResult = vi.fn();
    const item = {
      id: 'customers:p1',
      recordId: 'p1',
      category: 'customers',
      categoryLabelFa: 'مشتری',
      categoryLabelEn: 'Customer',
      title: 'داروخانه سینا',
      subtitle: '۰۹۱۲',
      pillar: 'business_space',
      subTarget: 'parties',
    };
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({
        query: 'سینا',
        total: 1,
        truncated: false,
        countsByCategory: { customers: 1 },
        results: [item],
        groups: [{ category: 'customers', labelFa: 'مشتری', labelEn: 'Customer', count: 1, items: [item] }],
      }),
    }) as unknown as Response));
    renderIsland({ authToken: 'tok-results', businessId: 'b2', userId: 'u2', onOpenSearchResult });
    const input = screen.getByRole('combobox', { name: LABEL });
    fireEvent.change(input, { target: { value: 'سینا' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(screen.getByText('نتایج')).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onOpenSearchResult).toHaveBeenCalledWith(item);
    expect(screen.getByTestId('beris-island').getAttribute('data-island-mode')).toBe('idle');
  });
});
