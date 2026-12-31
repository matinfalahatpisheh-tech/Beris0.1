/**
 * Business questions over the posted books: a typed query (what to measure, broken down how, over which
 * period, compared with what) and the code that answers it.
 *
 * Every figure is computed here from stored documents. Nothing is estimated, and nothing is shown that the
 * person asking may not see: where the data is missing or closed to them, the answer is a refusal in plain
 * Persian, never a zero. Posted documents count; drafts only when the question is about drafts; reversed
 * documents never. A language model, where there is one, only chooses the query. It never supplies a number.
 *
 * Pure: no React, no DOM, no clock of its own (the snapshot carries its date), so the server can call it too.
 */
import { ageOpenBalance, computePartyBalances, computeProfitAndLoss, invoiceOpenBalanceRial } from './accounting.ts';
import type { EffectivePermissionContext } from './authorization.ts';
import {
  allocatePurchaseCostsToLines,
  computeInventoryAnalytics,
  computeWarehouseStockMap,
  isLowStock,
  isService,
} from './inventory.ts';
import { addDaysIso, diffDaysIso, isIsoDate, jalaliDateLabel, jalaliMonthLength, jalaliToIsoDate, toJalali, todayIsoDate } from './jalali.ts';
import { formatToman, roundHalfUp } from './money.ts';
import { formatNumberFa, normalizePersianText, toPersianDigits, WORD_NUMBERS } from './persian.ts';
import type {
  AgingBuckets,
  CheckRecord,
  ExpenseRecord,
  InventoryMovement,
  InvoiceRecord,
  InvoiceType,
  JournalEntry,
  Party,
  PartyBalanceSummary,
  Product,
  Warehouse,
} from './types.ts';

// ───────────────────────────── The query ─────────────────────────────

export type BiMeasure =
  | 'sales'
  | 'sale_returns'
  | 'purchases'
  | 'expenses'
  | 'gross_profit'
  | 'operating_profit'
  | 'receivables'
  | 'payables'
  | 'cheques_in'
  | 'cheques_out'
  | 'cheques_due'
  | 'stock_value'
  | 'low_stock'
  | 'stale_stock'
  | 'document_count'
  | 'average_invoice';

export type BiDimension = 'day' | 'week' | 'month' | 'customer' | 'supplier' | 'product' | 'category' | 'warehouse' | 'salesperson' | 'ageing';

export type BiPeriod =
  | { kind: 'all' | 'today' | 'yesterday' | 'this_week' | 'last_week' | 'next_week' | 'this_month' | 'last_month' | 'next_month' | 'this_year' | 'last_year' }
  | { kind: 'last_days' | 'next_days'; days: number }
  | { kind: 'last_months'; months: number }
  /** A Jalali month by number (1 = Farvardin). Without a year, the latest one that has begun. */
  | { kind: 'jalali_month'; month: number; year?: number }
  | { kind: 'range'; fromIso: string; toIso: string };

/** `previous_period`: the equally long span just before. The others go back one Jalali month or year. */
export type BiComparison = 'previous_period' | 'last_month' | 'last_year';

export interface BiFilter {
  partyId?: string;
  productId?: string;
  /** For counts and averages: which documents. Sale invoices when absent. */
  document?: 'sale' | 'purchase' | 'sale_return' | 'purchase_return' | 'expense';
  /** For counts only: drafts instead of posted documents. */
  status?: 'confirmed' | 'draft';
}

export interface BiQuery {
  measure: BiMeasure;
  /** Absent: over time, at a grain that suits the period; balances and stock by their natural list. */
  dimension?: BiDimension;
  /** Balances and stock are as of the snapshot's date, whatever the period. */
  period: BiPeriod;
  comparison?: BiComparison;
  filter?: BiFilter;
  /** Rows of a ranking. 5 when absent, 50 at most. */
  limit?: number;
}

// ───────────────────────────── The result ─────────────────────────────

export type BiUnit = 'rial' | 'count' | 'quantity';

export interface BiRow {
  label: string;
  /** Integer rial, or a whole count or quantity, as the series' unit says. */
  value: number;
}

export interface BiSeries {
  name: string;
  unit: BiUnit;
  rows: BiRow[];
}

/** A document behind the figure. `amountRial` is what it added to the figure (a return is negative). */
export interface BiSource {
  kind: 'sale' | 'sale_return' | 'purchase' | 'purchase_return' | 'expense' | 'cheque_in' | 'cheque_out';
  id: string;
  /** The document's own number; empty for an expense, which has none. */
  number: string;
  dateIso: string;
  amountRial: number;
  /** The party of an invoice or cheque, the title of an expense. */
  label?: string;
}

export interface BiComparisonResult {
  labelFa: string;
  fromIso: string;
  toIso: string;
  value: number;
  /** This period less the other one. */
  change: number;
  /** One decimal; null when the other period is zero, for then there is no percentage. */
  changePct: number | null;
}

export interface BiQueryAnswer {
  kind: 'answer';
  query: BiQuery;
  titleFa: string;
  /** Bars for categories, a line for time. */
  chart: 'bars' | 'line';
  /** The unit of the first series and of the total. */
  unit: BiUnit;
  series: BiSeries[];
  /** Absent where adding up makes no sense. */
  total?: number;
  comparison?: BiComparisonResult;
  /** One sentence with the headline. */
  summaryFa: string;
  /** Which documents and which period were counted. */
  basisFa: string;
  /** What was left out or could not be done, each a plain sentence. */
  caveatsFa: string[];
  period: { fromIso: string; toIso: string; labelFa: string };
  documentCount: number;
  /** At most twenty, largest first. */
  sources: BiSource[];
  empty: boolean;
}

export interface BiRefusal {
  kind: 'refusal';
  reasonFa: string;
  /** Up to three questions that can be answered. */
  suggestionsFa: string[];
}

export type BiResult = BiQueryAnswer | BiRefusal;

// ───────────────────────────── Data and options ─────────────────────────────

/**
 * The signed-in person's scoped snapshot. The first three fields are what the dashboard always had; the
 * rest widen what can be asked, and a measure that needs an absent one is refused.
 */
export interface BiData {
  invoices: InvoiceRecord[];
  partyBalances: PartyBalanceSummary[];
  asOfIso: string;
  expenses?: ExpenseRecord[];
  checks?: CheckRecord[];
  products?: Product[];
  warehouses?: Warehouse[];
  inventoryMovements?: InventoryMovement[];
  users?: ReadonlyArray<{ id: string; name: string }>;
  journalEntries?: JournalEntry[];
}

/** What the person asking may see. Anything not stated is closed. */
export interface BiAccess {
  /** Sees every document of the business (owner, admin, accountant); otherwise only their own share. */
  wholeBusiness: boolean;
  /** Purchase cost, and so profit and stock value. */
  cost: boolean;
}

export interface BiOptions {
  access?: Partial<BiAccess>;
  /** The day "today" means when reading a question. The snapshot's date when run through `answerBusinessQuestion`. */
  asOfIso?: string;
  /** Names a question may mention, to narrow the answer to one party or one item. */
  knownParties?: ReadonlyArray<{ id: string; name: string }>;
  knownProducts?: ReadonlyArray<{ id: string; name: string }>;
}

/** The server's permission context as what may be asked; closed when there is none. */
export function biAccessFromAuth(
  auth: { active: boolean; scopes: Pick<EffectivePermissionContext['scopes'], 'customerScope' | 'costPriceAllowed'> } | null | undefined
): BiAccess {
  if (!auth || !auth.active) return { wholeBusiness: false, cost: false };
  return { wholeBusiness: auth.scopes.customerScope === 'all', cost: auth.scopes.costPriceAllowed === true };
}

/** A snapshot for the queries from the lists a workspace holds; balances come from the ledger as everywhere else. */
export function buildBiData(
  snapshot: {
    invoices: InvoiceRecord[];
    parties: Party[];
    checks: CheckRecord[];
    journalEntries: JournalEntry[];
    expenses?: ExpenseRecord[];
    products?: Product[];
    warehouses?: Warehouse[];
    inventoryMovements?: InventoryMovement[];
    users?: ReadonlyArray<{ id: string; name: string }>;
  },
  asOfIso: string
): BiData {
  return {
    invoices: snapshot.invoices,
    partyBalances: computePartyBalances(snapshot.parties, snapshot.invoices, snapshot.checks, snapshot.journalEntries, asOfIso),
    asOfIso,
    expenses: snapshot.expenses,
    checks: snapshot.checks,
    products: snapshot.products,
    warehouses: snapshot.warehouses,
    inventoryMovements: snapshot.inventoryMovements,
    users: snapshot.users,
    journalEntries: snapshot.journalEntries,
  };
}

// ───────────────────────────── The catalogue ─────────────────────────────

const TIME: BiDimension[] = ['day', 'week', 'month'];

interface MeasureEntry {
  id: BiMeasure;
  labelFa: string;
  labelEn: string;
  /** The breakdowns this measure has. */
  dimensions: BiDimension[];
  needs: { wholeBusiness?: true; cost?: true };
  questionFa: string;
  questionEn: string;
}

const MEASURES: MeasureEntry[] = [
  { id: 'sales', labelFa: 'فروش', labelEn: 'Sales', dimensions: [...TIME, 'customer', 'product', 'category', 'warehouse', 'salesperson'], needs: {}, questionFa: 'فروش این ماه', questionEn: 'Sales this month' },
  { id: 'purchases', labelFa: 'خرید', labelEn: 'Purchases', dimensions: [...TIME, 'supplier', 'product', 'category', 'warehouse'], needs: {}, questionFa: 'خرید این ماه', questionEn: 'Purchases this month' },
  { id: 'expenses', labelFa: 'هزینه‌ها', labelEn: 'Expenses', dimensions: [...TIME, 'category'], needs: { wholeBusiness: true }, questionFa: 'هزینه‌های این ماه به تفکیک دسته', questionEn: 'Expenses this month by category' },
  { id: 'gross_profit', labelFa: 'سود ناخالص', labelEn: 'Gross profit', dimensions: [...TIME, 'customer', 'product', 'category', 'warehouse', 'salesperson'], needs: { cost: true }, questionFa: 'سود ناخالص این ماه', questionEn: 'Gross profit this month' },
  { id: 'operating_profit', labelFa: 'سود و زیان', labelEn: 'Profit and loss', dimensions: [...TIME], needs: { wholeBusiness: true, cost: true }, questionFa: 'سود و زیان این ماه', questionEn: 'Profit and loss this month' },
  { id: 'sale_returns', labelFa: 'برگشت از فروش', labelEn: 'Sale returns', dimensions: [...TIME, 'customer', 'product', 'category', 'warehouse', 'salesperson'], needs: {}, questionFa: 'برگشت از فروش این ماه', questionEn: 'Sale returns this month' },
  { id: 'receivables', labelFa: 'مطالبات باز', labelEn: 'Open receivables', dimensions: ['customer', 'ageing'], needs: { wholeBusiness: true }, questionFa: 'چه کسانی بدهکارند؟', questionEn: 'Who owes us?' },
  { id: 'payables', labelFa: 'بدهی‌های باز', labelEn: 'Open payables', dimensions: ['supplier', 'ageing'], needs: { wholeBusiness: true }, questionFa: 'به چه کسانی بدهکاریم؟', questionEn: 'Who do we owe?' },
  { id: 'cheques_in', labelFa: 'چک‌های دریافتنی', labelEn: 'Cheques to collect', dimensions: [...TIME, 'customer'], needs: {}, questionFa: 'چک‌های دریافتی این هفته', questionEn: 'Cheques to collect this week' },
  { id: 'cheques_out', labelFa: 'چک‌های پرداختنی', labelEn: 'Cheques to pay', dimensions: [...TIME, 'supplier'], needs: { wholeBusiness: true }, questionFa: 'چک‌های پرداختنی این هفته', questionEn: 'Cheques to pay this week' },
  { id: 'cheques_due', labelFa: 'چک‌های سررسید', labelEn: 'Cheques falling due', dimensions: [...TIME], needs: { wholeBusiness: true }, questionFa: 'چک‌های این هفته', questionEn: 'Cheques due this week' },
  { id: 'stock_value', labelFa: 'ارزش موجودی', labelEn: 'Stock value', dimensions: ['product', 'category', 'warehouse'], needs: { cost: true }, questionFa: 'ارزش موجودی انبار', questionEn: 'Stock value' },
  { id: 'low_stock', labelFa: 'کالاهای رو به اتمام', labelEn: 'Items running low', dimensions: ['product'], needs: {}, questionFa: 'کالاهای رو به اتمام', questionEn: 'Items running low' },
  { id: 'stale_stock', labelFa: 'کالاهای بدون فروش', labelEn: 'Items that have not sold', dimensions: ['product'], needs: { wholeBusiness: true }, questionFa: 'کالاهایی که ۶۰ روز است فروش نرفته‌اند', questionEn: 'Items not sold in 60 days' },
  { id: 'document_count', labelFa: 'تعداد اسناد', labelEn: 'Number of documents', dimensions: [...TIME, 'customer', 'supplier', 'warehouse', 'salesperson'], needs: {}, questionFa: 'تعداد فاکتورهای فروش این ماه', questionEn: 'Number of sale invoices this month' },
  { id: 'average_invoice', labelFa: 'میانگین فاکتور', labelEn: 'Average invoice', dimensions: [...TIME, 'customer', 'supplier', 'warehouse', 'salesperson'], needs: {}, questionFa: 'میانگین مبلغ فاکتور این ماه', questionEn: 'Average invoice this month' },
];

