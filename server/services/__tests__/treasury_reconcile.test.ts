import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from '../../migrations.ts';
import {
  createBankAccountTx,
  getTreasuryOverview,
  importBankStatementsTx,
  previewBankReconciliation,
  runMultiSignalReconciliationTx,
} from '../treasuryService.ts';

const actor = { userId: 'usr_owner', businessId: 'biz_test', name: 'مدیر تست', role: 'owner' as const };

function makeDb() {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  return db;
}

function addPayment(
  db: DatabaseSync,
  id: string,
  o: { dir?: string; amount?: number; date?: string; ref?: string; party?: string; method?: string; label?: string }
) {
  db.prepare(
    `INSERT INTO settlement_payments (
      id, business_id, direction, party_id, party_name, date_iso, method,
      total_amount_rial, allocated_amount_rial, unallocated_amount_rial,
      reference_number, bank_account_label, instruments_json, journal_entry_id,
      status, reverses_payment_id, notes, created_by_user_id, created_at_iso, updated_at_iso
    ) VALUES (?, 'biz_test', ?, 'p', ?, ?, ?, ?, 0, ?, ?, ?, '[]', NULL, 'posted', NULL, '', 'u', '2026-01-01', '2026-01-01')`
  ).run(
    id,
    o.dir ?? 'receive',
    o.party ?? 'مشتری',
    o.date ?? '2026-12-10',
    o.method ?? 'bank_transfer',
    o.amount ?? 1000,
    o.amount ?? 1000,
    o.ref ?? '',
    o.label ?? ''
  );
}

const row = (o: Partial<{ txDateIso: string; direction: 'in' | 'out'; amountRial: number; referenceNumber: string }> = {}) => ({
  txDateIso: '2026-12-10',
  direction: 'in' as const,
  amountRial: 1000,
  ...o,
});

describe('treasury import dedupe', () => {
  it('keeps two identical reference-less rows, skips only as many as already exist', () => {
    const db = makeDb();
    const acc = createBankAccountTx(db, actor, { label: 'ملت' });
    const first = importBankStatementsTx(db, actor, { bankAccountId: acc.id, rows: [row(), row()] });
    expect(first.importedCount).toBe(2);
    const again = importBankStatementsTx(db, actor, { bankAccountId: acc.id, rows: [row(), row()] });
    expect(again.importedCount).toBe(0);
    expect(again.duplicatesSkipped).toBe(2);
    const more = importBankStatementsTx(db, actor, { bankAccountId: acc.id, rows: [row(), row(), row()] });
    expect(more.importedCount).toBe(1);
  });

  it('still dedupes rows that carry the same reference', () => {
    const db = makeDb();
    const acc = createBankAccountTx(db, actor, { label: 'ملت' });
    const r = importBankStatementsTx(db, actor, {
      bankAccountId: acc.id,
      rows: [row({ referenceNumber: 'A1' }), row({ referenceNumber: 'a1' })],
    });
    expect(r.importedCount).toBe(1);
    expect(r.duplicatesSkipped).toBe(1);
  });
});

describe('treasury overview counts', () => {
  it('counts beyond the 150-row page', () => {
    const db = makeDb();
    const acc = createBankAccountTx(db, actor, { label: 'ملت' });
    const rows = Array.from({ length: 160 }, (_, i) => row({ amountRial: 1000 + i }));
    importBankStatementsTx(db, actor, { bankAccountId: acc.id, rows });
    const ov = getTreasuryOverview(db, actor);
    expect(ov.statements).toHaveLength(150);
    expect(ov.unmatchedCount).toBe(160);
    expect(ov.matchedCount).toBe(0);
  });
});

