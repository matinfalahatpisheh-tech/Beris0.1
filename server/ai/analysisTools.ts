/**
 * Reconciliation and analysis tools of the assistant.
 *
 * Each tool reads only: it posts nothing and changes nothing. Each one decides for itself whether the
 * person may use it, from the permissions of their scoped snapshot, and is refused otherwise. Tools that
 * work on the scoped snapshot inherit its limits (a salesperson's own customers, a person's own
 * warehouses). Tools that read tables the snapshot does not carry are open only to people who see the
 * whole business, or filter their rows by what the snapshot shows.
 *
 * A tool returns the figures for the model, a plain sentence for the rules path, and the evidence parts
 * a screen can show: table, series and source documents. Money is integer rial throughout.
 */
import type { DatabaseSync } from 'node:sqlite';
import { computeCustomerLtv, computeTrialBalance, findDuplicateParties } from '../../src/engine/accounting.ts';
import type {
  AgentReplyPart,
  ReplyDocumentsPart,
  ReplySourceDocument,
  ReplySourceKind,
  ReplyTablePart,
} from '../../src/engine/assistantReply.ts';
import { REPLY_LIMITS } from '../../src/engine/assistantReply.ts';
import {
  answerBusinessQuestion,
  biAccessFromAuth,
  buildBiData,
  runBiQuery,
  type BiComparison,
  type BiDimension,
  type BiMeasure,
  type BiPeriod,
  type BiQuery,
  type BiResult,
  type BiSource,
} from '../../src/engine/biQuery.ts';
import { computeAbcInventoryAnalysis } from '../../src/engine/inventory.ts';
import { jalaliDateLabel } from '../../src/engine/jalali.ts';
import { formatToman } from '../../src/engine/money.ts';
import { sanitizeUntrustedDocumentText, toPersianDigits } from '../../src/engine/persian.ts';
import type { UserRole } from '../../src/engine/types.ts';
import type { WorkspaceSnapshot } from '../../src/types/workspace.ts';
import { seesWholeBusiness } from '../services/actorAuthorization.ts';
import { findChequePaymentsWithoutCheque } from '../services/checkLedgerService.ts';
import { computeInventoryLedgerPosition } from '../services/inventoryAdjustmentService.ts';
import { listReceiptConflicts, loadUninvoicedReceipts } from '../services/receiptLinkService.ts';
import { previewBankReconciliation } from '../services/treasuryService.ts';
import type { AssistantNavigationTarget } from './applicationKnowledge.ts';

export interface AnalysisToolContext {
  db: DatabaseSync;
  snapshot: WorkspaceSnapshot;
  session: { userId: string; role: UserRole; name?: string };
  todayIso: string;
}

export interface AnalysisToolOutput {
  /** What the model reads. A refusal is `{ unavailable: true, reason }`, as with the other tools. */
  result: Record<string, unknown>;
  /** The answer in plain words, for the rules path. */
  replyFa: string;
  parts: AgentReplyPart[];
  navigationTarget?: AssistantNavigationTarget;
}

export const ANALYSIS_TOOL_NAMES = [
  'reconciliation_overview',
  'reconcile_stock_with_ledger',
  'find_uninvoiced_receipts',
  'find_cheque_payments_without_cheque',
  'review_purchase_matching',
  'find_duplicate_parties',
  'get_trial_balance',
  'analyze_customer_value',
  'analyze_stock_abc',
  'analyze_business',
] as const;
export type AnalysisToolName = (typeof ANALYSIS_TOOL_NAMES)[number];

const DENIED_REASON = 'این اطلاعات در دسترسی فعلی شما مجاز نیست.';
const denied = (): AnalysisToolOutput => ({ result: { unavailable: true, reason: DENIED_REASON }, replyFa: DENIED_REASON, parts: [] });

const n = (value: number): string => toPersianDigits(value);
const name = (value: unknown, max = 60): string => sanitizeUntrustedDocumentText(String(value ?? '')).trim().slice(0, max);

const permissionsOf = (snapshot: WorkspaceSnapshot): string[] => (snapshot.authContext?.permissions ?? []) as string[];
const holds = (snapshot: WorkspaceSnapshot, ...required: string[]): boolean =>
  required.some((permission) => permissionsOf(snapshot).includes(permission));
/** Owner and accountant: the people whose snapshot is the whole business. Anything less fails closed. */
function seesWhole(snapshot: WorkspaceSnapshot): boolean {
  const auth = snapshot.authContext;
  if (!auth || auth.active === false || !Array.isArray(auth.activeRoles)) return false;
  return seesWholeBusiness(auth);
}
const actorOf = (ctx: AnalysisToolContext) => ({
  userId: ctx.session.userId,
  businessId: ctx.snapshot.business.id,
  name: ctx.session.name ?? 'کاربر',
  role: ctx.session.role,
});

const SCREENS = {
  sales: { section: 'business', subTab: 'sales', needs: ['sales.customer.read', 'sales.invoice.create'] },
  purchases: { section: 'business', subTab: 'purchases', needs: ['procurement.supplier.read', 'procurement.purchase_order.create'] },
  cheques: { section: 'finance', subTab: 'checks', needs: ['finance.check.read'] },
  payments: { section: 'finance', subTab: 'receivables', needs: ['finance.settlement.read', 'finance.reports.read'] },
  accounting: { section: 'finance', subTab: 'accountant', needs: ['finance.journal.read', 'finance.reports.read'] },
  treasury: { section: 'settings', subTab: 'treasury', needs: ['finance.bank_reconciliation.manage'] },
} as const;

/** The list a document of this kind lives in, when the person may open that list. */
export function screenFor(snapshot: WorkspaceSnapshot, screen: keyof typeof SCREENS): ReplySourceDocument['target'] {
  const entry = SCREENS[screen];
  return holds(snapshot, ...entry.needs) ? { section: entry.section, subTab: entry.subTab } : undefined;
}

function documentsPart(title: string, documents: ReplySourceDocument[]): ReplyDocumentsPart[] {
  if (documents.length === 0) return [];
  return [{ kind: 'documents', title, documents: documents.slice(0, REPLY_LIMITS.documents), totalCount: documents.length }];
}

function tablePart(
  title: string,
  columns: ReplyTablePart['columns'],
  rows: ReplyTablePart['rows'],
  note?: string
): ReplyTablePart[] {
  if (rows.length === 0) return [];
  return [{ kind: 'table', title, columns, rows: rows.slice(0, REPLY_LIMITS.tableRows), totalRows: rows.length, ...(note ? { note } : {}) }];
}

const doc = (
  kind: ReplySourceKind,
  id: string,
  number: string,
  extra: Partial<Pick<ReplySourceDocument, 'dateIso' | 'amountRial' | 'partyName' | 'target'>> = {}
): ReplySourceDocument => {
  const out: ReplySourceDocument = { kind, id, number: name(number) || id };
  if (extra.dateIso) out.dateIso = extra.dateIso.slice(0, 10);
  if (typeof extra.amountRial === 'number') out.amountRial = extra.amountRial;
  if (extra.partyName) out.partyName = name(extra.partyName);
  if (extra.target) out.target = extra.target;
  return out;
};

// ---------------------------------------------------------------------------------------------
// Stock against the ledger
// ---------------------------------------------------------------------------------------------

const stockLedgerAllowed = (snapshot: WorkspaceSnapshot): boolean =>
  seesWhole(snapshot) && holds(snapshot, 'finance.reports.read') && holds(snapshot, 'inventory.cost.read');

