import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { computeBalanceSheet, computeProfitAndLoss } from '../../../src/engine/accounting.ts';
import type { AccountCode, JournalEntry, JournalLine } from '../../../src/engine/types.ts';
import { runMigrations } from '../../migrations.ts';
import { stocktakeTx } from '../../routes/extensions.ts';
import {
  adjustStockTx,
  computeInventoryLedgerPosition,
  postInventoryLedgerCorrectionTx,
  postStockValueJournalTx,
} from '../inventoryAdjustmentService.ts';
import { createInvoiceTx } from '../invoiceLifecycleService.ts';

const actor = { userId: 'usr_owner', businessId: 'biz_led', name: 'مدیر', role: 'owner' as const };
const NOW = '2026-12-22T08:00:00.000Z';

function makeDb(method: 'fifo' | 'weighted_avg' = 'fifo', lockedUntilIso: string | null = null) {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  db.prepare(`INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
    VALUES (?, 'تست', 'general', 'مدیر', ?, 1, ?)`).run(actor.businessId, JSON.stringify({ lockedUntilIso, defaultTaxRateBps: 0, inventoryValuationMethod: method }), NOW);
  db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
    VALUES ('pty_c', ?, 'مشتری', 'customer', '', '', 0, ?)`).run(actor.businessId, NOW);
  db.prepare(`INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at) VALUES ('wh', ?, 'انبار', 'W', '', 1, ?)`).run(actor.businessId, NOW);
  return db;
}

/** 10 units at cost 100 with a layer, the state POST /api/products leaves before it posts. */
function addProduct(db: DatabaseSync, trackBatches = 0) {
  db.prepare(`INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
    VALUES ('prd', ?, 'S', 'کالا', 'عدد', 500, 100, 10, 0, ?)`).run(actor.businessId, trackBatches);
  db.prepare(`INSERT INTO stock_valuation_layers (id, business_id, product_id, warehouse_id, source_type, source_id, unit_cost_rial, initial_qty, remaining_qty, acquired_date_iso, created_at)
    VALUES ('lyr', ?, 'prd', NULL, 'opening', 'prd', 100, 10, 10, '2026-12-01', ?)`).run(actor.businessId, NOW);
}

const entries = (db: DatabaseSync): JournalEntry[] =>
  (db.prepare('SELECT * FROM journal_entries').all() as Array<Record<string, string>>).map((r) => ({
    id: r.id, businessId: r.business_id, dateIso: r.date_iso, referenceType: r.reference_type as JournalEntry['referenceType'],
    referenceId: r.reference_id, description: r.description, lines: JSON.parse(r.lines_json) as JournalLine[], createdBy: r.created_by, createdAt: r.created_at,
  }));
const balance = (db: DatabaseSync, code: AccountCode) =>
  entries(db).flatMap((e) => e.lines).filter((l) => l.accountCode === code).reduce((s, l) => s + l.debitRial - l.creditRial, 0);
const layerValue = (db: DatabaseSync) =>
  Number((db.prepare('SELECT COALESCE(SUM(remaining_qty * unit_cost_rial), 0) AS v FROM stock_valuation_layers').get() as { v: number }).v);
const layerQty = (db: DatabaseSync) =>
  Number((db.prepare('SELECT COALESCE(SUM(remaining_qty), 0) AS v FROM stock_valuation_layers').get() as { v: number }).v);
const sell = (db: DatabaseSync, qty: number) =>
  createInvoiceTx(db, {
    actor, type: 'sale', partyId: 'pty_c', confirmNow: true,
    lines: [{ productId: 'prd', description: 'کالا', qty, unit: 'عدد', unitPriceRial: 500 }],
  });
const openingEntry = (db: DatabaseSync) =>
  postStockValueJournalTx(db, actor, {
    valueDeltaRial: 1000, counterAccount: '3100', referenceType: 'opening', referenceId: 'prd', description: 'موجودی اولیه', dateIso: '2026-12-22',
  });

describe('stock that enters or leaves outside an invoice reaches the ledger', () => {
  it('opening stock debits 1200, so selling all of it leaves 1200 at zero', () => {
    const db = makeDb();
    addProduct(db);
    openingEntry(db);
    expect(balance(db, '1200')).toBe(1000);
    expect(balance(db, '3100')).toBe(-1000);
    sell(db, 10);
    expect(balance(db, '1200')).toBe(0);
    const sheet = computeBalanceSheet(entries(db), [], '2026-12-31');
    expect(sheet.equity.openingEquityRial).toBe(1000);
    expect(sheet.equity.openingAndCapitalImbalanceRial).toBe(0);
    expect(sheet.balanced).toBe(true);
  });

  it.each(['fifo', 'weighted_avg'] as const)('a stocktake from 10 to 4 writes off 6 from layers and ledger (%s)', (method) => {
    const db = makeDb(method);
    addProduct(db);
    openingEntry(db);
    stocktakeTx(db, actor, { counts: [{ productId: 'prd', countedQty: 4 }], notes: 'شمارش' });
    expect([layerQty(db), layerValue(db)]).toEqual([4, 400]);
    expect(balance(db, '1200')).toBe(400);
    expect(balance(db, '5300')).toBe(600);
    expect(computeProfitAndLoss(entries(db)).operatingProfitRial).toBe(-600);
    stocktakeTx(db, actor, { counts: [{ productId: 'prd', countedQty: 9 }], notes: 'شمارش' });
    expect([layerQty(db), layerValue(db)]).toEqual([9, 900]);
    expect(balance(db, '1200')).toBe(900);
  });

  it('a stocktake of a batch-tracked product changes its batches too', () => {
    const db = makeDb();
    addProduct(db, 1);
    db.prepare(`INSERT INTO product_batches (id, business_id, product_id, warehouse_id, lot_number, mfg_date_iso, expiry_date_iso, qty_on_hand, cost_price_rial, recall_status, created_at)
      VALUES ('b1', ?, 'prd', 'wh', 'L1', '2026-01-01', '2027-01-01', 3, 100, 'active', ?), ('b2', ?, 'prd', 'wh', 'L2', '2026-01-01', '2027-06-01', 7, 100, 'active', ?)`)
      .run(actor.businessId, NOW, actor.businessId, NOW);
    const batches = () => (db.prepare('SELECT qty_on_hand FROM product_batches ORDER BY id').all() as Array<{ qty_on_hand: number }>).map((b) => b.qty_on_hand);
    stocktakeTx(db, actor, { counts: [{ productId: 'prd', countedQty: 5 }], notes: 'شمارش' });
    expect(batches()).toEqual([0, 5]);
    stocktakeTx(db, actor, { counts: [{ productId: 'prd', countedQty: 6 }], notes: 'شمارش' });
    expect(batches()).toEqual([0, 6]);
  });

  it('a manual adjustment moves stock, layers and ledger together, and respects the period lock', () => {
    const db = makeDb('weighted_avg');
    addProduct(db);
    openingEntry(db);
    const change = (delta: number) =>
      adjustStockTx(db, actor, {
        productId: 'prd', warehouseId: 'wh', delta, movementType: 'adjustment', referenceType: 'manual_adjust', referenceId: 'prd', notes: 'x', allowOtherWarehouses: true,
      });
    change(-3);
    change(5);
    expect([layerQty(db), layerValue(db), balance(db, '1200')]).toEqual([12, 1200, 1200]);
    expect(balance(db, '5300')).toBe(-200);

    const locked = makeDb('fifo', '2999-12-31');
    addProduct(locked);
    expect(() =>
      adjustStockTx(locked, actor, {
        productId: 'prd', warehouseId: 'wh', delta: -1, movementType: 'adjustment', referenceType: 'manual_adjust', referenceId: 'prd', notes: 'x',
      })
    ).toThrow(/قفل/);
    expect(layerQty(locked)).toBe(10);
  });
});

describe('businesses whose old stock never reached the ledger', () => {
  it('shows the gap and closes it with one entry against opening equity, once', () => {
    const db = makeDb();
    addProduct(db); // older version: 10 units, no entry
    sell(db, 4);
    expect(balance(db, '1200')).toBe(-400);
    expect(computeInventoryLedgerPosition(db, actor.businessId)).toMatchObject({ layerValueRial: 600, ledgerInventoryRial: -400, gapRial: 1000 });

    expect(() => postInventoryLedgerCorrectionTx(db, actor, { expectedGapRial: 999 })).toThrow();
    expect(balance(db, '1200')).toBe(-400);
    postInventoryLedgerCorrectionTx(db, actor, { expectedGapRial: 1000 });
    expect(balance(db, '1200')).toBe(600);
    expect(balance(db, '3100')).toBe(-1000);
    expect(computeInventoryLedgerPosition(db, actor.businessId).gapRial).toBe(0);
    expect(() => postInventoryLedgerCorrectionTx(db, actor, { expectedGapRial: 1000 })).toThrow();
  });

  it('brings layers back to the stock an old stocktake left before valuing the correction', () => {
    const db = makeDb();
    addProduct(db);
    db.prepare("UPDATE products SET stock_qty = 4 WHERE id = 'prd'").run();
    const position = computeInventoryLedgerPosition(db, actor.businessId);
    expect(position.quantityMismatches).toEqual([{ productId: 'prd', name: 'کالا', stockQty: 4, layerQty: 10 }]);
    expect(position.gapRial).toBe(400);
    postInventoryLedgerCorrectionTx(db, actor, { expectedGapRial: 400 });
    expect([layerQty(db), layerValue(db), balance(db, '1200')]).toEqual([4, 400, 400]);
  });
});
