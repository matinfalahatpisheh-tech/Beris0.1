/**
 * The dashboard's analyst: a small, fixed set of analyses over the posted books, chosen by the words of
 * a question. Every figure is computed here from confirmed documents; nothing is estimated or generated.
 * A language model may later choose the analysis for a question it words differently, but it never
 * supplies a number (the app's rule: AI proposes, the engine computes, a person decides).
 */
import { addDaysIso, toJalali } from './jalali.ts';
import { formatToman } from './money.ts';
import { normalizePersianText, toPersianDigits } from './persian.ts';
import type { InvoiceRecord, PartyBalanceSummary } from './types.ts';

export type BiAnalysisId = 'sales_trend' | 'monthly_sales' | 'top_customers' | 'top_products' | 'receivables';

export interface BiPoint {
  label: string;
  valueRial: number;
}

export interface BiAnswer {
  id: BiAnalysisId;
  titleFa: string;
  chart: 'bars' | 'line';
  points: BiPoint[];
  /** One sentence with the headline of the chart. */
  summaryFa: string;
  /** What the figures are made of, so the reader can check them. */
  basisFa: string;
  empty: boolean;
}

export interface BiData {
  invoices: InvoiceRecord[];
  partyBalances: PartyBalanceSummary[];
  asOfIso: string;
}

export const BI_SUGGESTIONS: ReadonlyArray<{ id: BiAnalysisId; questionFa: string; questionEn: string }> = [
  { id: 'sales_trend', questionFa: 'روند فروش دو هفتهٔ اخیر', questionEn: 'Sales over the last two weeks' },
  { id: 'monthly_sales', questionFa: 'فروش ماهانه', questionEn: 'Sales by month' },
  { id: 'top_customers', questionFa: 'بهترین مشتری‌ها', questionEn: 'Top customers' },
  { id: 'top_products', questionFa: 'پرفروش‌ترین کالاها', questionEn: 'Best-selling items' },
  { id: 'receivables', questionFa: 'چه کسانی بدهکارند؟', questionEn: 'Who owes us?' },
];

const TOP = 5;
const TREND_DAYS = 14;
const MONTHS = 6;

// Checked in this order: the more specific wording first.
const WORDS: ReadonlyArray<[BiAnalysisId, RegExp]> = [
  ['receivables', /بدهکار|مطالبات|طلب|بدهی مشتری|معوق/],
  ['top_customers', /مشتری/],
  ['top_products', /کالا|محصول|پرفروش|خدمت/],
  ['monthly_sales', /ماهانه|ماه به ماه|هر ماه|ماه های|ماههای/],
  ['sales_trend', /روند|روزانه|هفته|فروش/],
];

/**
 * Subjects none of the analyses covers: purchases, costs, profit, stock, cheques, pay, suppliers and what
 * the business itself owes. A question about one of them is not answered with a sales chart because it
 * also holds a word such as «ماهانه» or «کالا».
 */
const NOT_COVERED = /هزینه|سود|زیان|موجودی|انبار|چک|حقوق|دستمزد|مالیات|تامین کننده|فروشنده|بدهکاریم|بدهکارم|بدهکار هستیم|بدهکار هستم|بدهی ما|بدهی من|طلبکاران|طلبکارها|پرداختنی/;

export function matchBiQuestion(question: string): BiAnalysisId | null {
  const text = normalizePersianText(question ?? '').replace(/‌/g, ' ');
  if (!text.trim()) return null;
  if (NOT_COVERED.test(text)) return null;
  // «خرید» is ours to answer only as what a customer bought from us.
  if (/خرید/.test(text) && !/مشتری/.test(text)) return null;
  for (const [id, pattern] of WORDS) if (pattern.test(text)) return id;
  return null;
}

/** Confirmed sales count up, confirmed sale returns count down; everything else is not a sale. */
function signedSale(invoice: InvoiceRecord): 1 | -1 | 0 {
  if (invoice.status !== 'confirmed') return 0;
  if (invoice.type === 'sale') return 1;
  if (invoice.type === 'sale_return') return -1;
  return 0;
}

/**
 * Adds figures up by what the thing is (its id), not by how it was written: two customers can share a
 * name, and one customer or product can be worded differently from one document to the next. Each is
 * shown under the name on its latest document.
 */
function tally() {
  const rows = new Map<string, { label: string; dateIso: string; valueRial: number }>();
  return {
    add(key: string, label: string, dateIso: string, valueRial: number): void {
      const row = rows.get(key);
      if (!row) {
        rows.set(key, { label, dateIso, valueRial });
        return;
      }
      row.valueRial += valueRial;
      if (dateIso >= row.dateIso) {
        row.label = label;
        row.dateIso = dateIso;
      }
    },
    ranked(): BiPoint[] {
      return [...rows.values()]
        .filter((row) => row.valueRial > 0)
        .sort((a, b) => b.valueRial - a.valueRial)
        .slice(0, TOP)
        .map(({ label, valueRial }) => ({ label, valueRial }));
    },
  };
}

const NOTHING = 'هنوز فروش ثبت‌شده‌ای برای این تحلیل وجود ندارد.';

