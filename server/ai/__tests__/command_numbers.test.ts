import { describe, expect, it } from 'vitest';
import { LocalPersianRuleProvider, ModelAiProvider } from '../provider.ts';
import type { StructuredRequest } from '../transport.ts';

const ctx = {
  parties: [
    { id: 'p_omid', name: 'امید رضایی', type: 'customer' },
    { id: 'p_sara', name: 'سارا کریمی', type: 'customer' },
  ],
  products: [{ id: 'prd_tea', name: 'چای', unit: 'بسته', unitPriceRial: 150_000 }],
};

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

const sale = (line: object, extra: object = {}) => ({
  action: 'create_sale_draft',
  partyId: 'p_omid',
  partyName: 'امید رضایی',
  lines: [line],
  confidence: 0.9,
  ...extra,
});

const parse = (answer: object, text = 'به امید رضایی ۳ بسته چای بفروش') => providerWith(answer).provider.parseCommand(text, ctx);

describe('numbers in a command answered by the model', () => {
  it('takes the unit price from the catalogue, whatever price the model gives', async () => {
    const result = await parse(sale({ productId: 'prd_tea', description: 'چای', qty: 3, unitPriceRial: 90_000 }));
    expect(result.action).toBe('create_sale_draft');
    expect(result.lines).toEqual([
      { productId: 'prd_tea', description: 'چای', qty: 3, unit: 'بسته', unitPriceRial: 150_000 },
    ]);
  });

  it('asks for the quantity instead of putting 1 when the model gives none or a broken one', async () => {
    for (const qty of [undefined, 0, -2, 2.5, 'سه']) {
      const result = await parse(sale({ productId: 'prd_tea', description: 'چای', ...(qty === undefined ? {} : { qty }) }));
      expect(result.action).toBe('clarify');
      expect(result.clarifyingQuestion).toMatch(/تعداد «چای»/);
      expect(result.lines ?? []).toHaveLength(0);
    }
  });

  it('asks about an item that is not in the catalogue instead of using a price from the model', async () => {
    const result = await parse(sale({ description: 'قهوه', qty: 2, unit: 'بسته', unitPriceRial: 500_000 }));
    expect(result.action).toBe('clarify');
    expect(result.clarifyingQuestion).toMatch(/«قهوه» در فهرست کالاها/);
    expect(result.lines ?? []).toHaveLength(0);
  });

  it('shows the party the document would really go to, and none when the model names nobody known', async () => {
    const line = { productId: 'prd_tea', description: 'چای', qty: 3 };
    const mismatched = await parse(sale(line, { partyId: 'p_sara', partyName: 'امید رضایی' }));
    expect(mismatched).toMatchObject({ partyId: 'p_sara', partyName: 'سارا کریمی' });

    const invented = await parse(sale(line, { partyId: 'p_ghost', partyName: 'ناشناس' }));
    expect(invented.partyId).toBeUndefined();
    expect(invented.action).toBe('clarify');
  });

  it('reads the amount of an expense from the person’s own words, not from the model', async () => {
    const answer = { action: 'create_expense_draft', expenseTitle: 'کرایه بار', expenseAmountRial: 99_000_000, confidence: 0.9 };
    const { provider, asked } = providerWith(answer);
    const result = await provider.parseCommand('۲۵۰ هزار تومان کرایه بار دادم', ctx);
    expect(result).toMatchObject({ action: 'create_expense_draft', expenseTitle: 'کرایه بار', expenseAmountRial: 2_500_000 });
    const schema = asked[0].schema as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties)).not.toContain('expenseAmountRial');

    const noAmount = await providerWith(answer).provider.parseCommand('کرایه بار دادم', ctx);
    expect(noAmount.action).toBe('clarify');
    expect(noAmount.expenseAmountRial).toBeUndefined();
  });

  it('prices a purchase with what the business pays, and asks when that is not on record', async () => {
    const withCost = (costPriceRial: number) => ({ ...ctx, products: [{ ...ctx.products[0], costPriceRial }] });
    const answer = {
      action: 'create_purchase_draft', partyId: 'p_omid',
      lines: [{ productId: 'prd_tea', description: 'چای', qty: 3 }], confidence: 0.9,
    };
    const text = 'از امید رضایی ۳ بسته چای بخر';
    for (const provider of [providerWith(answer).provider, new LocalPersianRuleProvider()]) {
      const known = await provider.parseCommand(text, withCost(100_000));
      expect(known.action).toBe('create_purchase_draft');
      expect(known.lines?.[0]).toMatchObject({ qty: 3, unitPriceRial: 100_000 });

      const unknown = await provider.parseCommand(text, withCost(0));
      expect(unknown.action).toBe('clarify');
      expect(unknown.clarifyingQuestion).toMatch(/قیمت خرید/);
    }
  });
});