const DIMENSIONS: Array<{ id: BiDimension; labelFa: string; labelEn: string }> = [
  { id: 'day', labelFa: 'روز', labelEn: 'Day' },
  { id: 'week', labelFa: 'هفته', labelEn: 'Week' },
  { id: 'month', labelFa: 'ماه', labelEn: 'Month' },
  { id: 'customer', labelFa: 'مشتری', labelEn: 'Customer' },
  { id: 'supplier', labelFa: 'تأمین‌کننده', labelEn: 'Supplier' },
  { id: 'product', labelFa: 'کالا و خدمت', labelEn: 'Item' },
  { id: 'category', labelFa: 'دسته', labelEn: 'Category' },
  { id: 'warehouse', labelFa: 'انبار', labelEn: 'Warehouse' },
  { id: 'salesperson', labelFa: 'فروشنده', labelEn: 'Salesperson' },
  { id: 'ageing', labelFa: 'سن بدهی', labelEn: 'Ageing' },
];

/**
 * What can be asked, with Persian labels, for building suggestion chips. `starters` are the few questions
 * worth showing first; each measure also carries a ready question of its own.
 */
export const BI_QUERY_CATALOGUE: {
  readonly measures: ReadonlyArray<Readonly<MeasureEntry>>;
  readonly dimensions: ReadonlyArray<{ readonly id: BiDimension; readonly labelFa: string; readonly labelEn: string }>;
  readonly starters: ReadonlyArray<{ readonly measure: BiMeasure; readonly questionFa: string; readonly questionEn: string }>;
} = {
  measures: MEASURES,
  dimensions: DIMENSIONS,
  starters: [
    { measure: 'sales', questionFa: 'فروش این ماه در مقایسه با ماه قبل', questionEn: 'Sales this month compared with last month' },
    { measure: 'sales', questionFa: 'بهترین مشتری‌ها', questionEn: 'Top customers' },
    { measure: 'sales', questionFa: 'پرفروش‌ترین کالاها', questionEn: 'Best-selling items' },
    { measure: 'receivables', questionFa: 'چه کسانی بدهکارند؟', questionEn: 'Who owes us?' },
    { measure: 'gross_profit', questionFa: 'سود ناخالص این ماه', questionEn: 'Gross profit this month' },
    { measure: 'sales', questionFa: 'فروش ماهانه', questionEn: 'Sales by month' },
    { measure: 'sales', questionFa: 'روند فروش دو هفتهٔ اخیر', questionEn: 'Sales trend over the last two weeks' },
  ],
};

const measureEntry = (id: BiMeasure): MeasureEntry | undefined => MEASURES.find((entry) => entry.id === id);
const dimensionLabel = (id: BiDimension): string => DIMENSIONS.find((entry) => entry.id === id)?.labelFa ?? '';

function allowed(entry: MeasureEntry, access: Partial<BiAccess> | undefined): boolean {
  return (!entry.needs.wholeBusiness || access?.wholeBusiness === true) && (!entry.needs.cost || access?.cost === true);
}

function refuse(reasonFa: string, access: Partial<BiAccess> | undefined, except?: BiMeasure): BiRefusal {
  const suggestionsFa = MEASURES.filter((entry) => entry.id !== except && allowed(entry, access))
    .slice(0, 3)
    .map((entry) => entry.questionFa);
  return { kind: 'refusal', reasonFa, suggestionsFa };
}

// ───────────────────────────── Periods ─────────────────────────────

export interface BiResolvedPeriod {
  fromIso: string;
  toIso: string;
  labelFa: string;
  /** "From the start": the first date is not a real bound. */
  open?: boolean;
  /** "Whenever it falls due": the last date is not a real bound either. */
  openEnd?: boolean;
}

const FAR_PAST = '0001-01-01';
const FAR_FUTURE = '9999-12-31';
const num = (value: number): string => formatNumberFa(value);
const day = (iso: string): string => iso.slice(0, 10);
const span = (fromIso: string, toIso: string): string =>
  fromIso === toIso ? jalaliDateLabel(fromIso) : `${jalaliDateLabel(fromIso)} تا ${jalaliDateLabel(toIso)}`;

function monthAt(jy: number, jm: number, shift: number): { jy: number; jm: number } {
  const index = jy * 12 + (jm - 1) + shift;
  return { jy: Math.floor(index / 12), jm: (index % 12) + 1 };
}
const monthStartIso = (jy: number, jm: number): string => jalaliToIsoDate(jy, jm, 1);
const monthEndIso = (jy: number, jm: number): string => jalaliToIsoDate(jy, jm, jalaliMonthLength(jy, jm));
const monthLabel = (jy: number, jm: number): string => `${toJalali(monthStartIso(jy, jm)).monthName} ${toPersianDigits(jy)}`;

/** The Saturday that begins the week of a date. */
function weekStartIso(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const sinceSaturday = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 1) % 7;
  return addDaysIso(iso, -sinceSaturday);
}

/** The same day so many Jalali months away; a day the month does not have becomes its last day. */
function shiftMonthsIso(iso: string, months: number, toMonthEnd = false): string {
  const { jy, jm, jd } = toJalali(iso);
  const target = monthAt(jy, jm, months);
  const length = jalaliMonthLength(target.jy, target.jm);
  return jalaliToIsoDate(target.jy, target.jm, toMonthEnd ? length : Math.min(jd, length));
}

function isValidPeriod(period: unknown): period is BiPeriod {
  if (!period || typeof period !== 'object') return false;
  const p = period as Record<string, unknown>;
  const whole = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
  switch (p.kind) {
    case 'all': case 'today': case 'yesterday': case 'this_week': case 'last_week': case 'next_week':
    case 'this_month': case 'last_month': case 'next_month': case 'this_year': case 'last_year':
      return true;
    case 'last_days': case 'next_days':
      return whole(p.days, 1, 3660);
    case 'last_months':
      return whole(p.months, 1, 120);
    case 'jalali_month':
      return whole(p.month, 1, 12) && (p.year === undefined || whole(p.year, 1300, 1600));
    case 'range':
      // Dates far outside the life of any business are a misreading, not a period.
      return isIsoDate(p.fromIso) && isIsoDate(p.toIso) && [p.fromIso, p.toIso].every((iso) => iso >= '1900-01-01' && iso <= '2200-12-31');
    default:
      return false;
  }
}

/**
 * A period as two dates, both included. A span that is still running ends today when `toDate` is true
 * (what has happened so far) and at its own end otherwise (what falls due in it).
 */
export function resolveBiPeriod(period: BiPeriod, asOfIso: string, toDate = true): BiResolvedPeriod {
  const today = day(asOfIso);
  const { jy, jm } = toJalali(today);
  const upTo = (endIso: string) => (toDate ? today : endIso);
  switch (period.kind) {
    case 'all':
      return toDate
        ? { fromIso: FAR_PAST, toIso: today, labelFa: 'از ابتدا تا امروز', open: true }
        : { fromIso: FAR_PAST, toIso: FAR_FUTURE, labelFa: 'همهٔ تاریخ‌ها', open: true, openEnd: true };
    case 'today':
      return { fromIso: today, toIso: today, labelFa: 'امروز' };
    case 'yesterday':
      return { fromIso: addDaysIso(today, -1), toIso: addDaysIso(today, -1), labelFa: 'دیروز' };
    case 'this_week': {
      const start = weekStartIso(today);
      return { fromIso: start, toIso: upTo(addDaysIso(start, 6)), labelFa: 'این هفته' };
    }
    case 'last_week': {
      const start = addDaysIso(weekStartIso(today), -7);
      return { fromIso: start, toIso: addDaysIso(start, 6), labelFa: 'هفتهٔ گذشته' };
    }
    case 'next_week': {
      const start = addDaysIso(weekStartIso(today), 7);
      return { fromIso: start, toIso: addDaysIso(start, 6), labelFa: 'هفتهٔ آینده' };
    }
    case 'this_month':
      return { fromIso: monthStartIso(jy, jm), toIso: upTo(monthEndIso(jy, jm)), labelFa: 'این ماه' };
    case 'last_month': {
      const m = monthAt(jy, jm, -1);
      return { fromIso: monthStartIso(m.jy, m.jm), toIso: monthEndIso(m.jy, m.jm), labelFa: 'ماه گذشته' };
    }
    case 'next_month': {
      const m = monthAt(jy, jm, 1);
      return { fromIso: monthStartIso(m.jy, m.jm), toIso: monthEndIso(m.jy, m.jm), labelFa: 'ماه آینده' };
    }
    case 'this_year':
      return { fromIso: monthStartIso(jy, 1), toIso: upTo(monthEndIso(jy, 12)), labelFa: 'امسال' };
    case 'last_year':
      return { fromIso: monthStartIso(jy - 1, 1), toIso: monthEndIso(jy - 1, 12), labelFa: 'سال گذشته' };
    case 'last_days':
      return { fromIso: addDaysIso(today, -(period.days - 1)), toIso: today, labelFa: `${num(period.days)} روز اخیر` };
    case 'next_days':
      return { fromIso: today, toIso: addDaysIso(today, period.days), labelFa: `${num(period.days)} روز آینده` };
    case 'last_months': {
      const m = monthAt(jy, jm, -(period.months - 1));
      return { fromIso: monthStartIso(m.jy, m.jm), toIso: upTo(monthEndIso(jy, jm)), labelFa: `${num(period.months)} ماه اخیر` };
    }
    case 'jalali_month': {
      const year = period.year ?? (period.month <= jm ? jy : jy - 1);
      return { fromIso: monthStartIso(year, period.month), toIso: monthEndIso(year, period.month), labelFa: monthLabel(year, period.month) };
    }
    case 'range': {
      const [fromIso, toIso] = period.fromIso <= period.toIso ? [period.fromIso, period.toIso] : [period.toIso, period.fromIso];
      return { fromIso, toIso, labelFa: `از ${jalaliDateLabel(fromIso)} تا ${jalaliDateLabel(toIso)}` };
    }
  }
}

/** The span a period is compared with, or null when there is none (a period with no beginning). */
function comparisonRange(period: BiPeriod, range: BiResolvedPeriod, comparison: BiComparison): BiResolvedPeriod | null {
  if (range.open) return null;
  const wholeMonths = toJalali(range.fromIso).jd === 1 && range.toIso === monthEndIso(toJalali(range.toIso).jy, toJalali(range.toIso).jm);
  const back = (months: number, name: string): BiResolvedPeriod => {
    const fromIso = shiftMonthsIso(range.fromIso, -months);
    const toIso = shiftMonthsIso(range.toIso, -months, wholeMonths);
    return { fromIso, toIso, labelFa: `${name} (${span(fromIso, toIso)})` };
  };
  if (comparison === 'last_year') return back(12, 'سال قبل');
  if (comparison === 'last_month') return back(1, 'ماه قبل');
  switch (period.kind) {
    case 'this_month': case 'last_month': case 'next_month': case 'jalali_month':
      return back(1, 'ماه قبل');
    case 'this_year': case 'last_year':
      return back(12, 'سال قبل');
    case 'last_months':
      return back(period.months, 'دورهٔ قبل');
    case 'this_week': case 'last_week': case 'next_week': {
      const fromIso = addDaysIso(range.fromIso, -7);
      const toIso = addDaysIso(range.toIso, -7);
      return { fromIso, toIso, labelFa: `هفتهٔ قبل (${span(fromIso, toIso)})` };
    }
    default: {
      const toIso = addDaysIso(range.fromIso, -1);
      const fromIso = addDaysIso(toIso, -diffDaysIso(range.fromIso, range.toIso));
      return { fromIso, toIso, labelFa: fromIso === toIso ? `روز قبل (${span(fromIso, toIso)})` : `دورهٔ قبل (${span(fromIso, toIso)})` };
    }
  }
}

