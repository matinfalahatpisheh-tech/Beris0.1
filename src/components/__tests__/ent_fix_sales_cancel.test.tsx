// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nContext, buildI18nValue } from '../../i18n/index.tsx';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import type { SalesLogisticsOverview } from '../enterprise/SalesLogisticsTab.tsx';

const { mutateApiJsonMock } = vi.hoisted(() => ({ mutateApiJsonMock: vi.fn() }));
vi.mock('../../lib/apiClient.ts', () => ({
  mutateApiJson: mutateApiJsonMock,
  createIdempotencyKey: () => 'key-x',
}));

import { SalesLogisticsTab } from '../enterprise/SalesLogisticsTab.tsx';

const workspace = {
  parties: [{ id: 'p1', name: 'مشتری' }],
  warehouses: [{ id: 'w1', name: 'انبار' }],
  products: [{ id: 'pr1', name: 'کالا', unitPriceRial: 1000 }],
} as unknown as WorkspaceSnapshot;

function order(id: string, status: string, deliveredQty = 0) {
  return {
    id, number: id.toUpperCase(), partyId: 'p1', partyName: 'مشتری', warehouseId: 'w1', status,
    lines: [{ productId: 'pr1', productName: 'کالا', qty: 5, unitPriceRial: 1000, deliveredQty }],
    totalAmountRial: 5000, expectedDeliveryIso: null, notes: '', createdAtIso: '2026-12-21T08:00:00.000Z',
    invoiceId: null, invoiceNumber: null, invoiceReady: false,
  };
}

function renderTab(orders: ReturnType<typeof order>[], onSuccess = vi.fn().mockResolvedValue(undefined)) {
  const data = {
    orders, reservations: [], deliveries: [],
    permissions: { canCreateOrder: true, canDispatch: true, canReturnDelivery: true },
  } as SalesLogisticsOverview;
  render(
    <I18nContext.Provider value={buildI18nValue('fa', 'toman')}>
      <SalesLogisticsTab data={data} workspace={workspace} authToken="t" onSuccess={onSuccess} onError={vi.fn()} />
    </I18nContext.Provider>
  );
  return onSuccess;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('SalesLogisticsTab cancel order', () => {
  it('offers cancel only for draft/reserved orders with nothing dispatched, asks for confirmation, and sends one request', async () => {
    mutateApiJsonMock.mockResolvedValue({});
    const onSuccess = renderTab([order('so-a', 'reserved'), order('so-b', 'partially_delivered', 2), order('so-c', 'cancelled')]);
    expect(screen.getAllByRole('button', { name: 'لغو سفارش' })).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'لغو سفارش' }));
    expect(mutateApiJsonMock).not.toHaveBeenCalled();
    const confirm = screen.getByRole('button', { name: 'بله، لغو شود' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(mutateApiJsonMock).toHaveBeenCalledTimes(1);
    expect(mutateApiJsonMock).toHaveBeenCalledWith(
      expect.objectContaining({ url: '/api/enterprise/sales-orders/so-a/cancel', method: 'POST', idempotencyKey: 'key-x' })
    );
  });
});
