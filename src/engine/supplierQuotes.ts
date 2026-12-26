import type { ProductSupplierLink } from './types.ts';

export const DEFAULT_SUPPLIER_QUOTE_FRESHNESS_DAYS = 30;

export type SupplierQuoteStatus = 'current' | 'stale' | 'invalid';

export interface SupplierQuoteAssessment {
  quote: ProductSupplierLink;
  status: SupplierQuoteStatus;
  ageDays: number | null;
  reasonFa: string | null;
}

export interface SupplierQuoteComparison {
  asOfIso: string;
  freshnessDays: number;
  assessments: SupplierQuoteAssessment[];
  currentQuotes: ProductSupplierLink[];
  staleQuotes: ProductSupplierLink[];
  invalidQuotes: ProductSupplierLink[];
  lowestPrice: ProductSupplierLink | null;
  fastestDelivery: ProductSupplierLink | null;
  longestPaymentTerms: ProductSupplierLink | null;
}

function parseStrictIsoDate(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(timestamp)) return null;
  return new Date(timestamp).toISOString().slice(0, 10) === value ? timestamp : null;
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareStableSupplier(left: ProductSupplierLink, right: ProductSupplierLink): number {
  return compareText(left.supplierName.trim(), right.supplierName.trim())
    || compareText(left.supplierId, right.supplierId)
    || compareText(left.id, right.id);
}

function isSafeNonNegativeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

/**
 * Compare recorded quotes for one product without inventing a composite "best supplier" score.
 * A quote is eligible only when its price and commercial terms are valid and its date is
 * between today and the freshness window (inclusive). This is an advisory view, not a PO.
 */
export function compareSupplierQuotes(
  quotes: ProductSupplierLink[],
  asOfIso: string,
  freshnessDays = DEFAULT_SUPPLIER_QUOTE_FRESHNESS_DAYS
): SupplierQuoteComparison {
  const asOfTimestamp = parseStrictIsoDate(asOfIso);
  if (asOfTimestamp === null) {
    throw new RangeError('تاریخ مبنای مقایسه باید به قالب معتبر YYYY-MM-DD باشد.');
  }
  if (!Number.isSafeInteger(freshnessDays) || freshnessDays < 0 || freshnessDays > 365) {
    throw new RangeError('بازه تازگی استعلام باید عدد صحیحی بین صفر تا ۳۶۵ روز باشد.');
  }

  const assessments = quotes.map((quote): SupplierQuoteAssessment => {
    if (!quote.supplierId.trim() || !quote.supplierName.trim()) {
      return { quote, status: 'invalid', ageDays: null, reasonFa: 'اطلاعات تأمین‌کننده کامل نیست.' };
    }
    if (!Number.isSafeInteger(quote.lastQuotedPriceRial) || quote.lastQuotedPriceRial <= 0) {
      return { quote, status: 'invalid', ageDays: null, reasonFa: 'قیمت استعلام باید مبلغ صحیح و بیشتر از صفر باشد.' };
    }
    if (!isSafeNonNegativeInteger(quote.minOrderQty) || quote.minOrderQty < 1) {
      return { quote, status: 'invalid', ageDays: null, reasonFa: 'حداقل سفارش معتبر نیست.' };
    }
    if (!isSafeNonNegativeInteger(quote.leadTimeDays)) {
      return { quote, status: 'invalid', ageDays: null, reasonFa: 'زمان تأمین معتبر نیست.' };
    }
    if (!isSafeNonNegativeInteger(quote.paymentTermsDays)) {
      return { quote, status: 'invalid', ageDays: null, reasonFa: 'مهلت تسویه معتبر نیست.' };
    }

    const quoteTimestamp = parseStrictIsoDate(quote.lastQuotedDateIso);
    if (quoteTimestamp === null) {
      return { quote, status: 'invalid', ageDays: null, reasonFa: 'تاریخ استعلام معتبر نیست.' };
    }

    const ageDays = Math.round((asOfTimestamp - quoteTimestamp) / 86_400_000);
    if (ageDays < 0) {
      return { quote, status: 'invalid', ageDays, reasonFa: 'تاریخ استعلام در آینده ثبت شده است.' };
    }
    if (ageDays > freshnessDays) {
      return { quote, status: 'stale', ageDays, reasonFa: `استعلام قدیمی است؛ ${ageDays} روز از ثبت آن گذشته است.` };
    }
    return { quote, status: 'current', ageDays, reasonFa: null };
  });

  const sortBySupplier = (a: SupplierQuoteAssessment, b: SupplierQuoteAssessment) =>
    compareStableSupplier(a.quote, b.quote);
  const currentAssessments = assessments
    .filter((item) => item.status === 'current')
    .sort(sortBySupplier);

  const currentQuotes = currentAssessments.map((item) => item.quote);
  const staleQuotes = assessments
    .filter((item) => item.status === 'stale')
    .sort(sortBySupplier)
    .map((item) => item.quote);
  const invalidQuotes = assessments
    .filter((item) => item.status === 'invalid')
    .sort(sortBySupplier)
    .map((item) => item.quote);

  const newestFirst = (a: ProductSupplierLink, b: ProductSupplierLink) =>
    compareText(b.lastQuotedDateIso, a.lastQuotedDateIso) || compareStableSupplier(a, b);
  const lowestPrice = [...currentQuotes].sort((a, b) =>
    (a.lastQuotedPriceRial < b.lastQuotedPriceRial ? -1 : a.lastQuotedPriceRial > b.lastQuotedPriceRial ? 1 : 0)
      || newestFirst(a, b)
  )[0] ?? null;
  const fastestDelivery = [...currentQuotes].sort((a, b) =>
    (a.leadTimeDays < b.leadTimeDays ? -1 : a.leadTimeDays > b.leadTimeDays ? 1 : 0)
      || (a.lastQuotedPriceRial < b.lastQuotedPriceRial ? -1 : a.lastQuotedPriceRial > b.lastQuotedPriceRial ? 1 : 0)
      || compareStableSupplier(a, b)
  )[0] ?? null;
  const longestPaymentTerms = [...currentQuotes].sort((a, b) =>
    (a.paymentTermsDays > b.paymentTermsDays ? -1 : a.paymentTermsDays < b.paymentTermsDays ? 1 : 0)
      || (a.lastQuotedPriceRial < b.lastQuotedPriceRial ? -1 : a.lastQuotedPriceRial > b.lastQuotedPriceRial ? 1 : 0)
      || compareStableSupplier(a, b)
  )[0] ?? null;

  return {
    asOfIso,
    freshnessDays,
    assessments: [...assessments].sort(sortBySupplier),
    currentQuotes,
    staleQuotes,
    invalidQuotes,
    lowestPrice,
    fastestDelivery,
    longestPaymentTerms,
  };
}
