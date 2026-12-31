// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CheckRecord, Party, Product } from '../../engine/types.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { buildI18nValue, I18nContext } from '../../i18n/index.tsx';
import { ChecksView } from '../ChecksView.tsx';
import { PartiesView } from '../PartiesView.tsx';
import { ProductCatalogView } from '../ProductCatalogView.tsx';
import { SharedAccountantView } from '../SharedAccountantView.tsx';
import { WarehouseAndMedicalView } from '../WarehouseAndMedicalView.tsx';
import { appSnapshot } from './appTestKit.tsx';

/** `docs/design-tokens.md`, section 14: thousands of items still open on one screenful. */
const many = <T,>(count: number, make: (n: number) => T): T[] => Array.from({ length: count }, (_, index) => make(index + 1));

const product = (n: number) =>
  ({
    id: `prd_${n}`, businessId: 'b', sku: `S${n}`, name: `کالا ${n}`, unit: 'عدد', category: 'عمومی',
    unitPriceRial: 1000, costPriceRial: 500, stockQty: 30, minStockThreshold: 1,
  }) as Product;
const party = (n: number) =>
  ({ id: `pty_${n}`, businessId: 'b', name: `مشتری ${n}`, type: 'customer', phone: `0912${n}`, creditLimitRial: 0, createdAt: '2026-01-01' }) as Party;

const stockWorkspace = (over: Record<string, unknown> = {}) =>
  appSnapshot({
    enabledModules: ['medical_supplies'],
    products: many(3000, product),
    warehouses: [
      { id: 'wh_a', businessId: 'b', name: 'انبار اصلی', code: 'A', location: '', isDefault: true },
      { id: 'wh_b', businessId: 'b', name: 'انبار دوم', code: 'B', location: '', isDefault: false },
    ],
    contracts: [],
    ...over,
  }) as unknown as WorkspaceSnapshot;

const next = (scope: HTMLElement = document.body) => fireEvent.click(within(scope).getAllByRole('button', { name: 'بعدی' })[0]);

function renderWarehouse(workspace: WorkspaceSnapshot) {
  return render(
    <I18nContext.Provider value={buildI18nValue('fa')}>
      <WarehouseAndMedicalView
        workspace={workspace}
        token="t"
        searchQuery=""
        onOrderRestock={vi.fn()}
        onAdjustStock={vi.fn()}
        onAddProduct={vi.fn()}
        onEditProduct={vi.fn()}
        onGenerateLowStockDraft={vi.fn()}
        onSaveSupplierLink={vi.fn()}
        onDeleteSupplierLink={vi.fn()}
        onRefreshWorkspace={vi.fn().mockResolvedValue(undefined)}
      />
    </I18nContext.Provider>
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('The product catalogue with thousands of items', () => {
  const renderCatalog = (products: Product[]) =>
    render(
      <ProductCatalogView
        workspace={stockWorkspace({ products })}
        searchQuery=""
        onOrderRestock={vi.fn()}
        onAdjustStock={vi.fn()}
        onAddProduct={vi.fn()}
        onEditProduct={vi.fn()}
        onGenerateLowStockDraft={vi.fn()}
        onSaveSupplierLink={vi.fn()}
        onDeleteSupplierLink={vi.fn()}
      />
    );
  const names = () => screen.getAllByRole('button', { name: /^کالا \d+$/ }).map((el) => el.textContent);

  it('shows nine cards, then twelve table rows, and keeps the page while one item is open', () => {
    renderCatalog(many(3000, product));
    expect(names()).toHaveLength(9);
    next();
    expect(names()[0]).toBe('کالا 10');
    expect(screen.queryByText(/نمایش بیشتر/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'کالا 10' }));
    fireEvent.click(screen.getByRole('button', { name: 'بازگشت به کاتالوگ کالاها' }));
    expect(names()[0]).toBe('کالا 10');

    fireEvent.click(screen.getByRole('button', { name: 'نمای جدولی' }));
    expect(names()).toHaveLength(12);
    expect(names()[0]).toBe('کالا 1');
  });

  it('reaches every invoice and movement of one item', () => {
    const line = { productId: 'p1', qty: 1, unit: 'عدد', unitPriceRial: 10, netRial: 10 };
    const workspace = stockWorkspace({
      products: [{ ...product(1), id: 'p1' }],
      invoices: many(20, (n) => ({ id: `i${n}`, number: `F-${n}`, type: 'sale', status: 'confirmed', partyName: 'x', issueDateIso: '2026-05-01', remainingCreditRial: 0, lines: [line] })),
      inventoryMovements: many(20, (n) => ({ id: `m${n}`, productId: 'p1', warehouseId: 'w1', qtyDelta: n, movementType: 'sale', notes: `گردش ${n}`, createdAtIso: '2026-05-01T00:00:00Z' })),
    });
    render(
      <ProductCatalogView
        workspace={workspace} searchQuery="" onOrderRestock={vi.fn()} onAdjustStock={vi.fn()} onAddProduct={vi.fn()} onEditProduct={vi.fn()}
        onGenerateLowStockDraft={vi.fn()} onSaveSupplierLink={vi.fn()} onDeleteSupplierLink={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: product(1).name }));
    for (const rows of [/F-\d+$/, /^گردش \d+$/]) {
      expect(screen.getAllByText(rows)).toHaveLength(6);
      const pager = rows.source.startsWith('F') ? 0 : 1;
      for (let page = 1; page < 4; page++) fireEvent.click(screen.getAllByRole('button', { name: 'بعدی' })[pager]);
      expect(screen.getAllByText(rows)).toHaveLength(2);
    }
  });

  it('goes back to the first page of what a search finds', () => {
    renderCatalog(many(3000, product));
    next();
    fireEvent.change(screen.getByPlaceholderText(/جست‌وجوی نام کالا/), { target: { value: 'کالا 299' } });
    expect(names()[0]).toBe('کالا 299');
  });

  it('names only a few of the items that ran low, and counts the rest', () => {
    renderCatalog(many(400, (n) => ({ ...product(n), stockQty: 0 })));
    expect(screen.getByText('کالا 1، کالا 2، کالا 3، کالا 4، کالا 5 و ۳۹۵ کالای دیگر')).toBeTruthy();
  });

  it('offers many categories as one menu instead of a wall of buttons', () => {
    renderCatalog(many(40, (n) => ({ ...product(n), category: `دسته ${n}` })));
    const menu = screen.getByRole('combobox', { name: 'دسته‌بندی کالا' });
    fireEvent.change(menu, { target: { value: 'دسته 7' } });
    expect(names()).toEqual(['کالا 7']);
  });
});

