import type { DatabaseSync } from 'node:sqlite';
import {
  ACCOUNT_NAMES,
  assertJournalBalanced,
  computeReturnOffsets,
  createReversalJournal,
  type ReturnOffsetInvoice,
} from '../../src/engine/accounting.ts';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import { formatToman } from '../../src/engine/money.ts';
import type { AccountCode, JournalEntry, JournalLine } from '../../src/engine/types.ts';
import { insertAuditLogRow } from '../db.ts';
import {
  assertActorAmountLimit,
  assertActorPermission,
  enforceSegregationOfDuties,
  sodAuditJson,
} from './actorAuthorization.ts';
import { cancelLinkedChequesTx, insertPaymentChequeTx, requireChequeDetails } from './checkLedgerService.ts';
import { HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { assertPostingDateOpen } from './periodLock.ts';
import { runInTransaction } from './transaction.ts';

export type PaymentInstrumentKind = 'cash' | 'bank_transfer' | 'card_pos' | 'cheque';

export interface PaymentInstrument {
  kind: PaymentInstrumentKind;
  amountRial: number;
  referenceNumber?: string;
  bankAccountLabel?: string;
  /** The next four identify the cheque and are required for `cheque`. */
  sayadId?: string;
  serialNumber?: string;
  bankName?: string;
  dueDateIso?: string;
}

export interface InvoiceAllocationInput {
  invoiceId: string;
  amountRial: number;
}

function genId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}


/**
 * What linked sale returns take off open balances (see `computeReturnOffsets`): for the whole business,
 * or only for one sale and its returns.
 */
function loadReturnOffsets(db: DatabaseSync, businessId: string, scope?: { saleId: string; partyId: string }): Map<string, number> {
  const returnRows = db
    .prepare(
      `SELECT id, data_json FROM invoices
       WHERE business_id = ? AND type = 'sale_return' AND status = 'confirmed' ${scope ? 'AND party_id = ?' : ''}
         AND json_valid(data_json) AND json_extract(data_json, '$.originalInvoiceId') ${scope ? '= ?' : 'IS NOT NULL'}`
    )
    .all(...(scope ? [businessId, scope.partyId, scope.saleId] : [businessId])) as Array<{ id: string; data_json: string }>;
  if (returnRows.length === 0) return new Map();

  const toInvoice = (row: { data_json: string }, status: string): ReturnOffsetInvoice => {
    const data = JSON.parse(row.data_json) as ReturnOffsetInvoice & Record<string, unknown>;
    const upfront = Number(data.paidCashRial ?? 0) + Number(data.paidBankRial ?? 0) + Number(data.paidCheckRial ?? 0);
    return { ...data, status: status as ReturnOffsetInvoice['status'], remainingCreditRial: Number(data.grandTotalRial ?? 0) - upfront };
  };
  const invoices = returnRows.map((row) => toInvoice(row, 'confirmed'));
  const saleIds = [...new Set(invoices.map((r) => String(r.originalInvoiceId)))];
  const settled = new Map<string, number>();
  const ids = [...saleIds, ...invoices.map((r) => r.id)];
  for (let i = 0; i < ids.length; i += 400) {
    const chunk = ids.slice(i, i + 400);
    const marks = chunk.map(() => '?').join(', ');
    for (const row of db
      .prepare(`SELECT id, status, data_json FROM invoices WHERE business_id = ? AND type = 'sale' AND json_valid(data_json) AND id IN (${marks})`)
      .all(businessId, ...chunk) as Array<{ id: string; status: string; data_json: string }>) {
      invoices.push(toInvoice(row, row.status));
    }
    for (const row of db
      .prepare(
        `SELECT invoice_id, SUM(allocated_amount_rial) AS total FROM settlement_allocations
         WHERE business_id = ? AND status = 'active' AND invoice_id IN (${marks}) GROUP BY invoice_id`
      )
      .all(businessId, ...chunk) as Array<{ invoice_id: string; total: number }>) {
      settled.set(row.invoice_id, Number(row.total));
    }
  }
  return computeReturnOffsets(invoices, (id) => settled.get(id) ?? 0);
}

