import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { InvoiceType, JournalLine } from '../../../src/engine/types.ts';
import { runMigrations } from '../../migrations.ts';
import { createInvoiceTx, HttpServiceError, reverseConfirmedInvoiceTx } from '../invoiceLifecycleService.ts';
import { computeInvoiceOutstandingRial, createMixedSettlementTx, reverseSettlementPaymentTx } from '../settlementService.ts';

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
const stock = (db: DatabaseSync) => (db.prepare("SELECT stock_qty AS q FROM products WHERE id = 'prd'").get() as { q: number }).q;
const reverse = (db: DatabaseSync, invoiceId: string) => reverseConfirmedInvoiceTx(db, { actor, invoiceId });
const refusal = (run: () => unknown) => {
  try { run(); } catch (e) { return e as HttpServiceError; }
  return undefined;
};


describe('reversing a purchase under weighted average', () => {
  it('works once the later sale was reversed', () => {
    const db = makeDb();
    const purchase = post(db, 'purchase', 10, 100);
    const sale = post(db, 'sale', 1, 500);
    reverse(db, sale.id);
    reverse(db, purchase.id);
    expect([stock(db), layerValue(db), balance(db, '1200')]).toEqual([0, 0, 0]);
  });

  it('takes exactly the cost of the purchase out of the pool', () => {
    const db = makeDb();
    post(db, 'purchase', 10, 100);
    const second = post(db, 'purchase', 10, 200);
    reverse(db, post(db, 'sale', 3, 500).id);
    reverse(db, second.id);
    expect([stock(db), layerValue(db), balance(db, '1200')]).toEqual([10, 1000, 1000]);
  });

  it('works for a sale return whose goods were pooled again', () => {
    const db = makeDb();
    post(db, 'purchase', 10, 100);
    post(db, 'sale', 4, 500);
    const back = post(db, 'sale_return', 2, 500);
    reverse(db, post(db, 'sale', 1, 500).id);
    reverse(db, back.id);
    expect([stock(db), layerValue(db), balance(db, '1200')]).toEqual([6, 600, 600]);
  });

  it('is refused when too few goods, or too little value, are left', () => {
    const db = makeDb();
    const purchase = post(db, 'purchase', 10, 100);
    post(db, 'sale', 1, 500);
    expect(refusal(() => reverse(db, purchase.id))?.statusCode).toBe(409);
    expect([stock(db), layerValue(db)]).toEqual([9, 900]);

    // 10@100 + 10@900, 10 sold at the average of 500: 5000 is left, less than the 9000 of the second purchase.
    const poor = makeDb();
    post(poor, 'purchase', 10, 100);
    const dear = post(poor, 'purchase', 10, 900);
    post(poor, 'sale', 10, 2000);
    expect(refusal(() => reverse(poor, dear.id))?.statusCode).toBe(409);
    expect([stock(poor), layerValue(poor), balance(poor, '1200')]).toEqual([10, 5000, 5000]);
  });
});

describe('reversing a settled invoice', () => {
  it('turns the allocated payment back into credit of the party', () => {
    const db = makeDb();
    post(db, 'purchase', 10, 100);
    const sale = post(db, 'sale', 1, 500);
    const other = post(db, 'sale', 1, 500);
    const pay = createMixedSettlementTx(db, actor, {
      direction: 'receive', partyId: 'pty', instruments: [{ kind: 'cash', amountRial: 700 }],
      allocations: [{ invoiceId: sale.id, amountRial: 500 }, { invoiceId: other.id, amountRial: 100 }],
    });
    const payment = () => ({ ...db.prepare('SELECT status, allocated_amount_rial AS allocated, unallocated_amount_rial AS free FROM settlement_payments WHERE id = ?').get(pay.id) });
    expect(payment()).toEqual({ status: 'posted', allocated: 600, free: 100 });
    reverse(db, sale.id);
    expect(payment()).toEqual({ status: 'posted', allocated: 100, free: 600 });
    expect(db.prepare('SELECT status FROM settlement_allocations WHERE invoice_id = ?').all(sale.id).map((r) => ({ ...r }))).toEqual([{ status: 'reversed' }]);
    expect(computeInvoiceOutstandingRial(db, actor.businessId, other.id).outstandingRial).toBe(400);
    reverseSettlementPaymentTx(db, actor, { paymentId: pay.id, reason: 'اشتباه ثبت شد' });
    expect(balance(db, '1100')).toBe(500);
  });

  it('frees the payments of invoices an older version reversed, once', () => {
    const db = makeDb();
    post(db, 'purchase', 10, 100);
    const sale = post(db, 'sale', 1, 500);
    const pay = createMixedSettlementTx(db, actor, {
      direction: 'receive', partyId: 'pty', instruments: [{ kind: 'cash', amountRial: 500 }], allocations: [{ invoiceId: sale.id, amountRial: 500 }],
    });
    db.prepare("UPDATE invoices SET status = 'reversed' WHERE id = ?").run(sale.id);
    for (let i = 0; i < 2; i++) {
      db.prepare("DELETE FROM schema_migrations WHERE name = '032_free_settlements_of_reversed_invoices'").run();
      runMigrations(db);
      expect({ ...db.prepare('SELECT allocated_amount_rial AS allocated, unallocated_amount_rial AS free FROM settlement_payments WHERE id = ?').get(pay.id) }).toEqual({ allocated: 0, free: 500 });
    }
    expect(db.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE id LIKE 'aud_mig032_%'").get()).toMatchObject({ c: 1 });
  });
});
