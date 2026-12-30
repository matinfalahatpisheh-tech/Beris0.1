/**
 * The calm home shows three things: what needs a decision, how money is moving, and what just happened.
 * These helpers pick and shape that little, from the same data the detailed home uses (Hick's law: fewer
 * choices on the first screen; Miller: small groups).
 */
import { addDaysIso } from '../../engine/jalali.ts';
import type { InvoiceRecord } from '../../engine/types.ts';
import type { HomePriorityItem } from '../../services/homeAggregation.ts';

export const ATTENTION_LIMIT = 3;

/** Net confirmed sales for each of the last `days` days ending at `asOfIso`, oldest first, in rial. */
export function dailyNetSales(invoices: InvoiceRecord[], asOfIso: string, days: number): number[] {
  const index = new Map<string, number>();
  for (let i = 0; i < days; i++) index.set(addDaysIso(asOfIso, i - (days - 1)), i);
  const series = new Array<number>(days).fill(0);
  for (const invoice of invoices) {
    if (invoice.status !== 'confirmed') continue;
    if (invoice.type !== 'sale' && invoice.type !== 'sale_return') continue;
    const slot = index.get(invoice.issueDateIso.slice(0, 10));
    if (slot === undefined) continue;
    series[slot] += invoice.type === 'sale' ? invoice.grandTotalRial : -invoice.grandTotalRial;
  }
  return series;
}

/** Later half against earlier half, in whole percent. Null when the earlier half gives no base to compare with. */
export function trendPct(series: number[]): number | null {
  if (series.length < 2) return null;
  const half = Math.floor(series.length / 2);
  const sum = (part: number[]) => part.reduce((total, value) => total + value, 0);
  const before = sum(series.slice(0, half));
  const after = sum(series.slice(series.length - half));
  if (before <= 0) return null;
  return Math.round(((after - before) / before) * 100);
}

/** A smooth line through the series inside a width x height box. Null when there is nothing to draw. */
export function sparklinePath(series: number[], width: number, height: number): string | null {
  if (series.length < 2) return null;
  const min = Math.min(...series);
  const max = Math.max(...series);
  if (max === min) return null;
  const pad = 3;
  const x = (i: number) => (i / (series.length - 1)) * width;
  const y = (value: number) => pad + (1 - (value - min) / (max - min)) * (height - pad * 2);
  let path = `M${x(0).toFixed(1)} ${y(series[0]).toFixed(1)}`;
  for (let i = 1; i < series.length; i++) {
    const midX = ((x(i - 1) + x(i)) / 2).toFixed(1);
    path += ` C${midX} ${y(series[i - 1]).toFixed(1)}, ${midX} ${y(series[i]).toFixed(1)}, ${x(i).toFixed(1)} ${y(series[i]).toFixed(1)}`;
  }
  return path;
}

export function pickAttention(priorities: HomePriorityItem[]): { shown: HomePriorityItem[]; moreCount: number } {
  const relevant = priorities.filter((item) => item.kind !== 'expiry');
  return { shown: relevant.slice(0, ATTENTION_LIMIT), moreCount: Math.max(0, relevant.length - ATTENTION_LIMIT) };
}
