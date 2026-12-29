import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { InvoiceType, JournalLine } from '../../../src/engine/types.ts';
import { runMigrations } from '../../migrations.ts';
import { computeInventoryLedgerPosition } from '../inventoryAdjustmentService.ts';
import { confirmDraftInvoiceTx, convertDocumentToInvoiceTx, createInvoiceTx, reverseConfirmedInvoiceTx } from '../invoiceLifecycleService.ts';

const actor = { userId: 'usr_owner', businessId: 'biz_ret', name: 'مدیر', role: 'owner' as const };
const NOW = '2026-12-22T08:00:00.000Z';
type Method = 'fifo' | 'weighted_avg';

function makeDb(method: Method = 'weighted_avg') {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  db.prepare(`INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
    VALUES (?, 'تست', 'general', 'مدیر', ?, 1, ?)`).run(actor.businessId, JSON.stringify({ lockedUntilIso: null, defaultTaxRateBps: 0, inventoryValuationMethod: method }), NOW);
  for (const id of ['pty', 'pty2']) {
    db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
      VALUES (?, ?, 'طرف', 'both', '', '', 0, ?)`).run(id, actor.businessId, NOW);
  }
  db.prepare(`INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at) VALUES ('wh', ?, 'انبار', 'W', '', 1, ?)`).run(actor.businessId, NOW);
  db.prepare(`INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
    VALUES ('prd', ?, 'S', 'کالا', 'عدد', 500, 100, 0, 0, 0)`).run(actor.businessId);
  return db;
}
const goods = (netRial: number) => ({ productId: 'prd', description: 'کالا', qty: 1, unit: 'عدد', unitPriceRial: netRial });
const service = (netRial: number) => ({ description: 'حمل', qty: 1, unit: 'عدد', unitPriceRial: netRial });
const post = (db: DatabaseSync, type: InvoiceType, lines: Parameters<typeof createInvoiceTx>[1]['lines'], over: Partial<Parameters<typeof createInvoiceTx>[1]> = {}) =>
  createInvoiceTx(db, { actor, type, partyId: 'pty', confirmNow: true, lines, ...over }).invoice;
const balance = (db: DatabaseSync, code: string) =>
  (db.prepare('SELECT lines_json FROM journal_entries').all() as Array<{ lines_json: string }>)
    .flatMap((r) => JSON.parse(r.lines_json) as JournalLine[])
    .filter((l) => l.accountCode === code)
    .reduce((s, l) => s + l.debitRial - l.creditRial, 0);
const layerValue = (db: DatabaseSync) =>
  Number((db.prepare('SELECT COALESCE(SUM(remaining_qty * unit_cost_rial), 0) AS v FROM stock_valuation_layers').get() as { v: number }).v);

describe('purchase lines without a product are an expense, not stock', () => {
  it('a purchased service goes to 6100', () => {
    const db = makeDb();
    post(db, 'purchase', [service(1_000_000)]);
    expect([balance(db, '1200'), balance(db, '6100'), balance(db, '2100')]).toEqual([0, 1_000_000, -1_000_000]);
  });

  it('a mixed purchase splits the invoice discount exactly, on a draft too, and reverses cleanly', () => {
    const db = makeDb();
    const draft = post(db, 'purchase', [goods(1_000), service(500), service(500)], { invoiceDiscountRial: 101, confirmNow: false });
    const inv = confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id }).invoice;
    expect(balance(db, '1200')).toBe(layerValue(db));
    expect(balance(db, '1200') + balance(db, '6100')).toBe(1_899);
    expect(balance(db, '6100')).toBeGreaterThan(0);
    reverseConfirmedInvoiceTx(db, { actor, invoiceId: inv.id });
    expect([balance(db, '1200'), balance(db, '6100'), layerValue(db)]).toEqual([0, 0, 0]);
  });

  it('a purchase return gives back the service in 6100 and the goods at their cost', () => {
    const db = makeDb();
    post(db, 'purchase', [goods(1_000), service(500)]);
    post(db, 'purchase_return', [goods(800), service(500)]);
    expect([balance(db, '1200'), balance(db, '6100'), balance(db, '5300'), balance(db, '2100')]).toEqual([0, 0, 200, -200]);
  });

  it.each(['sale', 'purchase', 'sale_return', 'purchase_return'] as const)('refuses an unknown product on a %s', (type) => {
    const db = makeDb();
    expect(() => post(db, type, [{ ...service(100), productId: 'prd_unknown' }])).toThrow(/کالا/);
    expect(() => post(db, type, [{ ...service(100), productId: 'prd_unknown' }], { confirmNow: false })).toThrow(/کالا/);
    expect(balance(db, '2100')).toBe(0);
  });

  it('refuses to convert a quote whose product no longer exists', () => {
    const db = makeDb();
    const quote = post(db, 'sale', [goods(100)], { docKind: 'quote', confirmNow: false });
    db.prepare("DELETE FROM products WHERE id = 'prd'").run();
    expect(() => convertDocumentToInvoiceTx(db, { actor, sourceInvoiceId: quote.id })).toThrow(/کالا/);
    expect(balance(db, '4100')).toBe(0);
  });

  it('reports services that an older version booked as stock and leaves their entries alone', () => {
    const db = makeDb();
    const inv = post(db, 'purchase', [goods(1_000), service(500)]);
    const old = [{ accountCode: '1200', accountName: 'x', debitRial: 1_500, creditRial: 0 }, { accountCode: '2100', accountName: 'x', partyId: 'pty', debitRial: 0, creditRial: 1_500 }];
    expect(computeInventoryLedgerPosition(db, actor.businessId)).toMatchObject({ gapRial: 0, servicesInStockRial: 0 });
    db.prepare('UPDATE journal_entries SET lines_json = ? WHERE reference_id = ?').run(JSON.stringify(old), inv.id);
    expect(computeInventoryLedgerPosition(db, actor.businessId)).toMatchObject({ gapRial: -500, servicesInStockRial: 500 });
  });
});
