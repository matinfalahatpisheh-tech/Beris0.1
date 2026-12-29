import { afterEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from '../../migrations.ts';
import {
  consumeDispatchedInventoryTx,
  createInvoiceTx,
  reverseConfirmedInvoiceTx,
} from '../invoiceLifecycleService.ts';

const actor = { userId: 'usr_owner', businessId: 'biz_inv', name: 'مدیر تست', role: 'owner' as const };
const NOW = '2026-12-22T08:00:00.000Z';
const DAY = '2026-12-22';

function makeDatabase(method: 'fifo' | 'weighted_avg') {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  const settings = JSON.stringify({
    lockedUntilIso: null, enableMoadianPrep: false, defaultTaxRateBps: 0,
    language: 'fa', currencyDisplay: 'toman', enabledModules: [], uiMode: 'pro',
    inventoryValuationMethod: method,
  });
  db.prepare(`INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
    VALUES (?, 'کسب‌وکار تست', 'general', ?, ?, 1, ?)`).run(actor.businessId, actor.name, settings, NOW);
  for (const [id, type] of [['pty_cust', 'customer'], ['pty_sup', 'supplier']]) {
    db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
      VALUES (?, ?, ?, ?, '', '', 0, ?)`).run(id, actor.businessId, `طرف ${id}`, type, NOW);
  }
  db.prepare(`INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at)
    VALUES ('wh_a', ?, 'انبار الف', 'WH-A', '', 1, ?), ('wh_b', ?, 'انبار ب', 'WH-B', '', 0, ?)`)
    .run(actor.businessId, NOW, actor.businessId, NOW);
  return db;
}

function addProduct(db: DatabaseSync, id: string, stockQty: number, costPriceRial = 100) {
  db.prepare(`INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
    VALUES (?, ?, ?, ?, 'عدد', 500, ?, ?, 0, 0)`).run(id, actor.businessId, `SKU-${id}`, `کالا ${id}`, costPriceRial, stockQty);
}

function addLayer(db: DatabaseSync, id: string, productId: string, warehouseId: string | null, qty: number, unitCost: number) {
  db.prepare(`INSERT INTO stock_valuation_layers (id, business_id, product_id, warehouse_id, batch_id, source_type, source_id,
      unit_cost_rial, initial_qty, remaining_qty, acquired_date_iso, created_at)
    VALUES (?, ?, ?, ?, NULL, 'opening', 'open', ?, ?, ?, '2026-01-01', ?)`)
    .run(id, actor.businessId, productId, warehouseId, unitCost, qty, qty, NOW);
}

function layerTotals(db: DatabaseSync, productId: string, warehouseId?: string) {
  const row = db.prepare(
    `SELECT COALESCE(SUM(remaining_qty), 0) AS qty, COALESCE(SUM(remaining_qty * unit_cost_rial), 0) AS value
     FROM stock_valuation_layers WHERE business_id = ? AND product_id = ?${warehouseId ? ' AND warehouse_id = ?' : ''}`
  ).get(...([actor.businessId, productId, ...(warehouseId ? [warehouseId] : [])] as string[])) as { qty: number; value: number };
  return { qty: Number(row.qty), value: Number(row.value) };
}

function stockOf(db: DatabaseSync, productId: string) {
  return (db.prepare('SELECT stock_qty FROM products WHERE id = ?').get(productId) as { stock_qty: number }).stock_qty;
}

function ledgerInventory(db: DatabaseSync) {
  const rows = db.prepare('SELECT lines_json FROM journal_entries WHERE business_id = ?').all(actor.businessId) as Array<{ lines_json: string }>;
  let net = 0;
  for (const r of rows) {
    for (const l of JSON.parse(r.lines_json) as Array<{ accountCode: string; debitRial: number; creditRial: number }>) {
      if (l.accountCode === '1200') net += l.debitRial - l.creditRial;
    }
  }
  return net;
}

function snapshot(db: DatabaseSync, productId: string) {
  return { stock: stockOf(db, productId), layers: layerTotals(db, productId), ledger: ledgerInventory(db) };
}

function invoice(db: DatabaseSync, type: 'sale' | 'purchase' | 'sale_return' | 'purchase_return', productId: string, qty: number, unitPriceRial: number, warehouseId = 'wh_a') {
  return createInvoiceTx(db, {
    actor, type, partyId: type.startsWith('purchase') ? 'pty_sup' : 'pty_cust', issueDateIso: DAY, warehouseId,
    confirmNow: true,
    lines: [{ productId, description: 'کالا', qty, unit: 'عدد', unitPriceRial }],
  }).invoice;
}

describe('invoice lifecycle: weighted-average valuation is warehouse scoped', () => {
  let db: DatabaseSync | null = null;
  afterEach(() => { db?.close(); db = null; });

  it('selling 5 from warehouse A (3 on hand in A layers) leaves warehouse B layers intact', () => {
    db = makeDatabase('weighted_avg');
    addProduct(db, 'prd_x', 103);
    addLayer(db, 'lyr_a', 'prd_x', 'wh_a', 3, 100);
    addLayer(db, 'lyr_b', 'prd_x', 'wh_b', 100, 200);
    invoice(db, 'sale', 'prd_x', 5, 500, 'wh_a');
    expect(layerTotals(db, 'prd_x', 'wh_b')).toEqual({ qty: 100, value: 20_000 });
    expect(layerTotals(db, 'prd_x', 'wh_a')).toEqual({ qty: 0, value: 0 });
  });

  it('selling from a non-default warehouse never wipes legacy NULL-warehouse layers', () => {
    db = makeDatabase('weighted_avg');
    addProduct(db, 'prd_x', 50);
    addLayer(db, 'lyr_legacy', 'prd_x', null, 40, 100);
    addLayer(db, 'lyr_b', 'prd_x', 'wh_b', 2, 300);
    // 10 of the 50 lie in warehouse B; a sale takes only what the warehouse really has.
    db.prepare(`INSERT INTO inventory_movements (id, business_id, product_id, warehouse_id, movement_type, qty_delta, unit_cost_rial, reference_type, reference_id, notes, created_by, created_at)
      VALUES ('mov_b', ?, 'prd_x', 'wh_b', 'transfer_in', 10, 100, 'transfer', 't', '', 'u', ?)`).run(actor.businessId, NOW);
    invoice(db, 'sale', 'prd_x', 5, 500, 'wh_b');
    const legacy = db.prepare('SELECT remaining_qty FROM stock_valuation_layers WHERE id = ?').get('lyr_legacy') as { remaining_qty: number };
    expect(legacy.remaining_qty).toBe(40);
  });

  it('dispatching 5 from warehouse A leaves warehouse B layers intact', () => {
    db = makeDatabase('weighted_avg');
    addProduct(db, 'prd_x', 103);
    addLayer(db, 'lyr_a', 'prd_x', 'wh_a', 3, 100);
    addLayer(db, 'lyr_b', 'prd_x', 'wh_b', 100, 200);
    const res = consumeDispatchedInventoryTx(db, actor, { productId: 'prd_x', qty: 5, warehouseId: 'wh_a', deliveryId: 'dlv_1', issueDateIso: DAY });
    expect(res.costAllocations.reduce((s, c) => s + c.qty, 0)).toBe(5);
    expect(layerTotals(db, 'prd_x', 'wh_b')).toEqual({ qty: 100, value: 20_000 });
  });

  it('dispatch rebalances only the target warehouse pool and conserves its value', () => {
    db = makeDatabase('weighted_avg');
    addProduct(db, 'prd_x', 30);
    addLayer(db, 'lyr_a1', 'prd_x', 'wh_a', 10, 100);
    addLayer(db, 'lyr_a2', 'prd_x', 'wh_a', 10, 200);
    addLayer(db, 'lyr_b', 'prd_x', 'wh_b', 10, 999);
    const res = consumeDispatchedInventoryTx(db, actor, { productId: 'prd_x', qty: 5, warehouseId: 'wh_a', deliveryId: 'dlv_2', issueDateIso: DAY });
    const a = layerTotals(db, 'prd_x', 'wh_a');
    expect(a.qty).toBe(15);
    expect(a.value + res.cogsTotalRial).toBe(3_000);
    expect(layerTotals(db, 'prd_x', 'wh_b')).toEqual({ qty: 10, value: 9_990 });
  });
});

describe('invoice lifecycle: confirm + reverse restores stock, layers and ledger', () => {
  let db: DatabaseSync | null = null;
  afterEach(() => { db?.close(); db = null; });

  it('(a) refuses a sale that exceeds stock instead of clamping (no phantom stock on reversal)', () => {
    db = makeDatabase('fifo');
    addProduct(db, 'prd_x', 3);
    addLayer(db, 'lyr_a', 'prd_x', 'wh_a', 3, 100);
    expect(() => invoice(db!, 'sale', 'prd_x', 5, 500)).toThrow(/موجودی/);
    expect(stockOf(db, 'prd_x')).toBe(3);
    expect(layerTotals(db, 'prd_x')).toEqual({ qty: 3, value: 300 });
  });

  it('(a) sale round trip restores exactly', () => {
    db = makeDatabase('fifo');
    addProduct(db, 'prd_x', 10);
    addLayer(db, 'lyr_1', 'prd_x', 'wh_a', 6, 100);
    addLayer(db, 'lyr_2', 'prd_x', 'wh_a', 4, 150);
    const before = snapshot(db, 'prd_x');
    const sale = invoice(db, 'sale', 'prd_x', 8, 500);
    expect(stockOf(db, 'prd_x')).toBe(2);
    reverseConfirmedInvoiceTx(db, { actor, invoiceId: sale.id });
    expect(snapshot(db, 'prd_x')).toEqual(before);
  });

  it('(b) purchase round trip restores exactly, and is refused once its goods were sold', () => {
    db = makeDatabase('fifo');
    addProduct(db, 'prd_x', 0);
    const before = snapshot(db, 'prd_x');
    const p1 = invoice(db, 'purchase', 'prd_x', 5, 100);
    expect(snapshot(db, 'prd_x').stock).toBe(5);
    reverseConfirmedInvoiceTx(db, { actor, invoiceId: p1.id });
    expect(snapshot(db, 'prd_x')).toEqual(before);

    const p2 = invoice(db, 'purchase', 'prd_x', 5, 100);
    invoice(db, 'sale', 'prd_x', 3, 500);
    const mid = snapshot(db, 'prd_x');
    expect(() => reverseConfirmedInvoiceTx(db!, { actor, invoiceId: p2.id })).toThrow(/مصرف|فروخته/);
    expect(snapshot(db, 'prd_x')).toEqual(mid);
    const status = db.prepare('SELECT status FROM invoices WHERE id = ?').get(p2.id) as { status: string };
    expect(status.status).toBe('confirmed');
  });

  it('(b) purchase reversal is refused under weighted average once goods were sold', () => {
    db = makeDatabase('weighted_avg');
    addProduct(db, 'prd_x', 0);
    const p = invoice(db, 'purchase', 'prd_x', 5, 100);
    invoice(db, 'sale', 'prd_x', 2, 500);
    expect(() => reverseConfirmedInvoiceTx(db!, { actor, invoiceId: p.id })).toThrow(/مصرف|فروخته/);
  });

  it('(b) sale_return round trip restores exactly', () => {
    db = makeDatabase('fifo');
    addProduct(db, 'prd_x', 4);
    addLayer(db, 'lyr_1', 'prd_x', 'wh_a', 4, 120);
    const before = snapshot(db, 'prd_x');
    const ret = invoice(db, 'sale_return', 'prd_x', 2, 500);
    expect(stockOf(db, 'prd_x')).toBe(6);
    reverseConfirmedInvoiceTx(db, { actor, invoiceId: ret.id });
    expect(snapshot(db, 'prd_x')).toEqual(before);
  });

  it('(c) purchase_return reversal restores the layers it consumed', () => {
    db = makeDatabase('fifo');
    addProduct(db, 'prd_x', 10);
    addLayer(db, 'lyr_1', 'prd_x', 'wh_a', 10, 100);
    const before = snapshot(db, 'prd_x');
    const ret = invoice(db, 'purchase_return', 'prd_x', 4, 100);
    expect(snapshot(db, 'prd_x').layers.qty).toBe(6);
    reverseConfirmedInvoiceTx(db, { actor, invoiceId: ret.id });
    expect(snapshot(db, 'prd_x')).toEqual(before);
  });

  it('(c) purchase_return is refused when stock is insufficient', () => {
    db = makeDatabase('fifo');
    addProduct(db, 'prd_x', 2);
    addLayer(db, 'lyr_1', 'prd_x', 'wh_a', 2, 100);
    expect(() => invoice(db!, 'purchase_return', 'prd_x', 4, 100)).toThrow(/موجودی/);
    expect(stockOf(db, 'prd_x')).toBe(2);
  });

  it('(d) FIFO quantity sold without a layer is restored as a layer on reversal', () => {
    db = makeDatabase('fifo');
    addProduct(db, 'prd_x', 10, 80);
    addLayer(db, 'lyr_1', 'prd_x', 'wh_a', 6, 100);
    const before = snapshot(db, 'prd_x');
    const sale = invoice(db, 'sale', 'prd_x', 8, 500);
    expect(sale.cogsTotalRial).toBe(6 * 100 + 2 * 80);
    reverseConfirmedInvoiceTx(db, { actor, invoiceId: sale.id });
    const after = snapshot(db, 'prd_x');
    expect(after.stock).toBe(before.stock);
    expect(after.ledger).toBe(before.ledger);
    // The 2 units that had no layer come back as a layer valued at the COGS that was posted for them.
    expect(after.layers).toEqual({ qty: before.layers.qty + 2, value: before.layers.value + 160 });
  });
});
