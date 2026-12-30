import { describe, expect, it } from 'vitest';
import type { InvoiceRecord } from '../../../engine/types';
import { dailyNetSales, pickAttention, sparklinePath, trendPct } from '../calmHomeModel';

const inv = (over: Partial<InvoiceRecord>): InvoiceRecord =>
  ({ id: Math.random().toString(36), status: 'confirmed', type: 'sale', issueDateIso: '2026-12-19', grandTotalRial: 100, ...over }) as InvoiceRecord;

describe('calm home: the money pulse', () => {
  it('sums confirmed sales per day, oldest day first, and takes returns off', () => {
    const series = dailyNetSales(
      [
        inv({ issueDateIso: '2026-12-19', grandTotalRial: 500 }),
        inv({ issueDateIso: '2026-12-19', type: 'sale_return', grandTotalRial: 200 }),
        inv({ issueDateIso: '2026-12-17', grandTotalRial: 70 }),
        inv({ issueDateIso: '2026-12-19', status: 'draft', grandTotalRial: 9000 }),
        inv({ issueDateIso: '2026-12-19', type: 'purchase', grandTotalRial: 9000 }),
        inv({ issueDateIso: '2026-12-10', grandTotalRial: 9000 }),
      ],
      '2026-12-19',
      3
    );
    expect(series).toEqual([70, 0, 300]);
  });

  it('says how the later half compares with the earlier half, or nothing when there is no base', () => {
    expect(trendPct([100, 100, 150, 150])).toBe(50);
    expect(trendPct([200, 200, 100, 100])).toBe(-50);
    expect(trendPct([0, 0, 100, 100])).toBeNull();
    expect(trendPct([])).toBeNull();
  });

  it('draws nothing for a flat or empty series, so an empty business shows no made-up curve', () => {
    expect(sparklinePath([], 100, 40)).toBeNull();
    expect(sparklinePath([0, 0, 0], 100, 40)).toBeNull();
    const path = sparklinePath([0, 50, 100], 100, 40);
    expect(path).toMatch(/^M/);
    expect(path).not.toMatch(/NaN/);
  });
});

describe('calm home: what needs attention', () => {
  const p = (id: string, kind = 'check') => ({ id, kind, titleFa: id }) as never;

  it('shows at most three, skips expiry (it has its own screen) and counts the rest', () => {
    const out = pickAttention([p('a'), p('b', 'expiry'), p('c'), p('d'), p('e')]);
    expect(out.shown.map((x) => x.id)).toEqual(['a', 'c', 'd']);
    expect(out.moreCount).toBe(1);
  });

  it('has nothing more when everything fits', () => {
    expect(pickAttention([p('a')]).moreCount).toBe(0);
  });
});