describe('treasury reconciliation', () => {
  it('matches same amount/direction, prefers closest date, ties by id, one payment once', () => {
    const db = makeDb();
    const acc = createBankAccountTx(db, actor, { label: 'ملت' });
    addPayment(db, 'pay_b', { date: '2026-12-10' });
    addPayment(db, 'pay_a', { date: '2026-12-10' });
    addPayment(db, 'pay_far', { date: '2026-12-12' });
    addPayment(db, 'pay_out', { dir: 'pay', date: '2026-12-10' });
    addPayment(db, 'pay_amt', { amount: 999, date: '2026-12-10' });
    importBankStatementsTx(db, actor, { bankAccountId: acc.id, rows: [row(), row({ amountRial: 1000, referenceNumber: 'Z' })] });
    const res = runMultiSignalReconciliationTx(db, actor);
    expect(res.matchedCount).toBe(2);
    const used = res.matches.map((m) => m.paymentId).sort();
    expect(used).toEqual(['pay_a', 'pay_b']);
    for (const m of res.matches) expect(m.score).toBe(65);
  });

  it('does not match a cash payment to a bank statement', () => {
    const db = makeDb();
    const acc = createBankAccountTx(db, actor, { label: 'ملت' });
    addPayment(db, 'pay_cash', { method: 'cash' });
    importBankStatementsTx(db, actor, { bankAccountId: acc.id, rows: [row()] });
    expect(runMultiSignalReconciliationTx(db, actor).matchedCount).toBe(0);
  });

  it('does not match a payment labelled for another known account', () => {
    const db = makeDb();
    const a = createBankAccountTx(db, actor, { label: 'ملت' });
    createBankAccountTx(db, actor, { label: 'ملی' });
    addPayment(db, 'pay_meli', { label: 'ملی' });
    importBankStatementsTx(db, actor, { bankAccountId: a.id, rows: [row()] });
    expect(runMultiSignalReconciliationTx(db, actor).matchedCount).toBe(0);
  });
});

describe('reconciliation preview', () => {
  function prepared() {
    const db = makeDb();
    const acc = createBankAccountTx(db, actor, { label: 'ملت' });
    addPayment(db, 'pay_same_day', { ref: 'R-77', party: 'داروخانه نور' });
    addPayment(db, 'pay_far', { amount: 7000, date: '2026-10-01' });
    addPayment(db, 'pay_alone', { amount: 555 });
    importBankStatementsTx(db, actor, {
      bankAccountId: acc.id,
      rows: [row({ referenceNumber: 'R-77' }), row({ amountRial: 7000 }), row({ amountRial: 42 })],
    });
    return db;
  }

  it('says what would match and why the rest would not, and writes nothing', () => {
    const db = prepared();
    const dump = () => JSON.stringify([db.prepare('SELECT * FROM bank_statements').all(), db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get()]);
    const before = dump();
    const preview = previewBankReconciliation(db, actor);
    expect(dump()).toBe(before);
    expect(preview.matches).toHaveLength(1);
    expect(preview.matches[0]).toMatchObject({ amountRial: 1000, score: 90, payment: { id: 'pay_same_day', partyName: 'داروخانه نور' } });
    expect(preview.matches[0].signals.join(' ')).toContain('شماره پیگیری');
    expect(preview.matchedAmountRial).toBe(1000);
    const reasons = Object.fromEntries(preview.unmatchedStatements.map((item) => [item.amountRial, item.reasonFa]));
    expect(reasons[7000]).toContain('تاریخ');
    expect(reasons[42]).toContain('مبلغ');
    expect(preview.unmatchedPayments.map((payment) => payment.id).sort()).toEqual(['pay_alone', 'pay_far']);
  });

  it('proposes exactly what the reconcile button then does', () => {
    const db = prepared();
    const preview = previewBankReconciliation(db, actor);
    const done = runMultiSignalReconciliationTx(db, actor);
    expect(done.matches.map((m) => [m.statementId, m.paymentId, m.score])).toEqual(preview.matches.map((m) => [m.statementId, m.payment.id, m.score]));
  });

  it('is refused to someone who may not reconcile', () => {
    expect(() => previewBankReconciliation(prepared(), { ...actor, userId: 'usr_x', role: 'salesperson' as const })).toThrow();
  });
});
