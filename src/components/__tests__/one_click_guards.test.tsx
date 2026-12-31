// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CheckRecord, InvoiceRecord, Party, Product } from '../../engine/types.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { AccountantView } from '../AccountantView.tsx';
import { ChecksView } from '../ChecksView.tsx';
import { EnterpriseOpsView } from '../enterprise/EnterpriseOpsView.tsx';
import { DetailPanel } from '../ModalsAndPanels.tsx';
import { PartiesView } from '../PartiesView.tsx';
import { ProductCatalogView } from '../ProductCatalogView.tsx';
import { TodayPulseView } from '../TodayPulseView.tsx';
import { appSnapshot, jsonResponse } from './appTestKit.tsx';

const product = {
  id: 'prd_1',
  businessId: 'biz_1',
  sku: 'S-1',
  name: 'چای',
  unit: 'بسته',
  unitPriceRial: 100_000,
  costPriceRial: 80_000,
  stockQty: 20,
  minStockThreshold: 2,
} as Product;
const supplierLink = {
  id: 'link_1',
  productId: 'prd_1',
  supplierId: 'sup_1',
  supplierName: 'پخش البرز',
  lastQuotedPriceRial: 70_000,
  minOrderQty: 1,
  leadTimeDays: 2,
  paymentTermsDays: 30,
  isPrimary: true,
};
const party = (id: string, name: string, phone = '09120000000') =>
  ({ id, businessId: 'biz_1', name, type: 'customer', phone, creditLimitRial: 0, createdAt: '2026-01-01' }) as Party;
const cheque = (over: Partial<CheckRecord> = {}) =>
  ({
    id: 'chk_1',
    businessId: 'biz_1',
    direction: 'receivable',
    status: 'in_flow',
    partyId: 'p_1',
    partyName: 'فروشگاه امید',
    amountRial: 5_000_000,
    sayadId: '1234567890123456',
    serialNumber: '100',
    bankName: 'ملت',
    dueDateIso: '2027-06-01',
    ...over,
  }) as CheckRecord;
const workspaceWith = (over: Record<string, unknown> = {}) => appSnapshot(over) as unknown as WorkspaceSnapshot;

/** A save that stays in flight until the test lets it finish. */
function pendingSave() {
  let finish!: () => void;
  let fail!: (error: Error) => void;
  const promise = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  return { save: vi.fn(() => promise), finish, fail };
}
const clickTwice = (element: HTMLElement) => {
  fireEvent.click(element);
  fireEvent.click(element);
};

beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({}))));
afterEach(() => {
  window.localStorage.clear();
  cleanup();
  vi.unstubAllGlobals();
});

describe('stock buttons', () => {
  const catalogue = (over: Partial<Parameters<typeof ProductCatalogView>[0]> = {}) => (
    <ProductCatalogView
      workspace={workspaceWith({ products: [product], productSuppliers: [supplierLink] })}
      searchQuery=""
      onOrderRestock={vi.fn()}
      onAddProduct={vi.fn()}
      onEditProduct={vi.fn()}
      onAdjustStock={vi.fn(async () => {})}
      onGenerateLowStockDraft={vi.fn(async () => {})}
      onSaveSupplierLink={vi.fn(async () => {})}
      onDeleteSupplierLink={vi.fn(async () => {})}
      {...over}
    />
  );

  it('turn a double click on +1 in the list into one adjustment', async () => {
    const { save, finish } = pendingSave();
    render(catalogue({ onAdjustStock: save }));
    clickTwice(screen.getByRole('button', { name: 'افزایش موجودی چای' }));
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    // The next deliberate click works again.
    fireEvent.click(screen.getByRole('button', { name: 'افزایش موجودی چای' }));
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('turn a double click on the product page into one adjustment, and say when it fails', async () => {
    const { save, fail } = pendingSave();
    render(catalogue({ onAdjustStock: save, initialSelectedProductId: 'prd_1' }));
    clickTwice(screen.getByRole('button', { name: /خروج ۱/ }));
    fireEvent.click(screen.getByRole('button', { name: /ورود ۱/ }));
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => fail(new Error('انبار مشخص نیست')));
    expect(screen.getByRole('alert').textContent).toContain('انبار مشخص نیست');
  });

  it('remove a supplier link once', async () => {
    const { save, finish } = pendingSave();
    render(catalogue({ onDeleteSupplierLink: save, initialSelectedProductId: 'prd_1' }));
    clickTwice(screen.getByRole('button', { name: 'حذف تأمین‌کننده پخش البرز' }));
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => finish());
  });
});