describe('The warehouse tabs with thousands of items', () => {
  const rowsOf = (heading: RegExp) => within(screen.getByText(heading).closest('.soft-card') as HTMLElement);

  it('pages the stock count, finds an item by name, and still sends the whole count', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    );
    vi.stubGlobal('fetch', fetchMock);
    renderWarehouse(stockWorkspace());
    fireEvent.click(screen.getByRole('button', { name: 'انبارگردانی' }));

    expect(screen.getAllByRole('spinbutton')).toHaveLength(12);
    fireEvent.change(screen.getAllByRole('spinbutton')[0], { target: { value: '5' } });
    next();
    expect(screen.getByText('کالا 13 (عدد)')).toBeTruthy();
    expect((screen.getAllByRole('spinbutton')[0] as HTMLInputElement).value).toBe('30');
    // The difference typed on the first page is still told from here.
    expect(screen.getByText('۱ کالا مغایرت دارد')).toBeTruthy();

    fireEvent.change(screen.getByRole('searchbox', { name: 'پیدا کردن کالا' }), { target: { value: 'کالا 2999' } });
    expect(screen.getAllByRole('spinbutton')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'ثبت نهایی انبارگردانی' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.counts).toHaveLength(3000);
    expect(body.counts[0]).toEqual({ productId: 'prd_1', countedQty: 5 });
  });

  it('pages the stock of every warehouse and the movements under it', () => {
    renderWarehouse(
      stockWorkspace({
        products: many(30, product),
        inventoryMovements: many(60, (n) => ({
          id: `m${n}`, productId: 'prd_1', warehouseId: 'wh_a', qtyDelta: n, notes: `گردش ${n}`,
        })),
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'انبارها و انتقال' }));
    const stock = rowsOf(/موجودی تفکیکی در هر انبار/);
    expect(stock.getAllByRole('row')).toHaveLength(13);
    fireEvent.click(stock.getByRole('button', { name: 'بعدی' }));
    expect(stock.getByText('کالا 13')).toBeTruthy();

    const moves = rowsOf(/دفترچه گردش انبار/);
    expect(moves.getAllByText(/گردش \d+$/)).toHaveLength(8);
    for (let i = 0; i < 7; i++) fireEvent.click(moves.getByRole('button', { name: 'بعدی' }));
    expect(moves.getByText(/گردش 60$/)).toBeTruthy();
  });

  it('pages batches, contracts and the sales-share table', () => {
    renderWarehouse(
      stockWorkspace({
        products: many(30, product),
        batches: many(30, (n) => ({
          id: `b${n}`, productId: 'prd_1', warehouseId: 'wh_a', lotNumber: `LOT-${n}`, expiryDateIso: '2027-05-01', qtyOnHand: 1, recallStatus: 'active',
        })),
        contracts: many(20, (n) => ({ id: `c${n}`, partyName: 'مشتری', title: `قرارداد ${n}`, discountBps: 500, paymentTermsDays: 30 })),
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'بچ و FEFO' }));
    expect(screen.getAllByText(/^LOT-\d+$/)).toHaveLength(12);
    next();
    expect(screen.getByText('LOT-13')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'قراردادها' }));
    expect(screen.getAllByText(/^قرارداد \d+$/)).toHaveLength(8);

    fireEvent.click(screen.getByRole('button', { name: 'تحلیل ABC و خرید' }));
    expect(screen.getAllByText(/^کالا \d+$/)).toHaveLength(12);
  });
});

