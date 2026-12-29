import type { DatabaseSync } from 'node:sqlite';
import {
  assertPeriodNotLocked,
  generateJournalForCheckReceipt,
  generateJournalForCheckStatusChange,
  validateSayadId,
} from '../../src/engine/accounting.ts';
import { formatToman } from '../../src/engine/money.ts';
import type { CheckRecord, CheckStatus } from '../../src/engine/types.ts';
import { insertAuditLogRow } from '../db.ts';
import { assertExpectedVersion } from '../middleware/security.ts';
import { assertActorAmountLimit, resolveActorAuth } from './actorAuthorization.ts';
import { postMissingRepresentationTx } from './checkLedgerService.ts';
import { getBusinessRecord, HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { resolveActionDateIso } from './periodLock.ts';
import { runInTransaction } from './transaction.ts';

export interface CreateCheckInput {
  direction?: unknown;
  partyId: unknown;
  sayadId: unknown;
  serialNumber?: unknown;
  bankName?: unknown;
  amountRial: number;
  issueDateIso: unknown;
  dueDateIso?: unknown;
  notes?: unknown;
}

/** Records a received or issued cheque with its receipt entry. */
export function createCheckTx(db: DatabaseSync, s: LifecycleActor, input: CreateCheckInput): CheckRecord {
  const { direction, partyId, serialNumber, bankName, issueDateIso, dueDateIso, notes = '' } = input;
  const sayadCheck = validateSayadId(String(input.sayadId ?? ''));
  if (!sayadCheck.valid) throw new HttpServiceError(400, sayadCheck.message ?? 'شناسه صیاد معتبر نیست.');
  const amt = input.amountRial;
  if (!Number.isSafeInteger(amt) || amt <= 0) {
    throw new HttpServiceError(400, 'مبلغ چک باید عدد صحیح مثبت (ریال) باشد.');
  }
  return runInTransaction(db, () => {
  const party = db
    .prepare('SELECT id, name FROM parties WHERE id = ? AND business_id = ?')
    .get(String(partyId), s.businessId) as { id: string; name: string } | undefined;
  if (!party) {
    throw new HttpServiceError(400, 'طرف‌حساب چک یافت نشد.');
  }
  assertActorAmountLimit(resolveActorAuth(db, s), amt);
  assertPeriodNotLocked(String(issueDateIso), getBusinessRecord(db, s.businessId).settings.lockedUntilIso);
  const nowIso = new Date().toISOString();
  const check: CheckRecord = {
    id: `chk_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    businessId: s.businessId,
    direction: direction === 'payable' ? 'payable' : 'receivable',
    partyId: party.id,
    partyName: party.name,
    sayadId: sayadCheck.normalized,
    serialNumber: String(serialNumber || '۰۰۰۰۰۱').trim(),
    bankName: String(bankName || 'بانک ملت').trim(),
    amountRial: amt,
    issueDateIso: String(issueDateIso),
    dueDateIso: String(dueDateIso || issueDateIso),
    status: 'in_flow',
    notes: String(notes),
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  db.prepare(
    `INSERT INTO checks (id, business_id, direction, party_id, party_name, sayad_id, serial_number, bank_name, amount_rial, issue_date_iso, due_date_iso, status, endorsed_to_party_id, endorsed_to_party_name, invoice_id, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?)`
  ).run(
    check.id,
    check.businessId,
    check.direction,
    check.partyId,
    check.partyName,
    check.sayadId,
    check.serialNumber,
    check.bankName,
    check.amountRial,
    check.issueDateIso,
    check.dueDateIso,
    check.status,
    check.notes ?? '',
    check.createdAt,
    check.updatedAt
  );

  const journal = generateJournalForCheckReceipt(check, s.userId, nowIso);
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

  insertAuditLogRow(db, {
    businessId: s.businessId,
    userId: s.userId,
    userName: s.name,
    userRole: s.role,
    action: 'ثبت چک جدید',
    targetType: 'check',
    targetId: check.id,
    summary: `چک ${check.serialNumber} به مبلغ ${formatToman(check.amountRial)} (${check.partyName})`,
    afterJson: JSON.stringify(check),
  });
    return check;
  });
}

export interface ChangeCheckStatusInput {
  checkId: string;
  nextStatus: unknown;
  endorsedToPartyId?: unknown;
  expectedVersion?: unknown;
  /** The day it happened, when history is entered later; today otherwise. The HTTP route does not take one. */
  dateIso?: string;
}

/** Moves a cheque to its next status and posts the matching entry. */
export function changeCheckStatusTx(db: DatabaseSync, s: LifecycleActor, p: ChangeCheckStatusInput): void {
  const { nextStatus, endorsedToPartyId, expectedVersion } = p;
  runInTransaction(db, () => {
  const row = db
    .prepare('SELECT * FROM checks WHERE id = ? AND business_id = ?')
    .get(p.checkId, s.businessId) as
    | {
        id: string;
        business_id: string;
        direction: CheckRecord['direction'];
        party_id: string;
        party_name: string;
        sayad_id: string;
        serial_number: string;
        bank_name: string;
        amount_rial: number;
        issue_date_iso: string;
        due_date_iso: string;
        status: CheckStatus;
        notes: string;
        version?: number;
        created_at: string;
        updated_at: string;
      }
    | undefined;

  if (!row) {
    throw new HttpServiceError(404, 'چک یافت نشد.');
  }
  assertActorAmountLimit(resolveActorAuth(db, s), Number(row.amount_rial), { alone: false });

  const actionDateIso = resolveActionDateIso(p.dateIso);
  assertExpectedVersion(expectedVersion, row.version ?? 1, row);
  assertPeriodNotLocked(actionDateIso, getBusinessRecord(db, s.businessId).settings.lockedUntilIso);
  let endorsedName: string | undefined;
  if (nextStatus === 'endorsed' && endorsedToPartyId) {
    const ep = db
      .prepare('SELECT name FROM parties WHERE id = ? AND business_id = ?')
      .get(String(endorsedToPartyId), s.businessId) as { name: string } | undefined;
    if (!ep) throw new HttpServiceError(404, 'طرف‌حساب گیرنده چک یافت نشد.');
    endorsedName = ep.name;
  }

  const check: CheckRecord = {
    id: row.id,
    businessId: row.business_id,
    direction: row.direction,
    partyId: row.party_id,
    partyName: row.party_name,
    sayadId: row.sayad_id,
    serialNumber: row.serial_number,
    bankName: row.bank_name,
    amountRial: row.amount_rial,
    issueDateIso: row.issue_date_iso,
    dueDateIso: row.due_date_iso,
    status: row.status,
    endorsedToPartyId: endorsedToPartyId ? String(endorsedToPartyId) : undefined,
    endorsedToPartyName: endorsedName,
    notes: row.notes,
    version: row.version ?? 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };

  const nowIso = new Date().toISOString();
  postMissingRepresentationTx(db, check, actionDateIso, s.userId, nowIso);
  const journal = generateJournalForCheckStatusChange(
    check,
    row.status,
    nextStatus as CheckStatus,
    actionDateIso,
    s.userId,
    nowIso
  );

  db.prepare(
    `UPDATE checks SET status = ?, endorsed_to_party_id = ?, endorsed_to_party_name = ?, version = COALESCE(version, 1) + 1, updated_at = ? WHERE id = ? AND business_id = ?`
  ).run(
    String(nextStatus),
    endorsedToPartyId ? String(endorsedToPartyId) : null,
    endorsedName ?? null,
    nowIso,
    check.id,
    s.businessId
  );

  if (journal) {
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

  insertAuditLogRow(db, {
    businessId: s.businessId,
    userId: s.userId,
    userName: s.name,
    userRole: s.role,
    action: 'تغییر وضعیت چک',
    targetType: 'check',
    targetId: check.id,
    summary: `وضعیت چک ${check.serialNumber} از ${row.status} به ${nextStatus} تغییر یافت`,
    beforeJson: JSON.stringify({ status: row.status, version: row.version ?? 1 }),
    afterJson: JSON.stringify({ status: nextStatus, endorsedToPartyId: endorsedToPartyId ?? null }),
  });
  });
}