function stockAgainstLedger(ctx: AnalysisToolContext): AnalysisToolOutput {
  if (!stockLedgerAllowed(ctx.snapshot)) return denied();
  const position = computeInventoryLedgerPosition(ctx.db, ctx.snapshot.business.id);
  const mismatches = position.quantityMismatches;
  const inLine = position.gapRial === 0 && mismatches.length === 0;
  const gapAbs = Math.abs(position.gapRial);
  const replyFa = inLine
    ? `ارزش موجودی انبار (${formatToman(position.layerValueRial)}) با حساب موجودی کالا در دفتر می‌خواند.`
    : [
        `ارزش موجودی انبار ${formatToman(position.layerValueRial)} و ماندهٔ حساب موجودی کالا در دفتر ${formatToman(position.ledgerInventoryRial)} است.`,
        position.gapRial === 0
          ? 'پس از کنار گذاشتن رسیدها و حواله‌های در راه، مبلغ‌ها می‌خوانند.'
          : `پس از کنار گذاشتن رسیدها و حواله‌های در راه، دفتر ${formatToman(gapAbs)} ${position.gapRial > 0 ? 'کم' : 'زیاد'} دارد.`,
        mismatches.length > 0 ? `تعداد ${n(mismatches.length)} کالا هم با لایه‌های بهای خودش نمی‌خواند.` : '',
        'چیزی ثبت نشده است؛ سند اصلاحی را فقط خود شما در صفحهٔ حسابداری تأیید می‌کنید.',
      ].filter(Boolean).join(' ');
  return {
    result: {
      inLine,
      stockValueRial: position.layerValueRial,
      stockValueFormatted: formatToman(position.layerValueRial),
      ledgerInventoryRial: position.ledgerInventoryRial,
      ledgerInventoryFormatted: formatToman(position.ledgerInventoryRial),
      pendingReceiptsRial: position.pendingReceiptsRial,
      pendingDeliveriesRial: position.pendingDeliveriesRial,
      pendingReturnsRial: position.pendingReturnsRial,
      servicesInStockRial: position.servicesInStockRial,
      gapRial: position.gapRial,
      gapFormatted: formatToman(gapAbs),
      gapMeaning: position.gapRial === 0 ? 'no gap' : position.gapRial > 0 ? 'the ledger account is short' : 'the ledger account carries too much',
      quantityMismatchCount: mismatches.length,
      quantityMismatches: mismatches.slice(0, 8).map((m) => ({ name: name(m.name), recordedQty: m.stockQty, costLayerQty: m.layerQty })),
      postedNothing: true,
    },
    replyFa,
    parts: [
      ...tablePart(
        'موجودی انبار در برابر دفتر',
        [{ key: 'label', label: 'شرح' }, { key: 'amount', label: 'مبلغ', format: 'money' }],
        [
          { label: 'ارزش موجودی انبار', amount: position.layerValueRial },
          { label: 'رسیدهای بدون فاکتور (در انبار هست، در دفتر نه)', amount: position.pendingReceiptsRial },
          { label: 'حواله‌های بدون فاکتور (در دفتر هست، در انبار نه)', amount: position.pendingDeliveriesRial },
          { label: 'برگشتی‌های آزادشده بدون سند', amount: position.pendingReturnsRial },
          { label: 'ماندهٔ حساب موجودی کالا در دفتر', amount: position.ledgerInventoryRial },
          { label: position.gapRial >= 0 ? 'کسری دفتر' : 'مازاد دفتر', amount: gapAbs },
        ]
      ),
      ...tablePart(
        'کالاهایی که تعدادشان با لایه‌های بها نمی‌خواند',
        [{ key: 'name', label: 'کالا' }, { key: 'stock', label: 'موجودی ثبت‌شده', format: 'number' }, { key: 'layers', label: 'جمع لایه‌های بها', format: 'number' }],
        mismatches.map((m) => ({ name: name(m.name), stock: m.stockQty, layers: m.layerQty }))
      ),
    ],
    navigationTarget: { label: 'حسابداری و سند اصلاحی', targetSection: 'finance', targetSubTab: 'accountant' },
  };
}

// ---------------------------------------------------------------------------------------------
// Receipts without an invoice, and draft invoices that repeat a receipt
// ---------------------------------------------------------------------------------------------

const receiptsAllowed = (snapshot: WorkspaceSnapshot): boolean => holds(snapshot, 'procurement.supplier.read');

function uninvoicedReceipts(ctx: AnalysisToolContext): AnalysisToolOutput {
  const { snapshot } = ctx;
  if (!receiptsAllowed(snapshot)) return denied();
  const canSeeCost = holds(snapshot, 'inventory.cost.read');
  const warehouseIds = new Set((snapshot.warehouses ?? []).map((warehouse) => warehouse.id));
  const supplierNames = new Map((snapshot.parties ?? []).map((party) => [party.id, party.name]));
  const purchaseScreen = screenFor(snapshot, 'purchases');

  // Only receipts of the warehouses this person works in; a receipt elsewhere is not theirs to learn.
  const receipts = loadUninvoicedReceipts(ctx.db, snapshot.business.id)
    .filter((receipt) => warehouseIds.has(receipt.warehouseId))
    .map((receipt) => ({
      id: receipt.id,
      number: name(receipt.number),
      supplierName: name(supplierNames.get(receipt.supplierId) ?? 'تأمین‌کننده'),
      receivedDateIso: receipt.receivedDateIso.slice(0, 10),
      itemCount: receipt.lines.length,
      valueRial: canSeeCost
        ? receipt.lines.reduce((sum, line) => sum + Math.max(0, Number(line.acceptedQty) || 0) * Math.max(0, Number(line.unitCostRial) || 0), 0)
        : null,
    }));
  const visibleInvoiceIds = new Set((snapshot.invoices ?? []).map((invoice) => invoice.id));
  const conflicts = listReceiptConflicts(ctx.db, snapshot.business.id)
    .filter((conflict) => visibleInvoiceIds.has(conflict.invoiceId))
    .map((conflict) => ({
      invoiceId: conflict.invoiceId,
      invoiceNumber: name(conflict.invoiceNumber),
      supplierName: name(conflict.supplierName),
      grandTotalRial: canSeeCost ? conflict.grandTotalRial : null,
      receiptNumbers: conflict.receipts.map((receipt) => name(receipt.number)),
    }));
  const totalValue = canSeeCost ? receipts.reduce((sum, receipt) => sum + (receipt.valueRial ?? 0), 0) : null;

  const sentences: string[] = [];
  if (receipts.length === 0) sentences.push('همهٔ رسیدهای کالا فاکتور خرید دارند.');
  else {
    sentences.push(
      `${n(receipts.length)} رسید کالا هنوز فاکتور خرید ندارد` + (totalValue !== null ? ` (جمع ${formatToman(totalValue)})` : '') + ': ' +
        receipts.slice(0, 4).map((r) => `${r.number} از «${r.supplierName}» در ${jalaliDateLabel(r.receivedDateIso)}`).join('، ') +
        (receipts.length > 4 ? ' و…' : '') + '.'
    );
  }
  if (conflicts.length > 0) {
    sentences.push(
      `${n(conflicts.length)} پیش‌نویس فاکتور خرید همان کالاهای یک رسید بدون فاکتور را دارد و تا روشن نشود تأیید نمی‌شود: ` +
        conflicts.slice(0, 3).map((c) => `${c.invoiceNumber} با رسید ${c.receiptNumbers.join('، ')}`).join('؛ ') + '.'
    );
  }

  return {
    result: {
      uninvoicedReceiptCount: receipts.length,
      uninvoicedValueRial: totalValue,
      uninvoicedValueFormatted: totalValue !== null ? formatToman(totalValue) : null,
      receipts: receipts.slice(0, 12).map((r) => ({
        number: r.number,
        supplierName: r.supplierName,
        receivedDate: jalaliDateLabel(r.receivedDateIso),
        itemCount: r.itemCount,
        valueRial: r.valueRial,
      })),
      conflictingDraftCount: conflicts.length,
      conflictingDrafts: conflicts.slice(0, 8).map((c) => ({
        invoiceNumber: c.invoiceNumber,
        supplierName: c.supplierName,
        grandTotalRial: c.grandTotalRial,
        receiptNumbers: c.receiptNumbers,
      })),
    },
    replyFa: sentences.join(' '),
    parts: [
      ...tablePart(
        'رسیدهای بدون فاکتور',
        [
          { key: 'number', label: 'رسید' },
          { key: 'supplier', label: 'تأمین‌کننده' },
          { key: 'date', label: 'تاریخ رسید', format: 'date' },
          ...(canSeeCost ? [{ key: 'value', label: 'ارزش', format: 'money' as const }] : []),
        ],
        receipts.map((r) => ({ number: r.number, supplier: r.supplierName, date: r.receivedDateIso, value: r.valueRial }))
      ),
      ...documentsPart('سندهای مبنا', [
        ...receipts.map((r) =>
          doc('goods_receipt', r.id, r.number, {
            dateIso: r.receivedDateIso,
            partyName: r.supplierName,
            ...(r.valueRial !== null ? { amountRial: r.valueRial } : {}),
            target: purchaseScreen,
          })
        ),
        ...conflicts.map((c) =>
          doc('invoice', c.invoiceId, c.invoiceNumber, {
            partyName: c.supplierName,
            ...(c.grandTotalRial !== null ? { amountRial: c.grandTotalRial } : {}),
            target: purchaseScreen,
          })
        ),
      ]),
    ],
    navigationTarget: purchaseScreen ? { label: 'خرید و رسیدها', targetSection: 'business', targetSubTab: 'purchases' } : undefined,
  };
}