// ───────────────────────────── Facts: what each document adds ─────────────────────────────

interface Fact {
  dateIso: string;
  /** What the document (or one of its lines) adds to the figure. */
  value: number;
  source: Omit<BiSource, 'amountRial'>;
  /** What the document shows in the list of sources, when that is not its value (a count of one). */
  amountRial?: number;
  group?: { key: string; label: string };
}

interface Collected {
  facts: Fact[];
  /** Documents left out because a figure they need was never recorded. */
  skipped: { count: number; amountRial: number };
}

type Grain = 'day' | 'week' | 'month';
const isGrain = (dimension: BiDimension | undefined): dimension is Grain => dimension === 'day' || dimension === 'week' || dimension === 'month';

const isInvoiceDocument = (invoice: InvoiceRecord): boolean => !invoice.docKind || invoice.docKind === 'invoice';
/** Posted: confirmed, and a real invoice (a quote or an order is never posted itself). */
const isPosted = (invoice: InvoiceRecord): boolean => invoice.status === 'confirmed' && isInvoiceDocument(invoice);
const NO_CATEGORY = 'بدون دسته';

interface Env {
  data: BiData;
  access: Partial<BiAccess> | undefined;
  productsById: Map<string, Product>;
  sellerOf: Map<string, string>;
}

function makeEnv(data: BiData, access: Partial<BiAccess> | undefined): Env {
  return {
    data,
    access,
    productsById: new Map((data.products ?? []).map((product) => [product.id, product])),
    sellerOf: new Map(data.invoices.map((invoice) => [invoice.id, invoice.createdBy])),
  };
}

function invoiceGroup(invoice: InvoiceRecord, dimension: BiDimension | undefined, env: Env): Fact['group'] {
  if (dimension === 'customer' || dimension === 'supplier') {
    return { key: invoice.partyId || `name:${invoice.partyName}`, label: invoice.partyName };
  }
  if (dimension === 'salesperson') {
    // A return lowers the figure of whoever made the sale, not of whoever typed the return in.
    const seller = (invoice.originalInvoiceId && env.sellerOf.get(invoice.originalInvoiceId)) || invoice.createdBy;
    return { key: seller, label: env.data.users?.find((user) => user.id === seller)?.name ?? 'کاربر ناشناس' };
  }
  if (dimension === 'warehouse') {
    const warehouse = env.data.warehouses?.find((w) => w.id === invoice.warehouseId);
    return { key: warehouse?.id ?? '', label: warehouse?.name ?? 'بدون انبار' };
  }
  return undefined;
}

function invoiceFacts(
  spec: { signs: Partial<Record<InvoiceType, 1 | -1>>; value: 'total' | 'profit' | 'one'; drafts?: boolean },
  query: BiQuery,
  range: BiResolvedPeriod,
  env: Env
): Collected {
  const facts: Fact[] = [];
  const skipped = { count: 0, amountRial: 0 };
  const { dimension, filter } = query;
  const byLine = dimension === 'product' || dimension === 'category' || Boolean(filter?.productId);
  const isGoodsLine = (line: InvoiceRecord['lines'][number]) =>
    Boolean(line.productId) && line.productKind !== 'service' && env.productsById.get(line.productId!)?.kind !== 'service';

  for (const invoice of env.data.invoices) {
    const sign = spec.signs[invoice.type];
    if (!sign) continue;
    if (spec.drafts ? !(invoice.status === 'draft' && isInvoiceDocument(invoice)) : !isPosted(invoice)) continue;
    const dateIso = day(invoice.issueDateIso);
    if (dateIso < range.fromIso || dateIso > range.toIso) continue;
    if (filter?.partyId && invoice.partyId !== filter.partyId) continue;

    const source: Fact['source'] = { kind: invoice.type, id: invoice.id, number: invoice.number, dateIso, label: invoice.partyName };
    const docGroup = invoiceGroup(invoice, dimension, env);
    const lines = invoice.lines ?? [];

    if (!byLine) {
      if (spec.value === 'one') {
        facts.push({ dateIso, value: 1, amountRial: invoice.grandTotalRial, source, group: docGroup });
      } else if (spec.value === 'total') {
        facts.push({ dateIso, value: sign * invoice.grandTotalRial, source, group: docGroup });
      } else {
        const cost = invoice.cogsTotalRial ?? 0;
        if (lines.some(isGoodsLine) && cost <= 0) {
          skipped.count += 1;
          skipped.amountRial += invoice.taxableBaseRial;
          continue;
        }
        facts.push({ dateIso, value: sign * (invoice.taxableBaseRial - cost), source, group: docGroup });
      }
      continue;
    }

    const wanted = lines.map((line, index) => ({ line, index })).filter(({ line }) => !filter?.productId || line.productId === filter.productId);
    if (wanted.length === 0) continue;
    if (spec.value === 'one') {
      facts.push({ dateIso, value: 1, amountRial: invoice.grandTotalRial, source, group: docGroup });
      continue;
    }

    // Profit by line: the line's share of the invoice after its discount, less the cost recorded for that line.
    let shares: number[] = [];
    const lineCost = new Map<number, number>();
    if (spec.value === 'profit') {
      shares = allocatePurchaseCostsToLines(lines, invoice.taxableBaseRial).map((share) => share.allocatedTotalRial);
      for (const allocation of invoice.costAllocations ?? []) {
        lineCost.set(allocation.lineIndex, (lineCost.get(allocation.lineIndex) ?? 0) + allocation.totalCostRial);
      }
      if (wanted.some(({ line, index }) => isGoodsLine(line) && !lineCost.has(index))) {
        skipped.count += 1;
        skipped.amountRial += wanted.reduce((sum, { index }) => sum + shares[index], 0);
        continue;
      }
    }

    for (const { line, index } of wanted) {
      const value = spec.value === 'profit' ? sign * (shares[index] - (lineCost.get(index) ?? 0)) : sign * line.netRial;
      let group = docGroup;
      if (dimension === 'product') {
        const name = line.description || '—';
        // A line without a catalogue item (a one-off service) can only be told apart by its wording.
        group = { key: line.productId ? `id:${line.productId}` : `name:${name}`, label: name };
      } else if (dimension === 'category') {
        const category = (line.productId && env.productsById.get(line.productId)?.category) || NO_CATEGORY;
        group = { key: category, label: category };
      }
      facts.push({ dateIso, value, source, group });
    }
  }
  return { facts, skipped };
}

function expenseFacts(query: BiQuery, range: BiResolvedPeriod, env: Env, countOnly: boolean): Collected {
  const facts: Fact[] = [];
  const status = query.filter?.status === 'draft' ? 'draft' : 'confirmed';
  for (const expense of env.data.expenses ?? []) {
    if (expense.status !== status) continue;
    const dateIso = day(expense.dateIso);
    if (dateIso < range.fromIso || dateIso > range.toIso) continue;
    const category = expense.category || NO_CATEGORY;
    facts.push({
      dateIso,
      value: countOnly ? 1 : expense.amountRial,
      amountRial: expense.amountRial,
      source: { kind: 'expense', id: expense.id, number: '', dateIso, label: expense.title },
      group: query.dimension === 'category' ? { key: category, label: category } : undefined,
    });
  }
  return { facts, skipped: { count: 0, amountRial: 0 } };
}

const isOpenCheque = (cheque: CheckRecord): boolean => cheque.status === 'in_flow' || cheque.status === 'deposited';

function chequeFacts(direction: CheckRecord['direction'], query: BiQuery, range: BiResolvedPeriod, env: Env): Collected {
  const facts: Fact[] = [];
  // Open cheques already past their date that the period leaves out.
  const skipped = { count: 0, amountRial: 0 };
  const today = day(env.data.asOfIso);
  for (const cheque of env.data.checks ?? []) {
    if (cheque.direction !== direction || !isOpenCheque(cheque)) continue;
    if (query.filter?.partyId && cheque.partyId !== query.filter.partyId) continue;
    const dateIso = day(cheque.dueDateIso);
    if (dateIso < range.fromIso || dateIso > range.toIso) {
      if (dateIso < today) {
        skipped.count += 1;
        skipped.amountRial += cheque.amountRial;
      }
      continue;
    }
    facts.push({
      dateIso,
      value: cheque.amountRial,
      source: { kind: direction === 'receivable' ? 'cheque_in' : 'cheque_out', id: cheque.id, number: cheque.serialNumber, dateIso, label: cheque.partyName },
      group: query.dimension === 'customer' || query.dimension === 'supplier' ? { key: cheque.partyId || `name:${cheque.partyName}`, label: cheque.partyName } : undefined,
    });
  }
  return { facts, skipped };
}

// ───────────────────────────── From facts to rows ─────────────────────────────

type Mode = 'sum' | 'average';

function distinctDocs(facts: Fact[]): number {
  return new Set(facts.map((fact) => `${fact.source.kind}:${fact.source.id}`)).size;
}

function totalOf(facts: Fact[], mode: Mode): number {
  const sum = facts.reduce((acc, fact) => acc + fact.value, 0);
  if (mode === 'sum') return sum;
  const docs = distinctDocs(facts);
  return docs === 0 ? 0 : roundHalfUp(sum, docs);
}

function sourcesOf(facts: Fact[]): BiSource[] {
  const byDoc = new Map<string, BiSource>();
  for (const fact of facts) {
    const key = `${fact.source.kind}:${fact.source.id}`;
    const amount = fact.amountRial ?? fact.value;
    const existing = byDoc.get(key);
    if (existing) {
      if (fact.amountRial === undefined) existing.amountRial += amount;
    } else {
      byDoc.set(key, { ...fact.source, amountRial: amount });
    }
  }
  return [...byDoc.values()]
    .sort((a, b) => Math.abs(b.amountRial) - Math.abs(a.amountRial) || b.dateIso.localeCompare(a.dateIso) || a.id.localeCompare(b.id))
    .slice(0, 20)
    .map(({ kind, id, number, dateIso, amountRial, label }) => ({ kind, id, number, dateIso, amountRial, ...(label ? { label } : {}) }));
}

function grainFor(fromIso: string, toIso: string): Grain | null {
  const days = diffDaysIso(fromIso, toIso) + 1;
  if (days <= 1) return null;
  if (days <= 31) return 'day';
  if (days <= 120) return 'week';
  return 'month';
}

function bucketOf(dateIso: string, grain: Grain): string {
  if (grain === 'day') return dateIso;
  if (grain === 'week') return weekStartIso(dateIso);
  const { jy, jm } = toJalali(dateIso);
  return monthStartIso(jy, jm);
}

function bucketLabel(startIso: string, grain: Grain): string {
  if (grain === 'day') return toJalali(startIso).formatted.slice(5);
  if (grain === 'week') return `هفتهٔ ${toJalali(startIso).formatted.slice(5)}`;
  const { jy, jm } = toJalali(startIso);
  return monthLabel(jy, jm);
}

function bucketsBetween(fromIso: string, toIso: string, grain: Grain): string[] {
  const starts: string[] = [];
  let cursor = bucketOf(fromIso, grain);
  while (cursor <= toIso) {
    starts.push(cursor);
    cursor = grain === 'day' ? addDaysIso(cursor, 1) : grain === 'week' ? addDaysIso(cursor, 7) : shiftMonthsIso(cursor, 1);
  }
  return starts;
}

const GRAIN_WORD: Record<Grain, string> = { day: 'روزانه', week: 'هفتگی', month: 'ماهانه' };
const MAX_POINTS = 92;

