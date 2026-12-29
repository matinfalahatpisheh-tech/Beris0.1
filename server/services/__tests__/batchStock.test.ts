import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { InvoiceLineInput, InvoiceType } from '../../../src/engine/types.ts';
import { runMigrations } from '../../migrations.ts';
import { recallBatchTx, transferStockTx } from '../../routes/extensions.ts';
import { assignExistingStockToBatchTx } from '../batchStockService.ts';
import { computeInventoryLedgerPosition } from '../inventoryAdjustmentService.ts';
import { createInvoiceTx, HttpServiceError, reverseConfirmedInvoiceTx } from '../invoiceLifecycleService.ts';
import { getProcurementOverview, postGoodsReceiptTx, resolveQualityInspectionTx } from '../procurementService.ts';
import { createSalesOrderTx, dispatchDeliveryOrderTx, updateDeliveryStatusTx } from '../salesLogisticsService.ts';

const actor = { userId: 'usr_owner', businessId: 'biz_bat', name: 'مدیر', role: 'owner' as const };
const NOW = '2026-12-22T08:00:00.000Z';
const LOT = { lotNumber: 'L1', expiryDateIso: '2999-01-01' };

function makeDb(method: 'fifo' | 'weighted_avg' = 'fifo') {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  db.prepare(`INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
    VALUES (?, 'تست', 'general', 'مدیر', ?, 1, ?)`).run(actor.businessId, JSON.stringify({ lockedUntilIso: null, defaultTaxRateBps: 0, inventoryValuationMethod: method }), NOW);
  db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
    VALUES ('pty', ?, 'طرف', 'both', '', '', 0, ?)`).run(actor.businessId, NOW);
  for (const id of ['wa', 'wb']) {
    db.prepare(`INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at) VALUES (?, ?, ?, ?, '', ?, ?)`).run(id, actor.businessId, id, id, id === 'wa' ? 1 : 0, NOW);
  }
  db.prepare(`INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
    VALUES ('prd', ?, 'S', 'کالا', 'عدد', 500, 100, 0, 0, 1)`).run(actor.businessId);
  return db;
}
const post = (db: DatabaseSync, type: InvoiceType, qty: number, line: Partial<InvoiceLineInput> = {}, warehouseId = 'wa') =>
  createInvoiceTx(db, {
    actor, type, partyId: 'pty', confirmNow: true, warehouseId,
    lines: [{ productId: 'prd', description: 'کالا', qty, unit: 'عدد', unitPriceRial: 100, ...line }],
  }).invoice;
const batches = (db: DatabaseSync) =>
  (db.prepare('SELECT warehouse_id AS w, lot_number AS l, qty_on_hand AS q FROM product_batches WHERE qty_on_hand > 0 ORDER BY warehouse_id, rowid').all() as Array<{ w: string; l: string; q: number }>).map((b) => [b.w, b.l, b.q]);
const layers = (db: DatabaseSync) =>
  (db.prepare('SELECT warehouse_id AS w, SUM(remaining_qty) AS q, SUM(remaining_qty * unit_cost_rial) AS v FROM stock_valuation_layers WHERE remaining_qty > 0 GROUP BY warehouse_id ORDER BY warehouse_id').all() as Array<{ w: string; q: number; v: number }>).map((l) => [l.w, l.q, l.v]);
const stock = (db: DatabaseSync) => (db.prepare("SELECT stock_qty AS q FROM products WHERE id = 'prd'").get() as { q: number }).q;

describe('batch-tracked goods stay in a batch wherever they go', () => {
  it.each(['fifo', 'weighted_avg'] as const)('moving part of a batch creates it in the other warehouse, with its cost (%s)', (method) => {
    const db = makeDb(method);
    post(db, 'purchase', 10, LOT);
    transferStockTx(db, actor, { productId: 'prd', fromWarehouseId: 'wa', toWarehouseId: 'wb', qty: 4 });
    expect(batches(db)).toEqual([['wa', 'L1', 6], ['wb', 'L1', 4]]);
    expect(layers(db)).toEqual([['wa', 6, 600], ['wb', 4, 400]]);
    transferStockTx(db, actor, { productId: 'prd', fromWarehouseId: 'wa', toWarehouseId: 'wb', qty: 1 });
    expect(batches(db)).toEqual([['wa', 'L1', 5], ['wb', 'L1', 5]]);
    expect(post(db, 'sale', 5, {}, 'wb').cogsTotalRial).toBe(500);
    expect(layers(db)).toEqual([['wa', 5, 500]]);
  });

  it('a recall reaches the part of the lot that was moved', () => {
    const db = makeDb();
    post(db, 'purchase', 10, LOT);
    transferStockTx(db, actor, { productId: 'prd', fromWarehouseId: 'wa', toWarehouseId: 'wb', qty: 4 });
    const { id } = db.prepare("SELECT id FROM product_batches WHERE warehouse_id = 'wa'").get() as { id: string };
    recallBatchTx(db, actor, id, 'recalled', 'فراخوان');
    expect(() => post(db, 'sale', 1, {}, 'wb')).toThrow();
  });

  it('a purchase needs the lot and expiry, puts the goods in a batch and can be sold and reversed', () => {
    const db = makeDb();
    expect(() => post(db, 'purchase', 10)).toThrow(HttpServiceError);
    expect(() => post(db, 'purchase', 10, { lotNumber: 'L1', expiryDateIso: '2999-02-30' })).toThrow(HttpServiceError);
    expect(stock(db)).toBe(0);
    const bill = post(db, 'purchase', 10, LOT);
    expect(batches(db)).toEqual([['wa', 'L1', 10]]);
    const sale = post(db, 'sale', 1);
    reverseConfirmedInvoiceTx(db, { actor, invoiceId: sale.id });
    reverseConfirmedInvoiceTx(db, { actor, invoiceId: bill.id });
    expect(batches(db)).toEqual([]);
    expect(stock(db)).toBe(0);
  });

  it('returns move batches too', () => {
    const db = makeDb();
    post(db, 'purchase', 10, LOT);
    post(db, 'sale', 3);
    post(db, 'sale_return', 2, LOT);
    expect(batches(db)).toEqual([['wa', 'L1', 9]]);
    const back = post(db, 'purchase_return', 4);
    expect(batches(db)).toEqual([['wa', 'L1', 5]]);
    reverseConfirmedInvoiceTx(db, { actor, invoiceId: back.id });
    expect(batches(db)).toEqual([['wa', 'L1', 9]]);
  });

  it('a goods receipt and its quality release fill the same batch', () => {
    const db = makeDb();
    const line = { productId: 'prd', acceptedQty: 6, quarantinedQty: 4, unitCostRial: 100 };
    expect(() => postGoodsReceiptTx(db, actor, { supplierId: 'pty', warehouseId: 'wa', lines: [line] })).toThrow(HttpServiceError);
    postGoodsReceiptTx(db, actor, { supplierId: 'pty', warehouseId: 'wa', lines: [{ ...line, ...LOT }] });
    expect(batches(db)).toEqual([['wa', 'L1', 6]]);
    const qc = getProcurementOverview(db, actor).inspections[0];
    expect(qc.needsLot).toBe(false);
    resolveQualityInspectionTx(db, actor, { inspectionId: qc.id, acceptedQty: 3, damagedQty: 1 });
    expect(batches(db)).toEqual([['wa', 'L1', 9]]);
  });

  it('a delivery that comes back returns to the batch it left', () => {
    const db = makeDb();
    post(db, 'purchase', 10, LOT);
    const order = createSalesOrderTx(db, actor, { partyId: 'pty', warehouseId: 'wa', lines: [{ productId: 'prd', qty: 10 }] });
    const deliveryId = dispatchDeliveryOrderTx(db, actor, { salesOrderId: order.id, lines: [{ productId: 'prd', qty: 10 }] }).id;
    updateDeliveryStatusTx(db, actor, { deliveryId, status: 'failed', failureReason: 'نبود مشتری' });
    updateDeliveryStatusTx(db, actor, { deliveryId, status: 'returned', failureReason: 'بازگشت به انبار' });
    resolveQualityInspectionTx(db, actor, { inspectionId: getProcurementOverview(db, actor).inspections[0].id, acceptedQty: 10, damagedQty: 0 });
    expect(batches(db)).toEqual([['wa', 'L1', 10]]);
  });

  it('stock an older version left without a batch can be given one, without changing quantity or value', () => {
    const db = makeDb();
    post(db, 'purchase', 10, LOT);
    db.prepare('DELETE FROM product_batches').run();
    const before = computeInventoryLedgerPosition(db, actor.businessId);
    expect(() => post(db, 'sale', 1)).toThrow();
    expect(() => assignExistingStockToBatchTx(db, actor, { productId: 'prd', warehouseId: 'wa', qty: 11, ...LOT })).toThrow(HttpServiceError);
    assignExistingStockToBatchTx(db, actor, { productId: 'prd', warehouseId: 'wa', qty: 10, ...LOT });
    expect(computeInventoryLedgerPosition(db, actor.businessId)).toEqual(before);
    expect(stock(db)).toBe(10);
    expect(post(db, 'sale', 1).cogsTotalRial).toBe(100);
    expect(() => assignExistingStockToBatchTx(db, actor, { productId: 'prd', warehouseId: 'wa', qty: 1, ...LOT })).toThrow(HttpServiceError);
  });
});
