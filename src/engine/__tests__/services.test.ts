import { describe, expect, it } from 'vitest';
import { ACCOUNT_NAMES, computeProfitAndLoss, computeTrialBalance, monthlyNetSalesRial, simulateInvoiceImpact } from '../accounting.ts';
import { computeTimeMachineSnapshots } from '../governance.ts';
import {
  computeAbcInventoryAnalysis,
  computeFourBucketStock,
  computeInventoryAnalytics,
  isLowStock,
  nonStockPurchaseRial,
  serviceSaleRial,
} from '../inventory.ts';
import type { AccountCode, InvoiceRecord, JournalEntry, Product } from '../types.ts';

const entry = (dateIso: string, ...lines: Array<[AccountCode, number, number]>): JournalEntry => ({
  id: dateIso, businessId: 'b', dateIso, referenceType: 'invoice', referenceId: dateIso, description: '', createdBy: 'u', createdAt: dateIso,
  lines: lines.map(([accountCode, debitRial, creditRial]) => ({ accountCode, accountName: ACCOUNT_NAMES[accountCode], debitRial, creditRial })),
});
const product = (over: Partial<Product>): Product => ({
  id: 'p', businessId: 'b', sku: 's', name: 'n', unit: 'u', unitPriceRial: 100, costPriceRial: 10, stockQty: 0, minStockThreshold: 0, ...over,
});
const goods = product({ id: 'g' });
const older = product({ id: 'o', stockQty: 3 });
const service = product({ id: 's', kind: 'service', costPriceRial: 0 });
const sale = (over: Partial<InvoiceRecord>): InvoiceRecord =>
  ({ id: 'i', type: 'sale', status: 'confirmed', issueDateIso: '2026-12-22', createdBy: 'u', grandTotalRial: 500,
    lines: [{ productId: 's', productKind: 'service', description: '', qty: 5, unit: 'u', unitPriceRial: 100, discountRial: 0, grossRial: 500, netRial: 500 }], ...over }) as InvoiceRecord;

describe('service revenue in the books', () => {
  const books = [
    entry('2026-12-01', ['1100', 1500, 0], ['4100', 0, 1000], ['4200', 0, 500], ['5200', 300, 0], ['1200', 0, 300]),
    entry('2026-12-02', ['4110', 200, 0], ['1100', 0, 200]),
  ];

  it('counts in profit and loss and is shown apart', () => {
    const pnl = computeProfitAndLoss(books);
    expect(pnl).toMatchObject({ salesRevenueRial: 1500, serviceRevenueRial: 500, netSalesRial: 1300, grossProfitRial: 1000, operatingProfitRial: 1000 });
    expect(pnl.trace.formula).toContain('۴۲۰۰');
    expect(pnl.trace.details.some((d) => d.includes('درآمد خدمات'))).toBe(true);
  });

  it('leaves the statement of a goods-only business as it was', () => {
    const pnl = computeProfitAndLoss([entry('2026-12-01', ['1100', 10, 0], ['4100', 0, 10])]);
    expect('serviceRevenueRial' in pnl).toBe(false);
    expect(JSON.stringify(pnl.trace)).not.toContain('۴۲۰۰');
  });

  it('has its own row in the trial balance and counts in the time machine', () => {
    expect(computeTrialBalance(books).find((r) => r.accountCode === '4200')).toMatchObject({ accountName: 'درآمد خدمات', netBalanceRial: -500 });
    expect(computeTimeMachineSnapshots(books).map((s) => s.cumulativeNetSalesRial)).toEqual([1500, 1300]);
  });

  it('counts towards the monthly sales target', () => {
    expect(monthlyNetSalesRial([sale({})], '2026-12-22')).toBe(500);
  });
});

describe('the split between goods and services', () => {
  const line = (netRial: number, productKind?: 'service', productId: string | undefined = 'p') => ({ productId, productKind, qty: 1, netRial });

  it('is exact for every discount, also with amounts past the safe product range', () => {
    const lines = [line(9_007_199_254), line(7_000_000_001, 'service'), line(3, 'service')];
    const net = lines.reduce((s, l) => s + l.netRial, 0);
    for (const discount of [0, 1, 2, 3, 999_999_999, net - 1, net]) {
      const base = net - discount;
      const services = serviceSaleRial({ type: 'sale', taxableBaseRial: base, lines });
      expect(Number.isSafeInteger(services)).toBe(true);
      expect(services).toBeGreaterThanOrEqual(0);
      expect(services).toBeLessThanOrEqual(base);
      expect(Math.abs(services - (7_000_000_004 * base) / net)).toBeLessThanOrEqual(2);
    }
  });

  it('gives an all-service sale the whole amount and leaves other documents alone', () => {
    const lines = [line(10, 'service'), line(20, 'service')];
    expect(serviceSaleRial({ type: 'sale', taxableBaseRial: 23, lines })).toBe(23);
    expect(serviceSaleRial({ type: 'sale_return', taxableBaseRial: 23, lines })).toBe(0);
    expect(nonStockPurchaseRial({ type: 'purchase', taxableBaseRial: 23, lines })).toBe(23);
    expect(nonStockPurchaseRial({ type: 'sale', taxableBaseRial: 23, lines })).toBe(0);
  });
});

describe('stock lists leave services out', () => {
  const products = [goods, older, service];

  it('a service is never low on stock', () => {
    expect(products.map(isLowStock)).toEqual([true, false, false]);
  });

  it('valuation, ABC, reorder and four-bucket lists hold goods only', () => {
    const analytics = computeInventoryAnalytics(products, [sale({})]);
    expect(analytics.rows.map((r) => r.productId)).toEqual(['g', 'o']);
    expect(analytics.totalCostValuationRial).toBe(30);
    expect(computeAbcInventoryAnalysis(products, [sale({})]).map((r) => r.productId).sort()).toEqual(['g', 'o']);
    const buckets = computeFourBucketStock(products, [sale({ status: 'draft' })], []);
    expect(buckets.rows.map((r) => r.productId)).toEqual(['g', 'o']);
    expect([buckets.totalReservedQty, buckets.constrainedCount]).toEqual([0, 1]);
  });

  it('a service sale has no estimated cost', () => {
    const sim = simulateInvoiceImpact({ type: 'sale', lines: sale({}).lines, products: [{ ...service, costPriceRial: 40 }], paymentMode: 'cash', dueDays: 0, currentLiquidRial: 0 });
    expect([sim.estimatedCostRial, sim.grossProfitRial]).toEqual([0, 500]);
  });
});