/** The grain to draw time at: the one asked for, made coarser when it would give too many points. */
function timePlan(asked: BiDimension | undefined, fromIso: string, toIso: string): { grain: Grain | null; coarsened: boolean } {
  if (!isGrain(asked)) return { grain: grainFor(fromIso, toIso), coarsened: false };
  let grain: Grain = asked;
  while (grain !== 'month' && bucketsBetween(fromIso, toIso, grain).length > MAX_POINTS) grain = grain === 'day' ? 'week' : 'month';
  return { grain, coarsened: grain !== asked };
}

function timeRows(facts: Fact[], fromIso: string, toIso: string, grain: Grain | null, mode: Mode, wholeLabel: string): BiRow[] {
  if (!grain) return [{ label: wholeLabel, value: totalOf(facts, mode) }];
  const byBucket = new Map<string, Fact[]>();
  for (const fact of facts) {
    const key = bucketOf(fact.dateIso, grain);
    const list = byBucket.get(key);
    if (list) list.push(fact);
    else byBucket.set(key, [fact]);
  }
  return bucketsBetween(fromIso, toIso, grain).map((start) => ({ label: bucketLabel(start, grain), value: totalOf(byBucket.get(start) ?? [], mode) }));
}

/**
 * Adds figures up by what the thing is (its id), not by how it was written: two customers can share a name,
 * and one customer or item can be worded differently from one document to the next. Each is shown under the
 * name on its latest document. Only what is above zero is ranked.
 */
function rankedRows(facts: Fact[], mode: Mode): BiRow[] {
  const groups = new Map<string, { label: string; dateIso: string; facts: Fact[] }>();
  for (const fact of facts) {
    if (!fact.group) continue;
    const group = groups.get(fact.group.key);
    if (!group) {
      groups.set(fact.group.key, { label: fact.group.label, dateIso: fact.dateIso, facts: [fact] });
      continue;
    }
    group.facts.push(fact);
    if (fact.dateIso >= group.dateIso) {
      group.label = fact.group.label;
      group.dateIso = fact.dateIso;
    }
  }
  return [...groups.values()]
    .map((group) => ({ label: group.label, value: totalOf(group.facts, mode) }))
    .filter((row) => row.value > 0)
    .sort((a, b) => b.value - a.value);
}

const clampLimit = (limit: number | undefined, fallback: number): number =>
  typeof limit === 'number' && Number.isInteger(limit) && limit >= 1 ? Math.min(limit, 50) : fallback;

// ───────────────────────────── Wording ─────────────────────────────

const show = (value: number, unit: BiUnit): string => (unit === 'rial' ? formatToman(value) : num(value));

function percentFa(pct: number): string {
  const [whole, fraction] = Math.abs(pct).toFixed(1).split('.');
  return `${toPersianDigits(fraction === '0' ? whole : `${whole}٫${fraction}`)}٪`;
}

function compare(value: number, other: number, range: BiResolvedPeriod): BiComparisonResult {
  const change = value - other;
  return {
    labelFa: range.labelFa,
    fromIso: range.fromIso,
    toIso: range.toIso,
    value: other,
    change,
    changePct: other === 0 ? null : Math.round((change / Math.abs(other)) * 1000) / 10,
  };
}

function comparisonClause(comparison: BiComparisonResult, unit: BiUnit): string {
  if (comparison.value === 0 && comparison.change === 0) return `؛ در ${comparison.labelFa} هم رقمی ثبت نشده است`;
  if (comparison.changePct === null) return `؛ در ${comparison.labelFa} رقمی ثبت نشده، پس درصد تغییر ندارد`;
  if (comparison.change === 0) return `؛ برابر با ${comparison.labelFa}`;
  const direction = comparison.change > 0 ? 'بیشتر' : 'کمتر';
  return `؛ ${show(Math.abs(comparison.change), unit)} (${percentFa(comparison.changePct)}) ${direction} از ${comparison.labelFa} که ${show(comparison.value, unit)} بود`;
}

const SCOPED_NOTE = 'فقط اسنادی که در دسترس شماست شمرده شده است';

function periodBasis(range: BiResolvedPeriod): string {
  if (range.openEnd) return 'همهٔ تاریخ‌ها';
  if (range.open) return `از ابتدا تا ${jalaliDateLabel(range.toIso)}`;
  if (range.fromIso === range.toIso) return `در ${jalaliDateLabel(range.fromIso)}`;
  return `از ${jalaliDateLabel(range.fromIso)} تا ${jalaliDateLabel(range.toIso)}`;
}

/** The dates to draw: a span with an open end runs from its first document to its last. */
function drawnSpan(range: BiResolvedPeriod, dates: string[], today: string): { fromIso: string; toIso: string } {
  const first = dates.reduce((min, date) => (date < min ? date : min), range.openEnd ? today : range.toIso);
  const last = dates.reduce((max, date) => (date > max ? date : max), today);
  return { fromIso: range.open ? first : range.fromIso, toIso: range.openEnd ? last : range.toIso };
}

function partyName(data: BiData, partyId: string): string | undefined {
  return (
    data.partyBalances.find((balance) => balance.partyId === partyId)?.partyName ??
    [...data.invoices].reverse().find((invoice) => invoice.partyId === partyId)?.partyName ??
    data.checks?.find((cheque) => cheque.partyId === partyId)?.partyName
  );
}

function productName(data: BiData, productId: string): string | undefined {
  const fromCatalogue = data.products?.find((product) => product.id === productId)?.name;
  if (fromCatalogue) return fromCatalogue;
  for (const invoice of data.invoices) {
    const line = (invoice.lines ?? []).find((l) => l.productId === productId);
    if (line?.description) return line.description;
  }
  return undefined;
}

function filterWords(query: BiQuery, data: BiData): string {
  const parts: string[] = [];
  if (query.filter?.productId) parts.push(`«${productName(data, query.filter.productId) ?? 'کالای انتخاب‌شده'}»`);
  if (query.filter?.partyId) parts.push(`برای «${partyName(data, query.filter.partyId) ?? 'طرف‌حساب انتخاب‌شده'}»`);
  return parts.length ? ` ${parts.join(' ')}` : '';
}

// ───────────────────────────── Flow measures: sums over documents in a period ─────────────────────────────

interface FlowSpec {
  /** The measure as a noun phrase: «فروش», «تعداد فاکتورهای فروش». */
  noun: string;
  unit: BiUnit;
  mode: Mode;
  /** Whether a running span ends today (what happened) or at its own end (what falls due). */
  toDate: boolean;
  collect: (range: BiResolvedPeriod) => Collected;
  /** What the figure is made of, without the period. */
  basis: string;
  /** «فروشی», «هزینه‌ای»: the measure as "not any", for the sentence that says there is nothing. */
  nothing: string;
  /** What to say about documents that had to be left out. */
  skippedNote?: (skipped: Collected['skipped']) => string;
  /** Refuse instead of answering when every document of the period had to be left out. */
  refuseWhenAllSkipped?: string;
  /** How a ranking's headline is worded. */
  topSentence?: (label: string, value: string, period: string) => string;
}

function answerFlow(query: BiQuery, env: Env, spec: FlowSpec): BiResult {
  const { data, access } = env;
  const range = resolveBiPeriod(query.period, data.asOfIso, spec.toDate);
  const collected = spec.collect(range);
  const { facts, skipped } = collected;
  if (facts.length === 0 && skipped.count > 0 && spec.refuseWhenAllSkipped) return refuse(spec.refuseWhenAllSkipped, access, query.measure);

  const caveatsFa: string[] = [];
  if (skipped.count > 0 && spec.skippedNote) caveatsFa.push(spec.skippedNote(skipped));

  const total = totalOf(facts, spec.mode);
  const documentCount = distinctDocs(facts);
  const scoped = access?.wholeBusiness !== true;
  const words = filterWords(query, data);
  const ranking = query.dimension && !isGrain(query.dimension) ? query.dimension : null;

  let comparison: BiComparisonResult | undefined;
  if (query.comparison) {
    const other = comparisonRange(query.period, range, query.comparison);
    if (other) comparison = compare(total, totalOf(spec.collect(other).facts, spec.mode), other);
    else caveatsFa.push('برای دوره‌ای که آغاز مشخصی ندارد مقایسه‌ای انجام نشد.');
  }

  const drawn = drawnSpan(range, facts.map((fact) => fact.dateIso), day(data.asOfIso));
  const plan = timePlan(query.dimension, drawn.fromIso, drawn.toIso);
  if (plan.coarsened && plan.grain) caveatsFa.push(`برای خوانا ماندن نمودار، رقم‌ها ${GRAIN_WORD[plan.grain]} جمع شده‌اند.`);

  const allRows = ranking ? rankedRows(facts, spec.mode) : timeRows(facts, drawn.fromIso, drawn.toIso, plan.grain, spec.mode, range.labelFa);
  const limit = clampLimit(query.limit, 5);
  const rows = ranking ? allRows.slice(0, limit) : allRows;
  const empty = facts.length === 0 || (ranking !== null && rows.length === 0);

  const titleFa = `${spec.noun}${words}${ranking ? ` به تفکیک ${dimensionLabel(ranking)}` : isGrain(query.dimension) && plan.grain ? ` ${GRAIN_WORD[plan.grain]}` : ''}، ${range.labelFa}`;
  const basisFa = [
    spec.basis,
    periodBasis(range),
    documentCount > 0 ? `${num(documentCount)} سند` : null,
    ranking && allRows.length > rows.length ? `${num(rows.length)} ردیف نخست از ${num(allRows.length)}` : null,
    scoped ? SCOPED_NOTE : null,
  ].filter(Boolean).join('؛ ') + '.';

  let summaryFa: string;
  if (empty) {
    summaryFa = `${scoped ? 'در اسنادی که در دسترس شماست، ' : ''}${range.open ? 'تا امروز' : `برای ${range.labelFa}`}${words} ${spec.nothing} ثبت نشده است${comparison && comparison.value !== 0 ? `؛ در ${comparison.labelFa} ${show(comparison.value, spec.unit)} بود` : ''}.`;
  } else if (ranking) {
    const top = rows[0];
    summaryFa = spec.topSentence
      ? spec.topSentence(top.label, show(top.value, spec.unit), range.labelFa)
      : `بیشترین ${spec.noun}${words} ${range.labelFa} از «${top.label}» است: ${show(top.value, spec.unit)}.`;
  } else {
    const lead = `${spec.noun}${words} ${range.labelFa}: ${show(total, spec.unit)}`;
    const docs = spec.mode === 'average' ? ` (از ${num(documentCount)} سند)` : '';
    summaryFa = `${lead}${docs}${comparison ? comparisonClause(comparison, spec.unit) : ''}.`;
  }

  return {
    kind: 'answer',
    query,
    titleFa,
    chart: !ranking && plan.grain !== null && plan.grain !== 'month' && rows.length >= 2 ? 'line' : 'bars',
    unit: spec.unit,
    series: empty ? [] : [{ name: spec.noun, unit: spec.unit, rows }],
    total,
    ...(comparison ? { comparison } : {}),
    summaryFa,
    basisFa,
    caveatsFa,
    period: { ...drawn, labelFa: range.labelFa },
    documentCount,
    sources: sourcesOf(facts),
    empty,
  };
}

const DOCUMENT_WORDS: Record<NonNullable<BiFilter['document']>, string> = {
  sale: 'فاکتورهای فروش',
  purchase: 'فاکتورهای خرید',
  sale_return: 'برگشت‌های فروش',
  purchase_return: 'برگشت‌های خرید',
  expense: 'سندهای هزینه',
};

