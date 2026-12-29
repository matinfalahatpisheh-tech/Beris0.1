import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { generateJournalForCheckStatusChange, validateSayadId } from '../../src/engine/accounting.ts';
import { formatToman } from '../../src/engine/money.ts';
import type { CheckRecord, CheckStatus, ChequeDetails, JournalEntry } from '../../src/engine/types.ts';
import { insertAuditLogRow } from '../db.ts';
import { HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { runInTransaction } from './transaction.ts';

export function insertCheckJournalRow(db: DatabaseSync, journal: JournalEntry): void {
  db.prepare(
    `INSERT INTO journal_entries (id, business_id, date_iso, reference_type, reference_id, description, lines_json, created_by, created_at, is_reversal, reverses_entry_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)`
  ).run(
    journal.id,
    journal.businessId,
    journal.dateIso,
    journal.referenceType,
    journal.referenceId,
    journal.description,
    JSON.stringify(journal.lines),
    journal.createdBy,
    journal.createdAt
  );
}

/**
 * Cheques re-deposited after a bounce by an older version have no entry for the re-deposit: the
 * cheque says `deposited` while the ledger still says `bounced`. Before such a cheque changes
 * status again, post the missing entry (dated today, not back-dated) so the next entry starts
 * from the right balance. Does nothing for every other cheque.
 */
export function postMissingRepresentationTx(
  db: DatabaseSync,
  check: CheckRecord,
  actionDateIso: string,
  userId: string,
  nowIso: string
): JournalEntry | null {
  if (check.status !== 'deposited') return null;
  const last = db
    .prepare(
      `SELECT id FROM journal_entries
       WHERE business_id = ? AND reference_type = 'check' AND reference_id = ?
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(check.businessId, check.id) as { id: string } | undefined;
  if (!last?.id.startsWith(`jrn_chk_${check.id}_bounced_`)) return null;
  const journal = generateJournalForCheckStatusChange(check, 'bounced', 'deposited', actionDateIso, userId, nowIso);
  if (journal) insertCheckJournalRow(db, journal);
  return journal;
}

/** Validates cheque details entered with a payment. Throws when anything that identifies the cheque is missing. */
export function requireChequeDetails(input: Partial<ChequeDetails> | null | undefined): ChequeDetails {
  const sayad = validateSayadId(String(input?.sayadId ?? ''));
  const serialNumber = String(input?.serialNumber ?? '').trim();
  const bankName = String(input?.bankName ?? '').trim();
  const dueDateIso = String(input?.dueDateIso ?? '').trim();
  if (!sayad.valid) throw new HttpServiceError(400, `پرداخت با چک: ${sayad.message}`);
  if (!serialNumber || !bankName) {
    throw new HttpServiceError(400, 'پرداخت با چک: شماره سریال و نام بانک چک را وارد کنید.');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDateIso)) {
    throw new HttpServiceError(400, 'پرداخت با چک: تاریخ سررسید چک را وارد کنید.');
  }
  return { sayadId: sayad.normalized, serialNumber, bankName, dueDateIso };
}

/**
 * Records the cheque behind a payment that the invoice or settlement entry has already posted to
 * 1120/2120. Deliberately posts nothing: a receipt entry here would count the cheque twice.
 */
export function insertPaymentChequeTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  p: {
    direction: CheckRecord['direction'];
    partyId: string;
    partyName: string;
    amountRial: number;
    issueDateIso: string;
    cheque: Partial<ChequeDetails> | null | undefined;
    invoiceId?: string;
    settlementPaymentId?: string;
    documentLabel: string;
  }
): string {
  const details = requireChequeDetails(p.cheque);
  const id = `chk_${randomUUID()}`;
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO checks (id, business_id, direction, party_id, party_name, sayad_id, serial_number, bank_name, amount_rial,
       issue_date_iso, due_date_iso, status, invoice_id, settlement_payment_id, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'in_flow', ?, ?, ?, ?, ?)`
  ).run(
    id,
    actor.businessId,
    p.direction,
    p.partyId,
    p.partyName,
    details.sayadId,
    details.serialNumber,
    details.bankName,
    p.amountRial,
    p.issueDateIso,
    details.dueDateIso,
    p.invoiceId ?? null,
    p.settlementPaymentId ?? null,
    `بابت ${p.documentLabel}`,
    nowIso,
    nowIso
  );
  insertAuditLogRow(db, {
    businessId: actor.businessId,
    userId: actor.userId,
    userName: actor.name,
    userRole: actor.role,
    action: 'ثبت چک جدید',
    targetType: 'check',
    targetId: id,
    summary: `چک ${details.serialNumber} به مبلغ ${formatToman(p.amountRial)} (${p.partyName}) بابت ${p.documentLabel}`,
  });
  return id;
}

/**
 * Cancels the cheques of an invoice or settlement that is being reversed, so that the reversal of
 * the original entry leaves 1120/2120 at zero. Refused once a cheque was collected or endorsed.
 */
export function cancelLinkedChequesTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  link: { invoiceId: string } | { settlementPaymentId: string },
  actionDateIso: string
): void {
  const [column, id] =
    'invoiceId' in link ? ['invoice_id', link.invoiceId] : ['settlement_payment_id', link.settlementPaymentId];
  const rows = db
    .prepare(`SELECT * FROM checks WHERE business_id = ? AND ${column} = ? AND status != 'cancelled'`)
    .all(actor.businessId, id) as Array<Record<string, string | number | null>>;
  const nowIso = new Date().toISOString();
  for (const r of rows) {
    const status = String(r.status) as CheckStatus;
    const check: CheckRecord = {
      id: String(r.id),
      businessId: actor.businessId,
      direction: r.direction === 'payable' ? 'payable' : 'receivable',
      partyId: String(r.party_id),
      partyName: String(r.party_name),
      sayadId: String(r.sayad_id),
      serialNumber: String(r.serial_number),
      bankName: String(r.bank_name),
      amountRial: Number(r.amount_rial),
      issueDateIso: String(r.issue_date_iso),
      dueDateIso: String(r.due_date_iso),
      status,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
    if (status === 'cleared' || status === 'endorsed') {
      throw new HttpServiceError(
        409,
        `چک ${check.serialNumber} این سند ${status === 'cleared' ? 'وصول' : 'واگذار'} شده است و سند قابل برگردان نیست؛ برای اصلاح، سند برگشت ثبت کنید.`
      );
    }
    postMissingRepresentationTx(db, check, actionDateIso, actor.userId, nowIso);
    if (status === 'bounced') {
      // The bounce moved the amount to 1100/2100; put it back so the reversal clears 1120/2120.
      const undo = generateJournalForCheckStatusChange(check, 'bounced', 'deposited', actionDateIso, actor.userId, nowIso);
      if (undo) insertCheckJournalRow(db, undo);
    }
    db.prepare(
      `UPDATE checks SET status = 'cancelled', version = COALESCE(version, 1) + 1, updated_at = ? WHERE id = ? AND business_id = ?`
    ).run(nowIso, check.id, actor.businessId);
    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ابطال چک',
      targetType: 'check',
      targetId: check.id,
      summary: `چک ${check.serialNumber} به دلیل برگردان سند مرتبط باطل شد (وضعیت قبلی: ${status})`,
    });
  }
}

