import { describe, expect, it } from 'vitest';
import { performThreeWayMatch } from '../accounting.ts';
import type { InvoiceRecord } from '../types.ts';

const doc = (over: Partial<InvoiceRecord>): InvoiceRecord =>
  ({
    id: 'i', number: 'N', type: 'sale', status: 'confirmed', docKind: 'invoice', partyId: 'p', partyName: 'مشتری',
    issueDateIso: '2026-12-22', grandTotalRial: 5_000_000, lines: [], ...over,
  }) as InvoiceRecord;

describe('duplicate document alert', () => {
  const quote = doc({ id: 'q', number: 'Q-1', docKind: 'quote', status: 'converted' });
  const invoice = doc({ id: 'a', number: 'S-1' });

  it('does not take a converted quote and its own invoice for duplicates', () => {
    expect(performThreeWayMatch([quote, invoice], [])).toEqual([]);
    expect(performThreeWayMatch([invoice, quote], [])).toEqual([]);
  });

  it('still reports a second invoice with the same day, party and amount', () => {
    const issues = performThreeWayMatch([quote, invoice, doc({ id: 'b', number: 'S-2' })], []);
    expect(issues.map((i) => [i.issueType, i.invoiceId])).toEqual([['duplicate_suspected', 'b']]);
  });
});
