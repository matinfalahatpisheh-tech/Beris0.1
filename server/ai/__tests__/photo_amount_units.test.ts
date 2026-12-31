import { describe, expect, it } from 'vitest';
import { buildOcrDocumentDraft } from '../../../src/engine/policies.ts';
import type { OcrReviewItem } from '../../../src/engine/types.ts';
import { ModelAiProvider } from '../provider.ts';
import type { StructuredRequest } from '../transport.ts';

const ctx = { parties: [], products: [] };

function providerWith(answer: object) {
  const asked: StructuredRequest[] = [];
  const provider = new ModelAiProvider({
    label: 'test',
    modelId: 'test',
    generateJson: async (request: StructuredRequest) => {
      asked.push(request);
      return JSON.stringify(answer);
    },
  } as never);
  return { provider, asked };
}

/** What the model reports for a paper: the numbers as printed, and the money unit written on it. */
const paper = (currency: string | undefined, extra: object = {}) => ({
  partyName: 'امید',
  partyConfidence: 0.95,
  issueDateIso: '2026-12-20',
  dateConfidence: 0.95,
  ...(currency ? { currency } : {}),
  printedTotal: 50_000,
  lines: [{ description: 'چای', qty: 2, unit: 'بسته', unitPrice: 25_000, confidence: 0.95 }],
  ...extra,
});

const read = async (answer: object) => {
  const { provider } = providerWith(answer);
  return provider.extractInvoiceFromImage('AAAA', 'image/png', ctx);
};

describe('money read from an invoice photo', () => {
  it('is turned from toman into rial by Beris, not by the model', async () => {
    const result = await read(paper('toman'));
    expect(result.priceCurrency).toBe('toman');
    expect(result.lines[0].unitPriceRial).toBe(250_000);
    expect(result.extractedPrintedTotalRial).toBe(500_000);
  });

  it('is kept as printed when the paper is in rial', async () => {
    const result = await read(paper('rial'));
    expect(result.lines[0].unitPriceRial).toBe(25_000);
    expect(result.extractedPrintedTotalRial).toBe(50_000);
  });

  it('is never multiplied on a guess: an unreadable unit keeps the printed number and asks for a review', async () => {
    for (const currency of ['unknown', undefined, 'dollar']) {
      const result = await read(paper(currency));
      expect(result.priceCurrency).toBe('unknown');
      expect(result.lines[0].unitPriceRial).toBe(25_000);
      const item = {
        id: 'rev_1', businessId: 'b', kind: 'invoice_photo', title: 't', invoiceType: result.invoiceType,
        partyName: result.partyName, partyId: 'p1', issueDateIso: result.issueDateIso, dueDateIso: result.issueDateIso,
        lines: result.lines, fields: result.fields, status: 'pending', createdAt: '2026-12-20T08:00:00.000Z', providerName: 't',
      } as OcrReviewItem;
      expect(buildOcrDocumentDraft(item).requiresManualLock).toBe(true);
      expect(buildOcrDocumentDraft(item, ['totalAmountRial']).requiresManualLock).toBe(false);
    }
  });

  it('does not lock a paper whose unit was read', async () => {
    const result = await read(paper('toman'));
    expect(result.fields.some((f) => f.needsReview)).toBe(false);
  });

  it('does not ask the model for rial or for a multiplication, and ignores a rial figure it volunteers', async () => {
    const { provider, asked } = providerWith(
      paper('toman', { lines: [{ description: 'چای', qty: 2, unitPriceRial: 999_999, confidence: 0.95 }] })
    );
    const result = await provider.extractInvoiceFromImage('AAAA', 'image/png', ctx);
    const schema = asked[0].schema as { properties: { lines: { items: { properties: Record<string, unknown> } } } & Record<string, unknown> };
    expect(Object.keys(schema.properties.lines.items.properties)).not.toContain('unitPriceRial');
    expect(Object.keys(schema.properties)).toContain('currency');
    expect(asked[0].system).not.toMatch(/ضرب در/);
    // No printed price was given, so there is none: the row is left for the person.
    expect(result.lines[0].unitPriceRial).toBe(0);
    expect(result.fields.find((f) => f.key === 'line_0')?.needsReview).toBe(true);
  });
});
