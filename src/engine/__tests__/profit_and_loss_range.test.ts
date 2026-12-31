import { describe, expect, it } from 'vitest';
import { buildLedgerAggregate, computeProfitAndLoss } from '../accounting.ts';
import type { AccountCode, JournalEntry } from '../types.ts';

const entry = (id: string, dateIso: string, lines: Array<[AccountCode, number, number]>): JournalEntry => ({
  id,
  businessId: 'b1',
  dateIso,
  referenceType: 'invoice',
  referenceId: `doc_${id}`,
  description: id,
  lines: lines.map(([accountCode, debitRial, creditRial]) => ({ accountCode, accountName: accountCode, debitRial, creditRial })),
  createdBy: 'u1',
  createdAt: dateIso,
});

// A sale with its cost in each of three months, an expense in the middle one, a return in the last.
const entries: JournalEntry[] = [
  entry('oct', '2026-10-10', [['1010', 1_000, 0], ['4100', 0, 1_000], ['5200', 600, 0], ['1200', 0, 600]]),
  entry('nov', '2026-11-10', [['1010', 2_000, 0], ['4100', 0, 2_000], ['5200', 1_100, 0], ['1200', 0, 1_100]]),
  entry('nov_exp', '2026-11-20', [['6100', 300, 0], ['1010', 0, 300]]),
  entry('dec', '2026-12-05', [['1010', 4_000, 0], ['4100', 0, 4_000], ['5200', 2_500, 0], ['1200', 0, 2_500]]),
  entry('dec_ret', '2026-12-06', [['4110', 500, 0], ['1010', 0, 500]]),
];

describe('profit and loss for a range of dates', () => {
  it('gives every caller without a range exactly what it got before', () => {
    const whole = computeProfitAndLoss(entries);
    expect(whole).toMatchObject({ salesRevenueRial: 7_000, salesReturnsRial: 500, cogsRial: 4_200, expensesRial: 300, operatingProfitRial: 2_000 });
    expect(computeProfitAndLoss(entries, buildLedgerAggregate(entries))).toEqual(whole);
    expect(computeProfitAndLoss(entries, undefined, undefined)).toEqual(whole);
    expect(computeProfitAndLoss(entries, undefined, {})).toEqual(whole);
  });

  it('counts only the entries dated inside the range, both ends included', () => {
    const november = computeProfitAndLoss(entries, undefined, { fromIso: '2026-11-10', toIso: '2026-11-20' });
    expect(november).toMatchObject({ salesRevenueRial: 2_000, salesReturnsRial: 0, cogsRial: 1_100, grossProfitRial: 900, expensesRial: 300, operatingProfitRial: 600 });
    expect(november.trace.documentIds).toEqual(['doc_nov', 'doc_nov_exp']);
  });

  it('takes an open end as "from the start" or "until the end"', () => {
    expect(computeProfitAndLoss(entries, undefined, { toIso: '2026-10-31' }).operatingProfitRial).toBe(400);
    expect(computeProfitAndLoss(entries, undefined, { fromIso: '2026-12-01' })).toMatchObject({ netSalesRial: 3_500, cogsRial: 2_500, operatingProfitRial: 1_000 });
  });

  it('ignores a ledger built for the whole books when a range is asked for', () => {
    const whole = buildLedgerAggregate(entries);
    expect(computeProfitAndLoss(entries, whole, { fromIso: '2026-10-01', toIso: '2026-10-31' }).salesRevenueRial).toBe(1_000);
  });

  it('reads the day of an entry that carries a time', () => {
    const timed = [{ ...entries[0], dateIso: '2026-10-10T21:30:00.000Z' }];
    expect(computeProfitAndLoss(timed, undefined, { fromIso: '2026-10-10', toIso: '2026-10-10' }).salesRevenueRial).toBe(1_000);
  });

  it('is all zeros for a range with nothing in it', () => {
    expect(computeProfitAndLoss(entries, undefined, { fromIso: '2027-01-01', toIso: '2027-01-31' })).toMatchObject({ salesRevenueRial: 0, cogsRial: 0, expensesRial: 0, operatingProfitRial: 0 });
  });
});
