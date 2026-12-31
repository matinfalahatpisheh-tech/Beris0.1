/**
 * The five analyses the dashboard first had, kept as a thin layer over `biQuery.ts` for callers that still
 * name an analysis by id. Everything is computed there; this file only maps an id to its query and the
 * answer back to the old shape. New code should call `answerBusinessQuestion` or `runBiQuery` directly.
 */
import { matchBiQuery, runBiQuery, type BiData, type BiOptions, type BiQuery } from './biQuery.ts';

export type { BiData } from './biQuery.ts';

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

export const BI_SUGGESTIONS: ReadonlyArray<{ id: BiAnalysisId; questionFa: string; questionEn: string }> = [
  { id: 'sales_trend', questionFa: 'روند فروش دو هفتهٔ اخیر', questionEn: 'Sales trend over the last two weeks' },
  { id: 'monthly_sales', questionFa: 'فروش ماهانه', questionEn: 'Sales by month' },
  { id: 'top_customers', questionFa: 'بهترین مشتری‌ها', questionEn: 'Top customers' },
  { id: 'top_products', questionFa: 'پرفروش‌ترین کالاها', questionEn: 'Best-selling items' },
  { id: 'receivables', questionFa: 'چه کسانی بدهکارند؟', questionEn: 'Who owes us?' },
];

const QUERIES: Record<BiAnalysisId, BiQuery> = {
  sales_trend: { measure: 'sales', dimension: 'day', period: { kind: 'last_days', days: 14 } },
  monthly_sales: { measure: 'sales', dimension: 'month', period: { kind: 'last_months', months: 6 } },
  top_customers: { measure: 'sales', dimension: 'customer', period: { kind: 'all' } },
  top_products: { measure: 'sales', dimension: 'product', period: { kind: 'all' } },
  receivables: { measure: 'receivables', dimension: 'customer', period: { kind: 'all' } },
};

/** The analysis a question asks for, or null when it is none of the five (the wider matcher may still know it). */
export function matchBiQuestion(question: string): BiAnalysisId | null {
  const query = matchBiQuery(question ?? '');
  if ('kind' in query) return null;
  if (query.measure === 'receivables') return 'receivables';
  if (query.measure !== 'sales') return null;
  if (query.dimension === 'customer') return 'top_customers';
  if (query.dimension === 'product') return 'top_products';
  if (query.dimension === 'month') return 'monthly_sales';
  return !query.dimension || query.dimension === 'day' || query.dimension === 'week' ? 'sales_trend' : null;
}

/** `options.access` says what the person asking may see; who owes what needs the whole ledger. */
export function runBiAnalysis(id: BiAnalysisId, data: BiData, options: BiOptions = {}): BiAnswer {
  const result = runBiQuery(QUERIES[id], data, options);
  if (result.kind === 'refusal') {
    return { id, titleFa: '', chart: 'bars', points: [], summaryFa: result.reasonFa, basisFa: '', empty: true };
  }
  return {
    id,
    titleFa: result.titleFa,
    chart: result.chart,
    points: (result.series[0]?.rows ?? []).map((row) => ({ label: row.label, valueRial: row.value })),
    summaryFa: result.summaryFa,
    basisFa: result.basisFa,
    empty: result.empty,
  };
}