// ---------------------------------------------------------------------------------------------
// Cheque payments that have no cheque record
// ---------------------------------------------------------------------------------------------

/** The same people the cheque-repair screen is open to: they see every party's cheques. */
const chequeGapsAllowed = (snapshot: WorkspaceSnapshot): boolean => seesWhole(snapshot) && holds(snapshot, 'finance.check.manage');

function chequePaymentsWithoutCheque(ctx: AnalysisToolContext): AnalysisToolOutput {
  const { snapshot } = ctx;
  if (!chequeGapsAllowed(snapshot)) return denied();
  const partyIds = new Set((snapshot.parties ?? []).map((party) => party.id));
  const gaps = findChequePaymentsWithoutCheque(ctx.db, snapshot.business.id).filter((gap) => partyIds.has(gap.partyId));
  const total = gaps.reduce((sum, gap) => sum + gap.amountRial, 0);
  const directionFa = (direction: string) => (direction === 'payable' ? 'پرداختی' : 'دریافتی');
  return {
    result: {
      gapCount: gaps.length,
      totalAmountRial: total,
      totalAmountFormatted: formatToman(total),
      gaps: gaps.slice(0, 12).map((gap) => ({
        partyName: name(gap.partyName),
        direction: directionFa(gap.direction),
        amountRial: gap.amountRial,
        amountFormatted: formatToman(gap.amountRial),
        date: jalaliDateLabel(gap.dateIso),
        recordedOn: gap.documentType === 'invoice' ? `فاکتور ${name(gap.number)}` : 'دریافت یا پرداخت',
      })),
      postedNothing: true,
    },
    replyFa:
      gaps.length === 0
        ? 'هر پرداخت یا دریافت چکیِ ثبت‌شده برگ چک خودش را دارد.'
        : `${n(gaps.length)} پرداخت یا دریافت چکی به جمع ${formatToman(total)} در دفتر ثبت شده ولی برگ چک ندارد؛ پس سررسید، وصول و برگشت آن پیگیری نمی‌شود: ` +
          gaps.slice(0, 4).map((gap) => `«${name(gap.partyName)}» ${formatToman(gap.amountRial)} (${directionFa(gap.direction)})`).join('، ') +
          (gaps.length > 4 ? ' و…' : '') + '. ثبت مشخصات چک با شماست.',
    parts: [
      ...tablePart(
        'پرداخت‌ها و دریافت‌های چکی بدون برگ چک',
        [
          { key: 'party', label: 'طرف‌حساب' },
          { key: 'direction', label: 'نوع' },
          { key: 'date', label: 'تاریخ', format: 'date' },
          { key: 'amount', label: 'مبلغ', format: 'money' },
        ],
        gaps.map((gap) => ({ party: name(gap.partyName), direction: directionFa(gap.direction), date: gap.dateIso.slice(0, 10), amount: gap.amountRial }))
      ),
      ...documentsPart(
        'سندهای مبنا',
        gaps.map((gap) =>
          gap.documentType === 'invoice'
            ? doc('invoice', gap.documentId, gap.number, {
                dateIso: gap.dateIso,
                amountRial: gap.amountRial,
                partyName: gap.partyName,
                target: screenFor(snapshot, gap.direction === 'payable' ? 'purchases' : 'sales'),
              })
            : doc('payment', gap.documentId, gap.direction === 'payable' ? 'پرداخت' : 'دریافت', {
                dateIso: gap.dateIso,
                amountRial: gap.amountRial,
                partyName: gap.partyName,
                target: screenFor(snapshot, 'payments'),
              })
        )
      ),
    ],
    navigationTarget: { label: 'حسابداری و ثبت چک‌های جامانده', targetSection: 'finance', targetSubTab: 'accountant' },
  };
}

// ---------------------------------------------------------------------------------------------
// Purchase order, receipt and supplier invoice
// ---------------------------------------------------------------------------------------------

const purchaseMatchingAllowed = (snapshot: WorkspaceSnapshot): boolean => holds(snapshot, 'procurement.three_way_match.manage');