/**
 * Computes authoritative outstanding balance of an invoice from:
 * grand_total_rial - (upfront paid_cash + paid_bank + paid_check) - SUM(active settlement_allocations),
 * less what a return credited against a sale covers of it.
 */
export function computeInvoiceOutstandingRial(
  db: DatabaseSync,
  businessId: string,
  invoiceId: string
): {
  invoiceId: string;
  number: string;
  type: string;
  grandTotalRial: number;
  upfrontPaidRial: number;
  allocatedRial: number;
  outstandingRial: number;
} {
  const inv = db
    .prepare(
      `SELECT id, number, type, party_id, data_json
       FROM invoices WHERE id = ? AND business_id = ?`
    )
    .get(invoiceId, businessId) as
    | {
        id: string;
        number: string;
        type: string;
        party_id: string;
        data_json: string;
      }
    | undefined;
  if (!inv) {
    throw new HttpServiceError(404, 'فاکتور یافت نشد.');
  }

  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(inv.data_json || '{}');
  } catch {
    data = {};
  }

  const allocRow = db
    .prepare(
      `SELECT COALESCE(SUM(allocated_amount_rial), 0) as total
       FROM settlement_allocations
       WHERE business_id = ? AND invoice_id = ? AND status = 'active'`
    )
    .get(businessId, invoiceId) as { total: number };

  const grandTotalRial = Number(data.grandTotalRial ?? 0);
  const upfrontPaidRial =
    Number(data.paidCashRial ?? 0) +
    Number(data.paidBankRial ?? 0) +
    Number(data.paidCheckRial ?? 0);
  const allocatedRial = Number(allocRow.total ?? 0);
  const saleId = inv.type === 'sale' ? inv.id : inv.type === 'sale_return' && data.originalInvoiceId ? String(data.originalInvoiceId) : null;
  const returnOffsetRial = saleId ? (loadReturnOffsets(db, businessId, { saleId, partyId: inv.party_id }).get(inv.id) ?? 0) : 0;
  const outstandingRial = Math.max(0, grandTotalRial - upfrontPaidRial - allocatedRial - returnOffsetRial);

  return {
    invoiceId: inv.id,
    number: inv.number,
    type: inv.type,
    grandTotalRial,
    upfrontPaidRial,
    allocatedRial,
    outstandingRial,
  };
}

