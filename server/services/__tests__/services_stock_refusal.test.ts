import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { addMember, BIZ, makeTeamDb, type TeamActor } from '../../__tests__/helpers/teamFixture.ts';
import { stocktakeTx, transferStockTx } from '../../routes/extensions.ts';
import { assignExistingStockToBatchTx } from '../batchStockService.ts';
import { assertKindChangeAllowed } from '../catalogKindService.ts';
import { commitOnboardingImportTx, stageOnboardingImportTx } from '../dataImportService.ts';
import { adjustStockTx } from '../inventoryAdjustmentService.ts';
import { consumeDispatchedInventoryTx, createInvoiceTx, HttpServiceError, reverseConfirmedInvoiceTx } from '../invoiceLifecycleService.ts';
import { createPurchaseOrderTx, createPurchaseRequisitionTx, postGoodsReceiptTx } from '../procurementService.ts';
import { createSalesOrderTx, reserveSalesOrderInventoryTx } from '../salesLogisticsService.ts';
import { createQuarantineReturnTx } from '../supportDocsService.ts';

function setup(): { db: DatabaseSync; owner: TeamActor } {
  const db = makeTeamDb();
  const owner = addMember(db, { id: 'u_owner', role: 'admin', warehouses: ['wh_a', 'wh_b'] });
  for (const [id, kind] of [['prd_srv', 'service'], ['prd_new', 'goods']]) {
    db.prepare(`INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches, kind)
      VALUES (?, ?, ?, 'نصب کولر', 'عدد', 1000, 0, 0, 0, 0, ?)`).run(id, BIZ, id, kind);
  }
  return { db, owner };
}

/** The refusal of fn: its status and message. Anything that is not a clear service refusal fails the test. */
function refusal(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(HttpServiceError);
    expect((err as HttpServiceError).statusCode).toBe(409);
    return (err as Error).message;
  }
  throw new Error('was not refused');
}

const STOCK_TABLES = ['inventory_movements', 'product_batches', 'stock_valuation_layers', 'inventory_reservations', 'quality_inspections', 'purchase_orders', 'purchase_requisitions', 'goods_receipt_notes', 'sales_orders'];

describe('no stock operation touches a service', () => {
  const line = { productId: 'prd_srv', qty: 2, unitPriceRial: 1000 };
  const cases: Array<[string, (db: DatabaseSync, a: TeamActor) => unknown]> = [
    ['adjustment', (db, a) => adjustStockTx(db, a, { productId: 'prd_srv', warehouseId: 'wh_a', delta: 2, movementType: 'adjustment', referenceType: 'manual_adjust', referenceId: 'r', notes: '' })],
    ['transfer', (db, a) => transferStockTx(db, a, { productId: 'prd_srv', fromWarehouseId: 'wh_a', toWarehouseId: 'wh_b', qty: 1 })],
    ['count', (db, a) => stocktakeTx(db, a, { warehouseId: 'wh_a', counts: [{ productId: 'prd_srv', countedQty: 3 }], notes: '' })],
    ['batch assignment', (db, a) => assignExistingStockToBatchTx(db, a, { productId: 'prd_srv', warehouseId: 'wh_a', qty: 1, lotNumber: 'L', expiryDateIso: '2030-01-01' })],
    ['goods receipt', (db, a) => postGoodsReceiptTx(db, a, { supplierId: 'pty_sup', warehouseId: 'wh_a', lines: [{ productId: 'prd_srv', acceptedQty: 1, unitCostRial: 100 }] })],
    ['purchase requisition', (db, a) => createPurchaseRequisitionTx(db, a, { lines: [line] })],
    ['purchase order', (db, a) => createPurchaseOrderTx(db, a, { supplierId: 'pty_sup', warehouseId: 'wh_a', lines: [line] })],
    ['sales order', (db, a) => createSalesOrderTx(db, a, { partyId: 'pty_mine', warehouseId: 'wh_a', lines: [line] })],
    ['dispatch', (db, a) => consumeDispatchedInventoryTx(db, a, { productId: 'prd_srv', qty: 1, warehouseId: 'wh_a', deliveryId: 'd' })],
    ['quarantined return', (db, a) => createQuarantineReturnTx(db, a, { partyId: 'pty_mine', warehouseId: 'wh_a', reason: 'خرابی', lines: [line] })],
  ];
  it.each(cases)('%s is refused with a clear message', (_name, run) => {
    const { db, owner } = setup();
    expect(refusal(() => run(db, owner))).toContain('«نصب کولر» خدمت است');
    for (const t of STOCK_TABLES) expect([t, db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get()]).toEqual([t, { c: 0 }]);
    expect(db.prepare("SELECT stock_qty, quarantined_qty FROM products WHERE id = 'prd_srv'").get()).toEqual({ stock_qty: 0, quarantined_qty: 0 });
  });

  it('a count that lists a service as zero leaves the service out and counts the goods', () => {
    const { db, owner } = setup();
    const res = stocktakeTx(db, owner, {
      warehouseId: 'wh_a', notes: '', counts: [{ productId: 'prd_srv', countedQty: 0 }, { productId: 'prd_x', countedQty: 999 }],
    });
    expect(res.updatedItems.map((i) => [i.productId, i.delta])).toEqual([['prd_x', -1]]);
  });

  it('an order made before the item became a service cannot be reserved', () => {
    const { db, owner } = setup();
    const so = createSalesOrderTx(db, owner, { partyId: 'pty_mine', warehouseId: 'wh_a', lines: [{ productId: 'prd_new', qty: 1 }] });
    db.prepare("UPDATE products SET kind = 'service' WHERE id = 'prd_new'").run();
    expect(refusal(() => reserveSalesOrderInventoryTx(db, owner, so.id))).toContain('خدمت است');
  });

  it('an import can bring in a service, but not with opening stock', () => {
    const { db, owner } = setup();
    const staged = stageOnboardingImportTx(db, owner, {
      kind: 'products',
      rows: [
        { name: 'ویزیت', sku: 'V1', unitPriceRial: 5000, kind: 'service', costPriceRial: 10 },
        { name: 'جراحی', sku: 'V2', unitPriceRial: 5000, kind: 'service', stockQty: 4 },
        { name: 'سرنگ', sku: 'V3', unitPriceRial: 5000, kind: 'x', costPriceRial: 10 },
      ],
    });
    expect(staged.previewRows.map((r) => r.status)).toEqual(['ready', 'invalid', 'ready']);
    expect(JSON.stringify(staged.previewRows[1])).toContain('خدمت است');
    const res = commitOnboardingImportTx(db, owner, staged.batchId);
    expect([res.importedCount, res.reviewRequiredCount]).toEqual([2, 0]);
    expect(db.prepare("SELECT kind, stock_qty AS q, min_stock_threshold AS m, cost_price_rial AS c FROM products WHERE sku IN ('V1', 'V3') ORDER BY sku").all()).toEqual([
      { kind: 'service', q: 0, m: 0, c: 0 },
      { kind: 'goods', q: 0, m: 5, c: 10 },
    ]);
  });
});