describe('clearing a cheque', () => {
  const list = (onChangeStatus: () => Promise<void>, onSelectCheck = vi.fn(), over: Partial<CheckRecord> = {}) => (
    <ChecksView
      checks={[cheque(over)]}
      parties={[party('p_1', 'فروشگاه امید')]}
      searchQuery=""
      onSelectCheck={onSelectCheck}
      onChangeStatus={onChangeStatus}
      onSendReminder={vi.fn(async () => {})}
      onOpenNewCheck={vi.fn()}
      onScanCheckPhoto={vi.fn(async () => {})}
    />
  );

  it('asks first, then saves once', async () => {
    const { save, finish } = pendingSave();
    const onSelect = vi.fn();
    render(list(save, onSelect));
    fireEvent.click(screen.getByRole('button', { name: 'وصول شد' }));
    expect(save).not.toHaveBeenCalled();
    clickTwice(screen.getByRole('button', { name: 'بله، وصول شد' }));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('chk_1', 'cleared');
    expect(onSelect).not.toHaveBeenCalled();
    await act(async () => finish());
  });

  it('can be backed out of, and a refusal is shown', async () => {
    const save = vi.fn(async () => {
      throw new Error('دوره مالی قفل است');
    });
    render(list(save));
    fireEvent.click(screen.getByRole('button', { name: 'وصول شد' }));
    fireEvent.click(screen.getByRole('button', { name: 'انصراف' }));
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'وصول شد' }));
    fireEvent.click(screen.getByRole('button', { name: 'بله، وصول شد' }));
    expect((await screen.findByRole('alert')).textContent).toContain('دوره مالی قفل است');
  });

  it('says the money leaves the account for a cheque the business issued', () => {
    render(list(vi.fn(async () => {}), vi.fn(), { direction: 'payable' }));
    fireEvent.click(screen.getByRole('button', { name: 'وصول شد' }));
    expect(screen.getByText(/از حساب بانک شما کم می‌شود/)).toBeTruthy();
  });

  it('asks in the side panel too, and the other steps are guarded there', async () => {
    const { save, finish } = pendingSave();
    render(
      <DetailPanel
        item={{ kind: 'check', check: cheque() }}
        parties={[party('p_1', 'فروشگاه امید')]}
        checks={[cheque()]}
        onClose={vi.fn()}
        onChangeCheckStatus={save}
        onSendReminder={vi.fn(async () => {})}
        onConfirmDraft={vi.fn(async () => {})}
        onReverseInvoice={vi.fn(async () => {})}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /تأیید وصول شدن چک/ }));
    expect(save).not.toHaveBeenCalled();
    clickTwice(screen.getByRole('button', { name: 'خواباندن چک به بانک' }));
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => finish());
  });
});

describe('steps that are hard to undo', () => {
  it('period lock asks before locking and before unlocking', async () => {
    const { save, finish } = pendingSave();
    const { rerender } = render(<AccountantView workspace={workspaceWith()} onUpdatePeriodLock={save} />);
    fireEvent.click(screen.getByRole('button', { name: 'نمایش جزئیات بیشتر' }));
    fireEvent.click(screen.getByRole('button', { name: 'قفل دوره تا این تاریخ' }));
    expect(save).not.toHaveBeenCalled();
    clickTwice(screen.getByRole('button', { name: 'بله، قفل شود' }));
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => finish());

    const locked = workspaceWith();
    locked.business = { ...locked.business, settings: { ...locked.business.settings, lockedUntilIso: '2026-12-01' } };
    const unlock = vi.fn(async () => {});
    rerender(<AccountantView workspace={locked} onUpdatePeriodLock={unlock} />);
    fireEvent.click(screen.getByRole('button', { name: 'باز کردن قفل' }));
    expect(unlock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'بله، باز شود' }));
    await waitFor(() => expect(unlock).toHaveBeenCalledWith(null));
  });

  it('party merge asks first and names both records', async () => {
    const { save, finish } = pendingSave();
    render(
      <PartiesView
        parties={[party('p_1', 'فروشگاه امید'), party('p_2', 'فروشگاه اميد')]}
        invoices={[]}
        checks={[]}
        journalEntries={[]}
        messages={[]}
        paymentPromises={[]}
        searchQuery=""
        onInspectTrace={vi.fn()}
        onOpenNewParty={vi.fn()}
        onOpenSettlement={vi.fn()}
        onSendMessage={vi.fn(async () => {})}
        onMergeDuplicate={save}
      />
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'نمایش جزئیات بیشتر' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'ادغام در یک پرونده' }));
    expect(save).not.toHaveBeenCalled();
    clickTwice(screen.getByRole('button', { name: 'بله، ادغام شود' }));
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => finish());
  });

  it('settlement reversal asks first', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calls.push(url);
        return jsonResponse({
          payments: [
            { id: 'st_1', partyName: 'فروشگاه امید', direction: 'receive', method: 'cash', totalAmountRial: 10, unallocatedAmountRial: 0, status: 'posted', dateIso: '2026-12-01' },
          ],
          openInvoices: [],
          canReverse: true,
          orders: [],
          deliveries: [],
          permissions: {},
        });
      })
    );
    render(<EnterpriseOpsView workspace={workspaceWith()} authToken="t" initialTab="settlements" />);
    fireEvent.click(await screen.findByRole('button', { name: 'برگردان' }));
    expect(calls.some((url) => url.includes('/reverse'))).toBe(false);
    clickTwice(screen.getByRole('button', { name: 'بله، برگردان شود' }));
    await waitFor(() => expect(calls.filter((url) => url.includes('/st_1/reverse'))).toHaveLength(1));
  });
});

describe('discarding a draft on Today', () => {
  it('sends one request for a double click', async () => {
    const { save, finish } = pendingSave();
    const draft = {
      id: 'inv_1',
      number: 'F-1',
      type: 'sale',
      status: 'draft',
      partyId: 'p_1',
      partyName: 'فروشگاه امید',
      issueDateIso: '2026-12-20',
      dueDateIso: '2026-12-20',
      grandTotalRial: 1_000_000,
      lines: [],
    } as unknown as InvoiceRecord;
    render(
      <TodayPulseView
        workspace={workspaceWith({ invoices: [draft], parties: [party('p_1', 'فروشگاه امید')] })}
        userName="مالک"
        activeRoleId="admin"
        uiMode="pro"
        onOpenPillar={vi.fn()}
        onOpenQuickScan={vi.fn()}
        onOpenNewSale={vi.fn()}
        onOpenAdvisor={vi.fn()}
        onConfirmDraft={vi.fn()}
        onDiscardDraft={save}
        onReverseInvoice={vi.fn()}
        onInspectTrace={vi.fn()}
        onSelectInvoice={vi.fn()}
        showBriefing={false}
      />
    );
    clickTwice(screen.getByRole('button', { name: 'لغو' }));
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => finish());
  });
});