function flowSpec(query: BiQuery, env: Env): FlowSpec | BiRefusal {
  const collectInvoices = (signs: Partial<Record<InvoiceType, 1 | -1>>, value: 'total' | 'profit' | 'one', drafts = false) =>
    (range: BiResolvedPeriod) => invoiceFacts({ signs, value, drafts }, query, range, env);
  const byLine = query.dimension === 'product' || query.dimension === 'category' || Boolean(query.filter?.productId);
  const amountBasis = byLine ? 'ردیف‌های فاکتور، پیش از تخفیف کلی فاکتور و مالیات' : 'مبلغ نهایی فاکتورها';

  switch (query.measure) {
    case 'sales':
      return {
        noun: 'فروش', nothing: 'فروشی', unit: 'rial', mode: 'sum', toDate: true,
        collect: collectInvoices({ sale: 1, sale_return: -1 }, 'total'),
        basis: `جمع ${amountBasis} در فروش‌های قطعی، پس از کسر برگشت از فروش`,
        topSentence: query.dimension === 'customer' ? (label, value, period) => `بیشترین خرید ${period} را «${label}» داشته است: ${value}.` : undefined,
      };
    case 'sale_returns':
      return {
        noun: 'برگشت از فروش', nothing: 'برگشت از فروشی', unit: 'rial', mode: 'sum', toDate: true,
        collect: collectInvoices({ sale_return: 1 }, 'total'),
        basis: `جمع ${amountBasis} در برگشت‌های فروش قطعی`,
      };
    case 'purchases':
      return {
        noun: 'خرید', nothing: 'خریدی', unit: 'rial', mode: 'sum', toDate: true,
        collect: collectInvoices({ purchase: 1, purchase_return: -1 }, 'total'),
        basis: `جمع ${amountBasis} در خریدهای قطعی، پس از کسر برگشت از خرید`,
      };
    case 'gross_profit':
      return {
        noun: 'سود ناخالص', nothing: 'فروشی', unit: 'rial', mode: 'sum', toDate: true,
        collect: collectInvoices({ sale: 1, sale_return: -1 }, 'profit'),
        basis: 'فروش قطعی پیش از مالیات، منهای بهای تمام‌شدهٔ ثبت‌شده برای همان فروش؛ برگشت از فروش کسر شده',
        skippedNote: (skipped) => `${num(skipped.count)} سند فروش به مبلغ ${formatToman(skipped.amountRial)} بهای تمام‌شدهٔ ثبت‌شده ندارد و در این سود حساب نشده است.`,
        refuseWhenAllSkipped: 'برای فروش‌های این دوره بهای تمام‌شده ثبت نشده است، پس سود ناخالص را نمی‌توان حساب کرد.',
      };
    case 'expenses':
      return {
        noun: 'هزینه‌ها', nothing: 'هزینه‌ای', unit: 'rial', mode: 'sum', toDate: true,
        collect: (range) => expenseFacts(query, range, env, false),
        basis: 'جمع سندهای هزینهٔ قطعی',
      };
    case 'cheques_in':
    case 'cheques_out': {
      const incoming = query.measure === 'cheques_in';
      return {
        noun: incoming ? 'چک‌های دریافتنی' : 'چک‌های پرداختنی', nothing: incoming ? 'چک دریافتنی بازی' : 'چک پرداختنی بازی', unit: 'rial', mode: 'sum', toDate: false,
        collect: (range) => chequeFacts(incoming ? 'receivable' : 'payable', query, range, env),
        basis: `جمع چک‌های ${incoming ? 'دریافتنی' : 'پرداختنی'} باز (در جریان یا واگذارشده به بانک) بر اساس تاریخ سررسید`,
        skippedNote: (skipped) => `${num(skipped.count)} چک باز به مبلغ ${formatToman(skipped.amountRial)} از سررسیدش گذشته و در این دوره نیامده است.`,
        topSentence: (label, value, period) => `بیشترین مبلغ چک با سررسید ${period} از «${label}» است: ${value}.`,
      };
    }
    case 'document_count':
    case 'average_invoice': {
      const document = query.filter?.document ?? 'sale';
      const drafts = query.filter?.status === 'draft';
      const counting = query.measure === 'document_count';
      if (!counting && (document === 'expense' || drafts)) return refuse('میانگین فقط برای فاکتورهای قطعی حساب می‌شود.', env.access, query.measure);
      const what = `${DOCUMENT_WORDS[document]}${drafts ? ' پیش‌نویس' : ' قطعی'}`;
      const collect = document === 'expense'
        ? (range: BiResolvedPeriod) => expenseFacts(query, range, env, true)
        : collectInvoices({ [document]: 1 }, counting ? 'one' : 'total', drafts);
      return counting
        ? { noun: `تعداد ${what}`, nothing: 'سندی از این نوع', unit: 'count', mode: 'sum', toDate: true, collect, basis: `شمارش ${what} بر اساس تاریخ سند` }
        : { noun: `میانگین مبلغ ${what}`, nothing: 'سندی از این نوع', unit: 'rial', mode: 'average', toDate: true, collect, basis: `جمع مبلغ نهایی ${what} تقسیم بر تعداد آن‌ها` };
    }
    default:
      return refuse('این تحلیل را هنوز بلد نیستم.', env.access);
  }
}

// ───────────────────────────── Cheques both ways ─────────────────────────────

function answerChequesDue(query: BiQuery, env: Env): BiResult {
  const range = resolveBiPeriod(query.period, env.data.asOfIso, false);
  const incoming = chequeFacts('receivable', query, range, env);
  const outgoing = chequeFacts('payable', query, range, env);
  const all = [...incoming.facts, ...outgoing.facts];
  const drawn = drawnSpan(range, all.map((fact) => fact.dateIso), day(env.data.asOfIso));
  const plan = timePlan(query.dimension, drawn.fromIso, drawn.toIso);
  const inTotal = totalOf(incoming.facts, 'sum');
  const outTotal = totalOf(outgoing.facts, 'sum');
  const empty = all.length === 0;
  const caveatsFa: string[] = [];
  const late = { count: incoming.skipped.count + outgoing.skipped.count, amountRial: incoming.skipped.amountRial + outgoing.skipped.amountRial };
  if (late.count > 0) caveatsFa.push(`${num(late.count)} چک باز به مبلغ ${formatToman(late.amountRial)} از سررسیدش گذشته و در این دوره نیامده است.`);
  if (query.comparison) caveatsFa.push('برای چک‌های سررسید مقایسه‌ای انجام نشد.');
  const rowsFor = (facts: Fact[]) => timeRows(facts, drawn.fromIso, drawn.toIso, plan.grain, 'sum', range.labelFa);
  return {
    kind: 'answer',
    query,
    titleFa: `چک‌های سررسید، ${range.labelFa}`,
    chart: plan.grain !== null && plan.grain !== 'month' && !empty ? 'line' : 'bars',
    unit: 'rial',
    series: empty ? [] : [
      { name: 'چک‌های دریافتنی', unit: 'rial', rows: rowsFor(incoming.facts) },
      { name: 'چک‌های پرداختنی', unit: 'rial', rows: rowsFor(outgoing.facts) },
    ],
    summaryFa: empty
      ? `چک بازی با سررسید ${range.labelFa} وجود ندارد.`
      : `چک‌های باز با سررسید ${range.labelFa}: دریافتنی ${formatToman(inTotal)}، پرداختنی ${formatToman(outTotal)}.`,
    basisFa: `جمع چک‌های باز (در جریان یا واگذارشده به بانک) بر اساس تاریخ سررسید؛ ${periodBasis(range)}${all.length ? `؛ ${num(distinctDocs(all))} چک` : ''}.`,
    caveatsFa,
    period: { ...drawn, labelFa: range.labelFa },
    documentCount: distinctDocs(all),
    sources: sourcesOf(all),
    empty,
  };
}

// ───────────────────────────── Profit and loss of a period ─────────────────────────────

function answerProfitAndLoss(query: BiQuery, env: Env): BiResult {
  const entries = env.data.journalEntries;
  if (!entries) return refuse('دفتر روزنامه در این نما در دسترس نیست، پس سود و زیان را نمی‌توان حساب کرد.', env.access, query.measure);
  const range = resolveBiPeriod(query.period, env.data.asOfIso, true);
  const statement = (r: BiResolvedPeriod) => computeProfitAndLoss(entries, undefined, r.open ? { toIso: r.toIso } : { fromIso: r.fromIso, toIso: r.toIso });
  const pnl = statement(range);
  const inRange = entries.filter((entry) => day(entry.dateIso) >= range.fromIso && day(entry.dateIso) <= range.toIso);
  const empty = inRange.length === 0;
  const caveatsFa: string[] = [];

  let comparison: BiComparisonResult | undefined;
  if (query.comparison) {
    const other = comparisonRange(query.period, range, query.comparison);
    if (other) comparison = compare(pnl.operatingProfitRial, statement(other).operatingProfitRial, other);
    else caveatsFa.push('برای دوره‌ای که آغاز مشخصی ندارد مقایسه‌ای انجام نشد.');
  }

  let rows: BiRow[];
  let name = 'سود و زیان';
  let chart: BiQueryAnswer['chart'] = 'bars';
  const firstIso = inRange.reduce((min, entry) => (day(entry.dateIso) < min ? day(entry.dateIso) : min), range.toIso);
  const drawFrom = range.open ? firstIso : range.fromIso;
  if (isGrain(query.dimension)) {
    const plan = timePlan(query.dimension, drawFrom, range.toIso);
    const grain = plan.grain ?? 'month';
    if (plan.coarsened) caveatsFa.push(`برای خوانا ماندن نمودار، رقم‌ها ${GRAIN_WORD[grain]} جمع شده‌اند.`);
    const starts = bucketsBetween(drawFrom, range.toIso, grain);
    rows = starts.map((start, i) => {
      const fromIso = start < drawFrom ? drawFrom : start;
      const next = starts[i + 1];
      const toIso = next ? addDaysIso(next, -1) : range.toIso;
      return { label: bucketLabel(start, grain), value: computeProfitAndLoss(entries, undefined, { fromIso, toIso }).operatingProfitRial };
    });
    name = 'سود عملیاتی';
    chart = grain !== 'month' && rows.length >= 2 ? 'line' : 'bars';
  } else {
    rows = [
      { label: 'فروش خالص', value: pnl.netSalesRial },
      { label: 'بهای تمام‌شدهٔ کالای فروش‌رفته', value: pnl.cogsRial ?? 0 },
      ...(pnl.purchasesRial > 0 ? [{ label: 'خرید دوره (بدون حساب انبار)', value: pnl.purchasesRial }] : []),
      { label: 'هزینه‌ها', value: pnl.expensesRial },
      ...(pnl.inventoryVarianceRial ? [{ label: pnl.inventoryVarianceRial > 0 ? 'کسری انبار' : 'اضافی انبار', value: Math.abs(pnl.inventoryVarianceRial) }] : []),
      { label: 'سود عملیاتی', value: pnl.operatingProfitRial },
    ];
  }

  const profit = pnl.operatingProfitRial;
  return {
    kind: 'answer',
    query,
    titleFa: `سود و زیان${isGrain(query.dimension) ? ` ${GRAIN_WORD[query.dimension]}` : ''}، ${range.labelFa}`,
    chart,
    unit: 'rial',
    series: empty ? [] : [{ name, unit: 'rial', rows }],
    total: profit,
    ...(comparison ? { comparison } : {}),
    summaryFa: empty
      ? `برای ${range.labelFa} سندی در دفتر روزنامه ثبت نشده است.`
      : `${profit >= 0 ? 'سود' : 'زیان'} عملیاتی ${range.labelFa}: ${formatToman(Math.abs(profit))}${comparison ? comparisonClause(comparison, 'rial') : ''}.`,
    basisFa: `از دفتر روزنامه: فروش خالص منهای بهای تمام‌شدهٔ کالای فروش‌رفته، هزینه‌ها و کسری انبار؛ ${periodBasis(range)}؛ ${num(inRange.length)} سند حسابداری.`,
    caveatsFa,
    period: { fromIso: drawFrom, toIso: range.toIso, labelFa: range.labelFa },
    documentCount: inRange.length,
    sources: [],
    empty,
  };
}

// ───────────────────────────── Balances: what is owed today ─────────────────────────────

const AGEING_ROWS: Array<[keyof AgingBuckets, string]> = [
  ['currentRial', 'سررسید نشده'],
  ['days1To30Rial', '۱ تا ۳۰ روز'],
  ['days31To60Rial', '۳۱ تا ۶۰ روز'],
  ['days61To90Rial', '۶۱ تا ۹۰ روز'],
  ['over90DaysRial', 'بیش از ۹۰ روز'],
];

