// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { AccountantView } from '../AccountantView.tsx';
import { appSnapshot, jsonResponse } from './appTestKit.tsx';

beforeEach(() =>
  vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    jsonResponse(url === '/api/accounting/inventory-position' ? { gapRial: 0, quantityMismatches: [] } : { missing: [], shares: [] })
  ))
);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('trial balance', () => {
  const trial = (creditRial: number) => {
    const entry = {
      id: 'j1', businessId: 'biz_1', number: 'J-1', dateIso: '2026-12-01', description: 'سند', sourceType: 'manual', sourceId: 'j1', reversed: false,
      lines: [
        { accountCode: '1010', accountName: 'صندوق', debitRial: 100_000, creditRial: 0 },
        { accountCode: '4010', accountName: 'فروش', debitRial: 0, creditRial },
      ],
    };
    render(
      <AccountantView
        workspace={appSnapshot({ journalEntries: [entry] }) as unknown as WorkspaceSnapshot}
        token="t"
        onUpdatePeriodLock={vi.fn(async () => {})}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'تراز آزمایشی حساب‌ها' }));
  };

  it('is called balanced only when the two totals are equal', () => {
    trial(100_000);
    expect(screen.getByText(/جمع کل تراز آزمایشی/).textContent).toContain('تراز کامل');
    cleanup();
    trial(60_000);
    expect(screen.getByText(/جمع کل تراز آزمایشی/).textContent).not.toContain('تراز کامل');
    expect(screen.getByText(/جمع کل تراز آزمایشی/).textContent).toContain('تراز نیست');
  });
});