export function getSettlementOverview(db: DatabaseSync, actor: LifecycleActor) {
  const auth = assertActorPermission(db, actor, 'finance.settlement.read', {}, 'مجوز مشاهده تسویه مالی را ندارید.');
  const canReverse = auth.permissions.includes('finance.settlement.reverse');

  const payments = db
    .prepare('SELECT * FROM settlement_payments WHERE business_id = ? ORDER BY created_at_iso DESC LIMIT 100')
    .all(actor.businessId) as Array<Record<string, unknown>>;

  // One set-based query for the allocations of all listed payments.
  const allocsByPayment = new Map<
    string,
    Array<{ id: string; invoice_id: string; allocated_amount_rial: number; status: string }>
  >();
  if (payments.length > 0) {
    const allocRows = db
      .prepare(
        `SELECT id, payment_id, invoice_id, allocated_amount_rial, status
         FROM settlement_allocations
         WHERE business_id = ? AND payment_id IN (${payments.map(() => '?').join(',')})`
      )
      .all(actor.businessId, ...payments.map((p) => String(p.id))) as Array<{
      id: string;
      payment_id: string;
      invoice_id: string;
      allocated_amount_rial: number;
      status: string;
    }>;
    for (const a of allocRows) {
      const list = allocsByPayment.get(a.payment_id) ?? [];
      list.push(a);
      allocsByPayment.set(a.payment_id, list);
    }
  }

  const paymentViews = payments.map((p) => {
    const pid = String(p.id);
    const allocs = allocsByPayment.get(pid) ?? [];

    let instruments: PaymentInstrument[] = [];
    try {
      instruments = JSON.parse(String(p.instruments_json || '[]'));
    } catch {
      instruments = [];
    }

    return {
      id: pid,
      direction: String(p.direction),
      partyId: String(p.party_id),
      partyName: String(p.party_name),
      dateIso: String(p.date_iso),
      method: String(p.method),
      totalAmountRial: Number(p.total_amount_rial),
      allocatedAmountRial: Number(p.allocated_amount_rial),
      unallocatedAmountRial: Number(p.unallocated_amount_rial),
      referenceNumber: String(p.reference_number ?? ''),
      bankAccountLabel: String(p.bank_account_label ?? ''),
      instruments,
      status: String(p.status),
      journalEntryId: p.journal_entry_id ? String(p.journal_entry_id) : null,
      notes: String(p.notes ?? ''),
      allocations: allocs.map((a) => ({
        id: a.id,
        invoiceId: a.invoice_id,
        allocatedAmountRial: a.allocated_amount_rial,
        status: a.status,
      })),
      createdAtIso: String(p.created_at_iso),
    };
  });

  // Authoritative open invoices with remaining balance
  // Set-based: allocation sums via GROUP BY, outstanding filter applied BEFORE the limit.
  const invoiceRows = db
    .prepare(
      `SELECT id, number, type, party_id, party_name, issue_date_iso, grand, upfront, allocated
       FROM (
         SELECT i.id, i.number, i.type, i.party_id, i.party_name, i.issue_date_iso,
           CASE WHEN json_valid(i.data_json) THEN COALESCE(json_extract(i.data_json, '$.grandTotalRial'), 0) ELSE 0 END AS grand,
           CASE WHEN json_valid(i.data_json) THEN
             COALESCE(json_extract(i.data_json, '$.paidCashRial'), 0) +
             COALESCE(json_extract(i.data_json, '$.paidBankRial'), 0) +
             COALESCE(json_extract(i.data_json, '$.paidCheckRial'), 0)
           ELSE 0 END AS upfront,
           COALESCE(a.total, 0) AS allocated
         FROM invoices i
         LEFT JOIN (
           SELECT invoice_id, SUM(allocated_amount_rial) AS total
           FROM settlement_allocations
           WHERE business_id = ? AND status = 'active'
           GROUP BY invoice_id
         ) a ON a.invoice_id = i.id
         WHERE i.business_id = ? AND i.status = 'confirmed'
       )
       WHERE grand - upfront - allocated > 0
       ORDER BY issue_date_iso DESC`
    )
    .all(actor.businessId, actor.businessId) as Array<{
    id: string;
    number: string;
    type: string;
    party_id: string;
    party_name: string;
    issue_date_iso: string;
    grand: number;
    upfront: number;
    allocated: number;
  }>;

  // A return credited against a sale covers part of it; what is covered is open on neither of the two.
  const returnOffsets = loadReturnOffsets(db, actor.businessId);
  const openInvoices = invoiceRows
    .map((inv) => {
      const grandTotalRial = Number(inv.grand ?? 0);
      const upfrontPaidRial = Number(inv.upfront ?? 0);
      const allocatedRial = Number(inv.allocated ?? 0);
      return {
        invoiceId: inv.id,
        number: inv.number,
        type: inv.type,
        grandTotalRial,
        upfrontPaidRial,
        allocatedRial,
        outstandingRial: Math.max(0, grandTotalRial - upfrontPaidRial - allocatedRial - (returnOffsets.get(inv.id) ?? 0)),
        partyId: inv.party_id,
        partyName: inv.party_name,
        issueDateIso: inv.issue_date_iso,
      };
    })
    .filter((inv) => inv.outstandingRial > 0)
    .slice(0, 120);

  return { payments: paymentViews, openInvoices, canReverse };
}

/**
 * Records an independent customer receipt or supplier payment with single or MIXED payment instruments
 * and optional multi-invoice allocations. Enforces balanced double-entry journal & integer Rial sums.
 */
