import { describe, expect, it } from 'vitest';
import { simulateInvoiceImpact } from '../accounting.ts';
import type { Product } from '../types.ts';

const product = { id: 'g', name: 'کالا', costPriceRial: 600, unitPriceRial: 1000 } as Product;
const known = { productId: 'g', description: 'کالا', qty: 2, unit: 'عدد', unitPriceRial: 1000 };
const free = { description: 'ردیف آزاد', qty: 1, unit: 'عدد', unitPriceRial: 1000 };
const base = { products: [product], paymentMode: 'cash' as const, dueDays: 0, currentLiquidRial: 100 };

describe('invoice impact when a cost is not known', () => {
  it.each([
    ['a line without a product', [known, free]],
    ['a product that is not in the catalogue', [{ ...known, productId: 'gone' }]],
  ])('states no cost, profit or margin for %s', (_name, lines) => {
    const sim = simulateInvoiceImpact({ ...base, type: 'sale', lines, discountRial: 500 });
    expect(sim).toMatchObject({
      estimatedCostRial: null,
      grossProfitRial: null,
      grossMarginPct: null,
      marginBeforeDiscountPct: null,
      marginWarning: false,
    });
    expect(sim.alternativeSuggestionFa).toBeUndefined();
    expect(sim.liquidDeltaNowRial).toBe(sim.grandTotalRial);
  });

  it('gives the same figures as before when every cost is known', () => {
    expect(simulateInvoiceImpact({ ...base, type: 'sale', lines: [known] })).toMatchObject({
      estimatedCostRial: 1200, grossProfitRial: 800, grossMarginPct: 40, marginBeforeDiscountPct: 40,
    });
  });
});