function purchaseMatching(ctx: AnalysisToolContext): AnalysisToolOutput {
  const { snapshot } = ctx;
  if (!purchaseMatchingAllowed(snapshot)) return denied();
  // The detail of a mismatch quotes purchase prices.
  const canSeeCost = holds(snapshot, 'inventory.cost.read');
  const invoices = new Map((snapshot.invoices ?? []).map((invoice) => [invoice.id, invoice]));
  const rows = ctx.db
    .prepare(
      `SELECT invoice_id, status, discrepancy_json, summary_json, created_at_iso
       FROM three_way_match_records WHERE business_id = ? ORDER BY created_at_iso DESC LIMIT 200`
    )
    .all(snapshot.business.id) as Array<{ invoice_id: string; status: string; discrepancy_json: string; summary_json: string; created_at_iso: string }>;
  const parse = <T,>(json: string, fallback: T): T => {
    try {
      return JSON.parse(json) as T;
    } catch {
      return fallback;
    }
  };
  // A check is this person's to see when its invoice is in their own snapshot.
  const checks = rows
    .filter((row) => invoices.has(row.invoice_id))
    .map((row) => {
      const invoice = invoices.get(row.invoice_id)!;
      const summary = parse<{ poNumber?: string; grnNumber?: string }>(row.summary_json, {});
      const discrepancies = parse<Array<{ detailFa?: string }>>(row.discrepancy_json, []);
      return {
        invoiceId: invoice.id,
        invoiceNumber: name(invoice.number),
        supplierName: name(invoice.partyName),
        issueDateIso: invoice.issueDateIso,
        grandTotalRial: invoice.grandTotalRial,
        orderNumber: name(summary.poNumber ?? ''),
        receiptNumber: name(summary.grnNumber ?? ''),
        agreed: row.status === 'matched',
        discrepancyCount: Array.isArray(discrepancies) ? discrepancies.length : 0,
        details: canSeeCost && Array.isArray(discrepancies) ? discrepancies.slice(0, 3).map((d) => name(d.detailFa ?? '', 200)).filter(Boolean) : [],
      };
    });
  const failed = checks.filter((check) => !check.agreed).sort((a, b) => b.discrepancyCount - a.discrepancyCount);
  const purchaseScreen = screenFor(snapshot, 'purchases');
  return {
    result: {
      checkedCount: checks.length,
      agreedCount: checks.length - failed.length,
      discrepancyCount: failed.length,
      discrepancies: failed.slice(0, 8).map((check) => ({
        invoiceNumber: check.invoiceNumber,
        orderNumber: check.orderNumber,
        receiptNumber: check.receiptNumber,
        supplierName: check.supplierName,
        differenceCount: check.discrepancyCount,
        details: check.details,
      })),
    },
    replyFa:
      checks.length === 0
        ? 'هنوز هیچ فاکتور خریدی با سفارش و رسیدش تطبیق داده نشده است.'
        : failed.length === 0
          ? `هر ${n(checks.length)} فاکتور خریدِ تطبیق‌داده‌شده با سفارش و رسید خودش می‌خواند.`
          : `از ${n(checks.length)} فاکتور خریدِ تطبیق‌داده‌شده، ${n(failed.length)} مورد با سفارش یا رسید نمی‌خواند: ` +
            failed.slice(0, 3).map((check) => `فاکتور ${check.invoiceNumber} از «${check.supplierName}» (${n(check.discrepancyCount)} اختلاف${check.details[0] ? `؛ ${check.details[0]}` : ''})`).join('؛ ') +
            (failed.length > 3 ? ' و…' : '') + '.',
    parts: [
      ...tablePart(
        'فاکتورهای خریدی که با سفارش یا رسید نمی‌خوانند',
        [
          { key: 'invoice', label: 'فاکتور' },
          { key: 'supplier', label: 'تأمین‌کننده' },
          { key: 'order', label: 'سفارش' },
          { key: 'receipt', label: 'رسید' },
          { key: 'count', label: 'تعداد اختلاف', format: 'number' },
        ],
        failed.map((check) => ({ invoice: check.invoiceNumber, supplier: check.supplierName, order: check.orderNumber, receipt: check.receiptNumber, count: check.discrepancyCount }))
      ),
      ...documentsPart(
        'سندهای مبنا',
        failed.map((check) =>
          doc('invoice', check.invoiceId, check.invoiceNumber, {
            dateIso: check.issueDateIso,
            amountRial: check.grandTotalRial,
            partyName: check.supplierName,
            target: purchaseScreen,
          })
        )
      ),
    ],
    navigationTarget: purchaseScreen ? { label: 'خرید و کنترل سه‌طرفه', targetSection: 'business', targetSubTab: 'purchases' } : undefined,
  };
}

// ---------------------------------------------------------------------------------------------
// Likely duplicate parties
// ---------------------------------------------------------------------------------------------

const duplicatePartiesAllowed = (snapshot: WorkspaceSnapshot): boolean => holds(snapshot, 'sales.customer.read', 'procurement.supplier.read');

function duplicateParties(ctx: AnalysisToolContext): AnalysisToolOutput {
  const { snapshot } = ctx;
  if (!duplicatePartiesAllowed(snapshot)) return denied();
  // The scoped snapshot holds this person's parties only; a customer of somebody else is not compared.
  const pairs = findDuplicateParties(snapshot.parties ?? []).map((match) => ({
    firstName: name(match.primaryPartyName),
    secondName: name(match.duplicatePartyName),
    reason: name(match.reason),
  }));
  return {
    result: { pairCount: pairs.length, pairs: pairs.slice(0, 12) },
    replyFa:
      pairs.length === 0
        ? 'در طرف‌حساب‌هایی که می‌بینید مورد تکراری پیدا نشد.'
        : `${n(pairs.length)} جفت طرف‌حساب احتمالاً یکی هستند: ` +
          pairs.slice(0, 4).map((pair) => `«${pair.firstName}» و «${pair.secondName}» (${pair.reason})`).join('؛ ') +
          (pairs.length > 4 ? ' و…' : '') + '. یکی‌کردن آن‌ها با شماست.',
    parts: tablePart(
      'طرف‌حساب‌های احتمالاً تکراری',
      [{ key: 'first', label: 'طرف‌حساب' }, { key: 'second', label: 'شبیه به' }, { key: 'reason', label: 'دلیل' }],
      pairs.map((pair) => ({ first: pair.firstName, second: pair.secondName, reason: pair.reason }))
    ),
    navigationTarget: { label: 'طرف‌حساب‌ها', targetSection: 'business', targetSubTab: 'parties' },
  };
}

// ---------------------------------------------------------------------------------------------
// Trial balance
// ---------------------------------------------------------------------------------------------

const trialBalanceAllowed = (snapshot: WorkspaceSnapshot): boolean => holds(snapshot, 'finance.reports.read');

function trialBalance(ctx: AnalysisToolContext): AnalysisToolOutput {
  const { snapshot } = ctx;
  if (!trialBalanceAllowed(snapshot)) return denied();
  const rows = computeTrialBalance(snapshot.journalEntries ?? []);
  const totalDebit = rows.reduce((sum, row) => sum + row.debitTotalRial, 0);
  const totalCredit = rows.reduce((sum, row) => sum + row.creditTotalRial, 0);
  const balanced = totalDebit === totalCredit;
  const byTurnover = [...rows].sort((a, b) => b.debitTotalRial + b.creditTotalRial - (a.debitTotalRial + a.creditTotalRial));
  return {
    result: {
      accountCount: rows.length,
      totalDebitRial: totalDebit,
      totalCreditRial: totalCredit,
      totalDebitFormatted: formatToman(totalDebit),
      totalCreditFormatted: formatToman(totalCredit),
      differenceRial: Math.abs(totalDebit - totalCredit),
      balanced,
      accounts: rows.slice(0, 40).map((row) => ({
        code: row.accountCode,
        name: row.accountName,
        debitRial: row.debitTotalRial,
        creditRial: row.creditTotalRial,
        balanceRial: row.netBalanceRial,
        balanceFormatted: formatToman(Math.abs(row.netBalanceRial)),
        balanceSide: row.netBalanceRial >= 0 ? 'بدهکار' : 'بستانکار',
      })),
    },
    replyFa:
      rows.length === 0
        ? 'هنوز سند حسابداری ثبت نشده است؛ تراز آزمایشی خالی است.'
        : balanced
          ? `تراز آزمایشی با ${n(rows.length)} حساب تراز است: جمع بدهکار و بستانکار هر دو ${formatToman(totalDebit)}.`
          : `تراز آزمایشی تراز نیست: جمع بدهکار ${formatToman(totalDebit)} و جمع بستانکار ${formatToman(totalCredit)}؛ اختلاف ${formatToman(Math.abs(totalDebit - totalCredit))}.`,
    parts: tablePart(
      'تراز آزمایشی',
      [
        { key: 'account', label: 'حساب' },
        { key: 'debit', label: 'بدهکار', format: 'money' },
        { key: 'credit', label: 'بستانکار', format: 'money' },
        { key: 'balance', label: 'مانده', format: 'money' },
      ],
      byTurnover.map((row) => ({ account: row.accountName, debit: row.debitTotalRial, credit: row.creditTotalRial, balance: row.netBalanceRial })),
      rows.length > REPLY_LIMITS.tableRows ? 'حساب‌های پرگردش‌تر؛ تراز کامل در گزارش‌های مالی است.' : undefined
    ),
    navigationTarget: { label: 'گزارش‌های مالی', targetSection: 'analytics', targetSubTab: 'reports' },
  };
}