export function createMixedSettlementTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: {
    direction: 'receive' | 'pay';
    partyId: string;
    dateIso?: string;
    instruments: PaymentInstrument[];
    allocations?: InvoiceAllocationInput[];
    referenceNumber?: string;
    bankAccountLabel?: string;
    notes?: string;
  }
) {
  const auth = assertActorPermission(db, actor, 'finance.settlement.create', {}, 'مجوز ثبت دریافت یا پرداخت وجه را ندارید.');
  const dateIso = params.dateIso || todayIsoDate();
  assertPostingDateOpen(db, actor.businessId, dateIso);

  if (!Array.isArray(params.instruments) || params.instruments.length === 0) {
    throw new HttpServiceError(400, 'حداقل یک روش پرداخت (نقد، بانکی، کارتخوان یا چک) الزامی است.');
  }

  const validKinds = new Set<PaymentInstrumentKind>(['cash', 'bank_transfer', 'card_pos', 'cheque']);
  const cleanInstruments: PaymentInstrument[] = params.instruments.map((inst) => {
    const amountRial = Math.trunc(Number(inst.amountRial));
    if (!validKinds.has(inst.kind) || !Number.isSafeInteger(amountRial) || amountRial <= 0) {
      throw new HttpServiceError(400, 'نوع ابزار پرداخت یا مبلغ آن نامعتبر است.');
    }
    return {
      kind: inst.kind,
      amountRial,
      referenceNumber: inst.referenceNumber ? String(inst.referenceNumber).trim() : undefined,
      bankAccountLabel: inst.bankAccountLabel ? String(inst.bankAccountLabel).trim() : undefined,
      ...(inst.kind === 'cheque' ? requireChequeDetails(inst) : {}),
    };
  });

  const totalAmountRial = cleanInstruments.reduce((s, i) => s + i.amountRial, 0);
  assertActorAmountLimit(auth, totalAmountRial);
  const method =
    new Set(cleanInstruments.map((i) => i.kind)).size > 1 ? 'mixed' : cleanInstruments[0].kind;

  return runInTransaction(db, () => {
    const party = db
      .prepare('SELECT id, name FROM parties WHERE id = ? AND business_id = ?')
      .get(String(params.partyId), actor.businessId) as { id: string; name: string } | undefined;
    if (!party) throw new HttpServiceError(404, 'طرف‌حساب یافت نشد.');

    // Validate invoice allocations
    const cleanAllocations: InvoiceAllocationInput[] = [];
    let allocatedAmountRial = 0;
    const seenInv = new Set<string>();

    if (params.allocations != null && !Array.isArray(params.allocations)) {
      throw new HttpServiceError(400, 'فهرست تخصیص فاکتورها معتبر نیست.');
    }
    for (const al of params.allocations ?? []) {
      const amountRial = Math.trunc(Number(al?.amountRial));
      // Skipping such a row would post the money with no invoice while the person believes it is settled.
      if (!al?.invoiceId || typeof al.invoiceId !== 'string' || !Number.isSafeInteger(amountRial) || amountRial <= 0) {
        throw new HttpServiceError(400, 'یکی از ردیف‌های تخصیص فاکتور یا مبلغ معتبر ندارد؛ مبلغ تخصیص باید عدد صحیح بزرگ‌تر از صفر باشد.');
      }
      if (seenInv.has(al.invoiceId)) {
        throw new HttpServiceError(400, 'یک فاکتور نمی‌تواند دوبار در تخصیص یک پرداخت تکرار شود.');
      }
      seenInv.add(al.invoiceId);

      const bal = computeInvoiceOutstandingRial(db, actor.businessId, al.invoiceId);
      const invMeta = db
        .prepare('SELECT status, party_id FROM invoices WHERE id = ? AND business_id = ?')
        .get(al.invoiceId, actor.businessId) as { status: string; party_id: string } | undefined;
      if (!invMeta || invMeta.status !== 'confirmed') {
        throw new HttpServiceError(
          400,
          `فاکتور ${bal.number} تأیید‌شده نیست و امکان تخصیص پرداخت به آن وجود ندارد.`
        );
      }
      if (invMeta.party_id !== party.id) {
        throw new HttpServiceError(400, `فاکتور ${bal.number} متعلق به طرف‌حساب این پرداخت نیست.`);
      }
      const allowedTypes =
        params.direction === 'receive' ? ['sale', 'purchase_return'] : ['purchase', 'sale_return'];
      if (!allowedTypes.includes(bal.type)) {
        throw new HttpServiceError(
          400,
          `نوع فاکتور ${bal.number} با جهت این پرداخت (${params.direction === 'receive' ? 'دریافت' : 'پرداخت'}) سازگار نیست.`
        );
      }
      if (amountRial > bal.outstandingRial) {
        throw new HttpServiceError(
          400,
          `مبلغ تخصیص‌یافته (${formatToman(amountRial)}) بیشتر از مانده فاکتور ${bal.number} (${formatToman(bal.outstandingRial)}) است.`
        );
      }
      cleanAllocations.push({ invoiceId: al.invoiceId, amountRial });
      allocatedAmountRial += amountRial;
    }

    if (allocatedAmountRial > totalAmountRial) {
      throw new HttpServiceError(400, 'مجموع مبلغ تخصیص‌یافته به فاکتورها نباید از مبلغ کل پرداخت بیشتر باشد.');
    }

    const unallocatedAmountRial = totalAmountRial - allocatedAmountRial;
    const paymentId = genId('spay');
    const nowIso = new Date().toISOString();

    // Build deterministic balanced double-entry journal for mixed payment instruments
    const instrumentBuckets = new Map<AccountCode, number>();
    for (const inst of cleanInstruments) {
      const acc: AccountCode =
        inst.kind === 'cash'
          ? '1010'
          : inst.kind === 'cheque'
            ? params.direction === 'receive'
              ? '1120'
              : '2120'
            : '1020';
      instrumentBuckets.set(acc, (instrumentBuckets.get(acc) ?? 0) + inst.amountRial);
    }

    const lines: JournalLine[] = [];
    if (params.direction === 'receive') {
      for (const [acc, amt] of instrumentBuckets.entries()) {
        lines.push({
          accountCode: acc,
          accountName: ACCOUNT_NAMES[acc],
          ...(acc === '1120' ? { partyId: party.id } : {}),
          debitRial: amt,
          creditRial: 0,
        });
      }
      lines.push({
        accountCode: '1100',
        accountName: ACCOUNT_NAMES['1100'],
        partyId: party.id,
        debitRial: 0,
        creditRial: totalAmountRial,
      });
    } else {
      lines.push({
        accountCode: '2100',
        accountName: ACCOUNT_NAMES['2100'],
        partyId: party.id,
        debitRial: totalAmountRial,
        creditRial: 0,
      });
      for (const [acc, amt] of instrumentBuckets.entries()) {
        lines.push({
          accountCode: acc,
          accountName: ACCOUNT_NAMES[acc],
          ...(acc === '2120' ? { partyId: party.id } : {}),
          debitRial: 0,
          creditRial: amt,
        });
      }
    }
    assertJournalBalanced(lines);

    const journalId = `jrn_spay_${paymentId}`;
    db.prepare(
      `INSERT INTO journal_entries (
        id, business_id, date_iso, reference_type, reference_id, description,
        lines_json, created_by, created_at, is_reversal, reverses_entry_id
      ) VALUES (?, ?, ?, 'settlement_payment', ?, ?, ?, ?, ?, 0, NULL)`
    ).run(
      journalId,
      actor.businessId,
      dateIso,
      paymentId,
      `${params.direction === 'receive' ? 'دریافت' : 'پرداخت'} ${method === 'mixed' ? 'ترکیبی' : method} — ${party.name}`,
      JSON.stringify(lines),
      actor.userId,
      nowIso
    );

    db.prepare(
      `INSERT INTO settlement_payments (
        id, business_id, direction, party_id, party_name, date_iso, method,
        total_amount_rial, allocated_amount_rial, unallocated_amount_rial,
        reference_number, bank_account_label, instruments_json, journal_entry_id,
        status, reverses_payment_id, notes, created_by_user_id, created_at_iso, updated_at_iso
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', NULL, ?, ?, ?, ?)`
    ).run(
      paymentId,
      actor.businessId,
      params.direction,
      party.id,
      party.name,
      dateIso,
      method,
      totalAmountRial,
      allocatedAmountRial,
      unallocatedAmountRial,
      String(params.referenceNumber ?? '').trim(),
      String(params.bankAccountLabel ?? '').trim(),
      JSON.stringify(cleanInstruments),
      journalId,
      String(params.notes ?? '').trim(),
      actor.userId,
      nowIso,
      nowIso
    );

    const insAlloc = db.prepare(
      `INSERT INTO settlement_allocations (id, business_id, payment_id, invoice_id, allocated_amount_rial, status, created_at_iso)
       VALUES (?, ?, ?, ?, ?, 'active', ?)`
    );
    for (const al of cleanAllocations) {
      insAlloc.run(genId('sal'), actor.businessId, paymentId, al.invoiceId, al.amountRial, nowIso);
    }

    for (const inst of cleanInstruments) {
      if (inst.kind !== 'cheque') continue;
      insertPaymentChequeTx(db, actor, {
        direction: params.direction === 'receive' ? 'receivable' : 'payable',
        partyId: party.id,
        partyName: party.name,
        amountRial: inst.amountRial,
        issueDateIso: dateIso,
        cheque: inst,
        settlementPaymentId: paymentId,
        documentLabel: 'سند تسویه',
      });
    }

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ثبت سند تسویه و تخصیص فاکتور',
      targetType: 'settlement_payment',
      targetId: paymentId,
      summary: `${params.direction === 'receive' ? 'دریافت از' : 'پرداخت به'} «${party.name}»: کل ${formatToman(totalAmountRial)}، تخصیص‌یافته ${formatToman(allocatedAmountRial)}، اعتبار آزاد ${formatToman(unallocatedAmountRial)}`,
    });

    return {
      id: paymentId,
      direction: params.direction,
      partyId: party.id,
      partyName: party.name,
      method,
      totalAmountRial,
      allocatedAmountRial,
      unallocatedAmountRial,
      journalEntryId: journalId,
      allocations: cleanAllocations,
    };
  });
}

