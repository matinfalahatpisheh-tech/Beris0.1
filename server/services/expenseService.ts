import type { DatabaseSync } from 'node:sqlite';
import { assertPeriodNotLocked, generateJournalForExpense } from '../../src/engine/accounting.ts';
import { formatToman } from '../../src/engine/money.ts';
import type { ExpenseRecord } from '../../src/engine/types.ts';
import { insertAuditLogRow } from '../db.ts';
import { assertActorAmountLimit, resolveActorAuth } from './actorAuthorization.ts';
import { getBusinessRecord, HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { runInTransaction } from './transaction.ts';

export interface CreateExpenseInput {
  title: unknown;
  category?: unknown;
  amountRial: number;
  paymentSource?: unknown;
  dateIso: unknown;
  notes?: unknown;
}

/** Records a confirmed expense with its journal entry. */
export function createExpenseTx(db: DatabaseSync, s: LifecycleActor, input: CreateExpenseInput): ExpenseRecord {
  const { title, category = 'عمومی', paymentSource = 'cash', dateIso, notes = '' } = input;
  const amt = input.amountRial;
  if (!title || !Number.isSafeInteger(amt) || amt <= 0) {
    throw new HttpServiceError(400, 'عنوان و مبلغ صحیح (ریال) برای هزینه الزامی است.');
  }
  return runInTransaction(db, () => {
  assertActorAmountLimit(resolveActorAuth(db, s), amt);
  assertPeriodNotLocked(String(dateIso), getBusinessRecord(db, s.businessId).settings.lockedUntilIso);
  const nowIso = new Date().toISOString();
  const expense: ExpenseRecord = {
    id: `exp_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    businessId: s.businessId,
    title: String(title).trim(),
    category: String(category).trim(),
    amountRial: amt,
    paymentSource: paymentSource === 'bank' ? 'bank' : 'cash',
    dateIso: String(dateIso),
    status: 'confirmed',
    notes: String(notes),
    createdAt: nowIso,
  };
  db.prepare(
    `INSERT INTO expenses (id, business_id, title, category, amount_rial, payment_source, date_iso, status, notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    expense.id,
    expense.businessId,
    expense.title,
    expense.category,
    expense.amountRial,
    expense.paymentSource,
    expense.dateIso,
    expense.status,
    expense.notes ?? '',
    expense.createdAt
  );
  const journal = generateJournalForExpense(expense, s.userId, nowIso);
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
    action: 'ثبت هزینه',
    targetType: 'expense',
    targetId: expense.id,
    summary: `هزینه «${expense.title}» به مبلغ ${formatToman(expense.amountRial)}`,
    afterJson: JSON.stringify(expense),
  });
    return expense;
  });
}