export interface ChequePaymentGap {
  documentType: 'invoice' | 'settlement';
  documentId: string;
  number: string;
  direction: CheckRecord['direction'];
  partyId: string;
  partyName: string;
  amountRial: number;
  dateIso: string;
}

/** Posted cheque payments (1120/2120) that have no cheque record to collect, bounce or remind about. */
export function findChequePaymentsWithoutCheque(db: DatabaseSync, businessId: string): ChequePaymentGap[] {
  const invoices = db
    .prepare(
      `SELECT i.id, i.number, i.type, i.party_id, i.party_name, i.issue_date_iso,
              json_extract(i.data_json, '$.paidCheckRial') AS amount
       FROM invoices i
       WHERE i.business_id = ? AND i.status = 'confirmed' AND i.type IN ('sale', 'purchase')
         AND json_valid(i.data_json) AND COALESCE(json_extract(i.data_json, '$.paidCheckRial'), 0) > 0
         AND NOT EXISTS (SELECT 1 FROM checks c WHERE c.business_id = i.business_id AND c.invoice_id = i.id)
       ORDER BY i.issue_date_iso`
    )
    .all(businessId) as Array<Record<string, string | number>>;
  const gaps: ChequePaymentGap[] = invoices.map((r) => ({
    documentType: 'invoice',
    documentId: String(r.id),
    number: String(r.number),
    direction: r.type === 'purchase' ? 'payable' : 'receivable',
    partyId: String(r.party_id),
    partyName: String(r.party_name),
    amountRial: Number(r.amount),
    dateIso: String(r.issue_date_iso),
  }));

  const payments = db
    .prepare(
      `SELECT p.id, p.direction, p.party_id, p.party_name, p.date_iso, p.instruments_json,
              (SELECT COUNT(*) FROM checks c WHERE c.business_id = p.business_id AND c.settlement_payment_id = p.id) AS linked
       FROM settlement_payments p
       WHERE p.business_id = ? AND p.status = 'posted' AND p.instruments_json LIKE '%"cheque"%'
       ORDER BY p.date_iso`
    )
    .all(businessId) as Array<Record<string, string | number>>;
  for (const p of payments) {
    const instruments = JSON.parse(String(p.instruments_json)) as Array<{ kind: string; amountRial: number }>;
    for (const inst of instruments.filter((i) => i.kind === 'cheque').slice(Number(p.linked))) {
      gaps.push({
        documentType: 'settlement',
        documentId: String(p.id),
        number: String(p.id),
        direction: p.direction === 'pay' ? 'payable' : 'receivable',
        partyId: String(p.party_id),
        partyName: String(p.party_name),
        amountRial: inst.amountRial,
        dateIso: String(p.date_iso),
      });
    }
  }
  return gaps;
}

/** Records the missing cheque of an already posted payment. Posts no entry: the ledger already has it. */
export function registerMissingChequeTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  p: { documentType: ChequePaymentGap['documentType']; documentId: string; cheque: Partial<ChequeDetails> }
): { checkId: string } {
  return runInTransaction(db, () => {
    const gap = findChequePaymentsWithoutCheque(db, actor.businessId).find(
      (g) => g.documentType === p.documentType && g.documentId === p.documentId
    );
    if (!gap) throw new HttpServiceError(404, 'سندی با پرداخت چکی و بدون چک ثبت‌شده یافت نشد.');
    const checkId = insertPaymentChequeTx(db, actor, {
      ...gap,
      issueDateIso: gap.dateIso,
      cheque: p.cheque,
      invoiceId: gap.documentType === 'invoice' ? gap.documentId : undefined,
      settlementPaymentId: gap.documentType === 'settlement' ? gap.documentId : undefined,
      documentLabel: gap.documentType === 'invoice' ? `فاکتور ${gap.number}` : 'سند تسویه',
    });
    return { checkId };
  });
}