describe('the kind of an item is settled by its first use', () => {
  const change = (db: DatabaseSync, id: string, next: 'goods' | 'service') => () => assertKindChangeAllowed(db, BIZ, id, next);
  const saleOf = (productId: string, confirmNow: boolean) => ({
    type: 'sale' as const, partyId: 'pty_mine', confirmNow, lines: [{ productId, description: 'x', qty: 1, unit: 'عدد', unitPriceRial: 1000 }],
  });

  it('may change while the item is unused or only on a draft', () => {
    const { db, owner } = setup();
    createInvoiceTx(db, { actor: owner, ...saleOf('prd_srv', false) });
    expect(change(db, 'prd_srv', 'goods')).not.toThrow();
    expect(change(db, 'prd_new', 'service')).not.toThrow();
    expect(change(db, 'prd_x', 'goods')).not.toThrow();
  });

  it('is refused after a posted invoice, even a reversed one', () => {
    const { db, owner } = setup();
    const { invoice } = createInvoiceTx(db, { actor: owner, ...saleOf('prd_srv', true) });
    expect(refusal(change(db, 'prd_srv', 'goods'))).toContain('نوع «نصب کولر»');
    reverseConfirmedInvoiceTx(db, { actor: owner, invoiceId: invoice.id });
    expect(refusal(change(db, 'prd_srv', 'goods'))).toContain('نوع «نصب کولر»');
  });

  it.each([
    ['stock', "UPDATE products SET stock_qty = 1 WHERE id = 'prd_new'"],
    ['quarantined goods', "UPDATE products SET quarantined_qty = 1 WHERE id = 'prd_new'"],
    ['a used-up layer', `INSERT INTO stock_valuation_layers (id, business_id, product_id, source_type, unit_cost_rial, initial_qty, remaining_qty, acquired_date_iso, created_at) VALUES ('l', '${BIZ}', 'prd_new', 'opening', 1, 1, 0, '2026-01-01', '2026-01-01')`],
    ['a movement', `INSERT INTO inventory_movements (id, business_id, product_id, warehouse_id, movement_type, qty_delta, unit_cost_rial, created_by, created_at) VALUES ('m', '${BIZ}', 'prd_new', 'wh_a', 'adjustment', 0, 0, 'u', '2026-01-01')`],
  ])('is refused with %s', (_name, sql) => {
    const { db } = setup();
    db.exec(sql);
    expect(refusal(change(db, 'prd_new', 'service'))).toContain('نوع «نصب کولر»');
  });
});