function answerBalances(query: BiQuery, env: Env): BiResult {
  const { data } = env;
  const owedToUs = query.measure === 'receivables';
  const today = day(data.asOfIso);
  const open = data.partyBalances
    .filter((balance) => (!query.filter?.partyId || balance.partyId === query.filter.partyId) && (owedToUs ? balance.netReceivableRial > 0 : balance.netReceivableRial < 0))
    .map((balance) => ({ balance, openRial: Math.abs(balance.netReceivableRial) }))
    .sort((a, b) => b.openRial - a.openRial);
  const total = open.reduce((sum, row) => sum + row.openRial, 0);
  const empty = open.length === 0;
  const parties = new Set(open.map((row) => row.balance.partyId));

  // The unpaid invoices behind the balances, for following up; the balance itself is the ledger's.
  const unpaid = data.invoices.filter(
    (invoice) => isPosted(invoice) && invoice.type === (owedToUs ? 'sale' : 'purchase') && parties.has(invoice.partyId) && invoiceOpenBalanceRial(invoice) > 0
  );

  const ageing = query.dimension === 'ageing';
  let rows: BiRow[];
  let cut = 0;
  if (ageing) {
    const buckets: AgingBuckets = { currentRial: 0, days1To30Rial: 0, days31To60Rial: 0, days61To90Rial: 0, over90DaysRial: 0 };
    for (const { balance, openRial } of open) {
      // Receivables were aged when the balances were built; payables are aged here by the same rule.
      const aged = owedToUs ? balance.aging : ageOpenBalance(openRial, unpaid.filter((invoice) => invoice.partyId === balance.partyId), today).aging;
      for (const [key] of AGEING_ROWS) buckets[key] += aged[key];
    }
    rows = AGEING_ROWS.map(([key, label]) => ({ label, value: buckets[key] }));
  } else {
    const limit = clampLimit(query.limit, 5);
    rows = open.slice(0, limit).map(({ balance, openRial }) => ({ label: balance.partyName, value: openRial }));
    cut = open.length - rows.length;
  }

  const caveatsFa: string[] = [];
  if (query.comparison) caveatsFa.push('مقایسه برای مانده‌ها انجام نشد، چون ماندهٔ تاریخ‌های گذشته نگه داشته نمی‌شود.');
  if (query.period.kind !== 'all') caveatsFa.push('این رقم ماندهٔ امروز است و دورهٔ زمانی روی آن اثری ندارد.');

  const noun = owedToUs ? 'مطالبات باز' : 'بدهی‌های باز';
  const overdue = rows.slice(1).reduce((sum, row) => sum + row.value, 0);
  const sources = unpaid
    .map((invoice): BiSource => ({ kind: owedToUs ? 'sale' : 'purchase', id: invoice.id, number: invoice.number, dateIso: day(invoice.issueDateIso), amountRial: invoiceOpenBalanceRial(invoice), label: invoice.partyName }))
    .sort((a, b) => b.amountRial - a.amountRial || b.dateIso.localeCompare(a.dateIso))
    .slice(0, 20);

  return {
    kind: 'answer',
    query,
    titleFa: `${noun}${filterWords(query, data)}${ageing ? ' به تفکیک سن' : ''}`,
    chart: 'bars',
    unit: 'rial',
    series: empty ? [] : [{ name: noun, unit: 'rial', rows }],
    total,
    summaryFa: empty
      ? owedToUs ? 'مطالبهٔ بازی از مشتریان وجود ندارد.' : 'بدهی بازی به تأمین‌کنندگان وجود ندارد.'
      : ageing
        ? `جمع ${noun}: ${formatToman(total)}؛ ${formatToman(overdue)} آن از سررسید گذشته است.`
        : owedToUs
          ? `جمع مطالبات باز ${formatToman(total)} است؛ بیشترین طلب از «${rows[0].label}»: ${formatToman(rows[0].value)}.`
          : `جمع بدهی‌های باز ${formatToman(total)} است؛ بیشترین بدهی به «${rows[0].label}»: ${formatToman(rows[0].value)}.`,
    basisFa: [
      `ماندهٔ حساب هر طرف‌حساب در دفتر کل تا ${jalaliDateLabel(today)} (${owedToUs ? 'طلب ما از او' : 'بدهی ما به او'})`,
      ageing ? 'سن هر مانده از سررسید فاکتورهای پرداخت‌نشدهٔ همان طرف‌حساب' : null,
      cut > 0 ? `${num(rows.length)} ردیف نخست از ${num(open.length)}` : null,
      unpaid.length > 0 ? 'فاکتورهای باز برای پیگیری آمده‌اند و جمع آن‌ها می‌تواند با مانده فرق کند' : null,
    ].filter(Boolean).join('؛ ') + '.',
    caveatsFa,
    period: { fromIso: today, toIso: today, labelFa: 'تا امروز' },
    documentCount: unpaid.length,
    sources,
    empty,
  };
}

// ───────────────────────────── Stock ─────────────────────────────

function answerStock(query: BiQuery, env: Env): BiResult {
  const { data, access } = env;
  const today = day(data.asOfIso);
  const goods = (data.products ?? []).filter((product) => !isService(product) && (!query.filter?.productId || product.id === query.filter.productId));
  const limit = clampLimit(query.limit, query.measure === 'stock_value' ? 5 : 10);
  const caveatsFa: string[] = [];
  if (query.comparison) caveatsFa.push('مقایسه برای موجودی انجام نشد، چون موجودی تاریخ‌های گذشته نگه داشته نمی‌شود.');
  const base = { kind: 'answer' as const, query, chart: 'bars' as const, caveatsFa, documentCount: 0, sources: [] as BiSource[] };
  const now = { fromIso: today, toIso: today, labelFa: 'تا امروز' };

  if (query.measure === 'low_stock') {
    const low = goods
      .filter(isLowStock)
      .map((product) => ({ product, threshold: product.reorderPoint ?? product.minStockThreshold }))
      .sort((a, b) => a.product.stockQty - a.threshold - (b.product.stockQty - b.threshold) || a.product.name.localeCompare(b.product.name, 'fa'));
    const shown = low.slice(0, limit);
    const empty = low.length === 0;
    return {
      ...base,
      titleFa: 'کالاهای رو به اتمام',
      unit: 'quantity',
      series: empty ? [] : [
        { name: 'موجودی', unit: 'quantity', rows: shown.map(({ product }) => ({ label: product.name, value: product.stockQty })) },
        { name: 'نقطهٔ سفارش', unit: 'quantity', rows: shown.map(({ product, threshold }) => ({ label: product.name, value: threshold })) },
      ],
      summaryFa: empty
        ? 'هیچ کالایی به نقطهٔ سفارش نرسیده است.'
        : `${num(low.length)} قلم کالا به نقطهٔ سفارش رسیده یا از آن پایین‌تر است؛ کمترین فاصله را «${shown[0].product.name}» دارد.`,
      basisFa: `موجودی کارت هر کالا در برابر نقطهٔ سفارش آن، تا ${jalaliDateLabel(today)}؛ از ${num(goods.length)} قلم کالا${low.length > shown.length ? `؛ ${num(shown.length)} ردیف نخست از ${num(low.length)}` : ''}.`,
      period: now,
      empty,
    };
  }

  if (query.measure === 'stale_stock') {
    const range = resolveBiPeriod(query.period.kind === 'all' ? { kind: 'last_days', days: 60 } : query.period, data.asOfIso, true);
    const lastSold = new Map<string, string>();
    for (const invoice of data.invoices) {
      if (!isPosted(invoice) || invoice.type !== 'sale') continue;
      const dateIso = day(invoice.issueDateIso);
      for (const line of invoice.lines ?? []) {
        if (line.productId && dateIso > (lastSold.get(line.productId) ?? '')) lastSold.set(line.productId, dateIso);
      }
    }
    const seesCost = access?.cost === true;
    const stale = goods
      .filter((product) => product.stockQty > 0 && (lastSold.get(product.id) ?? '') < range.fromIso)
      .map((product) => ({ product, valueRial: product.stockQty * Math.max(0, product.costPriceRial) }))
      .sort((a, b) => (seesCost ? b.valueRial - a.valueRial : 0) || b.product.stockQty - a.product.stockQty || a.product.name.localeCompare(b.product.name, 'fa'));
    const shown = stale.slice(0, limit);
    const empty = stale.length === 0;
    const quantity: BiSeries = { name: 'موجودی', unit: 'quantity', rows: shown.map(({ product }) => ({ label: product.name, value: product.stockQty })) };
    const value: BiSeries = { name: 'ارزش موجودی', unit: 'rial', rows: shown.map(({ product, valueRial }) => ({ label: product.name, value: valueRial })) };
    const totalRial = stale.reduce((sum, row) => sum + row.valueRial, 0);
    return {
      ...base,
      titleFa: `کالاهای بدون فروش، ${range.labelFa}`,
      unit: seesCost ? 'rial' : 'quantity',
      series: empty ? [] : seesCost ? [value, quantity] : [quantity],
      ...(seesCost ? { total: totalRial } : {}),
      summaryFa: empty
        ? `همهٔ کالاهای موجود در ${range.labelFa} فروش داشته‌اند.`
        : `${num(stale.length)} قلم کالای موجود در ${range.labelFa} فروش نداشته‌اند${seesCost ? `؛ ارزش موجودی آن‌ها ${formatToman(totalRial)} است` : ''}.`,
      basisFa: `کالاهایی که موجودی دارند و از ${jalaliDateLabel(range.fromIso)} تا ${jalaliDateLabel(range.toIso)} در هیچ فاکتور فروش قطعی نیامده‌اند${seesCost ? '؛ ارزش: تعداد موجودی × بهای خرید کارت کالا' : ''}${stale.length > shown.length ? `؛ ${num(shown.length)} ردیف نخست از ${num(stale.length)}` : ''}.`,
      period: { fromIso: range.fromIso, toIso: range.toIso, labelFa: range.labelFa },
      empty,
    };
  }

  // Stock value, the same figure the inventory report shows.
  const analytics = computeInventoryAnalytics(goods, data.invoices);
  const valueOf = new Map(analytics.rows.map((row) => [row.productId, row.stockCostValueRial]));
  const dimension = query.dimension ?? 'product';
  let allRows: BiRow[];
  if (dimension === 'warehouse') {
    const warehouses = data.warehouses ?? [];
    const stock = computeWarehouseStockMap(goods, warehouses, data.inventoryMovements ?? [], access?.wholeBusiness === true);
    allRows = warehouses.map((warehouse) => ({
      label: warehouse.name,
      value: goods.reduce((sum, product) => sum + Math.max(0, stock[product.id]?.[warehouse.id] ?? 0) * Math.max(0, product.costPriceRial), 0),
    }));
  } else if (dimension === 'category') {
    const byCategory = new Map<string, number>();
    for (const product of goods) byCategory.set(product.category || NO_CATEGORY, (byCategory.get(product.category || NO_CATEGORY) ?? 0) + (valueOf.get(product.id) ?? 0));
    allRows = [...byCategory].map(([label, value]) => ({ label, value }));
  } else {
    allRows = goods.map((product) => ({ label: product.name, value: valueOf.get(product.id) ?? 0 }));
  }
  allRows = allRows.filter((row) => row.value > 0).sort((a, b) => b.value - a.value);
  const rows = allRows.slice(0, limit);
  const total = analytics.totalCostValuationRial;
  const empty = rows.length === 0;
  if (dimension === 'warehouse' && access?.wholeBusiness !== true) caveatsFa.push('موجودی‌ای که هیچ گردش انباری آن را توضیح نمی‌دهد به هیچ انباری نسبت داده نشده است.');
  return {
    ...base,
    titleFa: `ارزش موجودی${filterWords(query, data)}${dimension === 'product' ? '' : ` به تفکیک ${dimensionLabel(dimension)}`}`,
    unit: 'rial',
    series: empty ? [] : [{ name: 'ارزش موجودی', unit: 'rial', rows }],
    total,
    summaryFa: empty
      ? 'کالایی با موجودی و بهای خرید ثبت‌شده وجود ندارد.'
      : `ارزش موجودی به بهای خرید ${formatToman(total)} است؛ بیشترین سهم را «${rows[0].label}» دارد: ${formatToman(rows[0].value)}.`,
    basisFa: `تعداد موجودی هر کالا × بهای خرید کارت کالا، تا ${jalaliDateLabel(today)}؛ ${num(goods.length)} قلم کالا${allRows.length > rows.length ? `؛ ${num(rows.length)} ردیف نخست از ${num(allRows.length)}` : ''}.`,
    period: now,
    empty,
  };
}

// ───────────────────────────── Running a query ─────────────────────────────

