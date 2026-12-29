import type { DatabaseSync } from 'node:sqlite';
import type { GranularPermission } from '../../src/engine/authorization.ts';
import { jalaliMonthLength, jalaliToIsoDate, todayIsoDate } from '../../src/engine/jalali.ts';
import { toAsciiDigits } from '../../src/engine/persian.ts';
import { formatToman } from '../../src/engine/money.ts';
import { insertAuditLogRow } from '../db.ts';
import { HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { assertActorHolds, enforceSegregationOfDuties, resolveActorAuth, sodAuditJson, type SodException } from './actorAuthorization.ts';
import { runInTransaction } from './transaction.ts';

function genId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function assertTreasuryAccess(db: DatabaseSync, actor: LifecycleActor, permission: GranularPermission): void {
  assertActorHolds(
    db,
    actor,
    [permission],
    'فقط مالک، مدیر سیستم یا حسابدار مجاز به دسترسی به خزانه‌داری و تطبیق بانکی است.'
  );
}

export function getTreasuryOverview(db: DatabaseSync, actor: LifecycleActor) {
  assertTreasuryAccess(db, actor, 'finance.bank_account.read');

  const accounts = (
    db
      .prepare('SELECT * FROM bank_accounts WHERE business_id = ? ORDER BY created_at_iso ASC')
      .all(actor.businessId) as Array<Record<string, unknown>>
  ).map((a) => ({
    id: String(a.id),
    label: String(a.label),
    accountType: String(a.account_type),
    bankName: String(a.bank_name ?? ''),
    ibanOrNumber: String(a.iban_or_number ?? ''),
    openingBalanceRial: Number(a.opening_balance_rial ?? 0),
    active: Number(a.active) === 1,
  }));

  const statements = (
    db
      .prepare('SELECT * FROM bank_statements WHERE business_id = ? ORDER BY tx_date_iso DESC, created_at_iso DESC LIMIT 150')
      .all(actor.businessId) as Array<Record<string, unknown>>
  ).map((s) => {
    let explanation: string[] = [];
    try {
      explanation = JSON.parse(String(s.match_explanation_json || '[]'));
    } catch {
      explanation = [];
    }
    return {
      id: String(s.id),
      bankAccountId: String(s.bank_account_id),
      txDateIso: String(s.tx_date_iso),
      direction: String(s.direction),
      amountRial: Number(s.amount_rial ?? 0),
      referenceNumber: String(s.reference_number ?? ''),
      counterpartyName: String(s.counterparty_name ?? ''),
      description: String(s.description ?? ''),
      status: String(s.status),
      matchedPaymentId: s.matched_payment_id ? String(s.matched_payment_id) : null,
      matchScore: Number(s.match_score ?? 0),
      matchExplanation: explanation,
    };
  });

  const countByStatus = (status: string) =>
    Number(
      (
        db
          .prepare('SELECT COUNT(*) AS c FROM bank_statements WHERE business_id = ? AND status = ?')
          .get(actor.businessId, status) as { c: number }
      ).c
    );
  const unmatchedCount = countByStatus('unmatched');
  const matchedCount = countByStatus('matched');

  return { accounts, statements, unmatchedCount, matchedCount };
}

export function createBankAccountTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: {
    label: string;
    accountType?: 'bank' | 'cash' | 'petty_cash';
    bankName?: string;
    ibanOrNumber?: string;
    openingBalanceRial?: number;
  }
) {
  assertTreasuryAccess(db, actor, 'finance.bank_reconciliation.manage');
  const label = String(params.label ?? '').trim();
  if (label.length < 2) throw new HttpServiceError(400, 'عنوان حساب بانکی/صندوق الزامی است.');

  return runInTransaction(db, () => {
    const id = genId('bnk');
    const nowIso = new Date().toISOString();
    const accountType =
      params.accountType === 'cash' || params.accountType === 'petty_cash'
        ? params.accountType
        : 'bank';
    const openingBalanceRial = Math.max(0, Math.trunc(Number(params.openingBalanceRial) || 0));

    db.prepare(
      `INSERT INTO bank_accounts (
        id, business_id, label, account_type, bank_name, iban_or_number, opening_balance_rial, active, created_at_iso
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
    ).run(
      id,
      actor.businessId,
      label,
      accountType,
      String(params.bankName ?? '').trim(),
      String(params.ibanOrNumber ?? '').trim(),
      openingBalanceRial,
      nowIso
    );

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ایجاد حساب بانکی/صندوق',
      targetType: 'bank_account',
      targetId: id,
      summary: `ثبت حساب «${label}» (${accountType}) با مانده اول‌دوره ${formatToman(openingBalanceRial)}`,
    });

    return { id, label, accountType, openingBalanceRial };
  });
}

function parseStatementIsoDate(value: unknown): string {
  const raw = toAsciiDigits(String(value ?? '')).trim();
  const match = raw.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (!match) throw new HttpServiceError(400, 'تاریخ تراکنش باید شمسی YYYY/MM/DD یا میلادی YYYY-MM-DD باشد.');
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1700) {
    if (month < 1 || month > 12 || day < 1 || day > jalaliMonthLength(year, month)) {
      throw new HttpServiceError(400, 'تاریخ شمسی تراکنش معتبر نیست.');
    }
    return jalaliToIsoDate(year, month, day);
  }
  const iso = `${year.toString().padStart(4, '0')}-${month.toString().padStart(2, '0')}-${day.toString().padStart(2, '0')}`;
  const date = new Date(`${iso}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== iso) {
    throw new HttpServiceError(400, 'تاریخ میلادی تراکنش معتبر نیست.');
  }
  return iso;
}

export function importBankStatementsTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: {
    bankAccountId: string;
    rows: Array<{
      txDateIso?: string;
      direction: 'in' | 'out';
      amountRial: number;
      referenceNumber?: string;
      counterpartyName?: string;
      description?: string;
    }>;
  }
) {
  assertTreasuryAccess(db, actor, 'finance.bank_reconciliation.manage');
  if (!Array.isArray(params.rows) || params.rows.length === 0) {
    throw new HttpServiceError(400, 'حداقل یک ردیف صورت‌حساب بانکی برای ورود الزامی است.');
  }
  if (params.rows.length > 5_000) {
    throw new HttpServiceError(413, 'حداکثر ۵۰۰۰ ردیف در هر ورود صورت‌حساب مجاز است.');
  }

  return runInTransaction(db, () => {
    const acc = db
      .prepare('SELECT id, label, active FROM bank_accounts WHERE id = ? AND business_id = ?')
      .get(params.bankAccountId, actor.businessId) as { id: string; label: string; active: number } | undefined;
    if (!acc || !acc.active) throw new HttpServiceError(404, 'حساب بانکی فعال در این سازمان یافت نشد.');

    const preparedRows = params.rows.map((row, index) => {
      const txDateIso = parseStatementIsoDate(row.txDateIso);
      if (row.direction !== 'in' && row.direction !== 'out') {
        throw new HttpServiceError(400, `جهت تراکنش در ردیف ${index + 1} باید in یا out باشد.`);
      }
      const amountRial = Number(toAsciiDigits(String(row.amountRial ?? '')).replace(/[\s,٬]/g, ''));
      if (!Number.isSafeInteger(amountRial) || amountRial <= 0) {
        throw new HttpServiceError(400, `مبلغ ردیف ${index + 1} باید عدد صحیح مثبت و معتبر باشد.`);
      }
      return {
        txDateIso,
        direction: row.direction,
        amountRial,
        referenceNumber: String(row.referenceNumber ?? '').trim(),
        counterpartyName: String(row.counterpartyName ?? '').trim(),
        description: String(row.description ?? '').trim(),
      };
    });

    // Only the date window covered by the file can contain duplicates.
    let minDate = preparedRows[0].txDateIso;
    let maxDate = preparedRows[0].txDateIso;
    for (const r of preparedRows) {
      if (r.txDateIso < minDate) minDate = r.txDateIso;
      if (r.txDateIso > maxDate) maxDate = r.txDateIso;
    }
    const existing = db.prepare(
      `SELECT id, tx_date_iso, direction, amount_rial, reference_number
       FROM bank_statements
       WHERE business_id = ? AND bank_account_id = ? AND tx_date_iso >= ? AND tx_date_iso <= ?`
    ).all(actor.businessId, acc.id, minDate, maxDate) as Array<{
      id: string; tx_date_iso: string; direction: 'in' | 'out'; amount_rial: number; reference_number: string;
    }>;
    const keyOf = (row: { txDateIso: string; direction: 'in' | 'out'; amountRial: number; referenceNumber: string }) =>
      [row.txDateIso, row.direction, row.amountRial, row.referenceNumber.toLowerCase()].join('|');
    // Occurrence counts: rows without a reference are skipped only as many times as they already exist.
    const keys = new Map<string, number>();
    for (const row of existing) {
      const k = keyOf({
        txDateIso: row.tx_date_iso,
        direction: row.direction,
        amountRial: Number(row.amount_rial),
        referenceNumber: row.reference_number ?? '',
      });
      keys.set(k, (keys.get(k) ?? 0) + 1);
    }
    const stmt = db.prepare(
      `INSERT INTO bank_statements (
        id, business_id, bank_account_id, tx_date_iso, direction, amount_rial,
        reference_number, counterparty_name, description, status, created_at_iso
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unmatched', ?)`
    );

    const insertedIds: string[] = [];
    let duplicatesSkipped = 0;
    const nowIso = new Date().toISOString();
    for (const row of preparedRows) {
      const key = keyOf(row);
      const remaining = keys.get(key) ?? 0;
      if (remaining > 0) {
        duplicatesSkipped++;
        // A reference identifies a transaction, so it never "uses up"; reference-less rows do.
        if (!row.referenceNumber) keys.set(key, remaining - 1);
        continue;
      }
      const id = genId('bst');
      stmt.run(
        id, actor.businessId, acc.id, row.txDateIso, row.direction, row.amountRial,
        row.referenceNumber, row.counterpartyName, row.description, nowIso
      );
      // Referenced rows become known keys (in-file duplicates are skipped); reference-less ones stay countable.
      if (row.referenceNumber) keys.set(key, 1);
      insertedIds.push(id);
    }

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ورود صورت‌حساب بانکی',
      targetType: 'bank_statement',
      targetId: acc.id,
      summary: `ورود ${insertedIds.length} تراکنش به حساب «${acc.label}»؛ ${duplicatesSkipped} تکراری رد شد`,
    });

    return { ok: true, importedCount: insertedIds.length, duplicatesSkipped, ids: insertedIds };
  });
}