// ---------------------------------------------------------------------------------------------
// Customer value
// ---------------------------------------------------------------------------------------------

const customerValueAllowed = (snapshot: WorkspaceSnapshot): boolean => holds(snapshot, 'sales.customer.read');

function customerValue(ctx: AnalysisToolContext, args: Record<string, unknown>): AnalysisToolOutput {
  const { snapshot } = ctx;
  if (!customerValueAllowed(snapshot)) return denied();
  const limit = Number.isSafeInteger(Number(args.limit)) && Number(args.limit) > 0 ? Math.min(20, Number(args.limit)) : 8;
  const all = computeCustomerLtv(snapshot.parties ?? [], snapshot.invoices ?? []);
  const buying = all.filter((row) => row.orderCount > 0 || row.totalNetSalesRial > 0);
  const total = buying.reduce((sum, row) => sum + row.totalNetSalesRial, 0);
  const share = (rial: number) => (total > 0 ? Math.round((rial / total) * 100) : 0);
  const top = buying.slice(0, limit);
  const topIds = new Set(top.map((row) => row.partyId));
  const salesScreen = screenFor(snapshot, 'sales');
  const invoices = (snapshot.invoices ?? [])
    .filter((invoice) => invoice.status === 'confirmed' && invoice.type === 'sale' && (!invoice.docKind || invoice.docKind === 'invoice') && topIds.has(invoice.partyId))
    .sort((a, b) => b.grandTotalRial - a.grandTotalRial);
  return {
    result: {
      customerCount: all.length,
      buyingCustomerCount: buying.length,
      totalNetSalesRial: total,
      totalNetSalesFormatted: formatToman(total),
      customers: top.map((row) => ({
        name: row.partyName,
        netSalesRial: row.totalNetSalesRial,
        netSalesFormatted: formatToman(row.totalNetSalesRial),
        invoiceCount: row.orderCount,
        sharePct: share(row.totalNetSalesRial),
      })),
    },
    replyFa:
      buying.length === 0
        ? 'در مشتریانی که می‌بینید هنوز فروش تأییدشده‌ای ثبت نشده است.'
        : `از ${n(all.length)} مشتری، ${n(buying.length)} نفر خرید تأییدشده دارند، به جمع ${formatToman(total)}. بیشترین خرید: ` +
          top.slice(0, 3).map((row) => `«${name(row.partyName)}» ${formatToman(row.totalNetSalesRial)} (${n(share(row.totalNetSalesRial))}٪)`).join('، ') + '.',
    parts: [
      ...(top.length > 0
        ? [{
            kind: 'series' as const,
            title: 'خرید هر مشتری',
            unit: 'rial' as const,
            points: top.slice(0, REPLY_LIMITS.seriesPoints).map((row) => ({ label: name(row.partyName, 40), value: row.totalNetSalesRial })),
          }]
        : []),
      ...tablePart(
        'مشتریان به ترتیب خرید',
        [
          { key: 'customer', label: 'مشتری' },
          { key: 'sales', label: 'فروش خالص', format: 'money' },
          { key: 'count', label: 'تعداد فاکتور', format: 'number' },
          { key: 'share', label: 'سهم', format: 'percent' },
        ],
        top.map((row) => ({ customer: name(row.partyName), sales: row.totalNetSalesRial, count: row.orderCount, share: share(row.totalNetSalesRial) }))
      ),
      ...documentsPart(
        'فاکتورهای مبنا',
        invoices.map((invoice) =>
          doc('invoice', invoice.id, invoice.number, { dateIso: invoice.issueDateIso, amountRial: invoice.grandTotalRial, partyName: invoice.partyName, target: salesScreen })
        )
      ),
    ],
    navigationTarget: { label: 'طرف‌حساب‌ها', targetSection: 'business', targetSubTab: 'parties' },
  };
}

// ---------------------------------------------------------------------------------------------
// ABC analysis of stock items
// ---------------------------------------------------------------------------------------------

const stockAbcAllowed = (snapshot: WorkspaceSnapshot): boolean => holds(snapshot, 'inventory.item.read');

function stockAbc(ctx: AnalysisToolContext): AnalysisToolOutput {
  const { snapshot } = ctx;
  if (!stockAbcAllowed(snapshot)) return denied();
  const canSeeCost = holds(snapshot, 'inventory.cost.read');
  const all = computeAbcInventoryAnalysis(snapshot.products ?? [], snapshot.invoices ?? []);
  const bySales = all.some((item) => item.revenueRial > 0);
  // Without sales the engine ranks by the value of stock at cost, which is not this person's to see.
  const items = bySales || canSeeCost ? all : [];
  const classes = (['A', 'B', 'C'] as const).map((label) => {
    const members = items.filter((item) => item.abcClass === label);
    return { label, count: members.length, revenueRial: members.reduce((sum, item) => sum + item.revenueRial, 0) };
  });
  const totalRevenue = classes.reduce((sum, entry) => sum + entry.revenueRial, 0);
  const classFa: Record<string, string> = { A: 'الف', B: 'ب', C: 'ج' };
  return {
    result: {
      basis: bySales ? 'sales revenue of confirmed invoices this person sees' : 'value of stock at cost',
      itemCount: items.length,
      totalRevenueRial: totalRevenue,
      classes: classes.map((entry) => ({ class: entry.label, itemCount: entry.count, revenueRial: entry.revenueRial, revenueFormatted: formatToman(entry.revenueRial) })),
      items: items.slice(0, 20).map((item) => ({
        name: name(item.productName),
        class: item.abcClass,
        revenueRial: item.revenueRial,
        sharePct: item.revenueSharePct,
        stockValueRial: canSeeCost ? item.stockValueRial : null,
      })),
    },
    replyFa:
      items.length === 0
        ? 'برای دسته‌بندی کالاها هنوز فروش تأییدشده‌ای در محدودهٔ دسترسی شما نیست.'
        : bySales
          ? `از ${n(items.length)} کالا، ${n(classes[0].count)} قلم دستهٔ «الف» هستند و ${formatToman(classes[0].revenueRial)} از ${formatToman(totalRevenue)} فروش را ساخته‌اند؛ ` +
            `${n(classes[1].count)} قلم دستهٔ «ب» و ${n(classes[2].count)} قلم دستهٔ «ج». پرفروش‌ترین‌ها: ` +
            items.slice(0, 3).map((item) => `${name(item.productName)} (${n(item.revenueSharePct)}٪)`).join('، ') + '.'
          : `فروشی ثبت نشده است؛ دسته‌بندی بر اساس ارزش موجودی انجام شد: ${n(classes[0].count)} قلم «الف»، ${n(classes[1].count)} قلم «ب» و ${n(classes[2].count)} قلم «ج».`,
    parts: [
      ...(bySales
        ? [{
            kind: 'series' as const,
            title: 'فروش هر دسته',
            unit: 'rial' as const,
            points: classes.map((entry) => ({ label: `دستهٔ ${classFa[entry.label]} (${n(entry.count)} قلم)`, value: entry.revenueRial })),
          }]
        : []),
      ...tablePart(
        'کالاها به ترتیب سهم از فروش',
        [
          { key: 'item', label: 'کالا' },
          { key: 'class', label: 'دسته' },
          { key: 'revenue', label: 'فروش', format: 'money' },
          { key: 'share', label: 'سهم', format: 'percent' },
          ...(canSeeCost ? [{ key: 'stock', label: 'ارزش موجودی', format: 'money' as const }] : []),
        ],
        items.map((item) => ({
          item: name(item.productName),
          class: classFa[item.abcClass],
          revenue: item.revenueRial,
          share: item.revenueSharePct,
          stock: canSeeCost ? item.stockValueRial : null,
        }))
      ),
    ],
    navigationTarget: { label: 'انبار و کالاها', targetSection: 'business', targetSubTab: 'inventory' },
  };
}

