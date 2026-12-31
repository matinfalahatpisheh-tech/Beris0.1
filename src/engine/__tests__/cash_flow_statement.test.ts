import { describe, expect, it } from 'vitest';
import { computeCashFlowStatement } from '../accounting.ts';
import type { AccountCode, JournalEntry } from '../types.ts';

let n = 0;
const entry = (...lines: Array<[AccountCode, number, number]>): JournalEntry =>
  ({
    id: `jrn_${++n}`, businessId: 'biz', dateIso: '2026-12-22', referenceType: 'manual', referenceId: `ref_${n}`, description: '',
    lines: lines.map(([accountCode, debitRial, creditRial]) => ({ accountCode, accountName: '', debitRial, creditRial })),
    createdBy: 'u', createdAt: '2026-12-22T08:00:00.000Z',
  }) as JournalEntry;

describe('the cash-flow statement keeps the business\'s own activity apart from what the owners put in', () => {
  it('does not count the opening balance or capital as cash earned by operations', () => {
    const cf = computeCashFlowStatement([
      entry(['1010', 50_000, 0], ['1200', 30_000, 0], ['3100', 0, 80_000]), // opening cash and goods
      entry(['1020', 20_000, 0], ['3100', 0, 20_000]), // capital paid into the bank
      entry(['1010', 7_000, 0], ['4100', 0, 7_000]), // a cash sale
      entry(['6100', 2_000, 0], ['1020', 0, 2_000]), // an expense from the bank
      entry(['3100', 4_000, 0], ['1010', 0, 4_000]), // the owner takes money out
    ]);
    expect(cf.openingAndCapitalRial).toBe(66_000);
    expect([cf.operatingCashInRial, cf.operatingCashOutRial, cf.netOperatingCashFlowRial]).toEqual([7_000, 2_000, 5_000]);
    expect(cf.endingCashAndBankRial).toBe(71_000);
  });

  it('does not count moving money between the cash box and the bank as money in and money out', () => {
    const cf = computeCashFlowStatement([
      entry(['1010', 9_000, 0], ['4100', 0, 9_000]),
      entry(['1020', 6_000, 0], ['1010', 0, 6_000]),
    ]);
    expect([cf.operatingCashInRial, cf.operatingCashOutRial, cf.endingCashAndBankRial]).toEqual([9_000, 0, 9_000]);
  });

  it('splits an entry that mixes capital with trade', () => {
    // 10,000 arrives: 6,000 is capital, 4,000 is a sale.
    const cf = computeCashFlowStatement([entry(['1010', 10_000, 0], ['3100', 0, 6_000], ['4100', 0, 4_000])]);
    expect([cf.openingAndCapitalRial, cf.operatingCashInRial, cf.operatingCashOutRial]).toEqual([6_000, 4_000, 0]);
  });
});
