// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GlobalSearchBar } from '../os/GlobalSearchBar.tsx';

const LABEL = 'جست‌وجوی سراسری در اطلاعات مجاز';

function pendingFetch() {
  return vi.fn((_url: unknown, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () =>
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      );
    })
  );
}

describe('GlobalSearchBar fixes', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('clears the loading spinner when the dropdown closes during a request', async () => {
    vi.stubGlobal('fetch', pendingFetch());
    const { container } = render(
      <GlobalSearchBar value="" onChange={vi.fn()} onOpenResult={vi.fn()} authToken="tok-a" businessId="b1" userId="u1" />
    );
    const input = screen.getByRole('combobox', { name: LABEL });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'رضایی' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(container.querySelector('.animate-spin')).not.toBeNull();

    fireEvent.mouseDown(document.body);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(container.querySelector('.animate-spin')).toBeNull();
  });

  it('notifies the parent debounced, not on every keystroke', async () => {
    const onChange = vi.fn();
    const onSearchQueryChange = vi.fn();
    render(
      <GlobalSearchBar value="" onChange={onChange} onSearchQueryChange={onSearchQueryChange} onOpenResult={vi.fn()} authToken={null} />
    );
    const input = screen.getByRole('combobox', { name: LABEL }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'ab' } });
    fireEvent.change(input, { target: { value: 'abc' } });
    expect(input.value).toBe('abc');
    expect(onChange).not.toHaveBeenCalled();
    expect(onSearchQueryChange).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('abc');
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
    render(
      <GlobalSearchBar value="" onChange={vi.fn()} onOpenResult={vi.fn()} authToken="tok-cache" businessId="b9" userId="u9" />
    );
    const input = screen.getByRole('combobox', { name: LABEL });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'کش' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.mouseDown(document.body);
    fireEvent.focus(input);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
