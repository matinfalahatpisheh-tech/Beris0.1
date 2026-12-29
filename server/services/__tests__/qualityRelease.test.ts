import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../../migrations.ts';
import { computeInventoryLedgerPosition } from '../inventoryAdjustmentService.ts';
import { createInvoiceTx } from '../invoiceLifecycleService.ts';
import { postGoodsReceiptTx, resolveQualityInspectionTx } from '../procurementService.ts';
import {
  createSalesOrderTx,
  dispatchDeliveryOrderTx,
  reserveSalesOrderInventoryTx,
  updateDeliveryStatusTx,
} from '../salesLogisticsService.ts';
import { createQuarantineReturnTx } from '../supportDocsService.ts';

const actor = { userId: 'usr_owner', businessId: 'biz_qc', name: 'مدیر', role: 'owner' as const };
const NOW = '2026-12-22T08:00:00.000Z';

function makeDb() {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  db.prepare(`INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
    VALUES (?, 'تست', 'general', 'مدیر', ?, 1, ?)`).run(actor.businessId, JSON.stringify({ lockedUntilIso: null, defaultTaxRateBps: 0, inventoryValuationMethod: 'fifo' }), NOW);
  db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
    VALUES ('pty', ?, 'طرف', 'both', '', '', 0, ?)`).run(actor.businessId, NOW);
  db.prepare(`INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at) VALUES ('wh', ?, 'انبار', 'W', '', 1, ?)`).run(actor.businessId, NOW);
  db.prepare(`INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
    VALUES ('prd', ?, 'S', 'کالا', 'عدد', 500, 0, 0, 0, 0)`).run(actor.businessId);
  return db;
}

const receive = (db: DatabaseSync, acceptedQty: number, quarantinedQty: number, unitCostRial: number) =>
  postGoodsReceiptTx(db, actor, { supplierId: 'pty', warehouseId: 'wh', lines: [{ productId: 'prd', acceptedQty, quarantinedQty, unitCostRial }] });
const release = (db: DatabaseSync, acceptedQty: number, damagedQty = 0) => {
  const qc = db.prepare("SELECT id FROM quality_inspections WHERE status = 'pending'").get() as { id: string };
  resolveQualityInspectionTx(db, actor, { inspectionId: qc.id, acceptedQty, damagedQty });
};
const layers = (db: DatabaseSync) =>
  (db.prepare('SELECT remaining_qty AS q, unit_cost_rial AS c FROM stock_valuation_layers WHERE remaining_qty > 0 ORDER BY rowid').all() as Array<{ q: number; c: number }>).map((l) => [l.q, l.c]);
const cost = (db: DatabaseSync) => (db.prepare("SELECT cost_price_rial AS c FROM products WHERE id = 'prd'").get() as { c: number }).c;
const sell = (db: DatabaseSync, qty: number) =>
  createInvoiceTx(db, {
    actor, type: 'sale', partyId: 'pty', confirmNow: true,
    lines: [{ productId: 'prd', description: 'کالا', qty, unit: 'عدد', unitPriceRial: 500 }],
  }).invoice;

describe('goods released from quality control carry their cost', () => {
  it('goods of a receipt can be reserved and sold at the receipt cost', () => {
    const db = makeDb();
    receive(db, 0, 10, 100);
    release(db, 10);
    expect(layers(db)).toEqual([[10, 100]]);
    expect(cost(db)).toBe(100);
    const order = createSalesOrderTx(db, actor, { partyId: 'pty', warehouseId: 'wh', lines: [{ productId: 'prd', qty: 5 }] });
    expect(() => reserveSalesOrderInventoryTx(db, actor, order.id)).not.toThrow();
    expect(sell(db, 5).cogsTotalRial).toBe(500);
  });

  it('a receipt updates the cost of the product', () => {
    const db = makeDb();
    receive(db, 10, 0, 100);
    receive(db, 10, 0, 300);
    expect(cost(db)).toBe(200);
  });

  it('a failed delivery comes back at the cost it left with', () => {
    const db = makeDb();
    receive(db, 10, 0, 100);
    const order = createSalesOrderTx(db, actor, { partyId: 'pty', warehouseId: 'wh', lines: [{ productId: 'prd', qty: 10 }] });
    const deliveryId = dispatchDeliveryOrderTx(db, actor, { salesOrderId: order.id, lines: [{ productId: 'prd', qty: 10 }] }).id;
    receive(db, 10, 0, 300);
    updateDeliveryStatusTx(db, actor, { deliveryId, status: 'failed', failureReason: 'نبود مشتری' });
    updateDeliveryStatusTx(db, actor, { deliveryId, status: 'returned', failureReason: 'بازگشت به انبار' });
    release(db, 8, 2);
    expect(layers(db)).toEqual([[10, 300], [8, 100]]);
  });

  it('a customer return comes back at the cost of the original sale, and is reported as waiting for its credit invoice', () => {
    const db = makeDb();
    receive(db, 10, 0, 100);
    const sale = sell(db, 10);
    receive(db, 10, 0, 300);
    const gapBefore = computeInventoryLedgerPosition(db, actor.businessId).gapRial;
    createQuarantineReturnTx(db, actor, {
      originalInvoiceId: sale.id, partyId: 'pty', warehouseId: 'wh', reason: 'انصراف مشتری', lines: [{ productId: 'prd', qty: 4 }],
    });
    release(db, 4);
    expect(layers(db)).toEqual([[10, 300], [4, 100]]);
    expect(computeInventoryLedgerPosition(db, actor.businessId)).toMatchObject({ gapRial: gapBefore, pendingReturnsRial: 400 });
  });
});
