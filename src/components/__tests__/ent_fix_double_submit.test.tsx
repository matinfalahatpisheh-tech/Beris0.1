// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { I18nContext, buildI18nValue } from '../../i18n/index.tsx';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';

const { mutateApiJsonMock, keyCounter } = vi.hoisted(() => ({
  mutateApiJsonMock: vi.fn(),
  keyCounter: { n: 0 },
}));

vi.mock('../../lib/apiClient.ts', () => ({
  mutateApiJson: mutateApiJsonMock,
  fetchApiJson: vi.fn(),
  createIdempotencyKey: () => `key-${++keyCounter.n}`,
}));

import { DocumentCenterTab } from '../enterprise/DocumentCenterTab.tsx';
import { SupportReturnsTab } from '../enterprise/SupportReturnsTab.tsx';
import { useAsyncAction } from '../enterprise/useAsyncAction.ts';

const workspace = {
  parties: [{ id: 'party-1', name: 'داروخانه بهار' }],
  warehouses: [{ id: 'wh-1', name: 'انبار مرکزی' }],
  products: [{ id: 'product-1', name: 'سرنگ' }],
} as unknown as WorkspaceSnapshot;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const wrap = (node: React.ReactNode) => (
  <I18nContext.Provider value={buildI18nValue('fa', 'toman')}>{node}</I18nContext.Provider>
);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  keyCounter.n = 0;
});

describe('enterprise tabs — double submit protection', () => {
  it('DocumentCenterTab: a double click on "ثبت سند" sends one request with an idempotency key', async () => {
    const pending = deferred<unknown>();
    mutateApiJsonMock.mockReturnValue(pending.promise);
    const onSuccess = vi.fn().mockResolvedValue(undefined);
    render(wrap(
      <DocumentCenterTab data={{ documents: [] }} authToken="t" onSuccess={onSuccess} onError={vi.fn()} />
    ));
    const button = screen.getByRole('button', { name: 'ثبت سند' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(mutateApiJsonMock).toHaveBeenCalledTimes(1);
    expect(mutateApiJsonMock.mock.calls[0][0].idempotencyKey).toBe('key-1');
    await act(async () => {
      pending.resolve({});
    });
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
  });

  it('SupportReturnsTab: a double click on "ثبت تیکت" sends one request', async () => {
    const pending = deferred<unknown>();
    mutateApiJsonMock.mockReturnValue(pending.promise);
    render(wrap(
      <SupportReturnsTab
        data={{ tickets: [], returns: [] }}
        workspace={workspace}
        authToken="t"
        onSuccess={vi.fn().mockResolvedValue(undefined)}
        onError={vi.fn()}
      />
    ));
    const button = screen.getByRole('button', { name: 'ثبت تیکت' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(mutateApiJsonMock).toHaveBeenCalledTimes(1);
    expect(mutateApiJsonMock.mock.calls[0][0].idempotencyKey).toBeTruthy();
    await act(async () => {
      pending.resolve({});
    });
  });
});

describe('useAsyncAction', () => {
  it('reuses the key after a network failure and drops it once the server answered', async () => {
    const { result } = renderHook(() => useAsyncAction());
    const seen: string[] = [];

    await act(async () => {
      await result.current
        .run('a', async (key) => {
          seen.push(key);
          throw new TypeError('Failed to fetch');
        })
        .catch(() => undefined);
    });
    await act(async () => {
      await result.current
        .run('a', async (key) => {
          seen.push(key);
          throw new Error('خطای اعتبارسنجی');
        })
        .catch(() => undefined);
    });
    await act(async () => {
      await result.current.run('a', async (key) => {
        seen.push(key);
      });
    });
    expect(seen[0]).toBe(seen[1]);
    expect(seen[2]).not.toBe(seen[1]);
  });

  it('ignores a second run with the same id while the first is in flight, but not other ids', async () => {
    const { result } = renderHook(() => useAsyncAction());
    const pending = deferred<void>();
    const task = vi.fn(() => pending.promise);
    let first!: Promise<unknown>;
    act(() => {
      first = result.current.run('x', task);
      void result.current.run('x', task);
      void result.current.run('y', task);
    });
    expect(task).toHaveBeenCalledTimes(2);
    expect(result.current.isBusy('x')).toBe(true);
    await act(async () => {
      pending.resolve();
      await first;
    });
    expect(result.current.isBusy('x')).toBe(false);
  });
});