/** The simple receipt/payment form: one amount for a party, applied to its oldest open invoices first. */
export function recordPartySettlementTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: {
    partyId: string;
    direction: 'receive' | 'pay';
    channel: 'cash' | 'bank';
    amountRial: number;
    dateIso?: string;
    notes?: string;
  }
) {
  return runInTransaction(db, () => {
    const types = params.direction === 'receive' ? ['sale', 'purchase_return'] : ['purchase', 'sale_return'];
    const invoices = db
      .prepare(
        `SELECT id FROM invoices
         WHERE business_id = ? AND party_id = ? AND status = 'confirmed' AND type IN (?, ?)
         ORDER BY due_date_iso ASC, issue_date_iso ASC, created_at ASC`
      )
      .all(actor.businessId, params.partyId, ...types) as Array<{ id: string }>;
    const allocations: InvoiceAllocationInput[] = [];
    let left = params.amountRial;
    for (const { id } of invoices) {
      if (left <= 0) break;
      const amountRial = Math.min(left, computeInvoiceOutstandingRial(db, actor.businessId, id).outstandingRial);
      if (amountRial <= 0) continue;
      allocations.push({ invoiceId: id, amountRial });
      left -= amountRial;
    }
    return createMixedSettlementTx(db, actor, {
      direction: params.direction,
      partyId: params.partyId,
      dateIso: params.dateIso,
      instruments: [{ kind: params.channel === 'cash' ? 'cash' : 'bank_transfer', amountRial: params.amountRial }],
      allocations,
      notes: params.notes,
    });
  });
}