// ---------------------------------------------------------------------------------------------
// One look at everything that should agree
// ---------------------------------------------------------------------------------------------

type Severity = 'high' | 'medium' | 'low';
interface Finding {
  check: string;
  title: string;
  outOfLine: boolean;
  severity: Severity;
  count: number;
  amountRial: number | null;
  summary: string;
  documents: ReplySourceDocument[];
  /** True when there was nothing recorded to compare, which is not the same as "it agrees". */
  nothingToCheck?: boolean;
  /** Where a person looks into this finding. */
  screen?: AssistantNavigationTarget;
}

const bankAllowed = (snapshot: WorkspaceSnapshot): boolean => holds(snapshot, 'finance.bank_reconciliation.manage');

const documentsIn = (output: AnalysisToolOutput): ReplySourceDocument[] =>
  output.parts.flatMap((part) => (part.kind === 'documents' ? part.documents : []));

function overview(ctx: AnalysisToolContext): AnalysisToolOutput {
  const { snapshot } = ctx;
  const findings: Finding[] = [];
  let notInAccess = 0;
  const check = (allowed: boolean, build: () => Finding | null) => {
    if (!allowed) {
      notInAccess += 1;
      return;
    }
    const finding = build();
    if (finding) findings.push(finding);
  };

  check(trialBalanceAllowed(snapshot), () => {
    const out = trialBalance(ctx);
    const r = out.result as { balanced: boolean; differenceRial: number; accountCount: number };
    return {
      check: 'trial_balance', title: 'تراز دفتر', outOfLine: !r.balanced, severity: 'high',
      count: r.balanced ? 0 : 1, amountRial: r.differenceRial, summary: out.replyFa, documents: [],
      nothingToCheck: r.accountCount === 0, screen: out.navigationTarget,
    };
  });
  check(stockLedgerAllowed(snapshot), () => {
    const out = stockAgainstLedger(ctx);
    const r = out.result as { inLine: boolean; gapRial: number; quantityMismatchCount: number };
    return {
      check: 'stock_ledger', title: 'موجودی انبار و دفتر', outOfLine: !r.inLine, severity: r.gapRial !== 0 ? 'high' : 'medium',
      count: r.quantityMismatchCount + (r.gapRial !== 0 ? 1 : 0), amountRial: Math.abs(r.gapRial), summary: out.replyFa, documents: [],
      screen: out.navigationTarget,
    };
  });
  check(chequeGapsAllowed(snapshot), () => {
    const out = chequePaymentsWithoutCheque(ctx);
    const r = out.result as { gapCount: number; totalAmountRial: number };
    return {
      check: 'cheque_payments', title: 'پرداخت چکی بدون برگ چک', outOfLine: r.gapCount > 0, severity: 'high',
      count: r.gapCount, amountRial: r.totalAmountRial, summary: out.replyFa, documents: documentsIn(out),
      screen: out.navigationTarget,
    };
  });
  check(purchaseMatchingAllowed(snapshot), () => {
    const out = purchaseMatching(ctx);
    const r = out.result as { discrepancyCount: number; checkedCount: number };
    return {
      check: 'purchase_matching', title: 'سفارش، رسید و فاکتور خرید', outOfLine: r.discrepancyCount > 0, severity: 'high',
      count: r.discrepancyCount, amountRial: null, summary: out.replyFa, documents: documentsIn(out),
      nothingToCheck: r.checkedCount === 0, screen: out.navigationTarget,
    };
  });
  check(bankAllowed(snapshot), () => {
    const preview = previewBankReconciliation(ctx.db, actorOf(ctx));
    const unmatched = preview.unmatchedStatements;
    const amount = unmatched.reduce((sum, line) => sum + line.amountRial, 0);
    const treasury = screenFor(snapshot, 'treasury');
    return {
      check: 'bank', title: 'صورت‌حساب بانک', outOfLine: unmatched.length > 0, severity: 'medium',
      count: unmatched.length, amountRial: amount,
      summary: unmatched.length === 0
        ? 'ردیف بی‌جفتی در صورت‌حساب بانک نیست.'
        : `${n(unmatched.length)} ردیف صورت‌حساب بانک به جمع ${formatToman(amount)} پرداخت یا دریافت متناظر ندارد.`,
      documents: unmatched.map((line) =>
        doc('bank_line', line.statementId, line.referenceNumber || (line.direction === 'in' ? 'واریز' : 'برداشت'), {
          dateIso: line.dateIso, amountRial: line.amountRial, target: treasury,
        })
      ),
      nothingToCheck: unmatched.length + preview.matches.length === 0,
      screen: { label: 'بررسی و تأیید تطبیق بانکی', targetSection: 'settings', targetSubTab: 'treasury' },
    };
  });
  check(receiptsAllowed(snapshot), () => {
    const out = uninvoicedReceipts(ctx);
    const r = out.result as { uninvoicedReceiptCount: number; uninvoicedValueRial: number | null; conflictingDraftCount: number };
    return {
      check: 'uninvoiced_receipts', title: 'رسید کالا بدون فاکتور', outOfLine: r.uninvoicedReceiptCount + r.conflictingDraftCount > 0, severity: 'medium',
      count: r.uninvoicedReceiptCount, amountRial: r.uninvoicedValueRial, summary: out.replyFa, documents: documentsIn(out),
      screen: out.navigationTarget,
    };
  });
  check(duplicatePartiesAllowed(snapshot), () => {
    const out = duplicateParties(ctx);
    const r = out.result as { pairCount: number };
    return {
      check: 'duplicate_parties', title: 'طرف‌حساب تکراری', outOfLine: r.pairCount > 0, severity: 'low',
      count: r.pairCount, amountRial: null, summary: out.replyFa, documents: [],
      screen: out.navigationTarget,
    };
  });

  if (findings.length === 0) return denied();

  const rank: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
  findings.sort(
    (a, b) =>
      Number(b.outOfLine) - Number(a.outOfLine) ||
      rank[a.severity] - rank[b.severity] ||
      (b.amountRial ?? 0) - (a.amountRial ?? 0) ||
      b.count - a.count
  );
  const outOfLine = findings.filter((finding) => finding.outOfLine);
  const accessNote = notInAccess > 0 ? ` ${n(notInAccess)} بررسی دیگر در دسترسی شما نیست.` : '';
  const replyFa =
    outOfLine.length === 0
      ? `${n(findings.length)} بررسی انجام شد و همه می‌خوانند.${accessNote}`
      : `از ${n(findings.length)} بررسی، ${n(outOfLine.length)} مورد نمی‌خواند (مهم‌ترین اول):\n` +
        outOfLine.map((finding) => `• ${finding.title}: ${finding.summary}`).join('\n') +
        `\n${n(findings.length - outOfLine.length)} بررسی دیگر مشکلی نشان نداد.${accessNote} هیچ چیزی ثبت یا اصلاح نشده است.`;
  const severityFa: Record<Severity, string> = { high: 'مهم', medium: 'متوسط', low: 'کم' };

  return {
    result: {
      checkedCount: findings.length,
      outOfLineCount: outOfLine.length,
      notInAccessCount: notInAccess,
      findings: findings.map((finding) => ({
        check: finding.check,
        title: finding.title,
        outOfLine: finding.outOfLine,
        nothingRecordedToCompare: finding.nothingToCheck === true,
        severity: finding.severity,
        count: finding.count,
        amountRial: finding.amountRial,
        amountFormatted: finding.amountRial !== null ? formatToman(finding.amountRial) : null,
        summary: finding.summary,
      })),
      postedNothing: true,
    },
    replyFa,
    parts: [
      ...tablePart(
        'نتیجهٔ بررسی‌ها',
        [
          { key: 'title', label: 'بررسی' },
          { key: 'state', label: 'وضعیت' },
          { key: 'importance', label: 'اهمیت' },
          { key: 'count', label: 'تعداد', format: 'number' },
          { key: 'amount', label: 'مبلغ', format: 'money' },
        ],
        findings.map((finding) => ({
          title: finding.title,
          state: finding.outOfLine ? 'نمی‌خواند' : finding.nothingToCheck ? 'چیزی برای مقایسه ثبت نشده' : 'می‌خواند',
          importance: finding.outOfLine ? severityFa[finding.severity] : null,
          count: finding.outOfLine ? finding.count : null,
          amount: finding.outOfLine && finding.amountRial ? finding.amountRial : null,
        }))
      ),
      ...documentsPart('سندهای مبنا', outOfLine.flatMap((finding) => finding.documents.slice(0, 4))),
    ],
    // The screen of the worst finding; with nothing out of line there is nowhere a person has to go.
    navigationTarget: outOfLine[0]?.screen,
  };
}

