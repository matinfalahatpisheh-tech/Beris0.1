// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Party, Product, UserAccount } from '../../engine/types.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { buildI18nValue, I18nContext } from '../../i18n/index.tsx';
import { PartyFormModal } from '../PartyFormModal.tsx';
import { WarehouseAndMedicalView } from '../WarehouseAndMedicalView.tsx';

beforeAll(() => {
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  }
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PartyFormModal keeps typed input across prop identity changes', () => {
  it('does not reset the form when `users` is re-created while open', () => {
    const noop = vi.fn();
    const usersA: UserAccount[] = [];
    const { rerender } = render(<PartyFormModal open party={null} users={usersA} onClose={noop} onSave={vi.fn()} />);
    const input = screen.getByPlaceholderText(/مثلاً بیمارستان میلاد/) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'درمانگاه نمونه' } });
    expect(input.value).toBe('درمانگاه نمونه');

    rerender(<PartyFormModal open party={null} users={[]} onClose={noop} onSave={vi.fn()} />);
    expect((screen.getByPlaceholderText(/مثلاً بیمارستان میلاد/) as HTMLInputElement).value).toBe('درمانگاه نمونه');
  });

  it('does not reset when the edited party is refetched as a new object with the same id', () => {
    const party = { id: 'p1', businessId: 'b', name: 'الف', type: 'customer', phone: '', creditLimitRial: 0, createdAt: '2026-01-01' } as Party;
    const { rerender } = render(<PartyFormModal open party={party} users={[]} onClose={vi.fn()} onSave={vi.fn()} />);
    const input = screen.getByPlaceholderText(/مثلاً بیمارستان میلاد/) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'ب ویرایش‌شده' } });
    rerender(<PartyFormModal open party={{ ...party }} users={[]} onClose={vi.fn()} onSave={vi.fn()} />);
    expect((screen.getByPlaceholderText(/مثلاً بیمارستان میلاد/) as HTMLInputElement).value).toBe('ب ویرایش‌شده');
  });
});

describe('WarehouseAndMedicalView stocktake', () => {
  it('sends the selected warehouse id and that warehouse stock as counts, with an idempotency key', async () => {
    const product = {
      id: 'prd_1',
      businessId: 'b',
      sku: 'S1',
      name: 'کالای آزمون',
      unit: 'عدد',
      unitPriceRial: 1000,
      costPriceRial: 500,
      stockQty: 30,
      minStockThreshold: 1,
    } as Product;
    const workspace = {
      business: { settings: { enabledModules: [] } },
      products: [product],
      warehouses: [
        { id: 'wh_a', businessId: 'b', name: 'انبار اصلی', code: 'A', location: '', isDefault: true },
        { id: 'wh_b', businessId: 'b', name: 'انبار دوم', code: 'B', location: '', isDefault: false },
      ],
      inventoryMovements: [
        { id: 'm1', productId: 'prd_1', warehouseId: 'wh_a', qtyDelta: 20 },
        { id: 'm2', productId: 'prd_1', warehouseId: 'wh_b', qtyDelta: 10 },
      ],
      batches: [],
      invoices: [],
      parties: [],
      contracts: [],
    } as unknown as WorkspaceSnapshot;

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    );
    vi.stubGlobal('fetch', fetchMock);

    render(
      <I18nContext.Provider value={buildI18nValue('fa')}>
        <WarehouseAndMedicalView
          workspace={workspace}
          token="tok"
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

    fireEvent.click(screen.getByText('انبارگردانی'));
    fireEvent.change(screen.getByLabelText('انبار شمارش‌شده'), { target: { value: 'wh_b' } });
    fireEvent.click(screen.getByText('ثبت نهایی انبارگردانی'));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/inventory/stocktake');
    const body = JSON.parse(String(init.body));
    expect(body.warehouseId).toBe('wh_b');
    expect(body.counts).toEqual([{ productId: 'prd_1', countedQty: 10 }]);
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBeTruthy();
  });
});