function isValidQuery(query: unknown): query is BiQuery {
  if (!query || typeof query !== 'object') return false;
  const q = query as Record<string, unknown>;
  if (typeof q.measure !== 'string' || !measureEntry(q.measure as BiMeasure)) return false;
  if (!isValidPeriod(q.period)) return false;
  if (q.dimension !== undefined && !DIMENSIONS.some((entry) => entry.id === q.dimension)) return false;
  if (q.comparison !== undefined && q.comparison !== 'previous_period' && q.comparison !== 'last_month' && q.comparison !== 'last_year') return false;
  if (q.limit !== undefined && typeof q.limit !== 'number') return false;
  if (q.filter !== undefined) {
    if (q.filter === null || typeof q.filter !== 'object') return false;
    const filter = q.filter as Record<string, unknown>;
    if (filter.document !== undefined && !(typeof filter.document === 'string' && filter.document in DOCUMENT_WORDS)) return false;
    if (filter.status !== undefined && filter.status !== 'confirmed' && filter.status !== 'draft') return false;
    if (filter.partyId !== undefined && typeof filter.partyId !== 'string') return false;
    if (filter.productId !== undefined && typeof filter.productId !== 'string') return false;
  }
  return true;
}

const NO_ACCESS_WHOLE = 'این گزارش از همهٔ اسناد کسب‌وکار ساخته می‌شود و فقط مدیر و حسابدار آن را می‌بینند';
const NO_ACCESS_COST = 'بهای خرید و تمام‌شده فقط برای نقش‌هایی نمایش داده می‌شود که اجازهٔ دیدن آن را دارند';

/**
 * Answers a typed query from the snapshot. `options.access` says what the person asking may see; a measure
 * they may not see, or that the snapshot cannot support, is refused with a reason instead of a figure.
 */
export function runBiQuery(query: BiQuery, data: BiData, options: BiOptions = {}): BiResult {
  const access = options.access;
  if (!isValidQuery(query)) return refuse('این پرسش را نتوانستم به یک تحلیل مشخص برگردانم.', access);
  const entry = measureEntry(query.measure)!;
  const title = `«${entry.labelFa}»`;

  const needsWhole = entry.needs.wholeBusiness || query.filter?.document === 'expense';
  if (needsWhole && access?.wholeBusiness !== true) return refuse(`برای دیدن ${title} دسترسی لازم را ندارید؛ ${NO_ACCESS_WHOLE}.`, access, entry.id);
  if (entry.needs.cost && access?.cost !== true) return refuse(`برای دیدن ${title} دسترسی لازم را ندارید؛ ${NO_ACCESS_COST}.`, access, entry.id);

  if (query.dimension && !entry.dimensions.includes(query.dimension)) {
    return {
      kind: 'refusal',
      reasonFa: `${title} را نمی‌توان به تفکیک «${dimensionLabel(query.dimension)}» نشان داد.`,
      suggestionsFa: [entry.questionFa, ...refuse('', access, entry.id).suggestionsFa].slice(0, 3),
    };
  }

  const missing = (what: string) => refuse(`${what} در این نما در دسترس نیست، پس ${title} را نمی‌توان نشان داد.`, access, entry.id);
  const usesExpenses = query.measure === 'expenses' || query.filter?.document === 'expense';
  if (usesExpenses && !data.expenses) return missing('سندهای هزینه');
  if ((query.measure === 'cheques_in' || query.measure === 'cheques_out' || query.measure === 'cheques_due') && !data.checks) return missing('چک‌ها');
  const usesProducts = query.measure === 'stock_value' || query.measure === 'low_stock' || query.measure === 'stale_stock' || (query.dimension === 'category' && !usesExpenses);
  if (usesProducts && !data.products) return missing('کارت کالاها');
  if (query.dimension === 'warehouse' && !(data.warehouses && data.warehouses.length > 0)) return missing('فهرست انبارها');
  if (query.dimension === 'salesperson' && !data.users) return missing('نام فروشنده‌ها');

  const env = makeEnv(data, access);
  switch (query.measure) {
    case 'receivables':
    case 'payables':
      return answerBalances(query, env);
    case 'stock_value':
    case 'low_stock':
    case 'stale_stock':
      return answerStock(query, env);
    case 'operating_profit':
      return answerProfitAndLoss(query, env);
    case 'cheques_due':
      return answerChequesDue(query, env);
    default: {
      const spec = flowSpec(query, env);
      return 'kind' in spec ? spec : answerFlow(query, env, spec);
    }
  }
}

// ───────────────────────────── From words to a query ─────────────────────────────

const MONTH_WORDS: Record<string, number> = {
  فروردین: 1, اردیبهشت: 2, خرداد: 3, تیر: 4, مرداد: 5, امرداد: 5, شهریور: 6,
  مهر: 7, آبان: 8, ابان: 8, آذر: 9, اذر: 9, دی: 10, بهمن: 11, اسفند: 12,
};
const EN_NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  fourteen: 14, fifteen: 15, twenty: 20, thirty: 30, sixty: 60, ninety: 90,
};
const alternation = (words: string[]): string => [...words].sort((a, b) => b.length - a.length).join('|');
const MONTH = alternation(Object.keys(MONTH_WORDS));
const NUM = `(\\d+|${alternation([...Object.keys(WORD_NUMBERS), ...Object.keys(EN_NUMBER_WORDS)])})`;
const DATE = `(?:\\d{4}[/-]\\d{1,2}[/-]\\d{1,2}|\\d{1,2} (?:${MONTH})(?: ماه)?(?: \\d{4})?|(?:${MONTH})(?: ماه)?(?: \\d{4})?)`;
const AGO = '(?:اخیر|گذشته|قبل|پیش)';
const AHEAD = '(?:آینده|اینده|بعد|دیگر)';

function toNumber(token: string): number | null {
  const value = /^\d+$/.test(token) ? Number(token) : (WORD_NUMBERS[token] ?? EN_NUMBER_WORDS[token]);
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : null;
}

/** Lower case, Persian letters and digits made uniform, punctuation dropped, a space at each end. */
function clean(text: string): string {
  return ` ${normalizePersianText(text ?? '').replace(/[؟?!.،,؛:«»"'()[\]]/g, ' ').replace(/\s+/g, ' ').trim()} `;
}

/** A written date as ISO. `end` asks for the last day when only a month is named. */
function parseDate(text: string, asOfIso: string, end: boolean): string | null {
  const numeric = text.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (numeric) {
    const [year, month, dayOfMonth] = numeric.slice(1).map(Number);
    if (year >= 1700) {
      const iso = `${numeric[1]}-${String(month).padStart(2, '0')}-${String(dayOfMonth).padStart(2, '0')}`;
      return isIsoDate(iso) ? iso : null;
    }
    if (month < 1 || month > 12 || dayOfMonth < 1 || dayOfMonth > jalaliMonthLength(year, month)) return null;
    return jalaliToIsoDate(year, month, dayOfMonth);
  }
  const named = text.match(new RegExp(`^(?:(\\d{1,2}) )?(${MONTH})(?: ماه)?(?: (\\d{4}))?$`));
  if (!named) return null;
  const month = MONTH_WORDS[named[2]];
  const now = toJalali(asOfIso);
  const year = named[3] ? Number(named[3]) : month <= now.jm ? now.jy : now.jy - 1;
  const length = jalaliMonthLength(year, month);
  const dayOfMonth = named[1] ? Number(named[1]) : end ? length : 1;
  if (dayOfMonth < 1 || dayOfMonth > length) return null;
  return jalaliToIsoDate(year, month, dayOfMonth);
}

function matchPeriod(text: string, asOfIso: string): BiPeriod | null {
  const range = text.match(new RegExp(` (?:از |from )?(${DATE}) (?:تا|الی|لغایت|to|until|till) (${DATE}) `));
  if (range) {
    const fromIso = parseDate(range[1], asOfIso, false);
    let toIso = parseDate(range[2], asOfIso, true);
    // «از آذر تا دی» with no year: the end is after the beginning.
    if (fromIso && toIso && toIso < fromIso && !/\d{4}/.test(range[2])) toIso = shiftMonthsIso(toIso, 12, /^\D/.test(range[2]));
    if (fromIso && toIso) return { kind: 'range', fromIso, toIso };
  }
  if (/ (?:امروز|today) /.test(text)) return { kind: 'today' };
  if (/ (?:دیروز|yesterday) /.test(text)) return { kind: 'yesterday' };

  const counted: Array<[RegExp, (n: number) => BiPeriod]> = [
    [new RegExp(` ${NUM} روز(?:ه)? (?:ی )?${AGO} | این ${NUM} روز | (?:last|past) ${NUM} days? `), (n) => ({ kind: 'last_days', days: n })],
    [new RegExp(` ${NUM} روز(?:ه)? (?:ی )?${AHEAD} | next ${NUM} days? `), (n) => ({ kind: 'next_days', days: n })],
    [new RegExp(` ${NUM} هفته (?:ی )?${AGO} | این ${NUM} هفته | (?:last|past) ${NUM} weeks? `), (n) => ({ kind: 'last_days', days: n * 7 })],
    [new RegExp(` ${NUM} هفته (?:ی )?${AHEAD} | next ${NUM} weeks? `), (n) => ({ kind: 'next_days', days: n * 7 })],
    [new RegExp(` ${NUM} ماه(?:ه)? (?:ی )?${AGO} | این ${NUM} ماه | (?:last|past) ${NUM} months? `), (n) => ({ kind: 'last_months', months: n })],
    [new RegExp(` ${NUM} ماه(?:ه)? (?:ی )?${AHEAD} | next ${NUM} months? `), (n) => ({ kind: 'next_days', days: n * 30 })],
    [new RegExp(` ${NUM} سال (?:ی )?${AGO} | (?:last|past) ${NUM} years? `), (n) => ({ kind: 'last_months', months: n * 12 })],
  ];
  for (const [pattern, build] of counted) {
    const found = text.match(pattern);
    const n = found && toNumber(found.slice(1).find(Boolean) ?? '');
    if (n) {
      const period = build(n);
      if (isValidPeriod(period)) return period;
    }
  }

  const named: Array<[RegExp, BiPeriod]> = [
    [/ (?:این هفته|هفته (?:ی )?جاری|this week) /, { kind: 'this_week' }],
    [/ (?:هفته (?:ی )?(?:گذشته|قبل|پیش)|last week|previous week) /, { kind: 'last_week' }],
    [/ (?:هفته (?:ی )?(?:آینده|اینده|بعد|دیگر)|next week) /, { kind: 'next_week' }],
    [/ هفته (?:ی )?اخیر /, { kind: 'last_days', days: 7 }],
    [/ (?:این ماه|ماه (?:ی )?جاری|this month) /, { kind: 'this_month' }],
    [/ (?:ماه (?:ی )?(?:گذشته|قبل|پیش)|last month|previous month) /, { kind: 'last_month' }],
    [/ (?:ماه (?:ی )?(?:آینده|اینده|بعد|دیگر)|next month) /, { kind: 'next_month' }],
    [/ ماه (?:ی )?اخیر /, { kind: 'last_days', days: 30 }],
    [/ (?:امسال|سال (?:ی )?جاری|این سال|this year) /, { kind: 'this_year' }],
    [/ (?:پارسال|سال (?:ی )?(?:گذشته|قبل|پیش)|last year|previous year) /, { kind: 'last_year' }],
    [/ سال (?:ی )?اخیر /, { kind: 'last_months', months: 12 }],
  ];
  for (const [pattern, period] of named) if (pattern.test(text)) return period;

  const month = text.match(new RegExp(` (${MONTH})(?: ماه)?(?: (\\d{4}))? `));
  if (month) {
    const period: BiPeriod = { kind: 'jalali_month', month: MONTH_WORDS[month[1]], ...(month[2] ? { year: Number(month[2]) } : {}) };
    if (isValidPeriod(period)) return period;
  }
  if (/ (?:از ابتدا|تاکنون|تا کنون|کل دوره|همه دوره ها|all time|so far) /.test(text)) return { kind: 'all' };
  return null;
}

/** The longest known name the text holds as whole words, and the text without it. */
function findName(text: string, names: ReadonlyArray<{ id: string; name: string }> | undefined): { id: string; rest: string } | null {
  let best: { id: string; needle: string } | null = null;
  for (const entry of names ?? []) {
    const needle = clean(entry.name);
    if (needle.trim().length < 3 || !text.includes(needle)) continue;
    if (!best || needle.length > best.needle.length) best = { id: entry.id, needle };
  }
  return best ? { id: best.id, rest: text.replace(best.needle, ' ') } : null;
}

