import { describe, expect, it } from 'vitest';
import { BI_SUGGESTIONS, matchBiQuestion, runBiAnalysis } from '../biQuestions';
import type { InvoiceRecord, PartyBalanceSummary } from '../types';

const inv = (over: Partial<InvoiceRecord>): InvoiceRecord =>
  ({
    id: Math.random().toString(36), status: 'confirmed', type: 'sale', issueDateIso: '2026-12-19', partyId: 'p1', partyName: 'مشتری الف',
    grandTotalRial: 1_000_000, lines: [{ description: 'شیر', productId: 'prd_milk', qty: 1, unit: 'عدد', unitPriceRial: 1_000_000, discountRial: 0, grossRial: 1_000_000, netRial: 1_000_000 }],
    ...over,
  }) as InvoiceRecord;

const invoices = [
  inv({ partyName: 'مشتری الف', grandTotalRial: 5_000_000, issueDateIso: '2026-12-19' }),
  inv({ partyName: 'مشتری ب', partyId: 'p2', grandTotalRial: 9_000_000, issueDateIso: '2026-12-18', lines: [{ description: 'پنیر', productId: 'prd_cheese', qty: 3, unit: 'عدد', unitPriceRial: 3_000_000, discountRial: 0, grossRial: 9_000_000, netRial: 9_000_000 }] }),
  inv({ partyName: 'مشتری ب', partyId: 'p2', type: 'sale_return', grandTotalRial: 2_000_000, issueDateIso: '2026-12-19' }),
  inv({ partyName: 'مشتری ج', partyId: 'p3', status: 'draft', grandTotalRial: 90_000_000 }),
  inv({ partyName: 'تأمین‌کننده', partyId: 's1', type: 'purchase', grandTotalRial: 70_000_000 }),
  inv({ partyName: 'مشتری الف', grandTotalRial: 4_000_000, issueDateIso: '2026-10-05' }),
];
const data = { invoices, partyBalances: [] as PartyBalanceSummary[], asOfIso: '2026-12-19' };

