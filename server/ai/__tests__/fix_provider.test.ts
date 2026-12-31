import { describe, expect, it } from 'vitest';
import { ModelAiProvider, rankCandidatesByText } from '../provider.ts';

const ctx = { parties: [], products: [] };

function providerWith(answer: object) {
  return new ModelAiProvider({ label: 'test', modelId: 'test', generateJson: async () => JSON.stringify(answer) } as never);
}

describe('OCR never invents missing values', () => {
  it('check: missing serial/bank/due date stay empty and are flagged for review', async () => {
    const answer = { partyName: 'علی', sayadId: '1234567890123456', amountRial: 1000 };
    const res = await providerWith(answer).extractCheckFromImage('AAAA', 'image/png', ctx);
    expect(res.serialNumber).toBe('');
    expect(res.bankName).toBe('');
    expect(res.dueDateIso).toBe('');
    expect(res.needsReview).toBe(true);
    expect(res.missingFields).toEqual(expect.arrayContaining(['serialNumber', 'bankName', 'dueDateIso']));
  });

  it('invoice: missing date stays empty with zero confidence and needsReview', async () => {
    const answer = {
        partyName: 'علی',
        partyConfidence: 0.9,
        currency: 'rial',
        lines: [{ description: 'کالا', qty: 1, unitPrice: 10, confidence: 0.9 }],
      };
    const res = await providerWith(answer).extractInvoiceFromImage('AAAA', 'image/png', ctx);
    expect(res.issueDateIso).toBe('');
    expect(res.dateConfidence).toBe(0);
    const dateField = res.fields.find((f) => f.key === 'issueDateIso')!;
    expect(dateField.needsReview).toBe(true);
    expect(dateField.value).toBe('');
  });
});

describe('candidate ranking before cap', () => {
  it('keeps names that appear in the text even when beyond the cap', () => {
    const items = Array.from({ length: 100 }, (_, i) => ({ name: `کالای شماره ${i}` }));
    items.push({ name: 'شیر پاستوریزه' });
    const ranked = rankCandidatesByText(items, (x) => x.name, 'دو کارتن شیر پاستوریزه بفروش', 40);
    expect(ranked).toHaveLength(40);
    expect(ranked[0].name).toBe('شیر پاستوریزه');
  });
});