export function runBiAnalysis(id: BiAnalysisId, data: BiData): BiAnswer {
  const answer = (titleFa: string, chart: BiAnswer['chart'], points: BiPoint[], summaryFa: string, basisFa: string): BiAnswer => {
    const empty = points.every((point) => point.valueRial === 0);
    return { id, titleFa, chart, points: empty ? [] : points, summaryFa: empty ? NOTHING : summaryFa, basisFa, empty };
  };

  if (id === 'top_customers') {
    const totals = tally();
    for (const invoice of data.invoices) {
      const sign = signedSale(invoice);
      if (sign) totals.add(invoice.partyId || `name:${invoice.partyName}`, invoice.partyName, invoice.issueDateIso, sign * invoice.grandTotalRial);
    }
    const points = totals.ranked();
    return answer(
      'بهترین مشتری‌ها',
      'bars',
      points,
      points[0] ? `بیشترین خرید از «${points[0].label}» است: ${formatToman(points[0].valueRial)}.` : NOTHING,
      'جمع فاکتورهای فروش قطعی هر مشتری، پس از کسر برگشت از فروش'
    );
  }

  if (id === 'top_products') {
    const totals = tally();
    for (const invoice of data.invoices) {
      const sign = signedSale(invoice);
      if (!sign) continue;
      for (const line of invoice.lines ?? []) {
        const name = line.description || '—';
        // A line without a catalogue item (a one-off service) can only be told apart by its wording.
        totals.add(line.productId ? `id:${line.productId}` : `name:${name}`, name, invoice.issueDateIso, sign * line.netRial);
      }
    }
    const points = totals.ranked();
    return answer(
      'پرفروش‌ترین کالاها و خدمات',
      'bars',
      points,
      points[0] ? `«${points[0].label}» بیشترین فروش را دارد: ${formatToman(points[0].valueRial)}.` : NOTHING,
      'جمع ردیف‌های فاکتورهای فروش قطعی هر قلم، پس از کسر برگشت از فروش'
    );
  }

  if (id === 'receivables') {
    const points = [...data.partyBalances]
      .filter((balance) => balance.netReceivableRial > 0)
      .sort((a, b) => b.netReceivableRial - a.netReceivableRial)
      .slice(0, TOP)
      .map((balance) => ({ label: balance.partyName, valueRial: balance.netReceivableRial }));
    const empty = points.length === 0;
    return {
      id,
      titleFa: 'بیشترین مطالبات باز',
      chart: 'bars',
      points,
      summaryFa: empty ? 'مطالبهٔ بازی از مشتریان وجود ندارد.' : `بیشترین طلب از «${points[0].label}» است: ${formatToman(points[0].valueRial)}.`,
      basisFa: 'ماندهٔ حساب هر طرف‌حساب در دفتر کل (طلب ما از او)',
      empty,
    };
  }

  if (id === 'monthly_sales') {
    // The six Jalali months ending with the month of `asOfIso`, oldest first.
    const now = toJalali(data.asOfIso);
    const months = Array.from({ length: MONTHS }, (_, i) => {
      const back = MONTHS - 1 - i;
      const index = now.jy * 12 + (now.jm - 1) - back;
      return { jy: Math.floor(index / 12), jm: (index % 12) + 1 };
    });
    const totals = months.map(() => 0);
    let monthName = '';
    for (const invoice of data.invoices) {
      const sign = signedSale(invoice);
      if (!sign) continue;
      const date = toJalali(invoice.issueDateIso);
      const slot = months.findIndex((month) => month.jy === date.jy && month.jm === date.jm);
      if (slot >= 0) totals[slot] += sign * invoice.grandTotalRial;
      if (slot === MONTHS - 1) monthName = date.monthName;
    }
    const points = months.map((month, i) => ({ label: toPersianDigits(`${month.jy}/${String(month.jm).padStart(2, '0')}`), valueRial: totals[i] }));
    return answer(
      'فروش ماهانه',
      'bars',
      points,
      `فروش ${monthName || 'این ماه'}: ${formatToman(Math.max(0, totals[MONTHS - 1]))}.`,
      `جمع فاکتورهای فروش قطعی هر ماه در ${toPersianDigits(MONTHS)} ماه اخیر، پس از کسر برگشت از فروش`
    );
  }

  const slots = new Map<string, number>();
  for (let i = 0; i < TREND_DAYS; i++) slots.set(addDaysIso(data.asOfIso, i - (TREND_DAYS - 1)), i);
  const series = new Array<number>(TREND_DAYS).fill(0);
  for (const invoice of data.invoices) {
    const sign = signedSale(invoice);
    const slot = slots.get(invoice.issueDateIso.slice(0, 10));
    if (sign && slot !== undefined) series[slot] += sign * invoice.grandTotalRial;
  }
  const days = [...slots.keys()];
  const total = series.reduce((sum, value) => sum + value, 0);
  return answer(
    'روند فروش دو هفتهٔ اخیر',
    'line',
    series.map((valueRial, i) => ({ label: toJalali(days[i]).formatted.slice(5), valueRial })),
    `جمع فروش ${toPersianDigits(TREND_DAYS)} روز اخیر: ${formatToman(Math.max(0, total))}.`,
    'جمع فاکتورهای فروش قطعی هر روز، پس از کسر برگشت از فروش'
  );
}