// ---------------------------------------------------------------------------------------------
// Ask the business: the query engine behind «از داده‌ها بپرسید»
// ---------------------------------------------------------------------------------------------

const BI_MEASURES: readonly BiMeasure[] = [
  'sales', 'sale_returns', 'purchases', 'expenses', 'gross_profit', 'operating_profit', 'receivables', 'payables',
  'cheques_in', 'cheques_out', 'cheques_due', 'stock_value', 'low_stock', 'stale_stock', 'document_count', 'average_invoice',
];
const BI_DIMENSIONS: readonly BiDimension[] = [
  'day', 'week', 'month', 'customer', 'supplier', 'product', 'category', 'warehouse', 'salesperson', 'ageing',
];
const BI_NAMED_PERIODS = [
  'all', 'today', 'yesterday', 'this_week', 'last_week', 'next_week', 'this_month', 'last_month', 'next_month', 'this_year', 'last_year',
] as const;
const BI_COMPARISONS: readonly BiComparison[] = ['previous_period', 'last_month', 'last_year'];

const askBusinessAllowed = (snapshot: WorkspaceSnapshot): boolean =>
  snapshot.authContext?.active !== false &&
  holds(snapshot, 'sales.customer.read', 'finance.reports.read', 'inventory.item.read', 'procurement.supplier.read');

/** A query given by its parts. `null`: no parts were given, read the question instead. A string: why the parts are wrong. */
function biQueryFromArgs(args: Record<string, unknown>): BiQuery | string | null {
  if (args.measure === undefined || args.measure === null || args.measure === '') return null;
  if (!BI_MEASURES.includes(args.measure as BiMeasure)) return 'این سنجه شناخته نشد.';
  const query: BiQuery = { measure: args.measure as BiMeasure, period: { kind: 'all' } };
  if (args.dimension !== undefined && args.dimension !== null && args.dimension !== '') {
    if (!BI_DIMENSIONS.includes(args.dimension as BiDimension)) return 'این تفکیک شناخته نشد.';
    query.dimension = args.dimension as BiDimension;
  }
  const lastDays = Number(args.last_days);
  if (Number.isInteger(lastDays) && lastDays >= 1 && lastDays <= 730) {
    query.period = { kind: 'last_days', days: lastDays };
  } else if (args.period !== undefined && args.period !== null && args.period !== '') {
    if (!(BI_NAMED_PERIODS as readonly unknown[]).includes(args.period)) return 'این بازه شناخته نشد.';
    query.period = { kind: args.period } as BiPeriod;
  }
  if (BI_COMPARISONS.includes(args.comparison as BiComparison)) query.comparison = args.comparison as BiComparison;
  const limit = Number(args.limit);
  if (Number.isInteger(limit) && limit >= 1) query.limit = Math.min(limit, 50);
  return query;
}

const BI_SOURCE: Record<BiSource['kind'], { kind: ReplySourceKind; screen: keyof typeof SCREENS }> = {
  sale: { kind: 'invoice', screen: 'sales' },
  sale_return: { kind: 'invoice', screen: 'sales' },
  purchase: { kind: 'invoice', screen: 'purchases' },
  purchase_return: { kind: 'invoice', screen: 'purchases' },
  expense: { kind: 'expense', screen: 'purchases' },
  cheque_in: { kind: 'cheque', screen: 'cheques' },
  cheque_out: { kind: 'cheque', screen: 'cheques' },
};

/**
 * Answers a question about the business from posted documents, with the engine the home page uses, so
 * the assistant and «از داده‌ها بپرسید» can never give two different figures for one question.
 * The engine reads the person's own scoped snapshot and is told what they may see; what it refuses
 * comes back as "not answered" with the questions it can answer, and no evidence.
 */
