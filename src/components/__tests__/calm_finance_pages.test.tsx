// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CheckRecord, Party } from '../../engine/types.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { AccountantView } from '../AccountantView.tsx';
import { ChecksView } from '../ChecksView.tsx';
import { HrAndAssetsView } from '../HrAndAssetsView.tsx';
import { PartiesView } from '../PartiesView.tsx';
import { appSnapshot, jsonResponse } from './appTestKit.tsx';

const party = { id: 'p_1', businessId: 'biz_1', name: 'فروشگاه امید', type: 'customer', phone: '', creditLimitRial: 0, createdAt: '2026-01-01' } as Party;
const cheque = (id: string, over: Partial<CheckRecord>) =>
  ({
    id,
    businessId: 'biz_1',
    direction: 'receivable',
    status: 'in_flow',
    partyId: 'p_1',
    partyName: 'فروشگاه امید',
    amountRial: 5_000_000,
    sayadId: '1234567890123456',
    serialNumber: id,
    bankName: 'ملت',
    dueDateIso: '2099-06-01',
    ...over,
  }) as CheckRecord;
const bounced = cheque('1', { status: 'bounced', dueDateIso: '2020-01-01' });
const overdue = cheque('2', { direction: 'payable', dueDateIso: '2020-01-01' });
const workspaceWith = (over: Record<string, unknown> = {}) => appSnapshot(over) as unknown as WorkspaceSnapshot;
const save = async () => {};

const checksPage = (checks: CheckRecord[]) => (
  <ChecksView
    checks={checks}
    parties={[party]}
    searchQuery=""
    onSelectCheck={vi.fn()}
    onChangeStatus={save}
    onSendReminder={save}
    onOpenNewCheck={vi.fn()}
    onScanCheckPhoto={save}
  />
);
const toggles = () => screen.getAllByRole('button', { name: 'نمایش جزئیات بیشتر' });

beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({}))));
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe('Finance pages open calm and keep their warnings in sight', () => {
  it('cheques: counts bounced and overdue beside the closed timeline', () => {
    render(checksPage([bounced, overdue]));
    expect(screen.queryByText('خط زمانی سررسیدهای پیش‌رو')).toBeNull();
    expect(screen.getByText('۱ چک برگشتی · ۱ چک سررسید گذشته')).toBeTruthy();
    fireEvent.click(toggles()[0]);
    expect(screen.getByText('خط زمانی سررسیدهای پیش‌رو')).toBeTruthy();
  });

  it('cheques: an empty result is said in the list, not only in the closed timeline', () => {
    render(checksPage([]));
    expect(screen.getByText('چکی با این فیلتر پیدا نشد.')).toBeTruthy();
  });

  it('parties: the dossier says a bounced cheque while its details are closed', () => {
    render(
      <PartiesView
        parties={[party]}
        invoices={[]}
        checks={[bounced]}
        journalEntries={[]}
        messages={[]}
        searchQuery=""
        onInspectTrace={vi.fn()}
        onOpenNewParty={vi.fn()}
        onOpenSettlement={vi.fn()}
        onSendMessage={save}
      />
    );
    expect(screen.queryByText('راهنمای دستیار:')).toBeNull();
    expect(screen.getByText('۱ چک برگشتی')).toBeTruthy();
    // With no duplicate parties the page itself has no disclosure; the dossier's is the last one.
    fireEvent.click(toggles().at(-1)!);
    // The dossier's details are named parts, one on screen at a time.
    expect(screen.queryByText('راهنمای دستیار:')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'راهنمای دستیار' }));
    expect(screen.getByText('راهنمای دستیار:')).toBeTruthy();
  });

  it('ledger: open problems and a locked period are said, the lock itself is one click away', () => {
    const workspace = workspaceWith({ checks: [bounced] });
    workspace.business = { ...workspace.business, settings: { ...workspace.business.settings, lockedUntilIso: '2026-12-01' } };
    render(<AccountantView workspace={workspace} onUpdatePeriodLock={save} onCreateManualJournal={save} />);
    expect(screen.getByRole('button', { name: 'ثبت سند دستی تراز' })).toBeTruthy();
    expect(screen.getByText('۱ چک برگشتی')).toBeTruthy();
    expect(screen.getByText(/قفل است/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'باز کردن قفل' })).toBeNull();
    fireEvent.click(toggles()[0]);
    expect(screen.getByRole('button', { name: 'باز کردن قفل' })).toBeTruthy();
  });

  it('payroll: the payslip draft waits behind the disclosure', () => {
    render(
      <HrAndAssetsView workspace={workspaceWith({ enabledModules: ['hr_payroll'] })} token="t" onRefreshWorkspace={save} onToast={vi.fn()} />
    );
    expect(screen.queryByRole('button', { name: 'محاسبه پیش‌نویس حقوق' })).toBeNull();
    fireEvent.click(toggles()[0]);
    expect(screen.getByRole('button', { name: 'محاسبه پیش‌نویس حقوق' })).toBeTruthy();
  });
});