function daysBetweenIso(a: string, b: string): number {
  const ms = Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`));
  return Number.isFinite(ms) ? Math.round(ms / 86_400_000) : 999;
}

interface ReconciliationPayment {
  id: string;
  direction: string;
  party_name: string;
  date_iso: string;
  total_amount_rial: number;
  reference_number: string;
  method: string;
  bank_account_label: string;
  created_by_user_id: string | null;
}

interface ReconciliationPlan {
  matches: Array<{ statement: Record<string, unknown>; payment: ReconciliationPayment; score: number; signals: string[] }>;
  unmatched: Array<{ statement: Record<string, unknown>; reasonFa: string }>;
  /** Payments no bank line was found for. */
  leftPayments: ReconciliationPayment[];
  skippedOwnPayments: number;
  sodException: SodException | null;
}

/**
 * Multi-signal bank reconciliation: amount + direction + date proximity + reference number + counterparty.
 * Decides which bank line belongs to which payment and writes nothing, so what the assistant shows
 * and what the reconcile button does come from the same place.
 */
function planBankReconciliation(db: DatabaseSync, actor: LifecycleActor, statementId?: string): ReconciliationPlan {
  const stmts = statementId
    ? (db
        .prepare(`SELECT * FROM bank_statements WHERE business_id = ? AND id = ? AND status = 'unmatched'`)
        .all(actor.businessId, statementId) as Array<Record<string, unknown>>)
    : (db
        .prepare(`SELECT * FROM bank_statements WHERE business_id = ? AND status = 'unmatched' ORDER BY tx_date_iso, id`)
        .all(actor.businessId) as Array<Record<string, unknown>>);

  const alreadyMatchedIds = new Set(
    (
      db
        .prepare(`SELECT matched_payment_id FROM bank_statements WHERE business_id = ? AND status = 'matched' AND matched_payment_id IS NOT NULL`)
        .all(actor.businessId) as Array<{ matched_payment_id: string }>
    ).map((r) => r.matched_payment_id)
  );

  const payments = db
    .prepare(
      `SELECT id, direction, party_name, date_iso, total_amount_rial, reference_number, method, bank_account_label,
              created_by_user_id
       FROM settlement_payments WHERE business_id = ? AND status = 'posted'`
    )
    .all(actor.businessId) as unknown as ReconciliationPayment[];

  // Bucket unmatched-candidate payments by direction + amount so each statement only scores same-amount ones.
  const buckets = new Map<string, typeof payments>();
  for (const p of payments) {
    if (alreadyMatchedIds.has(p.id)) continue;
    const k = `${p.direction}|${p.total_amount_rial}`;
    const list = buckets.get(k);
    if (list) list.push(p);
    else buckets.set(k, [p]);
  }

  // Statement -> account link: payments only carry a free-text account label and a method.
  const accountsById = new Map<string, { label: string; type: string }>();
  const accountLabels = new Set<string>();
  for (const a of db
    .prepare('SELECT id, label, account_type FROM bank_accounts WHERE business_id = ?')
    .all(actor.businessId) as Array<{ id: string; label: string; account_type: string }>) {
    accountsById.set(a.id, { label: String(a.label).trim().toLowerCase(), type: a.account_type });
    accountLabels.add(String(a.label).trim().toLowerCase());
  }
  const compatibleWithAccount = (
    p: { method: string; bank_account_label: string },
    account: { label: string; type: string } | undefined
  ): boolean => {
    if (!account) return true;
    // A cash payment never appears on a bank statement; a cash box only sees cash/mixed.
    if (account.type === 'bank' && p.method === 'cash') return false;
    if (account.type !== 'bank' && p.method !== 'cash' && p.method !== 'mixed') return false;
    // Only exclude on label when it clearly names a DIFFERENT known account.
    const pLabel = String(p.bank_account_label ?? '').trim().toLowerCase();
    if (pLabel && pLabel !== account.label && accountLabels.has(pLabel)) return false;
    return true;
  };

  const auth = resolveActorAuth(db, actor);
  const matches: ReconciliationPlan['matches'] = [];
  const unmatched: ReconciliationPlan['unmatched'] = [];
  let sodException: SodException | null = null;
  let skippedOwnPayments = 0;

  for (const s of stmts) {
    const sDir = String(s.direction) === 'out' ? 'pay' : 'receive';
    const sAmt = Number(s.amount_rial);
    const sDate = String(s.tx_date_iso);
    const sRef = String(s.reference_number ?? '').trim().toLowerCase();
    const sCp = `${String(s.counterparty_name ?? '')} ${String(s.description ?? '')}`.toLowerCase();

    let best: { payment: ReconciliationPayment; score: number; signals: string[]; dayDiff: number } | null = null;
    let sameAmountSeen = false;
    const account = accountsById.get(String(s.bank_account_id));

    for (const p of buckets.get(`${sDir}|${sAmt}`) ?? []) {
      if (alreadyMatchedIds.has(p.id)) continue;
      if (!compatibleWithAccount(p, account)) continue;
      sameAmountSeen = true;

      let score = 40;
      const signals: string[] = ['تطابق مبلغ و جهت تراکنش (+۴۰)'];

      const dayDiff = daysBetweenIso(sDate, p.date_iso);
      if (dayDiff === 0) {
        score += 25;
        signals.push('تطابق دقیق تاریخ (+۲۵)');
      } else if (dayDiff <= 3) {
        score += 15;
        signals.push(`نزدیکی تاریخ (${dayDiff} روز) (+۱۵)`);
      }

      const pRef = String(p.reference_number ?? '').trim().toLowerCase();
      if (sRef && pRef && (sRef === pRef || sRef.includes(pRef) || pRef.includes(sRef))) {
        score += 25;
        signals.push('تطابق شماره پیگیری/مرجع (+۲۵)');
      }

      const pName = String(p.party_name ?? '').trim().toLowerCase();
      if (pName && sCp.includes(pName)) {
        score += 10;
        signals.push('تطابق نام طرف‌حساب (+۱۰)');
      }

      // Deterministic tie-break: highest score, then closest date, then lowest id.
      if (
        score >= 55 &&
        (!best ||
          score > best.score ||
          (score === best.score &&
            (dayDiff < best.dayDiff || (dayDiff === best.dayDiff && p.id < best.payment.id))))
      ) {
        best = { payment: p, score, signals, dayDiff };
      }
    }

    if (best) {
      // Confirming a match is an approval of the payment behind it, so its recorder leaves it to someone else.
      try {
        const exception = enforceSegregationOfDuties(db, actor, auth, {
          action: 'treasury.reconciliation.approve',
          creatorUserId: best.payment.created_by_user_id,
          amountRial: sAmt,
        });
        sodException ??= exception;
      } catch (err) {
        if (!(err instanceof HttpServiceError)) throw err;
        skippedOwnPayments += 1;
        unmatched.push({ statement: s, reasonFa: 'پرداخت متناظر را خود شما ثبت کرده‌اید؛ تأیید آن با نفر دوم است.' });
        continue;
      }
      alreadyMatchedIds.add(best.payment.id);
      matches.push({ statement: s, payment: best.payment, score: best.score, signals: best.signals });
    } else {
      unmatched.push({
        statement: s,
        reasonFa: sameAmountSeen
          ? 'پرداختی با همین مبلغ هست، ولی تاریخ دور است و شمارهٔ مرجع یا نام طرف‌حساب هم کافی نیست.'
          : 'پرداخت یا دریافت آزادی با همین مبلغ و جهت در این حساب ثبت نشده است.',
      });
    }
  }

  return {
    matches,
    unmatched,
    leftPayments: payments.filter((p) => !alreadyMatchedIds.has(p.id)),
    skippedOwnPayments,
    sodException,
  };
}

/** What reconciling now would do, with the reason for each line. Writes nothing. */
export function previewBankReconciliation(db: DatabaseSync, actor: LifecycleActor) {
  assertTreasuryAccess(db, actor, 'finance.bank_reconciliation.manage');
  const plan = planBankReconciliation(db, actor);
  const line = (s: Record<string, unknown>) => ({
    statementId: String(s.id),
    dateIso: String(s.tx_date_iso),
    direction: String(s.direction) === 'out' ? ('out' as const) : ('in' as const),
    amountRial: Number(s.amount_rial),
    referenceNumber: String(s.reference_number ?? ''),
    counterpartyName: String(s.counterparty_name ?? ''),
    description: String(s.description ?? ''),
  });
  const paymentLine = (p: ReconciliationPayment) => ({
    id: p.id,
    partyName: p.party_name,
    dateIso: p.date_iso,
    direction: p.direction === 'pay' ? ('out' as const) : ('in' as const),
    amountRial: Number(p.total_amount_rial),
    referenceNumber: String(p.reference_number ?? ''),
  });
  return {
    matches: plan.matches.map((m) => ({ ...line(m.statement), payment: paymentLine(m.payment), score: m.score, signals: m.signals })),
    matchedAmountRial: plan.matches.reduce((sum, m) => sum + Number(m.statement.amount_rial), 0),
    unmatchedStatements: plan.unmatched.map((u) => ({ ...line(u.statement), reasonFa: u.reasonFa })),
    unmatchedPayments: plan.leftPayments.filter((p) => p.method !== 'cash').map(paymentLine),
    skippedOwnPayments: plan.skippedOwnPayments,
  };
}

/** Reconciles the bank lines that are not matched yet, and records who did it. */
export function runMultiSignalReconciliationTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params?: { statementId?: string }
) {
  assertTreasuryAccess(db, actor, 'finance.bank_reconciliation.manage');
  return runInTransaction(db, () => {
    const { matches, skippedOwnPayments, sodException } = planBankReconciliation(db, actor, params?.statementId);
    const nowIso = new Date().toISOString();
    const markMatched = db.prepare(
      `UPDATE bank_statements
       SET status = 'matched', matched_payment_id = ?, match_score = ?,
           match_explanation_json = ?, reconciled_by_user_id = ?, reconciled_at_iso = ?
       WHERE id = ? AND business_id = ?`
    );
    const matchedResults = matches.map((m) => {
      const statementId = String(m.statement.id);
      markMatched.run(m.payment.id, m.score, JSON.stringify(m.signals), actor.userId, nowIso, statementId, actor.businessId);
      return { statementId, paymentId: m.payment.id, score: m.score, signals: m.signals };
    });

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'تطبیق چندسیگناله صورت‌حساب بانکی',
      targetType: 'bank_reconciliation',
      targetId: actor.businessId,
      summary: `${matchedResults.length} تراکنش با بررسی چندسیگناله تطبیق داده شد${
        skippedOwnPayments > 0 ? `؛ ${skippedOwnPayments} مورد به‌خاطر تفکیک وظایف برای نفر دوم ماند` : ''
      }`,
      afterJson: sodAuditJson(sodException),
    });

    return { ok: true, matchedCount: matchedResults.length, matches: matchedResults, skippedOwnPayments };
  });
}

export function reverseStatementMatchTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  statementId: string
) {
  assertTreasuryAccess(db, actor, 'finance.bank_reconciliation.manage');
  return runInTransaction(db, () => {
    const row = db
      .prepare('SELECT id, status FROM bank_statements WHERE id = ? AND business_id = ?')
      .get(statementId, actor.businessId) as { id: string; status: string } | undefined;
    if (!row) throw new HttpServiceError(404, 'ردیف صورت‌حساب یافت نشد.');
    if (row.status !== 'matched') throw new HttpServiceError(400, 'این ردیف در وضعیت تطبیق‌شده نیست.');

    db.prepare(
      `UPDATE bank_statements
       SET status = 'unmatched', matched_payment_id = NULL, match_score = 0,
           match_explanation_json = '[]', reconciled_by_user_id = NULL, reconciled_at_iso = NULL
       WHERE id = ? AND business_id = ?`
    ).run(row.id, actor.businessId);

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'لغو تطبیق صورت‌حساب بانکی',
      targetType: 'bank_statement',
      targetId: row.id,
      summary: 'تطبیق بانکی با ثبت سابقه به حالت تطبیق‌نشده برگشت',
    });

    return { ok: true, id: row.id, status: 'unmatched' };
  });
}
