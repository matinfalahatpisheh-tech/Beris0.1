// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { AccountantView } from '../AccountantView.tsx';
import { EnterpriseOpsView } from '../enterprise/EnterpriseOpsView.tsx';
import { SalesLogisticsTab, type SalesLogisticsOverview } from '../enterprise/SalesLogisticsTab.tsx';
import { LedgerGapNotice } from '../LedgerGapNotice.tsx';
import { appSnapshot, jsonResponse } from './appTestKit.tsx';

/**
 * The connection drops on the first save, so nobody knows whether it was posted. The keys of the
 * saves that follow must let the server recognise a repeat.
 */
function flakyServer(saveUrl: string, answers: (url: string) => unknown = () => ({})) {
  const keys: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === saveUrl && init?.method === 'POST') {
        keys.push((init.headers as Record<string, string>)['Idempotency-Key']);
        if (keys.length === 1) throw new TypeError('Failed to fetch');
        return jsonResponse({ id: 'x', status: 'matched', discrepancies: [] });
      }
      return jsonResponse(answers(url));
    })
  );
  return keys;
}

const tea = { id: 'prd_1', businessId: 'biz_1', sku: 'S', name: 'چای', unit: 'بسته', unitPriceRial: 1000, costPriceRial: 800, stockQty: 5, minStockThreshold: 1 };
const workspace = appSnapshot({
  products: [tea],
  parties: [{ id: 'p_1', name: 'فروشگاه امید', type: 'customer' }],
  warehouses: [{ id: 'wh_1', name: 'انبار مرکزی' }],
  invoices: [{ id: 'inv_1', number: 'F-1', type: 'purchase', status: 'draft', partyId: 'sup_1', partyName: 'پخش', grandTotalRial: 8000, issueDateIso: '2026-12-01', lines: [] }],
}) as unknown as WorkspaceSnapshot;

const twice = async (keys: string[], button: () => HTMLElement) => {
  fireEvent.click(button());
  await waitFor(() => expect(keys).toHaveLength(1));
  await waitFor(() => expect((button() as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button());
  await waitFor(() => expect(keys).toHaveLength(2));
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a retry after a lost connection repeats the same request', () => {
  it('goods receipt; a corrected receipt counts as a new one', async () => {
    const order = {
      id: 'po_1', number: 'PO-1', supplierId: 'sup_1', supplierName: 'پخش', warehouseId: 'wh_1', status: 'ordered', totalAmountRial: 8000,
      lines: [{ productId: 'prd_1', productName: 'چای', qty: 10, unitPriceRial: 800 }], createdAtIso: '2026-12-01T00:00:00.000Z',
    };
    const keys = flakyServer('/api/enterprise/procurement/grns', () => ({
      requisitions: [], orders: [order], grns: [], inspections: [], matches: [], permissions: { canReceive: true },
    }));
    render(<EnterpriseOpsView workspace={workspace} authToken="t" initialTab="procurement" />);
    fireEvent.click(await screen.findByRole('button', { name: 'ثبت رسید' }));
    await twice(keys, () => screen.getByRole('button', { name: 'ثبت نهایی رسید کالا' }));

    cleanup();
    const next = flakyServer('/api/enterprise/procurement/grns', () => ({
      requisitions: [], orders: [order], grns: [], inspections: [], matches: [], permissions: { canReceive: true },
    }));
    render(<EnterpriseOpsView workspace={workspace} authToken="t" initialTab="procurement" />);
    fireEvent.click(await screen.findByRole('button', { name: 'ثبت رسید' }));
    fireEvent.click(screen.getByRole('button', { name: 'ثبت نهایی رسید کالا' }));
    await screen.findAllByRole('alert');
    fireEvent.change(screen.getByLabelText('سالم'), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'ثبت نهایی رسید کالا' }));
    await waitFor(() => expect(next).toHaveLength(2));
    // The server answers a repeated key with the first result, so different content needs its own key.
    expect(next[1]).not.toBe(next[0]);
  });

  const sales = (over: Partial<SalesLogisticsOverview> = {}) => (
    <SalesLogisticsTab
      data={{ orders: [], reservations: [], deliveries: [], permissions: { canCreateOrder: true, canDispatch: true, canReturnDelivery: true }, ...over }}
      workspace={workspace}
      authToken="t"
      onSuccess={vi.fn(async () => {})}
      onError={vi.fn()}
    />
  );

  it('sales order', async () => {
    const keys = flakyServer('/api/enterprise/sales-orders');
    render(sales());
    fireEvent.click(screen.getByRole('button', { name: /ثبت سفارش جدید/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getAllByLabelText('کالا')[0], { target: { value: 'prd_1' } });
    await twice(keys, () => within(dialog).getByRole('button', { name: 'ثبت پیش‌نویس سفارش' }));
  });

  it('dispatch', async () => {
    const keys = flakyServer('/api/enterprise/deliveries');
    render(
      sales({
        orders: [{
          id: 'so_1', number: 'SO-1', partyId: 'p_1', partyName: 'فروشگاه امید', warehouseId: 'wh_1', status: 'reserved',
          lines: [{ productId: 'prd_1', productName: 'چای', qty: 2, unitPriceRial: 1000, deliveredQty: 0 }],
          totalAmountRial: 2000, expectedDeliveryIso: null, notes: '', createdAtIso: '2026-12-01T00:00:00.000Z',
          invoiceId: null, invoiceNumber: null, invoiceReady: false,
        }],
      })
    );
    fireEvent.click(screen.getByRole('button', { name: /آماده‌سازی ارسال/ }));
    await twice(keys, () => screen.getByRole('button', { name: 'ثبت حواله ارسال' }));
  });

  it('ledger correction', async () => {
    const keys = flakyServer('/api/accounting/inventory-correction', (url) =>
      url === '/api/checks/missing'
        ? { missing: [] }
        : { layerValueRial: 10, ledgerInventoryRial: 5, pendingReceiptsRial: 0, pendingDeliveriesRial: 0, pendingReturnsRial: 0, gapRial: 5, quantityMismatches: [] }
    );
    render(<LedgerGapNotice token="t" />);
    fireEvent.click(await screen.findByRole('button', { name: 'ثبت سند اصلاحی افتتاحیه' }));
    await twice(keys, () => screen.getByRole('button', { name: 'تأیید و ثبت سند' }));
  });

  it('accountant link', async () => {
    const keys = flakyServer('/api/accountant/shares', (url) =>
      url === '/api/accounting/inventory-position' ? { gapRial: 0, quantityMismatches: [] } : { missing: [], shares: [] }
    );
    render(<AccountantView workspace={workspace} token="t" onUpdatePeriodLock={vi.fn(async () => {})} />);
    fireEvent.click(screen.getByRole('button', { name: /اشتراک/ }));
    await twice(keys, () => screen.getByRole('button', { name: /ساخت لینک گزارش/ }));
  });
});
