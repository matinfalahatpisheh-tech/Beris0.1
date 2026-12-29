import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { InvoiceType, JournalLine } from '../../../src/engine/types.ts';
import { runMigrations } from '../../migrations.ts';
import { confirmDraftInvoiceTx, createInvoiceTx, HttpServiceError, reverseConfirmedInvoiceTx } from '../invoiceLifecycleService.ts';

const actor = { userId: 'usr_owner', businessId: 'biz_ret', name: 'مدیر', role: 'owner' as const };
const NOW = '2026-12-22T08:00:00.000Z';
type Method = 'fifo' | 'weighted_avg';

function makeDb(method: Method) {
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
const post = (db: DatabaseSync, type: InvoiceType, qty: number, unitPriceRial: number, over: Partial<Parameters<typeof createInvoiceTx>[1]> = {}) =>
  createInvoiceTx(db, {
    actor, type, partyId: 'pty', confirmNow: true,
    lines: [{ productId: 'prd', description: 'کالا', qty, unit: 'عدد', unitPriceRial }],
    ...over,
  }).invoice;
const balance = (db: DatabaseSync, code: string) =>
  (db.prepare('SELECT lines_json FROM journal_entries').all() as Array<{ lines_json: string }>)
    .flatMap((r) => JSON.parse(r.lines_json) as JournalLine[])
    .filter((l) => l.accountCode === code)
    .reduce((s, l) => s + l.debitRial - l.creditRial, 0);
const layerValue = (db: DatabaseSync) =>
  Number((db.prepare('SELECT COALESCE(SUM(remaining_qty * unit_cost_rial), 0) AS v FROM stock_valuation_layers').get() as { v: number }).v);
const cost = (db: DatabaseSync) => (db.prepare("SELECT cost_price_rial AS c FROM products WHERE id = 'prd'").get() as { c: number }).c;
const refusal = (run: () => unknown) => {
  try { run(); } catch (e) { return e as HttpServiceError; }
  return undefined;
};

describe.each(['fifo', 'weighted_avg'] as const)('returns keep the cost the goods really had (%s)', (method) => {
  it('a sale return is costed like the sale it returns', () => {
    const db = makeDb(method);
    post(db, 'purchase', 10, 100);
    const sale = post(db, 'sale', 10, 500);
    post(db, 'purchase', 10, 300);
    const ret = post(db, 'sale_return', 10, 500);
    expect(balance(db, '5200')).toBe(0);
    expect(balance(db, '1200')).toBe(4000);
    expect(layerValue(db)).toBe(4000);
    expect(ret.originalInvoiceId).toBe(sale.id);
  });

  it('asks which sale it was when there are several, and never takes back more than was sold', () => {
    const db = makeDb(method);
    post(db, 'purchase', 10, 100);
    const first = post(db, 'sale', 10, 500);
    post(db, 'purchase', 10, 300);
    const second = post(db, 'sale', 5, 500);
    const error = refusal(() => post(db, 'sale_return', 3, 500));
    expect(error).toBeInstanceOf(HttpServiceError);
    expect(error?.details).toMatchObject({ originalInvoiceCandidates: [{ id: second.id }, { id: first.id }] });
    expect(post(db, 'sale_return', 3, 500, { originalInvoiceId: first.id }).cogsTotalRial).toBe(300);
    expect(refusal(() => post(db, 'sale_return', 8, 500, { originalInvoiceId: first.id }))?.statusCode).toBe(409);
    expect(refusal(() => post(db, 'sale_return', 1, 500, { originalInvoiceId: first.id, partyId: 'pty2' }))?.statusCode).toBe(400);
    const draft = post(db, 'sale_return', 7, 500, { originalInvoiceId: first.id, confirmNow: false });
    expect(confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id }).invoice.cogsTotalRial).toBe(700);
    expect(refusal(() => reverseConfirmedInvoiceTx(db, { actor, invoiceId: first.id }))?.statusCode).toBe(409);
    // Goods sold before the business used the app have no invoice here: a person can say so.
    expect(post(db, 'sale_return', 1, 500, { withoutOriginalInvoice: true }).originalInvoiceId).toBeUndefined();
  });

  it('a purchase return takes the cost of the goods out of 1200 and the price difference to 5300', () => {
    const db = makeDb(method);
    post(db, 'purchase', 10, 100);
    post(db, 'purchase', 10, 200);
    const before = [balance(db, '1200'), layerValue(db), cost(db)];
    const ret = post(db, 'purchase_return', 10, 200);
    const left = method === 'fifo' ? 2000 : 1500;
    expect([layerValue(db), balance(db, '1200'), cost(db)]).toEqual([left, left, left / 10]);
    expect(balance(db, '5300')).toBe(3000 - left - 2000);
    expect(balance(db, '2100')).toBe(-1000);
    reverseConfirmedInvoiceTx(db, { actor, invoiceId: ret.id });
    expect([balance(db, '1200'), layerValue(db), cost(db)]).toEqual(before);
    expect(balance(db, '5300')).toBe(0);
  });
});
