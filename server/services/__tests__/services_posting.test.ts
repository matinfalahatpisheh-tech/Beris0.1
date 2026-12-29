import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { computeProfitAndLoss } from '../../../src/engine/accounting.ts';
import type { InvoiceType, JournalEntry, JournalLine, OcrReviewItem } from '../../../src/engine/types.ts';
import { runMigrations } from '../../migrations.ts';
import { computeInventoryLedgerPosition } from '../inventoryAdjustmentService.ts';
import {
  confirmDraftInvoiceTx,
  convertDocumentToInvoiceTx,
  createInvoiceTx,
  resolveReviewItemTx,
  reverseConfirmedInvoiceTx,
} from '../invoiceLifecycleService.ts';
import { createPurchaseOrderTx, postGoodsReceiptTx, runThreeWayMatchTx } from '../procurementService.ts';
import { assertValuationMethodChange } from '../valuationMethodService.ts';

const actor = { userId: 'usr_owner', businessId: 'biz_srv', name: 'مدیر', role: 'owner' as const };
const NOW = '2026-12-22T08:00:00.000Z';
type Method = 'fifo' | 'weighted_avg';

function makeDb(method: Method = 'weighted_avg') {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  db.prepare(`INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
    VALUES (?, 'تست', 'general', 'مدیر', ?, 1, ?)`).run(actor.businessId, JSON.stringify({ lockedUntilIso: null, defaultTaxRateBps: 0, inventoryValuationMethod: method }), NOW);
  db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
    VALUES ('pty', ?, 'طرف', 'both', '', '', 0, ?)`).run(actor.businessId, NOW);
  db.prepare(`INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at) VALUES ('wh', ?, 'انبار', 'W', '', 1, ?)`).run(actor.businessId, NOW);
  for (const [id, kind] of [['prd', 'goods'], ['srv', 'service']]) {
    db.prepare(`INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches, kind)
      VALUES (?, ?, ?, ?, 'عدد', 500, 0, 0, 0, 0, ?)`).run(id, actor.businessId, id, id, kind);
  }
  return db;
}
type Line = Parameters<typeof createInvoiceTx>[1]['lines'][number];
const goods = (unitPriceRial: number, qty = 1): Line => ({ productId: 'prd', description: 'کالا', qty, unit: 'عدد', unitPriceRial });
const service = (unitPriceRial: number, qty = 1): Line => ({ productId: 'srv', description: 'تعمیر', qty, unit: 'ساعت', unitPriceRial });
const free = (unitPriceRial: number): Line => ({ description: 'متفرقه', qty: 1, unit: 'عدد', unitPriceRial });
const post = (db: DatabaseSync, type: InvoiceType, lines: Line[], over: Partial<Parameters<typeof createInvoiceTx>[1]> = {}) =>
  createInvoiceTx(db, { actor, type, partyId: 'pty', confirmNow: true, lines, ...over }).invoice;
const entries = (db: DatabaseSync, ref?: string) =>
  (db.prepare(`SELECT * FROM journal_entries ${ref ? 'WHERE reference_id = ?' : ''} ORDER BY rowid`).all(...(ref ? [ref] : [])) as Array<{ lines_json: string; is_reversal: number }>)
    .map((r) => ({ lines: JSON.parse(r.lines_json) as JournalLine[], isReversal: r.is_reversal === 1 }));
const sum = (lines: JournalLine[], code: string) =>
  lines.filter((l) => l.accountCode === code).reduce((s, l) => s + l.debitRial - l.creditRial, 0);
const balance = (db: DatabaseSync, code: string) => sum(entries(db).flatMap((e) => e.lines), code);
const invoiceLines = (db: DatabaseSync, id: string) => entries(db, id).filter((e) => !e.isReversal).flatMap((e) => e.lines);
const stockRows = (db: DatabaseSync, id: string) => ({
  movements: (db.prepare('SELECT COUNT(*) AS c FROM inventory_movements WHERE product_id = ?').get(id) as { c: number }).c,
  layers: (db.prepare('SELECT COUNT(*) AS c FROM stock_valuation_layers WHERE product_id = ?').get(id) as { c: number }).c,
  qty: (db.prepare('SELECT stock_qty AS q FROM products WHERE id = ?').get(id) as { q: number }).q,
});
const NOTHING = { movements: 0, layers: 0, qty: 0 };

describe('selling a service', () => {
  it('credits 4200, needs no stock and has no cost', () => {
    const db = makeDb();
    const inv = post(db, 'sale', [service(1_000, 3)], { taxRateBps: 1000 });
    expect(invoiceLines(db, inv.id).map((l) => [l.accountCode, l.debitRial, l.creditRial])).toEqual([
      ['1100', 3_300, 0], ['4200', 0, 3_000], ['2200', 0, 300],
    ]);
    expect(inv.cogsTotalRial).toBeUndefined();
    expect(inv.costAllocations).toBeUndefined();
    expect(stockRows(db, 'srv')).toEqual(NOTHING);
  });

  it.each(['fifo', 'weighted_avg'] as const)('a mixed %s invoice costs only the goods and splits its discount to the rial', (method) => {
    const db = makeDb(method);
    post(db, 'purchase', [goods(400, 10)]);
    const inv = post(db, 'sale', [goods(1_000), service(1_000), free(1_000)], { invoiceDiscountRial: 100 });
    const lines = invoiceLines(db, inv.id);
    expect([sum(lines, '4100') + sum(lines, '4200'), sum(lines, '5200'), sum(lines, '1200')]).toEqual([-2_900, 400, -400]);
    expect([-966, -967]).toContain(sum(lines, '4200'));
    expect(stockRows(db, 'srv')).toEqual(NOTHING);
    expect(stockRows(db, 'prd').qty).toBe(9);
    expect(computeInventoryLedgerPosition(db, actor.businessId)).toMatchObject({ gapRial: 0, quantityMismatches: [] });
  });

  it('no discount loses or invents a rial', () => {
    const db = makeDb();
    post(db, 'purchase', [goods(1, 200)]);
    for (let d = 0; d <= 60; d++) {
      const inv = post(db, 'sale', [goods(7), service(11), service(13), goods(29)], { invoiceDiscountRial: d });
      const lines = invoiceLines(db, inv.id);
      const [g, s] = [-sum(lines, '4100'), -sum(lines, '4200')];
      if (d < 60) expect(g + s).toBe(60 - d);
      expect(Math.abs(s - (24 * (60 - d)) / 60)).toBeLessThanOrEqual(1.5);
    }
  });

  it('a line without a product stays in 4100, and goods still need stock', () => {
    const db = makeDb();
    post(db, 'sale', [free(500)]);
    expect([balance(db, '4100'), balance(db, '4200')]).toEqual([-500, 0]);
    expect(() => post(db, 'sale', [service(100), goods(100)])).toThrow(/کافی نیست/);
    expect(balance(db, '4200')).toBe(0);
  });

  it('a draft, a converted quote and a direct sale post the same entry', () => {
    const shape = (db: DatabaseSync, id: string) => invoiceLines(db, id).map((l) => [l.accountCode, l.debitRial, l.creditRial]);
    const lines = () => [goods(1_000), service(700, 2)];
    const db = makeDb();
    post(db, 'purchase', [goods(400, 10)]);
    const direct = post(db, 'sale', lines(), { invoiceDiscountRial: 101 });
    const draft = post(db, 'sale', lines(), { invoiceDiscountRial: 101, confirmNow: false });
    expect(balance(db, '4200')).toBe(sum(invoiceLines(db, direct.id), '4200'));
    const confirmed = confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id }).invoice;
    const quote = post(db, 'sale', lines(), { invoiceDiscountRial: 101, docKind: 'quote', confirmNow: false });
    const converted = convertDocumentToInvoiceTx(db, { actor, sourceInvoiceId: quote.id }).invoice;
    expect(sum(invoiceLines(db, direct.id), '4200')).toBeLessThan(0);
    expect(shape(db, confirmed.id)).toEqual(shape(db, direct.id));
    expect(shape(db, converted.id)).toEqual(shape(db, direct.id));
    expect(stockRows(db, 'srv')).toEqual(NOTHING);
  });

  it('takes the kind from the catalogue at posting time, never from the request or an old draft', () => {
    const db = makeDb();
    post(db, 'purchase', [goods(400, 10)]);
    const forged = post(db, 'sale', [{ ...goods(1_000), productKind: 'service' }, { ...free(50), productKind: 'service' }, { ...service(30), productKind: undefined }]);
    expect(forged.lines.map((l) => l.productKind)).toEqual([undefined, undefined, 'service']);
    expect([balance(db, '4100'), balance(db, '4200'), balance(db, '5200')]).toEqual([-1_050, -30, 400]);

    db.prepare(`INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold) VALUES ('later', ?, 'later', 'نصب', 'عدد', 1, 0, 0, 0)`).run(actor.businessId);
    const draft = post(db, 'sale', [{ ...service(70), productId: 'later' }], { confirmNow: false });
    db.prepare("UPDATE products SET kind = 'service' WHERE id = 'later'").run();
    confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id });
    expect(balance(db, '4200')).toBe(-100);
  });

  it.each(['fifo', 'weighted_avg'] as const)('a %s reversal mirrors the entry and puts back only the goods', (method) => {
    const db = makeDb(method);
    post(db, 'purchase', [goods(400, 10)]);
    const inv = post(db, 'sale', [goods(1_000, 2), service(1_000)], { invoiceDiscountRial: 77, taxRateBps: 1000, paidCashRial: 500 });
    reverseConfirmedInvoiceTx(db, { actor, invoiceId: inv.id });
    const [original, reversal] = entries(db, inv.id);
    expect(reversal.isReversal).toBe(true);
    expect(reversal.lines.map((l) => [l.accountCode, l.creditRial, l.debitRial])).toEqual(original.lines.map((l) => [l.accountCode, l.debitRial, l.creditRial]));
    expect([balance(db, '4100'), balance(db, '4200'), balance(db, '5200'), balance(db, '1200')]).toEqual([0, 0, 0, 4_000]);
    expect(stockRows(db, 'srv')).toEqual(NOTHING);
    expect(stockRows(db, 'prd').qty).toBe(10);
    expect(computeInventoryLedgerPosition(db, actor.businessId)).toMatchObject({ gapRial: 0, quantityMismatches: [] });
  });

  it('a fully discounted service is confirmed without an entry', () => {
    const db = makeDb();
    const inv = post(db, 'sale', [service(500)], { invoiceDiscountRial: 500 });
    expect([inv.status, entries(db).length]).toEqual(['confirmed', 0]);
  });
});

describe('returning a service', () => {
  it('debits the returns account, moves no stock, and reverses cleanly', () => {
    const db = makeDb();
    post(db, 'purchase', [goods(400, 10)]);
    post(db, 'sale', [goods(1_000, 2), service(1_000, 2)]);
    const ret = post(db, 'sale_return', [goods(1_000), service(1_000)]);
    expect([balance(db, '4110'), balance(db, '4200'), balance(db, '5200')]).toEqual([2_000, -2_000, 400]);
    expect(stockRows(db, 'srv')).toEqual(NOTHING);
    expect(stockRows(db, 'prd').qty).toBe(9);
    reverseConfirmedInvoiceTx(db, { actor, invoiceId: ret.id });
    expect([balance(db, '4110'), balance(db, '5200'), stockRows(db, 'prd').qty]).toEqual([0, 800, 8]);
    expect(stockRows(db, 'srv')).toEqual(NOTHING);
  });

  it('cannot take back more of a service than was sold', () => {
    const db = makeDb();
    post(db, 'sale', [service(1_000, 2)]);
    expect(() => post(db, 'sale_return', [service(1_000, 3)])).toThrow(/قابل برگشت/);
    post(db, 'sale_return', [service(1_000, 2)]);
    expect(balance(db, '4110')).toBe(2_000);
  });
});

describe('buying a service', () => {
  it('is an expense on a direct and on a draft purchase, split to the rial and reversible', () => {
    const db = makeDb();
    post(db, 'purchase', [service(900)]);
    expect([balance(db, '6100'), balance(db, '1200')]).toEqual([900, 0]);
    const draft = post(db, 'purchase', [goods(1_000), service(500), free(500)], { invoiceDiscountRial: 101, confirmNow: false });
    const inv = confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id }).invoice;
    expect(balance(db, '1200') + balance(db, '6100')).toBe(900 + 1_899);
    expect(computeInventoryLedgerPosition(db, actor.businessId)).toMatchObject({ gapRial: 0, servicesInStockRial: 0, quantityMismatches: [] });
    expect(stockRows(db, 'srv')).toEqual(NOTHING);
    reverseConfirmedInvoiceTx(db, { actor, invoiceId: inv.id });
    expect([balance(db, '6100'), balance(db, '1200'), stockRows(db, 'prd').qty]).toEqual([900, 0, 0]);
    expect(stockRows(db, 'srv')).toEqual(NOTHING);
  });

  it('a purchase return gives the expense back', () => {
    const db = makeDb();
    post(db, 'purchase', [service(900)]);
    const ret = post(db, 'purchase_return', [service(900)]);
    expect([balance(db, '6100'), balance(db, '2100')]).toEqual([0, 0]);
    reverseConfirmedInvoiceTx(db, { actor, invoiceId: ret.id });
    expect([balance(db, '6100'), stockRows(db, 'srv')]).toEqual([900, NOTHING]);
  });

  const review = (db: DatabaseSync, lines: Line[]) => {
    const item: OcrReviewItem = {
      id: 'rev', businessId: actor.businessId, kind: 'invoice_photo', title: 't', invoiceType: 'purchase', partyName: 'طرف', partyId: 'pty',
      issueDateIso: '2026-12-22', dueDateIso: '2026-12-22', lines: lines.map((l) => ({ ...l, confidence: 0.99 })), fields: [], status: 'pending', createdAt: NOW, providerName: 'test',
    };
    db.prepare(`INSERT INTO review_queue (id, business_id, kind, title, image_data_url, data_json, status, created_at, provider_name)
      VALUES ('rev', ?, 'invoice_photo', 't', NULL, ?, 'pending', ?, 'test')`).run(actor.businessId, JSON.stringify(item), NOW);
    return resolveReviewItemTx(db, { actor, reviewId: 'rev', decision: 'approve' }).invoice!;
  };

  it('a scanned bill of services only does not wait for a goods receipt', () => {
    const db = makeDb();
    const draft = review(db, [service(900)]);
    expect([draft.status, draft.inventoryReceiptManaged]).toEqual(['draft', undefined]);
    confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id });
    expect([balance(db, '6100'), balance(db, '1200'), stockRows(db, 'srv')]).toEqual([900, 0, NOTHING]);
  });

  it('a scanned draft whose item has since become a service no longer waits for a receipt', () => {
    const db = makeDb();
    const draft = review(db, [goods(900)]);
    expect(draft.inventoryReceiptManaged).toBe(true);
    db.prepare("UPDATE products SET kind = 'service' WHERE id = 'prd'").run();
    confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id });
    expect([balance(db, '6100'), stockRows(db, 'prd')]).toEqual([900, NOTHING]);
  });

  it('a scanned bill of goods and a service is matched on its goods and books the service as an expense', () => {
    const db = makeDb();
    const po = createPurchaseOrderTx(db, actor, { supplierId: 'pty', warehouseId: 'wh', lines: [{ productId: 'prd', qty: 4, unitPriceRial: 100 }] });
    const grn = postGoodsReceiptTx(db, actor, { poId: po.id, supplierId: 'pty', warehouseId: 'wh', lines: [{ productId: 'prd', acceptedQty: 4, unitCostRial: 100 }] });
    const draft = review(db, [goods(100, 4), service(50)]);
    expect(() => confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id })).toThrow(/سه‌طرفه/);
    expect(runThreeWayMatchTx(db, actor, { poId: po.id, grnId: grn.id, invoiceId: draft.id }).status).toBe('matched');
    confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id });
    expect([balance(db, '1200'), balance(db, '6100'), stockRows(db, 'prd').qty]).toEqual([400, 50, 4]);
    expect(computeInventoryLedgerPosition(db, actor.businessId)).toMatchObject({ gapRial: 0 });
  });
});

describe('reports see services', () => {
  it('profit and loss counts 4200, and a service sale does not pin the valuation method', () => {
    const db = makeDb();
    post(db, 'sale', [service(1_000)]);
    const pnl = computeProfitAndLoss(entries(db) as JournalEntry[]);
    expect([pnl.salesRevenueRial, pnl.serviceRevenueRial, pnl.operatingProfitRial]).toEqual([1_000, 1_000, 1_000]);
    expect(() => assertValuationMethodChange(db, actor.businessId, 'fifo')).not.toThrow();
  });
});