const NOT_COVERED = /حقوق|دستمزد|مالیات|ارزش افزوده|وام|قسط|اقساط|استهلاک|دارایی ثابت|صندوق|بانک|نقدینگی|ترازنامه|سرمایه|برگشت از خرید|salary|payroll|\btax|\bvat\b|\bloan|\bcash\b|balance sheet|purchase returns?/;
const FORECAST = /پیش بینی|پیشبینی|برآورد|براورد|تخمین|forecast|predict|estimate|projection/;

function detectMeasure(t: string): { measure: BiMeasure; document?: BiFilter['document']; drafts?: boolean } | 'not_covered' | null {
  const has = (pattern: RegExp) => pattern.test(t);
  const customerBuying = has(/مشتری|خریدار|customer|client/) && !has(/تامین کننده|supplier|vendor/);
  if (has(/فروش نرفته|فروش نرفت|فروش نداشته|نفروخته|بدون فروش|راکد|not sold|unsold|dead stock|slow.moving/)) return { measure: 'stale_stock' };
  if (has(/رو به اتمام|در حال اتمام|کم موجود|موجودی کم|کمبود|کسری موجودی|تمام شده|نقطه سفارش|low stock|running low|run out|reorder/)) return { measure: 'low_stock' };
  if (has(/چک|cheques?|\bchecks?\b/)) {
    if (has(/پرداختنی|پرداختی|صادر|داده ایم|دادیم|داده شده|باید پاس|to pay|payable|issued|outgoing/)) return { measure: 'cheques_out' };
    if (has(/دریافتنی|دریافتی|گرفته|وصول|مشتری|collect|receiv|incoming/)) return { measure: 'cheques_in' };
    return { measure: 'cheques_due' };
  }
  if (has(NOT_COVERED)) return 'not_covered';
  const document: BiFilter['document'] = has(/برگشت|مرجوع|returns?\b/) ? 'sale_return' : has(/خرید|purchase/) && !customerBuying ? 'purchase' : has(/هزینه|expense/) ? 'expense' : undefined;
  if (has(/تعداد|چند (?:تا |عدد |فقره )?(?:فاکتور|سند|پیش نویس|برگه)|how many|number of/)) {
    return { measure: 'document_count', document, drafts: has(/پیش نویس|draft/) };
  }
  if (has(/میانگین|متوسط|average|\bavg\b/)) return { measure: 'average_invoice', document: document === 'expense' ? undefined : document };
  if (has(/بدهکاریم|بدهکارم|بدهکار هستیم|بدهکار هستم|بدهی ما|بدهی من|بدهی های ما|بدهی شرکت|طلبکاران|طلبکارها|بستانکاران|حساب های پرداختنی|پرداختنی|we owe|do we owe|payables?/)) return { measure: 'payables' };
  if (has(/بدهکار|مطالبات|طلب|بدهی|معوق|دریافتنی|receivables?|owes? us|owed/)) return { measure: 'receivables' };
  if (has(/موجودی|ارزش انبار|stock|inventory/)) return { measure: 'stock_value' };
  if (has(/سود خالص|سود عملیاتی|سود و زیان|صورت سود|net profit|operating profit|profit and loss|p&l/)) return { measure: 'operating_profit' };
  if (has(/سود|زیان|حاشیه|profit|margin/)) return { measure: 'gross_profit' };
  if (has(/هزینه|خرج|مخارج|expenses?|spend|spent/)) return { measure: 'expenses' };
  if (has(/برگشت|مرجوع|returns?\b|refund/)) return { measure: 'sale_returns' };
  if ((has(/خرید|purchases?|bought/) && !customerBuying) || has(/تامین کننده|supplier|vendor/)) return { measure: 'purchases' };
  if (has(/فروش|فروخت|درآمد|درامد|sales?\b|revenue|sold|sell|روند|trend|مشتری|کالا|محصول|خدمت|customer|product|item/)) return { measure: 'sales' };
  return null;
}

const SUPPLIER_SIDE: BiMeasure[] = ['purchases', 'payables', 'cheques_out'];

function detectDimension(t: string, measure: BiMeasure): BiDimension | undefined {
  const has = (pattern: RegExp) => pattern.test(t);
  const by = '(?:تفکیک|بر اساس|براساس|بر حسب|برحسب|به ازای)';
  if (has(new RegExp(`روزانه|روز به روز|هر روز|${by} روز|daily|by day|per day`))) return 'day';
  if (has(new RegExp(`هفتگی|هفته به هفته|هر هفته|${by} هفته|weekly|by week|per week`))) return 'week';
  if (has(new RegExp(`ماهانه|ماه به ماه|هر ماه|ماه های|ماههای|${by} ماه|monthly|by month|per month`))) return 'month';
  if (has(/ سن | سنی |ageing|aging|تفکیک سررسید/)) return 'ageing';
  if (has(/هر انبار|تفکیک انبار|انبارها|by warehouse|per warehouse|each warehouse/)) return 'warehouse';
  if (has(/دسته|گروه|سرفصل|category|categories/)) return 'category';
  const supplierSide = SUPPLIER_SIDE.includes(measure);
  if (!supplierSide && has(/فروشنده|بازاریاب|ویزیتور|کارشناس فروش|salesperson|sales ?rep|seller/)) return 'salesperson';
  if (has(/تامین کننده|فروشنده|supplier|vendor|مشتری|خریدار|customer|client|چه کسانی|چه کسی|کدام طرف|\bwho\b/)) return supplierSide ? 'supplier' : 'customer';
  if (has(/کالا|محصول|قلم|اقلام|خدمت|خدمات|پرفروش|product|item|goods/)) return 'product';
  return undefined;
}

const BALANCE_MEASURES: BiMeasure[] = ['receivables', 'payables', 'stock_value', 'low_stock'];
const CHEQUE_MEASURES: BiMeasure[] = ['cheques_in', 'cheques_out', 'cheques_due'];

/**
 * Reads a question in Persian or English into a typed query by its words, or says why it cannot. Pass
 * `knownParties` and `knownProducts` to let a question name one customer, supplier or item.
 */
export function matchBiQuery(text: string, options: BiOptions = {}): BiQuery | BiRefusal {
  const access = options.access;
  const asOfIso = day(options.asOfIso ?? todayIsoDate());
  let t = clean(text);
  if (!t.trim()) return refuse('پرسشی نوشته نشده است.', access);
  if (FORECAST.test(t)) return refuse('پیش‌بینی و برآورد نمی‌کنم؛ فقط از اسناد ثبت‌شده حساب می‌کنم.', access);

  const filter: BiFilter = {};
  const party = findName(t, options.knownParties);
  if (party) {
    filter.partyId = party.id;
    t = party.rest;
  }
  const product = findName(t, options.knownProducts);
  if (product) {
    filter.productId = product.id;
    t = product.rest;
  }

  // The words after "compared with" name the other period, not this one.
  let main = t;
  let comparison: BiComparison | undefined;
  const split = t.match(/^(.*?) (?:در مقایسه با|مقایسه با|نسبت به|در برابر|compared (?:with|to)|versus|vs) (.*)$/);
  let other: string | null = split ? ` ${split[2]}` : null;
  if (split) main = `${split[1]} `;
  else if (/ (?:مقایسه|compare) /.test(t)) {
    const joint = Math.max(t.lastIndexOf(' با '), t.lastIndexOf(' with '), t.lastIndexOf(' and '));
    other = joint > 0 ? t.slice(t.indexOf(' ', joint + 1)) : ' ';
    if (joint > 0) main = `${t.slice(0, joint)} `;
  }
  if (other !== null) {
    comparison = /پارسال|سال (?:ی )?(?:قبل|گذشته|پیش)|last year|previous year|year ago/.test(other)
      ? 'last_year'
      : /ماه (?:ی )?(?:قبل|گذشته|پیش)|last month|previous month|month ago/.test(other)
        ? 'last_month'
        : 'previous_period';
  }

  const detected = detectMeasure(t);
  if (detected === 'not_covered') return refuse('این موضوع هنوز از «پرسش از داده‌ها» پاسخ داده نمی‌شود.', access);
  if (!detected) {
    return refuse('این پرسش را هنوز بلد نیستم. با واژه‌هایی مثل فروش، خرید، هزینه، سود، بدهکار، چک یا موجودی بپرسید.', access);
  }
  const { measure } = detected;
  const entry = measureEntry(measure)!;
  if (detected.document) filter.document = detected.document;
  if (detected.drafts) filter.status = 'draft';

  let dimension = detectDimension(main, measure);
  if (dimension && !entry.dimensions.includes(dimension)) dimension = undefined;
  if (dimension === 'product' && filter.productId) dimension = undefined;
  if ((dimension === 'customer' || dimension === 'supplier') && filter.partyId) dimension = undefined;
  const trend = / (?:روند|trend) /.test(main);
  if (!dimension && trend && entry.dimensions.includes('day')) dimension = 'day';

  let period = matchPeriod(main, asOfIso);
  if (!period && measure === 'stale_stock') {
    const days = main.match(new RegExp(` ${NUM} (?:روز|days?) `));
    const weeks = main.match(new RegExp(` ${NUM} (?:هفته|weeks?) `));
    const months = main.match(new RegExp(` ${NUM} (?:ماه|months?) `));
    const n = (days && toNumber(days[1])) || (weeks && (toNumber(weeks[1]) ?? 0) * 7) || (months && (toNumber(months[1]) ?? 0) * 30) || 60;
    period = { kind: 'last_days', days: Math.min(n, 3660) };
  }
  if (!period) {
    if (BALANCE_MEASURES.includes(measure) || filter.status === 'draft') period = { kind: 'all' };
    else if (CHEQUE_MEASURES.includes(measure)) period = { kind: 'next_days', days: 30 };
    else if (dimension === 'month') period = { kind: 'last_months', months: 6 };
    else if (dimension === 'week') period = { kind: 'last_days', days: 56 };
    else if (dimension === 'day') period = { kind: 'last_days', days: 14 };
    else if (dimension) period = { kind: 'all' };
    else period = { kind: 'this_month' };
  }

  const ranked = main.match(new RegExp(` ${NUM} (?:تا )?(?:مشتری|کالا|محصول|تامین کننده|قلم|فروشنده|مورد)`)) ?? main.match(/ top (\d+) /);
  const limit = ranked ? toNumber(ranked[1]) : null;

  return {
    measure,
    ...(dimension ? { dimension } : {}),
    period,
    ...(comparison ? { comparison } : {}),
    ...(Object.keys(filter).length ? { filter } : {}),
    ...(limit ? { limit: Math.min(limit, 50) } : {}),
  };
}

/** Reads the question, then answers it: `matchBiQuery` then `runBiQuery`, with the names the snapshot holds. */
export function answerBusinessQuestion(text: string, data: BiData, options: BiOptions = {}): BiResult {
  const parties = new Map<string, string>();
  for (const invoice of data.invoices) if (invoice.partyId) parties.set(invoice.partyId, invoice.partyName);
  for (const balance of data.partyBalances) parties.set(balance.partyId, balance.partyName);
  const query = matchBiQuery(text, {
    asOfIso: data.asOfIso,
    knownParties: [...parties].map(([id, name]) => ({ id, name })),
    knownProducts: (data.products ?? []).map(({ id, name }) => ({ id, name })),
    ...options,
  });
  return 'kind' in query ? query : runBiQuery(query, data, options);
}

/**
 * The ready questions worth offering this business today: the ones that come back with figures.
 * Nothing here is fixed to one business or one trade; a shop with no recorded cost is not offered
 * gross profit, and is offered it the day a cost is recorded. A business with nothing recorded yet
 * gets the standard questions, so the card still shows what can be asked.
 */
export function biStartersFor(
  data: BiData,
  options: Parameters<typeof answerBusinessQuestion>[2] = {}
): ReadonlyArray<(typeof BI_QUERY_CATALOGUE.starters)[number]> {
  const answerable = BI_QUERY_CATALOGUE.starters.filter((starter) => {
    const result = answerBusinessQuestion(starter.questionFa, data, options);
    return result.kind === 'answer' && !result.empty;
  });
  return answerable.length > 0 ? answerable : BI_QUERY_CATALOGUE.starters;
}