/**
 * Reverses a posted settlement payment atomically:
 * - Marks payment & all its invoice allocations as 'reversed'
 * - Inserts a balanced reversing journal entry linked to the original
 * - Writes an immutable audit log entry
 */
export function reverseSettlementPaymentTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: { paymentId: string; reason: string }
) {
  const auth = assertActorPermission(
    db, actor, 'finance.settlement.reverse', {}, 'فقط مالک، مدیر سیستم یا حسابدار مجاز به برگردان سند تسویه است.'
  );
  const reason = String(params.reason ?? '').trim();
  if (reason.length < 3) {
    throw new HttpServiceError(400, 'ثبت دلیل برگردان سند تسویه الزامی است.');
  }

  return runInTransaction(db, () => {
    const pay = db
      .prepare('SELECT * FROM settlement_payments WHERE id = ? AND business_id = ?')
      .get(params.paymentId, actor.businessId) as
      | {
          id: string;
          status: string;
          party_name: string;
          journal_entry_id: string | null;
          created_by_user_id: string | null;
          total_amount_rial: number;
        }
      | undefined;
    if (!pay) throw new HttpServiceError(404, 'سند تسویه یافت نشد.');
    assertActorAmountLimit(auth, Number(pay.total_amount_rial), { alone: false });
    const sodException = enforceSegregationOfDuties(db, actor, auth, {
      action: 'finance.payment.approve',
      creatorUserId: pay.created_by_user_id,
      amountRial: Number(pay.total_amount_rial),
    });
    if (pay.status === 'reversed') {
      throw new HttpServiceError(400, 'این سند تسویه قبلاً برگردان شده است.');
    }

    const nowIso = new Date().toISOString();
    const dateIso = todayIsoDate();
    assertPostingDateOpen(db, actor.businessId, dateIso);

    cancelLinkedChequesTx(db, actor, { settlementPaymentId: pay.id }, dateIso);

    let reversalJournalId: string | null = null;
    if (pay.journal_entry_id) {
      const origRow = db
        .prepare('SELECT * FROM journal_entries WHERE id = ? AND business_id = ?')
        .get(pay.journal_entry_id, actor.businessId) as
        | {
            id: string;
            business_id: string;
            date_iso: string;
            reference_type: string;
            reference_id: string;
            description: string;
            lines_json: string;
            created_by: string;
            created_at: string;
          }
        | undefined;
      if (origRow) {
        const origEntry: JournalEntry = {
          id: origRow.id,
          businessId: origRow.business_id,
          dateIso: origRow.date_iso,
          referenceType: origRow.reference_type as JournalEntry['referenceType'],
          referenceId: origRow.reference_id,
          description: origRow.description,
          lines: JSON.parse(origRow.lines_json),
          createdBy: origRow.created_by,
          createdAt: origRow.created_at,
        };
        const rev = createReversalJournal(origEntry, reason, actor.userId, dateIso, nowIso);
        reversalJournalId = rev.id;
        db.prepare(
          `INSERT INTO journal_entries (
            id, business_id, date_iso, reference_type, reference_id, description,
            lines_json, created_by, created_at, is_reversal, reverses_entry_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
        ).run(
          rev.id,
          rev.businessId,
          rev.dateIso,
          rev.referenceType,
          rev.referenceId,
          rev.description,
          JSON.stringify(rev.lines),
          rev.createdBy,
          rev.createdAt,
          origRow.id
        );
      }
    }

    db.prepare(
      `UPDATE settlement_payments SET status = 'reversed', updated_at_iso = ? WHERE id = ? AND business_id = ?`
    ).run(nowIso, pay.id, actor.businessId);
    db.prepare(
      `UPDATE settlement_allocations SET status = 'reversed' WHERE payment_id = ? AND business_id = ?`
    ).run(pay.id, actor.businessId);

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'برگردان سند تسویه',
      targetType: 'settlement_payment',
      targetId: pay.id,
      summary: `برگردان سند تسویه «${pay.party_name}» — دلیل: ${reason}`,
      afterJson: sodAuditJson(sodException),
    });

    return { ok: true, id: pay.id, status: 'reversed', reversalJournalId };
  });
}