describe('questions the dashboard can answer from the books', () => {
  it('recognises a question by its words, and admits when it does not know', () => {
    expect(matchBiQuestion('بهترین مشتری‌های من کدامند؟')).toBe('top_customers');
    expect(matchBiQuestion('پرفروش ترین کالاها')).toBe('top_products');
    expect(matchBiQuestion('روند فروش این دو هفته چطور بوده')).toBe('sales_trend');
    expect(matchBiQuestion('فروش ماهانه را نشان بده')).toBe('monthly_sales');
    expect(matchBiQuestion('چه کسانی بدهکارند')).toBe('receivables');
    expect(matchBiQuestion('هوا چطور است')).toBeNull();
    expect(matchBiQuestion('  ')).toBeNull();
  });

  it('does not answer a question about something else with a sales chart', () => {
    for (const question of [
      'خرید ماهانه',
      'هزینه‌های هر ماه',
      'سود ماهانه چقدر است',
      'موجودی کالاها',
      'به چه کسانی بدهکاریم',
      'بدهی ما به تأمین‌کننده‌ها',
      'چک‌های این هفته',
      'بهترین تأمین‌کننده‌ها',
    ]) {
      expect(matchBiQuestion(question), question).toBeNull();
    }
    // What a customer bought from us is our sale, and what a customer owes is ours to collect.
    expect(matchBiQuestion('بیشترین خرید را کدام مشتری داشته')).toBe('top_customers');
    expect(matchBiQuestion('بدهی مشتری‌ها به ما')).toBe('receivables');
    expect(matchBiQuestion('از چه کسانی طلبکاریم')).toBe('receivables');
  });

  it('offers every analysis as a ready question that matches itself', () => {
    for (const suggestion of BI_SUGGESTIONS) expect(matchBiQuestion(suggestion.questionFa)).toBe(suggestion.id);
  });

  it('ranks customers by posted sales, net of returns, ignoring drafts and purchases', () => {
    const answer = runBiAnalysis('top_customers', data);
    expect(answer.points.map((p) => [p.label, p.valueRial])).toEqual([
      ['مشتری الف', 9_000_000],
      ['مشتری ب', 7_000_000],
    ]);
    expect(answer.chart).toBe('bars');
    expect(answer.summaryFa).toContain('مشتری الف');
    expect(answer.empty).toBe(false);
  });

  it('ranks goods and services by what their invoice lines sold for', () => {
    const answer = runBiAnalysis('top_products', data);
    // Milk: two sales of 1,000,000 less one return of 1,000,000. Cheese: one sale of 9,000,000.
    expect(answer.points).toEqual([
      { label: 'پنیر', valueRial: 9_000_000 },
      { label: 'شیر', valueRial: 1_000_000 },
    ]);
  });

  it('keeps two customers with the same name apart, and one customer together after a rename', () => {
    const answer = runBiAnalysis('top_customers', {
      ...data,
      invoices: [
        inv({ partyId: 'a', partyName: 'محمد حسینی', grandTotalRial: 5_000_000 }),
        inv({ partyId: 'b', partyName: 'محمد حسینی', grandTotalRial: 4_000_000 }),
        inv({ partyId: 'c', partyName: 'فروشگاه نور', grandTotalRial: 3_000_000, issueDateIso: '2026-12-01' }),
        inv({ partyId: 'c', partyName: 'فروشگاه نور (شعبه ۲)', grandTotalRial: 3_500_000, issueDateIso: '2026-12-10' }),
      ],
    });
    // The renamed customer is one customer, shown under the name on its latest invoice.
    expect(answer.points.map((p) => [p.label, p.valueRial])).toEqual([
      ['فروشگاه نور (شعبه ۲)', 6_500_000],
      ['محمد حسینی', 5_000_000],
      ['محمد حسینی', 4_000_000],
    ]);
  });

  it('adds up one product however its invoice line was worded, and keeps different products apart', () => {
    const line = (productId: string | undefined, description: string, netRial: number) =>
      ({ description, productId, qty: 1, unit: 'عدد', unitPriceRial: netRial, discountRial: 0, grossRial: netRial, netRial });
    const answer = runBiAnalysis('top_products', {
      ...data,
      invoices: [
        inv({ issueDateIso: '2026-12-01', lines: [line('prd_milk', 'شیر', 2_000_000), line(undefined, 'نصب', 500_000)] }),
        inv({ issueDateIso: '2026-12-05', lines: [line('prd_milk', 'شیر پرچرب (سفارش ویژه)', 3_000_000), line(undefined, 'نصب', 700_000)] }),
        inv({ issueDateIso: '2026-12-03', lines: [line('prd_other', 'شیر', 1_000_000)] }),
      ],
    });
    expect(answer.points.map((p) => [p.label, p.valueRial])).toEqual([
      ['شیر پرچرب (سفارش ویژه)', 5_000_000],
      ['نصب', 1_200_000],
      ['شیر', 1_000_000],
    ]);
  });

  it('draws the last fourteen days, one point a day, oldest first', () => {
    const answer = runBiAnalysis('sales_trend', data);
    expect(answer.chart).toBe('line');
    expect(answer.points).toHaveLength(14);
    expect(answer.points.at(-1)!.valueRial).toBe(3_000_000);
    expect(answer.points.at(-2)!.valueRial).toBe(9_000_000);
  });

  it('sums sales by Jalali month for the last six months', () => {
    const answer = runBiAnalysis('monthly_sales', data);
    expect(answer.points).toHaveLength(6);
    expect(answer.points.at(-1)!.valueRial).toBe(12_000_000);
    expect(answer.points.reduce((sum, p) => sum + p.valueRial, 0)).toBe(16_000_000);
  });

  it('lists who owes the most, from the balances the ledger already computed', () => {
    const balances = [
      { partyId: 'p1', partyName: 'مشتری الف', partyType: 'customer', netReceivableRial: 3_000_000 },
      { partyId: 's1', partyName: 'تأمین‌کننده', partyType: 'supplier', netReceivableRial: -8_000_000 },
      { partyId: 'p2', partyName: 'مشتری ب', partyType: 'customer', netReceivableRial: 6_000_000 },
    ] as PartyBalanceSummary[];
    const answer = runBiAnalysis('receivables', { ...data, partyBalances: balances }, { access: { wholeBusiness: true } });
    expect(answer.points.map((p) => p.label)).toEqual(['مشتری ب', 'مشتری الف']);
    // Balances come from the whole ledger. Someone who is not sent it is told so, not told that nobody owes.
    const scoped = runBiAnalysis('receivables', { ...data, partyBalances: balances });
    expect(scoped.points).toEqual([]);
    expect(scoped.summaryFa).toMatch(/دسترسی/);
    expect(scoped.summaryFa).not.toMatch(/وجود ندارد/);
  });

  it('says so plainly when there is nothing to show, instead of an empty chart', () => {
    const answer = runBiAnalysis('top_customers', { invoices: [], partyBalances: [], asOfIso: '2026-12-19' });
    expect(answer.empty).toBe(true);
    expect(answer.points).toEqual([]);
    expect(answer.summaryFa).toMatch(/ثبت نشده|وجود ندارد/);
  });
});