describe('Parties, cheques and the accountant link', () => {
  const partiesProps = {
    checks: [], journalEntries: [], messages: [], searchQuery: '', onInspectTrace: vi.fn(), onOpenNewParty: vi.fn(),
    onEditParty: vi.fn(), onOpenSettlement: vi.fn(), onSendMessage: vi.fn(),
  };
  const partyRows = () => screen.queryAllByRole('button', { name: /^مشتری \d+/ });

  it('lists eight parties, opens on the page of the one asked for, and pages its invoices', () => {
    const invoices = many(20, (n) => ({
      id: `i${n}`, number: `F-${n}`, type: 'sale', status: 'confirmed', partyId: 'pty_300', partyName: 'مشتری 300', lines: [],
      issueDateIso: '2026-05-01', dueDateIso: '2026-05-01', grandTotalRial: 10, paidCashRial: 0, paidBankRial: 0, paidCheckRial: 0, remainingCreditRial: 10,
    }));
    const props = { ...partiesProps, invoices } as unknown as Parameters<typeof PartiesView>[0];
    const { rerender } = render(<PartiesView {...props} parties={many(900, party)} />);
    expect(partyRows()).toHaveLength(8);
    next();
    expect(screen.getByRole('button', { name: /^مشتری 9/ })).toBeTruthy();

    rerender(<PartiesView {...props} parties={many(900, party)} initialSelectedPartyId="pty_300" />);
    expect(screen.getByRole('button', { name: /^مشتری 300/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /فاکتورها/ }));
    expect(screen.getAllByText(/^F-\d+$/)).toHaveLength(8);
  });

  it('lists eight cheques and starts again at the first page for another filter', () => {
    const checks = many(200, (n) => ({
      id: `c${n}`, partyId: 'p', partyName: `چک‌دهنده ${n}`, direction: n % 2 ? 'receivable' : 'payable', status: 'cleared',
      serialNumber: String(n), sayadId: '1', bankName: 'ملت', amountRial: 10, dueDateIso: '2027-01-01',
    })) as unknown as CheckRecord[];
    render(
      <ChecksView checks={checks} parties={[]} searchQuery="" onSelectCheck={vi.fn()} onChangeStatus={vi.fn()} onSendReminder={vi.fn()} onOpenNewCheck={vi.fn()} onScanCheckPhoto={vi.fn()} />
    );
    expect(screen.getAllByText(/^چک‌دهنده \d+$/)).toHaveLength(8);
    next();
    expect(screen.getByText('چک‌دهنده 9')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^پرداختی|پرداختنی/ }));
    expect(screen.getByText('چک‌دهنده 2')).toBeTruthy();

    // The due-date strip inside the details is a list of the same cheques.
    fireEvent.click(screen.getByRole('button', { name: 'نمایش جزئیات بیشتر' }));
    const strip = screen.getByText('خط زمانی سررسیدهای پیش‌رو').closest('section') as HTMLElement;
    expect(within(strip).getAllByText(/^چک‌دهنده \d+$/)).toHaveLength(6);
  });

  it('shows the outside accountant four entries at a time but prints every entry', async () => {
    const line = { accountCode: '1010', accountName: 'صندوق', debitRial: 10, creditRial: 0 };
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () =>
      new Response(
        JSON.stringify({
          business: { name: 'نمونه' }, businessName: 'نمونه', label: 'حسابدار', expiresAt: '2027-01-01', generatedAt: '2026-05-01',
          pnlSummary: { netSalesRial: 0, operatingProfitRial: 0 },
          balanceSheetSummary: { totalAssetsRial: 0, balanced: true },
          trialBalance: [],
          journals: many(70, (n) => ({ id: `j${n}`, description: `سند ${n}`, dateIso: '2026-05-01', lines: [line] })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    ));
    render(<SharedAccountantView shareToken="s" onExitToApp={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByText(/^سند \d+$/)).toHaveLength(4));
    next();
    expect(screen.getByText('سند 5')).toBeTruthy();

    act(() => void window.dispatchEvent(new Event('beforeprint')));
    expect(screen.getAllByText(/^سند \d+$/)).toHaveLength(70);
    act(() => void window.dispatchEvent(new Event('afterprint')));
    expect(screen.getAllByText(/^سند \d+$/)).toHaveLength(4);
  });
});