function askBusiness(ctx: AnalysisToolContext, args: Record<string, unknown>): AnalysisToolOutput {
  const { snapshot } = ctx;
  const notAnswered = (reason: string, canAnswer: string[] = []): AnalysisToolOutput => ({
    result: { answered: false, reason, canAnswer },
    replyFa: canAnswer.length > 0 ? `${reason} می‌توانید بپرسید: ${canAnswer.map((question) => `«${question}»`).join('، ')}.` : reason,
    parts: [],
  });
  const byParts = biQueryFromArgs(args);
  if (typeof byParts === 'string') return notAnswered(byParts);
  const question = typeof args.question === 'string' ? sanitizeUntrustedDocumentText(args.question).trim().slice(0, 300) : '';
  if (!byParts && !question) return notAnswered('پرسشی داده نشد.');

  const data = buildBiData(snapshot, ctx.todayIso);
  const options = { access: biAccessFromAuth(snapshot.authContext) };
  const answer: BiResult = byParts ? runBiQuery(byParts, data, options) : answerBusinessQuestion(question, data, options);
  if (answer.kind === 'refusal') return notAnswered(answer.reasonFa, answer.suggestionsFa);

  const rows = answer.series[0]?.rows ?? [];
  const money = answer.unit === 'rial';
  const figure = (value: number): string => (money ? formatToman(value) : n(value));
  const sentences = [answer.summaryFa, answer.basisFa, ...answer.caveatsFa].filter((sentence) => sentence && sentence.trim());
  const first = answer.sources[0];
  return {
    result: {
      answered: true,
      measure: answer.query.measure,
      title: answer.titleFa,
      summary: answer.summaryFa,
      basis: answer.basisFa,
      caveats: answer.caveatsFa,
      unit: answer.unit,
      period: answer.period,
      ...(typeof answer.total === 'number' ? { total: answer.total } : {}),
      ...(answer.comparison ? { comparison: answer.comparison } : {}),
      rows: rows.slice(0, 20).map((row) => ({ label: name(row.label), value: row.value })),
      documentCount: answer.documentCount,
      empty: answer.empty,
    },
    replyFa: sentences.join('\n'),
    parts: answer.empty
      ? []
      : [
          ...(rows.length > 1
            ? [{
                kind: 'series' as const,
                title: answer.titleFa,
                unit: money ? ('rial' as const) : ('count' as const),
                points: rows.slice(0, REPLY_LIMITS.seriesPoints).map((row) => ({ label: name(row.label, 40), value: row.value })),
              }]
            : []),
          ...(rows.length > REPLY_LIMITS.seriesPoints || answer.comparison
            ? tablePart(
                answer.titleFa,
                [{ key: 'label', label: 'عنوان' }, { key: 'value', label: money ? 'مبلغ' : 'تعداد', format: money ? 'money' : 'number' }],
                [
                  ...rows.map((row) => ({ label: name(row.label), value: row.value })),
                  ...(answer.comparison ? [{ label: name(answer.comparison.labelFa), value: answer.comparison.value }] : []),
                ],
                answer.comparison
                  ? `تغییر نسبت به ${name(answer.comparison.labelFa)}: ${figure(answer.comparison.change)}`
                  : undefined
              )
            : []),
          ...documentsPart(
            'اسناد مبنا',
            answer.sources.map((source) =>
              doc(BI_SOURCE[source.kind].kind, source.id, source.number || source.label || 'بدون شماره', {
                dateIso: source.dateIso,
                amountRial: source.amountRial,
                partyName: source.label,
                target: screenFor(snapshot, BI_SOURCE[source.kind].screen),
              })
            )
          ),
        ],
    ...(first
      ? (() => {
          const target = screenFor(snapshot, BI_SOURCE[first.kind].screen);
          return target ? { navigationTarget: { label: 'دیدن فهرست اسناد', targetSection: target.section, targetSubTab: target.subTab } as AssistantNavigationTarget } : {};
        })()
      : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------------------------

const TOOLS: Record<AnalysisToolName, {
  allowed: (snapshot: WorkspaceSnapshot) => boolean;
  run: (ctx: AnalysisToolContext, args: Record<string, unknown>) => AnalysisToolOutput;
  description: string;
  parameters: Record<string, unknown>;
}> = {
  reconciliation_overview: {
    allowed: (snapshot) =>
      [trialBalanceAllowed, stockLedgerAllowed, chequeGapsAllowed, purchaseMatchingAllowed, bankAllowed, receiptsAllowed, duplicatePartiesAllowed].some((allowed) => allowed(snapshot)),
    run: (ctx) => overview(ctx),
    description:
      'Run every reconciliation check this person may see (ledger balance, stock against the ledger, cheque payments without a cheque, purchase order/receipt/invoice matching, bank statement, receipts without an invoice, duplicate parties) and return what is out of line, worst first. Read-only. Use it for any general question about discrepancies or reconciliation.',
    parameters: { type: 'object', properties: {} },
  },
  reconcile_stock_with_ledger: {
    allowed: stockLedgerAllowed,
    run: (ctx) => stockAgainstLedger(ctx),
    description:
      'Compare the value of stock with the inventory account of the ledger, after receipts and deliveries not yet invoiced, and list items whose quantity disagrees with their cost layers. Read-only; any correcting entry is confirmed by the owner on the accounting screen.',
    parameters: { type: 'object', properties: {} },
  },
  find_uninvoiced_receipts: {
    allowed: receiptsAllowed,
    run: (ctx) => uninvoicedReceipts(ctx),
    description:
      'List goods receipts that no confirmed purchase invoice covers yet, and draft purchase invoices that repeat the goods of such a receipt. Read-only.',
    parameters: { type: 'object', properties: {} },
  },
  find_cheque_payments_without_cheque: {
    allowed: chequeGapsAllowed,
    run: (ctx) => chequePaymentsWithoutCheque(ctx),
    description:
      'List posted cheque payments and receipts that have no cheque record, so nobody is reminded to collect them. Read-only; the cheque details are entered by a person.',
    parameters: { type: 'object', properties: {} },
  },
  review_purchase_matching: {
    allowed: purchaseMatchingAllowed,
    run: (ctx) => purchaseMatching(ctx),
    description:
      'Results of the purchase order / goods receipt / supplier invoice checks already run: how many agreed, which did not and why. Read-only.',
    parameters: { type: 'object', properties: {} },
  },
  find_duplicate_parties: {
    allowed: duplicatePartiesAllowed,
    run: (ctx) => duplicateParties(ctx),
    description: 'Find customers or suppliers that are probably the same party recorded twice (same name or same phone). Read-only; merging is done by a person.',
    parameters: { type: 'object', properties: {} },
  },
  get_trial_balance: {
    allowed: trialBalanceAllowed,
    run: (ctx) => trialBalance(ctx),
    description: 'The trial balance from posted journal entries: debit, credit and balance of each account, the totals and whether they agree.',
    parameters: { type: 'object', properties: {} },
  },
  analyze_customer_value: {
    allowed: customerValueAllowed,
    run: (ctx, args) => customerValue(ctx, args),
    description: 'Rank customers by confirmed net sales (sales minus returns) with invoice count and share of the total.',
    parameters: { type: 'object', properties: { limit: { type: 'integer', description: 'How many customers to return, 1 to 20; default 8' } } },
  },
  analyze_stock_abc: {
    allowed: stockAbcAllowed,
    run: (ctx) => stockAbc(ctx),
    description: 'ABC (Pareto) classification of stock items by confirmed sales revenue: class A makes the first 80 percent, B the next 15, C the rest.',
    parameters: { type: 'object', properties: {} },
  },
  analyze_business: {
    allowed: askBusinessAllowed,
    run: (ctx, args) => askBusiness(ctx, args),
    description:
      'Answer a business-intelligence question from posted documents: a measure over a period, broken down or ranked, optionally compared with an earlier period. Use it for totals, trends, rankings and comparisons of sales, returns, purchases, expenses, profit, receivables, payables, cheques and stock. Give the query by its parts (measure, and optionally dimension, period or last_days, comparison, limit), or pass the person\'s own words as question. Returns the figures, one summary sentence, what was counted and what was left out. It refuses what this person may not see and says which questions it can answer. Read-only.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'The question in the person\'s own words (Persian or English); used when no measure is given' },
        measure: { type: 'string', enum: [...BI_MEASURES] },
        dimension: { type: 'string', enum: [...BI_DIMENSIONS], description: 'How to break the measure down; without it, over time' },
        period: { type: 'string', enum: [...BI_NAMED_PERIODS], description: 'Default: all' },
        last_days: { type: 'integer', description: 'The last N days (1 to 730), in place of period' },
        comparison: { type: 'string', enum: [...BI_COMPARISONS] },
        limit: { type: 'integer', description: 'Rows of a ranking, 1 to 50; default 5' },
      },
    },
  },
};

export function isAnalysisTool(toolName: string): toolName is AnalysisToolName {
  return (ANALYSIS_TOOL_NAMES as readonly string[]).includes(toolName);
}

/** Whether the tool is offered to this person at all. The tool checks again when it runs. */
export function analysisToolAllowed(toolName: string, snapshot: WorkspaceSnapshot): boolean {
  return isAnalysisTool(toolName) && TOOLS[toolName].allowed(snapshot);
}

export function runAnalysisTool(toolName: string, args: Record<string, unknown>, ctx: AnalysisToolContext): AnalysisToolOutput {
  if (!isAnalysisTool(toolName) || !TOOLS[toolName].allowed(ctx.snapshot)) return denied();
  return TOOLS[toolName].run(ctx, args ?? {});
}

/** Tool definitions in the shape the agent offers to a model. */
export const ANALYSIS_TOOL_DEFS = ANALYSIS_TOOL_NAMES.map((toolName) => ({
  type: 'function' as const,
  name: toolName as string,
  description: TOOLS[toolName].description,
  parameters: TOOLS[toolName].parameters,
}));
