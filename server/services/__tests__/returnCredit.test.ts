import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { InvoiceType, JournalLine } from '../../../src/engine/types.ts';
import { runMigrations } from '../../migrations.ts';
import { computeInventoryLedgerPosition } from '../inventoryAdjustmentService.ts';
import {
  confirmDraftInvoiceTx,
  createInvoiceTx,
  createSalesOrderInvoiceDraftTx,
  HttpServiceError,
  reverseConfirmedInvoiceTx,
} from '../invoiceLifecycleService.ts';
import { postGoodsReceiptTx, resolveQualityInspectionTx } from '../procurementService.ts';
import { createReturnCreditDraftTx } from '../returnLinkService.ts';
import { createSalesOrderTx, dispatchDeliveryOrderTx, updateDeliveryStatusTx } from '../salesLogisticsService.ts';
import { createQuarantineReturnTx, getSupportOverview } from '../supportDocsService.ts';

const actor = { userId: 'usr_owner', businessId: 'biz_rc', name: 'مدیر', role: 'owner' as const };
const NOW = '2026-12-22T08:00:00.000Z';

function makeDb() {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  db.prepare(`INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
    VALUES (?, 'تست', 'general', 'مدیر', ?, 1, ?)`).run(actor.businessId, JSON.stringify({ lockedUntilIso: null, defaultTaxRateBps: 0, inventoryValuationMethod: 'fifo' }), NOW);
  for (const id of ['pty', 'pty2']) {
    db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
      VALUES (?, ?, 'طرف', 'both', '', '', 0, ?)`).run(id, actor.businessId, NOW);
  }
  db.prepare(`INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at) VALUES ('wh', ?, 'انبار', 'W', '', 1, ?)`).run(actor.businessId, NOW);
  db.prepare(`INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
    VALUES ('prd', ?, 'S', 'کالا', 'عدد', 500, 0, 0, 0, 0)`).run(actor.businessId);
  return db;
}

const post = (db: DatabaseSync, type: InvoiceType, qty: number, unitPriceRial: number, over: Partial<Parameters<typeof createInvoiceTx>[1]> = {}) =>
  createInvoiceTx(db, {
    actor, type, partyId: 'pty', confirmNow: true,
    lines: [{ productId: 'prd', description: 'کالا', qty, unit: 'عدد', unitPriceRial }],
    ...over,
  }).invoice;
const quarantine = (db: DatabaseSync, qty: number, originalInvoiceId?: string) =>
  createQuarantineReturnTx(db, actor, {
    originalInvoiceId, partyId: 'pty', warehouseId: 'wh', reason: 'انصراف مشتری', lines: [{ productId: 'prd', qty }],
  });
const release = (db: DatabaseSync, acceptedQty: number, damagedQty = 0) => {
  const qc = db.prepare("SELECT id FROM quality_inspections WHERE status = 'pending'").get() as { id: string };
  resolveQualityInspectionTx(db, actor, { inspectionId: qc.id, acceptedQty, damagedQty });
};
const balance = (db: DatabaseSync, code: string) =>
  (db.prepare('SELECT lines_json FROM journal_entries').all() as Array<{ lines_json: string }>)
    .flatMap((r) => JSON.parse(r.lines_json) as JournalLine[])
    .filter((l) => l.accountCode === code)
    .reduce((s, l) => s + l.debitRial - l.creditRial, 0);
const stock = (db: DatabaseSync) => (db.prepare("SELECT stock_qty AS q FROM products WHERE id = 'prd'").get() as { q: number }).q;
const layerQty = (db: DatabaseSync) =>
  Number((db.prepare('SELECT COALESCE(SUM(remaining_qty), 0) AS q FROM stock_valuation_layers').get() as { q: number }).q);
const creditState = (db: DatabaseSync) => getSupportOverview(db, actor).returns.map((r) => r.creditState);
const refusal = (run: () => unknown) => {
  try { run(); } catch (e) { return e as HttpServiceError; }
  return undefined;
};

describe('goods a customer brought back are put into stock once', () => {
  it('a return invoice for goods that a warehouse return already took back is refused until a person says it is another return', () => {
    const db = makeDb();
    post(db, 'purchase', 10, 100);
    const sale = post(db, 'sale', 5, 500);
    const ret = quarantine(db, 2, sale.id);
    release(db, 2);
    expect(stock(db)).toBe(7);

    const error = refusal(() => post(db, 'sale_return', 2, 500, { originalInvoiceId: sale.id }));
    expect(error?.statusCode).toBe(409);
    expect(error?.details).toMatchObject({ uncreditedCustomerReturns: [{ id: ret.id, number: ret.number }] });
    expect(stock(db)).toBe(7);

    // The same check guards a draft when it is confirmed.
    const draft = post(db, 'sale_return', 1, 500, { originalInvoiceId: sale.id, confirmNow: false });
    expect(refusal(() => confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id }))?.statusCode).toBe(409);

    // Another customer's return of the same goods is nobody's business here.
    post(db, 'sale', 1, 500, { partyId: 'pty2' });
    expect(() => post(db, 'sale_return', 1, 500, { partyId: 'pty2' })).not.toThrow();

    // A person can say that this is a second, separate return.
    post(db, 'sale_return', 1, 500, { originalInvoiceId: sale.id, separateFromReturns: true });
    expect(stock(db)).toBe(8);
  });

  it('the credit invoice of a warehouse return credits the customer and leaves stock as quality control left it', () => {
    const db = makeDb();
    post(db, 'purchase', 10, 100);
    const sale = post(db, 'sale', 5, 500);
    const ret = quarantine(db, 2, sale.id);

    // Nothing is credited while the goods wait for quality control.
    expect(refusal(() => createReturnCreditDraftTx(db, actor, ret.id))?.statusCode).toBe(409);
    expect(creditState(db)).toEqual(['waiting_qc']);

    release(db, 2);
    expect(creditState(db)).toEqual(['open']);
    const draft = createReturnCreditDraftTx(db, actor, ret.id).invoice;
    expect(creditState(db)).toEqual(['draft']);
    expect(draft).toMatchObject({ status: 'draft', customerReturnId: ret.id, inventoryReturnManaged: true });
    // One draft at a time.
    expect(refusal(() => createReturnCreditDraftTx(db, actor, ret.id))?.statusCode).toBe(409);
    const credit = confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id }).invoice;
    expect(credit).toMatchObject({ type: 'sale_return', customerReturnId: ret.id, originalInvoiceId: sale.id, grandTotalRial: 1000, cogsTotalRial: 200 });
    expect(getSupportOverview(db, actor).returns[0]).toMatchObject({ creditState: 'credited', creditInvoiceNumber: credit.number });
    expect([stock(db), layerQty(db)]).toEqual([7, 7]);
    expect(balance(db, '1100')).toBe(1500);
    expect(balance(db, '1200')).toBe(700);
    expect(balance(db, '5200')).toBe(300);
    expect(computeInventoryLedgerPosition(db, actor.businessId)).toMatchObject({ gapRial: 0, pendingReturnsRial: 0 });

    // One return, one credit.
    expect(refusal(() => createReturnCreditDraftTx(db, actor, ret.id))?.statusCode).toBe(404);
    // And the sale has only three left to take back.
    expect(refusal(() => post(db, 'sale_return', 4, 500, { originalInvoiceId: sale.id }))?.statusCode).toBe(409);
    expect(() => post(db, 'sale_return', 3, 500, { originalInvoiceId: sale.id })).not.toThrow();
  });

  it('goods written off by quality control are credited to the customer and stay a cost', () => {
    const db = makeDb();
    post(db, 'purchase', 10, 100);
    const sale = post(db, 'sale', 5, 500);
    const ret = quarantine(db, 2, sale.id);
    release(db, 1, 1);
    const draft = createReturnCreditDraftTx(db, actor, ret.id).invoice;
    const credit = confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id }).invoice;
    expect(credit.cogsTotalRial).toBe(100);
    expect([stock(db), layerQty(db)]).toEqual([6, 6]);
    expect(balance(db, '1100')).toBe(1500);
    expect(balance(db, '1200')).toBe(600);
    expect(balance(db, '5200')).toBe(400);
  });

  it('a failed delivery that came back was never invoiced, so it waits for no credit and blocks no return invoice', () => {
    const db = makeDb();
    postGoodsReceiptTx(db, actor, { supplierId: 'pty', warehouseId: 'wh', lines: [{ productId: 'prd', acceptedQty: 10, quarantinedQty: 0, unitCostRial: 100 }] });
    const sale = post(db, 'sale', 3, 500);
    const order = createSalesOrderTx(db, actor, { partyId: 'pty', warehouseId: 'wh', lines: [{ productId: 'prd', qty: 4 }] });
    const deliveryId = dispatchDeliveryOrderTx(db, actor, { salesOrderId: order.id, lines: [{ productId: 'prd', qty: 4 }] }).id;
    updateDeliveryStatusTx(db, actor, { deliveryId, status: 'failed', failureReason: 'نبود مشتری' });
    const back = updateDeliveryStatusTx(db, actor, { deliveryId, status: 'returned', failureReason: 'بازگشت به انبار' });
    release(db, 4);
    expect(stock(db)).toBe(7);
    expect(creditState(db)).toEqual(['not_needed']);
    expect(refusal(() => createReturnCreditDraftTx(db, actor, String(back.customerReturnId)))?.statusCode).toBe(404);
    post(db, 'sale_return', 1, 500, { originalInvoiceId: sale.id });
    expect(stock(db)).toBe(8);
  });

  it('a sale invoiced from a sales order is undone by a warehouse return and its credit invoice', () => {
    const db = makeDb();
    post(db, 'purchase', 10, 100);
    const order = createSalesOrderTx(db, actor, { partyId: 'pty', warehouseId: 'wh', lines: [{ productId: 'prd', qty: 4 }] });
    const deliveryId = dispatchDeliveryOrderTx(db, actor, { salesOrderId: order.id, lines: [{ productId: 'prd', qty: 4 }] }).id;
    updateDeliveryStatusTx(db, actor, { deliveryId, status: 'delivered' });
    const orderDraft = createSalesOrderInvoiceDraftTx(db, actor, order.id).invoice;
    const sale = confirmDraftInvoiceTx(db, { actor, invoiceId: orderDraft.id }).invoice;
    expect([stock(db), balance(db, '1100'), balance(db, '5200')]).toEqual([6, 2000, 400]);

    const refused = refusal(() => reverseConfirmedInvoiceTx(db, { actor, invoiceId: sale.id, reason: 'انصراف مشتری' }));
    expect(refused?.statusCode).toBe(409);
    expect(refused?.message).toContain('فاکتور برگشت');

    const ret = quarantine(db, 4, sale.id);
    release(db, 4);
    const draft = createReturnCreditDraftTx(db, actor, ret.id).invoice;
    confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id });
    expect([stock(db), layerQty(db)]).toEqual([10, 10]);
    expect([balance(db, '1100'), balance(db, '5200'), balance(db, '1200')]).toEqual([0, 0, 1000]);
    expect(balance(db, '4100') + balance(db, '4110')).toBe(0);
  });

  it('reversing the credit invoice takes back the credit and leaves the goods where they are', () => {
    const db = makeDb();
    post(db, 'purchase', 10, 100);
    const sale = post(db, 'sale', 5, 500);
    const ret = quarantine(db, 2, sale.id);
    release(db, 2);
    const draft = createReturnCreditDraftTx(db, actor, ret.id).invoice;
    const credit = confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id }).invoice;
    reverseConfirmedInvoiceTx(db, { actor, invoiceId: credit.id, reason: 'اشتباه در مبلغ' });
    expect([stock(db), layerQty(db)]).toEqual([7, 7]);
    expect(balance(db, '1100')).toBe(2500);
    expect(balance(db, '1200')).toBe(500);
    expect(computeInventoryLedgerPosition(db, actor.businessId)).toMatchObject({ gapRial: 0, pendingReturnsRial: 200 });
    // The return waits for its credit again.
    expect(() => createReturnCreditDraftTx(db, actor, ret.id)).not.toThrow();
  });
});

describe('a warehouse return that names its sale', () => {
  const quarantined = (db: DatabaseSync) => (db.prepare("SELECT quarantined_qty AS q FROM products WHERE id = 'prd'").get() as { q: number }).q;

  it('is refused when the invoice is not a confirmed sale of these goods to this customer', () => {
    const db = makeDb();
    db.prepare(`INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
      VALUES ('prd2', ?, 'S2', 'کالای دیگر', 'عدد', 500, 0, 0, 0, 0)`).run(actor.businessId);
    const purchase = post(db, 'purchase', 10, 100);
    const sale = post(db, 'sale', 5, 500);
    const otherCustomer = post(db, 'sale', 1, 500, { partyId: 'pty2' });
    const draft = post(db, 'sale', 1, 500, { confirmNow: false });

    for (const id of ['inv_missing', purchase.id, otherCustomer.id, draft.id]) {
      expect(refusal(() => quarantine(db, 1, id))?.statusCode, id).toBe(400);
    }
    // Goods that were not on that sale.
    const wrongGoods = refusal(() =>
      createQuarantineReturnTx(db, actor, { originalInvoiceId: sale.id, partyId: 'pty', warehouseId: 'wh', reason: 'انصراف مشتری', lines: [{ productId: 'prd2', qty: 1 }] })
    );
    expect(wrongGoods?.statusCode).toBe(409);
    expect(quarantined(db)).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS c FROM customer_returns').get()).toEqual({ c: 0 });
  });

  it('never takes back more than the sale gave out, counting earlier returns', () => {
    const db = makeDb();
    post(db, 'purchase', 10, 100);
    const sale = post(db, 'sale', 5, 500);
    expect(refusal(() => quarantine(db, 6, sale.id))?.statusCode).toBe(409);
    quarantine(db, 2, sale.id);
    release(db, 2);
    post(db, 'sale_return', 1, 500, { originalInvoiceId: sale.id, separateFromReturns: true });
    // Five sold, two waiting for their credit, one returned by invoice: two are left.
    expect(refusal(() => quarantine(db, 3, sale.id))?.statusCode).toBe(409);
    expect(() => quarantine(db, 2, sale.id)).not.toThrow();
    // A return without an invoice is still possible (goods sold before the app was used).
    expect(() => quarantine(db, 1)).not.toThrow();
  });
});
