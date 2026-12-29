import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { InvoiceType } from '../../../src/engine/types.ts';
import { runMigrations } from '../../migrations.ts';
import { transferStockTx } from '../../routes/extensions.ts';
import { warehouseStockQty } from '../batchStockService.ts';
import { adjustStockTx } from '../inventoryAdjustmentService.ts';
import { confirmDraftInvoiceTx, createInvoiceTx, HttpServiceError } from '../invoiceLifecycleService.ts';

const actor = { userId: 'usr_owner', businessId: 'biz_wh', name: 'مدیر', role: 'owner' as const };
const NOW = '2026-12-22T08:00:00.000Z';

function makeDb() {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  db.prepare(`INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
    VALUES (?, 'تست', 'general', 'مدیر', ?, 1, ?)`).run(actor.businessId, JSON.stringify({ lockedUntilIso: null, defaultTaxRateBps: 0, inventoryValuationMethod: 'fifo' }), NOW);
  db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
    VALUES ('pty', ?, 'طرف', 'both', '', '', 0, ?)`).run(actor.businessId, NOW);
  for (const id of ['wa', 'wb']) {
    db.prepare(`INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at) VALUES (?, ?, ?, ?, '', ?, ?)`).run(id, actor.businessId, id, id, id === 'wa' ? 1 : 0, NOW);
  }
  db.prepare(`INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
    VALUES ('prd', ?, 'S', 'کالا', 'عدد', 500, 100, 0, 0, 0)`).run(actor.businessId);
  return db;
}
const post = (db: DatabaseSync, type: InvoiceType, qty: number, warehouseId?: string, confirmNow = true) =>
  createInvoiceTx(db, {
    actor, type, partyId: 'pty', confirmNow, warehouseId,
    lines: [{ productId: 'prd', description: 'کالا', qty, unit: 'عدد', unitPriceRial: 100 }],
  }).invoice;
const total = (db: DatabaseSync) => (db.prepare("SELECT stock_qty AS q FROM products WHERE id = 'prd'").get() as { q: number }).q;
const inWarehouse = (db: DatabaseSync, id: string) => warehouseStockQty(db, actor.businessId, 'prd', id, 'wa', total(db));
const refusal = (run: () => unknown) => {
  try { run(); } catch (e) { return e as HttpServiceError; }
  return undefined;
};

describe('goods leave only a warehouse that has them', () => {
  it.each(['sale', 'purchase_return'] as const)('%s from an empty warehouse is refused, even when another warehouse has stock', (type) => {
    const db = makeDb();
    post(db, 'purchase', 10, 'wa');
    const error = refusal(() => post(db, type, 5, 'wb'));
    expect(error).toBeInstanceOf(HttpServiceError);
    expect(error?.statusCode).toBe(409);
    expect([inWarehouse(db, 'wa'), inWarehouse(db, 'wb')]).toEqual([10, 0]);
    transferStockTx(db, actor, { productId: 'prd', fromWarehouseId: 'wa', toWarehouseId: 'wb', qty: 5 });
    post(db, type, 5, 'wb');
    expect([inWarehouse(db, 'wa'), inWarehouse(db, 'wb')]).toEqual([5, 0]);
  });

  it('confirming a draft checks the warehouse too, and two lines of one product are added up', () => {
    const db = makeDb();
    post(db, 'purchase', 10, 'wb');
    const draft = post(db, 'sale', 5, 'wa', false);
    expect(refusal(() => confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id }))?.statusCode).toBe(409);
    const line = { productId: 'prd', description: 'کالا', qty: 6, unit: 'عدد', unitPriceRial: 100 };
    expect(refusal(() => createInvoiceTx(db, { actor, type: 'sale', partyId: 'pty', confirmNow: true, warehouseId: 'wb', lines: [line, line] }))?.statusCode).toBe(409);
    expect(total(db)).toBe(10);
  });

  it('an unknown warehouse is refused, also for a draft', () => {
    const db = makeDb();
    expect(refusal(() => post(db, 'purchase', 10, 'wh_other'))?.statusCode).toBe(400);
    expect(refusal(() => post(db, 'sale', 1, 'wh_other', false))?.statusCode).toBe(400);
  });

  it('a manual decrease does not push the default warehouse below zero when the goods lie elsewhere', () => {
    const db = makeDb();
    post(db, 'purchase', 10, 'wb');
    const error = refusal(() =>
      adjustStockTx(db, actor, {
        productId: 'prd', warehouseId: 'wa', delta: -6, movementType: 'adjustment', referenceType: 'manual_adjust', referenceId: 'prd', notes: 'n', allowOtherWarehouses: true,
      })
    );
    expect(error?.statusCode).toBe(409);
    expect(inWarehouse(db, 'wa')).toBe(0);
  });
});
