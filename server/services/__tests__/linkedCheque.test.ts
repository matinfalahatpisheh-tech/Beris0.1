import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { InvoiceRecord, JournalLine } from '../../../src/engine/types.ts';
import { runMigrations } from '../../migrations.ts';
import { findChequePaymentsWithoutCheque, registerMissingChequeTx } from '../checkLedgerService.ts';
import {
  confirmDraftInvoiceTx,
  createInvoiceTx,
  reverseConfirmedInvoiceTx,
  type CreateInvoiceTxParams,
} from '../invoiceLifecycleService.ts';
import { createMixedSettlementTx, reverseSettlementPaymentTx } from '../settlementService.ts';

const actor = { userId: 'usr_owner', businessId: 'biz_chq', name: 'مدیر', role: 'owner' as const };
const NOW = '2026-12-22T08:00:00.000Z';
const DAY = '2026-12-22';
const cheque = { sayadId: '1234567890123456', serialNumber: '778', bankName: 'ملت', dueDateIso: '2027-01-20' };

function makeDb() {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  db.prepare(`INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
    VALUES (?, 'تست', 'general', 'مدیر', ?, 1, ?)`).run(actor.businessId, JSON.stringify({ lockedUntilIso: null, defaultTaxRateBps: 0 }), NOW);
  for (const [id, type] of [['pty_c', 'customer'], ['pty_s', 'supplier']]) {
    db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
      VALUES (?, ?, ?, ?, '', '', 0, ?)`).run(id, actor.businessId, id, type, NOW);
  }
  db.prepare(`INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at) VALUES ('wh', ?, 'انبار', 'W', '', 1, ?)`).run(actor.businessId, NOW);
  db.prepare(`INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
    VALUES ('prd', ?, 'S', 'کالا', 'عدد', 500, 100, 100, 0, 0)`).run(actor.businessId);
  return db;
}

const create = (db: DatabaseSync, over: Partial<CreateInvoiceTxParams> = {}): InvoiceRecord =>
  createInvoiceTx(db, {
    actor, type: 'sale', partyId: 'pty_c', issueDateIso: DAY, confirmNow: true, paidCheckRial: 1000, cheque,
    lines: [{ productId: 'prd', description: 'کالا', qty: 2, unit: 'عدد', unitPriceRial: 500 }],
    ...over,
  }).invoice;

const cheques = (db: DatabaseSync) =>
  db.prepare('SELECT direction, party_id, amount_rial, sayad_id, due_date_iso, status, invoice_id, settlement_payment_id FROM checks').all() as Array<Record<string, unknown>>;

const balance = (db: DatabaseSync, code: string) =>
  (db.prepare('SELECT lines_json FROM journal_entries').all() as Array<{ lines_json: string }>)
    .flatMap((r) => JSON.parse(r.lines_json) as JournalLine[])
    .filter((l) => l.accountCode === code)
    .reduce((s, l) => s + l.debitRial - l.creditRial, 0);

describe('a cheque used as payment always has a cheque record', () => {
  it('a sale paid by cheque records the cheque without a second receipt entry', () => {
    const db = makeDb();
    const inv = create(db);
    expect(cheques(db)).toEqual([{
      direction: 'receivable', party_id: 'pty_c', amount_rial: 1000, sayad_id: cheque.sayadId,
      due_date_iso: cheque.dueDateIso, status: 'in_flow', invoice_id: inv.id, settlement_payment_id: null,
    }]);
    expect(balance(db, '1120')).toBe(1000);
    expect(balance(db, '1100')).toBe(0);
  });

  it('keeps the cheque details on a draft and records the cheque when it is confirmed', () => {
    const db = makeDb();
    const d = create(db, { type: 'purchase', partyId: 'pty_s', confirmNow: false });
    expect(cheques(db)).toHaveLength(0);
    confirmDraftInvoiceTx(db, { actor, invoiceId: d.id });
    expect(cheques(db)).toMatchObject([{ direction: 'payable', party_id: 'pty_s', invoice_id: d.id }]);
    expect(balance(db, '2120')).toBe(-1000);
  });

  it('refuses to post a cheque payment without cheque details, or on a return', () => {
    const db = makeDb();
    expect(() => create(db, { cheque: undefined })).toThrow(/چک/);
    expect(() => create(db, { type: 'sale_return' })).toThrow(/چک/);
    expect(cheques(db)).toHaveLength(0);
    expect(balance(db, '1120')).toBe(0);
  });

  it('reversing the invoice cancels its uncollected cheque, and is refused once the cheque is collected', () => {
    const db = makeDb();
    const a = create(db);
    reverseConfirmedInvoiceTx(db, { actor, invoiceId: a.id });
    expect(cheques(db)).toMatchObject([{ status: 'cancelled' }]);
    expect(balance(db, '1120')).toBe(0);

    const b = create(db);
    db.prepare("UPDATE checks SET status = 'cleared' WHERE invoice_id = ?").run(b.id);
    expect(() => reverseConfirmedInvoiceTx(db, { actor, invoiceId: b.id })).toThrow(/چک/);
  });

  it('a settlement paid by cheque records the cheque, and reversing the settlement cancels it', () => {
    const db = makeDb();
    const pay = createMixedSettlementTx(db, actor, {
      direction: 'receive', partyId: 'pty_c',
      instruments: [{ kind: 'cash', amountRial: 100 }, { kind: 'cheque', amountRial: 400, ...cheque }],
    });
    expect(cheques(db)).toMatchObject([{ amount_rial: 400, settlement_payment_id: pay.id, status: 'in_flow' }]);
    expect(balance(db, '1120')).toBe(400);
    reverseSettlementPaymentTx(db, actor, { paymentId: pay.id, reason: 'اشتباه ثبت شده' });
    expect(cheques(db)).toMatchObject([{ status: 'cancelled' }]);
    expect(balance(db, '1120')).toBe(0);
    expect(() =>
      createMixedSettlementTx(db, actor, { direction: 'receive', partyId: 'pty_c', instruments: [{ kind: 'cheque', amountRial: 400 }] })
    ).toThrow(/چک/);
  });

  it('lists old cheque payments that have no cheque and lets one be registered without a new entry', () => {
    const db = makeDb();
    const inv = create(db);
    db.prepare('DELETE FROM checks').run(); // the state an older version left behind
    expect(findChequePaymentsWithoutCheque(db, actor.businessId)).toMatchObject([
      { documentType: 'invoice', documentId: inv.id, direction: 'receivable', amountRial: 1000 },
    ]);
    registerMissingChequeTx(db, actor, { documentType: 'invoice', documentId: inv.id, cheque });
    expect(findChequePaymentsWithoutCheque(db, actor.businessId)).toEqual([]);
    expect(balance(db, '1120')).toBe(1000);
    expect(() => registerMissingChequeTx(db, actor, { documentType: 'invoice', documentId: inv.id, cheque })).toThrow();
  });
});
