import { describe, expect, it } from 'vitest';
import {
  compareSupplierQuotes,
  DEFAULT_SUPPLIER_QUOTE_FRESHNESS_DAYS,
} from '../supplierQuotes.ts';
import type { ProductSupplierLink } from '../types.ts';

function quote(overrides: Partial<ProductSupplierLink> = {}): ProductSupplierLink {
  return {
    id: 'link_1',
    businessId: 'biz_1',
    productId: 'product_1',
    supplierId: 'supplier_1',
    supplierName: 'تأمین‌کننده الف',
    lastQuotedPriceRial: 1_000_000,
    minOrderQty: 5,
    leadTimeDays: 3,
    paymentTermsDays: 30,
    isPrimary: false,
    lastQuotedDateIso: '2026-12-26',
    updatedAt: '2026-12-26T09:00:00.000Z',
    ...overrides,
  };
}

describe('deterministic supplier quote comparison', () => {
  it('compares only valid current quotes and keeps stale and invalid records visible', () => {
    const result = compareSupplierQuotes([
      quote({ id: 'fresh', supplierId: 'fresh', supplierName: 'تأمین‌کننده تازه', lastQuotedDateIso: '2026-12-26' }),
      quote({ id: 'stale', supplierId: 'stale', supplierName: 'تأمین‌کننده قدیمی', lastQuotedDateIso: '2026-11-25' }),
      quote({ id: 'future', supplierId: 'future', supplierName: 'تاریخ آینده', lastQuotedDateIso: '2026-12-27' }),
      quote({ id: 'bad-date', supplierId: 'bad-date', supplierName: 'تاریخ نامعتبر', lastQuotedDateIso: '2026-02-30' }),
      quote({ id: 'bad-price', supplierId: 'bad-price', supplierName: 'قیمت نامعتبر', lastQuotedPriceRial: -1 }),
    ], '2026-12-26');

    expect(result.currentQuotes.map((item) => item.id)).toEqual(['fresh']);
    expect(result.staleQuotes.map((item) => item.id)).toEqual(['stale']);
    expect(result.invalidQuotes.map((item) => item.id)).toEqual(['future', 'bad-date', 'bad-price']);
    expect(result.assessments.find((item) => item.quote.id === 'stale')?.ageDays).toBe(31);
    expect(result.assessments.find((item) => item.quote.id === 'future')?.reasonFa).toContain('آینده');
    expect(result.lowestPrice?.id).toBe('fresh');
  });

  it('treats the freshness boundary as inclusive and exposes separate trade-off winners', () => {
    const result = compareSupplierQuotes([
      quote({
        id: 'cheap',
        supplierId: 'cheap',
        supplierName: 'قیمت مناسب',
        lastQuotedPriceRial: 900_000,
        leadTimeDays: 7,
        paymentTermsDays: 15,
        lastQuotedDateIso: '2026-11-26',
      }),
      quote({
        id: 'fast',
        supplierId: 'fast',
        supplierName: 'تحویل فوری',
        lastQuotedPriceRial: 1_100_000,
        leadTimeDays: 1,
        paymentTermsDays: 30,
        lastQuotedDateIso: '2026-12-20',
      }),
      quote({
        id: 'terms',
        supplierId: 'terms',
        supplierName: 'مهلت تسویه بیشتر',
        lastQuotedPriceRial: 1_050_000,
        leadTimeDays: 3,
        paymentTermsDays: 60,
        lastQuotedDateIso: '2026-12-25',
      }),
    ], '2026-12-26');

    expect(result.freshnessDays).toBe(DEFAULT_SUPPLIER_QUOTE_FRESHNESS_DAYS);
    expect(result.currentQuotes).toHaveLength(3);
    expect(result.lowestPrice?.id).toBe('cheap');
    expect(result.fastestDelivery?.id).toBe('fast');
    expect(result.longestPaymentTerms?.id).toBe('terms');
  });

  it('uses deterministic tie-breaks and never chooses stale prices', () => {
    const result = compareSupplierQuotes([
      quote({
        id: 'z',
        supplierId: 'z',
        supplierName: 'فروشنده ز',
        lastQuotedPriceRial: 500_000,
        lastQuotedDateIso: '2026-12-24',
      }),
      quote({
        id: 'a',
        supplierId: 'a',
        supplierName: 'فروشنده الف',
        lastQuotedPriceRial: 500_000,
        lastQuotedDateIso: '2026-12-26',
      }),
      quote({
        id: 'old-cheaper',
        supplierId: 'old-cheaper',
        supplierName: 'استعلام قدیمی ارزان‌تر',
        lastQuotedPriceRial: 100_000,
        lastQuotedDateIso: '2026-11-25',
      }),
    ], '2026-12-26');

    expect(result.lowestPrice?.id).toBe('a');
    expect(result.currentQuotes.map((item) => item.id)).toEqual(['a', 'z']);
  });

  it('returns an empty comparison when there are no supplier links', () => {
    const result = compareSupplierQuotes([], '2026-12-26');
    expect(result.assessments).toEqual([]);
    expect(result.currentQuotes).toEqual([]);
    expect(result.lowestPrice).toBeNull();
    expect(result.fastestDelivery).toBeNull();
    expect(result.longestPaymentTerms).toBeNull();
  });

  it('rejects malformed reference dates and invalid freshness windows', () => {
    expect(() => compareSupplierQuotes([], '26-12-2026')).toThrow(RangeError);
    expect(() => compareSupplierQuotes([], '2026-12-26', -1)).toThrow(RangeError);
    expect(() => compareSupplierQuotes([], '2026-12-26', 366)).toThrow(RangeError);
  });

  it('marks invalid commercial terms as invalid rather than recommending them', () => {
    const result = compareSupplierQuotes([
      quote({ id: 'moq', minOrderQty: 0 }),
      quote({ id: 'lead', leadTimeDays: -1 }),
      quote({ id: 'terms', paymentTermsDays: Number.NaN }),
      quote({ id: 'blank', supplierName: '  ' }),
    ], '2026-12-26');

    expect(result.invalidQuotes.map((item) => item.id)).toEqual(['blank', 'lead', 'moq', 'terms']);
    expect(result.currentQuotes).toEqual([]);
  });
});
