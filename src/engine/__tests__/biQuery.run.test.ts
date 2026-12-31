import { describe, expect, it } from 'vitest';
import { computeCustomerLtv, computeProfitAndLoss, generateJournalForExpense, generateJournalForInvoice } from '../accounting';
import {
  answerBusinessQuestion,
  biAccessFromAuth,
  buildBiData,
  runBiQuery,
  type BiData,
  type BiOptions,
  type BiQuery,
  type BiQueryAnswer,
} from '../biQuery';
import { computeInventoryAnalytics } from '../inventory';
import type { CheckRecord, ExpenseRecord, InvoiceRecord, Party, PartyBalanceSummary, Product, Warehouse } from '../types';

// Wednesday 25 Azar 1405. The week began on Saturday 2026-12-12, Azar on 2026-11-22, Aban on 2026-10-23.
const TODAY = '2026-12-16';
const OWNER: BiOptions = { access: { wholeBusiness: true, cost: true } };

const line = (productId: string | undefined, description: string, qty: number, unitPriceRial: number, productKind?: 'service') => ({
  productId, description, qty, unit: 'عدد', unitPriceRial, discountRial: 0, grossRial: qty * unitPriceRial, netRial: qty * unitPriceRial, productKind,
});

let seq = 0;
const inv = (over: Partial<InvoiceRecord>): InvoiceRecord => {
  seq += 1;
  const lines = over.lines ?? [line('milk', 'شیر', 1, over.grandTotalRial ?? 1_000_000)];
  const base = lines.reduce((sum, l) => sum + l.netRial, 0);
  return {
    id: `inv${seq}`, businessId: 'b1', number: `F-${seq}`, type: 'sale', status: 'confirmed', partyId: 'c1', partyName: 'فروشگاه نور',
    issueDateIso: TODAY, dueDateIso: TODAY, lines, taxableBaseRial: base, taxTotalRial: 0, grandTotalRial: base,
    paidCashRial: base, paidBankRial: 0, paidCheckRial: 0, remainingCreditRial: 0, createdBy: 'u_sara', createdAt: TODAY, warehouseId: 'wh1',
    ...over,
  } as InvoiceRecord;
};

const products = [
  { id: 'milk', name: 'شیر', category: 'لبنیات', stockQty: 10, costPriceRial: 600_000, unitPriceRial: 1_000_000, minStockThreshold: 2 },
  { id: 'cheese', name: 'پنیر', category: 'لبنیات', stockQty: 1, costPriceRial: 2_000_000, unitPriceRial: 3_000_000, minStockThreshold: 3 },
  { id: 'rice', name: 'برنج', category: 'خشکبار', stockQty: 4, costPriceRial: 5_000_000, unitPriceRial: 7_000_000, minStockThreshold: 1 },
  { id: 'saffron', name: 'زعفران', stockQty: 2, costPriceRial: 8_000_000, unitPriceRial: 9_000_000, minStockThreshold: 0 },
  { id: 'install', name: 'نصب', kind: 'service', stockQty: 0, costPriceRial: 0, unitPriceRial: 500_000, minStockThreshold: 0 },
] as Product[];

const invoices: InvoiceRecord[] = [
  // Azar (this month)
  inv({ id: 's1', number: 'F-101', issueDateIso: '2026-12-16', lines: [line('milk', 'شیر', 5, 1_000_000)], cogsTotalRial: 3_000_000, costAllocations: [{ lineIndex: 0, productId: 'milk', qty: 5, unitCostRial: 600_000, totalCostRial: 3_000_000 }] }),
  inv({ id: 's2', number: 'F-102', issueDateIso: '2026-12-14', partyId: 'c2', partyName: 'رستوران باران', createdBy: 'u_ali', warehouseId: 'wh2', lines: [line('cheese', 'پنیر', 3, 3_000_000)], cogsTotalRial: 6_000_000, costAllocations: [{ lineIndex: 0, productId: 'cheese', qty: 3, unitCostRial: 2_000_000, totalCostRial: 6_000_000 }] }),
  inv({ id: 's3', number: 'F-103', issueDateIso: '2026-12-01', lines: [line('milk', 'شیر', 2, 1_000_000), line('install', 'نصب', 1, 500_000, 'service')], cogsTotalRial: 1_200_000, costAllocations: [{ lineIndex: 0, productId: 'milk', qty: 2, unitCostRial: 600_000, totalCostRial: 1_200_000 }] }),
  inv({ id: 'r1', number: 'R-1', type: 'sale_return', issueDateIso: '2026-12-15', partyId: 'c2', partyName: 'رستوران باران', createdBy: 'u_sara', originalInvoiceId: 's2', warehouseId: 'wh2', lines: [line('cheese', 'پنیر', 1, 3_000_000)], cogsTotalRial: 2_000_000 }),
  // Aban (last month)
  inv({ id: 's4', number: 'F-090', issueDateIso: '2026-11-10', lines: [line('rice', 'برنج', 1, 7_000_000)], cogsTotalRial: 5_000_000, costAllocations: [{ lineIndex: 0, productId: 'rice', qty: 1, unitCostRial: 5_000_000, totalCostRial: 5_000_000 }] }),
  // A sale of goods whose cost was never recorded
  inv({ id: 's5', number: 'F-091', issueDateIso: '2026-10-25', partyId: 'c2', partyName: 'رستوران باران', lines: [line('milk', 'شیر', 4, 1_000_000)] }),
  // Not posted: a draft, a reversed sale, a quote
  inv({ id: 'd1', number: 'D-1', status: 'draft', issueDateIso: '2026-12-16', lines: [line('rice', 'برنج', 10, 7_000_000)] }),
  inv({ id: 'x1', number: 'X-1', status: 'reversed', issueDateIso: '2026-12-10', lines: [line('rice', 'برنج', 10, 7_000_000)] }),
  inv({ id: 'q1', number: 'Q-1', docKind: 'quote', issueDateIso: '2026-12-10', lines: [line('rice', 'برنج', 10, 7_000_000)] }),
  // Purchases
  inv({ id: 'p1', number: 'B-1', type: 'purchase', partyId: 'sup1', partyName: 'لبنیات کوهستان', issueDateIso: '2026-12-05', dueDateIso: '2026-12-10', paidCashRial: 0, remainingCreditRial: 12_000_000, lines: [line('milk', 'شیر', 20, 600_000)] }),
  inv({ id: 'p2', number: 'B-2', type: 'purchase', partyId: 'sup2', partyName: 'بازرگانی شمال', issueDateIso: '2026-12-12', dueDateIso: '2027-01-20', paidCashRial: 0, remainingCreditRial: 10_000_000, lines: [line('rice', 'برنج', 2, 5_000_000)] }),
  inv({ id: 'pr1', number: 'BR-1', type: 'purchase_return', partyId: 'sup1', partyName: 'لبنیات کوهستان', issueDateIso: '2026-12-13', lines: [line('milk', 'شیر', 5, 600_000)] }),
  inv({ id: 'p3', number: 'B-0', type: 'purchase', partyId: 'sup1', partyName: 'لبنیات کوهستان', issueDateIso: '2026-11-01', lines: [line('cheese', 'پنیر', 2, 2_000_000)] }),
];

const expense = (id: string, dateIso: string, amountRial: number, category: string, status: ExpenseRecord['status'] = 'confirmed'): ExpenseRecord =>
  ({ id, businessId: 'b1', title: `هزینهٔ ${category}`, category, amountRial, paymentSource: 'cash', dateIso, status, createdAt: dateIso });
const expenses = [
  expense('e1', '2026-12-02', 4_000_000, 'اجاره'),
  expense('e2', '2026-12-15', 1_500_000, 'حمل'),
  expense('e3', '2026-12-16', 500_000, 'حمل'),
  expense('e4', '2026-11-05', 4_000_000, 'اجاره'),
  expense('e5', '2026-12-16', 9_000_000, 'اجاره', 'draft'),
  expense('e6', '2026-12-16', 9_000_000, 'اجاره', 'reversed'),
];

const cheque = (id: string, direction: CheckRecord['direction'], dueDateIso: string, amountRial: number, status: CheckRecord['status'] = 'in_flow', partyName = 'فروشگاه نور'): CheckRecord =>
  ({ id, businessId: 'b1', direction, partyId: direction === 'receivable' ? 'c1' : 'sup1', partyName, sayadId: '1234567890123456', serialNumber: `S-${id}`, bankName: 'ملت', amountRial, issueDateIso: '2026-12-01', dueDateIso, status, createdAt: TODAY, updatedAt: TODAY });
const checks = [
  cheque('k1', 'receivable', '2026-12-17', 3_000_000),
  cheque('k2', 'receivable', '2026-12-25', 2_000_000, 'deposited'),
  cheque('k3', 'receivable', '2026-12-10', 1_000_000), // still open, already past its date
  cheque('k4', 'receivable', '2026-12-18', 7_000_000, 'cleared'),
  cheque('k5', 'receivable', '2026-12-18', 7_000_000, 'cancelled'),
  cheque('k6', 'payable', '2026-12-18', 4_000_000, 'in_flow', 'لبنیات کوهستان'),
  cheque('k7', 'payable', '2027-02-20', 6_000_000, 'in_flow', 'لبنیات کوهستان'),
];

const aging = (over: Partial<PartyBalanceSummary['aging']> = {}) => ({ currentRial: 0, days1To30Rial: 0, days31To60Rial: 0, days61To90Rial: 0, over90DaysRial: 0, ...over });
const partyBalances = [
  { partyId: 'c1', partyName: 'فروشگاه نور', partyType: 'customer', netReceivableRial: 3_000_000, aging: aging({ currentRial: 1_000_000, days1To30Rial: 2_000_000 }) },
  { partyId: 'c2', partyName: 'رستوران باران', partyType: 'customer', netReceivableRial: 6_000_000, aging: aging({ over90DaysRial: 6_000_000 }) },
  { partyId: 'sup1', partyName: 'لبنیات کوهستان', partyType: 'supplier', netReceivableRial: -12_000_000, aging: aging() },
  { partyId: 'sup2', partyName: 'بازرگانی شمال', partyType: 'supplier', netReceivableRial: -10_000_000, aging: aging() },
  { partyId: 'c3', partyName: 'بی‌حساب', partyType: 'customer', netReceivableRial: 0, aging: aging() },
] as PartyBalanceSummary[];

const warehouses = [
  { id: 'wh1', businessId: 'b1', name: 'انبار مرکزی', code: 'W1', location: '', isDefault: true, createdAt: TODAY },
  { id: 'wh2', businessId: 'b1', name: 'انبار شعبه', code: 'W2', location: '', isDefault: false, createdAt: TODAY },
] as Warehouse[];
const users = [{ id: 'u_sara', name: 'سارا' }, { id: 'u_ali', name: 'علی' }];

const data: BiData = { invoices, partyBalances, asOfIso: TODAY, expenses, checks, products, warehouses, users, inventoryMovements: [] };

const run = (query: BiQuery, options: BiOptions = OWNER, source: BiData = data): BiQueryAnswer => {
  const result = runBiQuery(query, source, options);
  if (result.kind !== 'answer') throw new Error(`refused: ${result.reasonFa}`);
  return result;
};
const rows = (answer: BiQueryAnswer, series = 0) => answer.series[series].rows.map((row) => [row.label, row.value]);
const refusal = (query: BiQuery, options: BiOptions = OWNER, source: BiData = data) => {
  const result = runBiQuery(query, source, options);
  if (result.kind !== 'refusal') throw new Error('answered');
  return result;
};

describe('sales', () => {
  it('adds up posted sales net of returns for the period, and nothing that is not posted', () => {
    const answer = run({ measure: 'sales', period: { kind: 'this_month' } });
    // 5,000,000 + 9,000,000 + 2,500,000 − 3,000,000 (return)
    expect(answer.total).toBe(13_500_000);
    expect(answer.unit).toBe('rial');
    expect(answer.documentCount).toBe(4);
    expect(answer.summaryFa).toContain('۱٬۳۵۰٬۰۰۰ تومان');
    expect(answer.summaryFa).toContain('این ماه');
    expect(answer.basisFa).toMatch(/قطعی/);
    expect(answer.basisFa).toContain('۱۴۰۵/۰۹/۰۱');
    expect(answer.empty).toBe(false);
  });

  it('draws the period over time when no breakdown is asked for: a line, one point a day', () => {
    const answer = run({ measure: 'sales', period: { kind: 'this_month' } });
    expect(answer.chart).toBe('line');
    expect(answer.series[0].rows).toHaveLength(25);
    expect(answer.series[0].rows.at(-1)).toMatchObject({ label: '۰۹/۲۵', value: 5_000_000 });
    expect(answer.series[0].rows.at(-2)!.value).toBe(-3_000_000);
    expect(answer.series[0].rows.reduce((sum, row) => sum + row.value, 0)).toBe(answer.total);
  });

  it('groups by week from Saturday and by Jalali month', () => {
    const weekly = run({ measure: 'sales', dimension: 'week', period: { kind: 'last_days', days: 14 } });
    // 3–4 Dec belong to the week of Saturday 28 Nov, then the weeks of 5 Dec and 12 Dec.
    expect(weekly.series[0].rows.map((row) => row.value)).toEqual([0, 0, 11_000_000]);
    expect(weekly.series[0].rows.at(-1)!.label).toBe('هفتهٔ ۰۹/۲۱');
    const monthly = run({ measure: 'sales', dimension: 'month', period: { kind: 'last_months', months: 3 } });
    expect(rows(monthly)).toEqual([['مهر ۱۴۰۵', 0], ['آبان ۱۴۰۵', 11_000_000], ['آذر ۱۴۰۵', 13_500_000]]);
    expect(monthly.chart).toBe('bars');
    expect(monthly.total).toBe(24_500_000);
  });

  it('ranks customers, items, categories, warehouses and salespeople', () => {
    const all: BiQuery['period'] = { kind: 'all' };
    expect(rows(run({ measure: 'sales', dimension: 'customer', period: all }))).toEqual([['فروشگاه نور', 14_500_000], ['رستوران باران', 10_000_000]]);
    // Lines, so the service is its own row; milk: 5 + 2 + 4, cheese: 9 − 3.
    expect(rows(run({ measure: 'sales', dimension: 'product', period: all }))).toEqual([['شیر', 11_000_000], ['برنج', 7_000_000], ['پنیر', 6_000_000], ['نصب', 500_000]]);
    expect(rows(run({ measure: 'sales', dimension: 'category', period: all }))).toEqual([['لبنیات', 17_000_000], ['خشکبار', 7_000_000], ['بدون دسته', 500_000]]);
    expect(rows(run({ measure: 'sales', dimension: 'warehouse', period: { kind: 'this_month' } }))).toEqual([['انبار مرکزی', 7_500_000], ['انبار شعبه', 6_000_000]]);
    // The return lowers the figure of whoever made the sale (Ali), not of whoever typed the return in (Sara).
    expect(rows(run({ measure: 'sales', dimension: 'salesperson', period: { kind: 'this_month' } }))).toEqual([['سارا', 7_500_000], ['علی', 6_000_000]]);
    expect(run({ measure: 'sales', dimension: 'customer', period: all }).chart).toBe('bars');
  });

  it('keeps to the limit, and still totals everything', () => {
    const answer = run({ measure: 'sales', dimension: 'product', period: { kind: 'all' }, limit: 2 });
    expect(answer.series[0].rows).toHaveLength(2);
    expect(answer.total).toBe(24_500_000);
  });

  it('agrees with the customer totals the rest of the app computes', () => {
    const parties = [{ id: 'c1', name: 'فروشگاه نور', type: 'customer' }, { id: 'c2', name: 'رستوران باران', type: 'customer' }] as Party[];
    const ltv = computeCustomerLtv(parties, invoices).map((row) => [row.partyName, row.totalNetSalesRial]);
    expect(rows(run({ measure: 'sales', dimension: 'customer', period: { kind: 'all' } }))).toEqual(ltv);
  });

  it('narrows to one customer or one item', () => {
    expect(run({ measure: 'sales', period: { kind: 'this_month' }, filter: { partyId: 'c2' } }).total).toBe(6_000_000);
    const milk = run({ measure: 'sales', period: { kind: 'all' }, filter: { productId: 'milk' }, dimension: 'customer' });
    expect(rows(milk)).toEqual([['فروشگاه نور', 7_000_000], ['رستوران باران', 4_000_000]]);
    expect(milk.titleFa).toContain('شیر');
  });

  it('lists the documents behind the figure, largest first, at most twenty', () => {
    const answer = run({ measure: 'sales', period: { kind: 'this_month' } });
    expect(answer.sources).toEqual([
      { kind: 'sale', id: 's2', number: 'F-102', dateIso: '2026-12-14', amountRial: 9_000_000, label: 'رستوران باران' },
      { kind: 'sale', id: 's1', number: 'F-101', dateIso: '2026-12-16', amountRial: 5_000_000, label: 'فروشگاه نور' },
      { kind: 'sale_return', id: 'r1', number: 'R-1', dateIso: '2026-12-15', amountRial: -3_000_000, label: 'رستوران باران' },
      { kind: 'sale', id: 's3', number: 'F-103', dateIso: '2026-12-01', amountRial: 2_500_000, label: 'فروشگاه نور' },
    ]);
    const many = Array.from({ length: 30 }, (_, i) => inv({ grandTotalRial: (i + 1) * 1_000 }));
    const big = run({ measure: 'sales', period: { kind: 'today' } }, OWNER, { ...data, invoices: many });
    expect(big.sources).toHaveLength(20);
    expect(big.documentCount).toBe(30);
    expect(big.sources[0].amountRial).toBe(30_000);
  });

  it('says so plainly when there is nothing, instead of an empty chart', () => {
    const answer = run({ measure: 'sales', period: { kind: 'jalali_month', month: 1 } });
    expect(answer.empty).toBe(true);
    expect(answer.series).toEqual([]);
    expect(answer.summaryFa).toMatch(/ثبت نشده/);
    expect(answer.sources).toEqual([]);
    expect(run({ measure: 'sales', period: { kind: 'yesterday' } }, OWNER, { ...data, invoices: [] }).basisFa).toContain('در ۱۴۰۵/۰۹/۲۴');
    expect(run({ measure: 'sales', dimension: 'customer', period: { kind: 'all' } }, OWNER, { ...data, invoices: [] }).summaryFa).toBe('تا امروز فروشی ثبت نشده است.');
  });
});

describe('comparison', () => {
  it('sets this month to date against the same days of last month', () => {
    const answer = run({ measure: 'sales', period: { kind: 'this_month' }, comparison: 'last_month' });
    // 1–25 Aban: only the sale of 4 Aban (2026-10-25) and 19 Aban (2026-11-10).
    expect(answer.comparison).toMatchObject({ fromIso: '2026-10-23', toIso: '2026-11-16', value: 11_000_000, change: 2_500_000, changePct: 22.7 });
    expect(answer.comparison!.labelFa).toContain('۱۴۰۵/۰۸/۰۱');
    expect(answer.summaryFa).toMatch(/بیشتر/);
    expect(answer.summaryFa).toContain('۲۲٫۷٪');
  });

  it('takes the span just before for "the previous period"', () => {
    const week = run({ measure: 'sales', period: { kind: 'last_days', days: 7 }, comparison: 'previous_period' });
    expect(week.comparison).toMatchObject({ fromIso: '2026-12-03', toIso: '2026-12-09', value: 0, changePct: null });
    expect(week.summaryFa).toMatch(/درصد.*ندارد|فروشی.*نبود|صفر/);
    const lastMonth = run({ measure: 'sales', period: { kind: 'last_month' }, comparison: 'previous_period' });
    expect(lastMonth.comparison).toMatchObject({ fromIso: '2026-09-23', toIso: '2026-10-22', value: 0 });
  });

  it('goes back a Jalali year for "last year"', () => {
    const answer = run({ measure: 'expenses', period: { kind: 'this_month' }, comparison: 'last_year' });
    expect(answer.comparison).toMatchObject({ fromIso: '2025-11-22', toIso: '2025-12-16', value: 0 });
  });

  it('says a lower figure is lower', () => {
    const answer = run({ measure: 'expenses', period: { kind: 'last_month' }, comparison: 'previous_period' }, OWNER, {
      ...data,
      expenses: [...expenses, expense('e9', '2026-10-01', 5_000_000, 'اجاره')],
    });
    expect(answer.comparison).toMatchObject({ value: 5_000_000, change: -1_000_000, changePct: -20 });
    expect(answer.summaryFa).toMatch(/کمتر/);
  });

  it('does not compare a balance, which has no past kept, and says so', () => {
    const answer = run({ measure: 'receivables', period: { kind: 'all' }, comparison: 'last_month' });
    expect(answer.comparison).toBeUndefined();
    expect(answer.caveatsFa.join(' ')).toMatch(/مقایسه/);
  });
});

describe('purchases, expenses, returns, counts and averages', () => {
  it('adds up posted purchases net of purchase returns, by supplier', () => {
    const answer = run({ measure: 'purchases', dimension: 'supplier', period: { kind: 'this_month' } });
    expect(rows(answer)).toEqual([['بازرگانی شمال', 10_000_000], ['لبنیات کوهستان', 9_000_000]]);
    expect(answer.total).toBe(19_000_000);
    expect(answer.sources.map((source) => source.kind)).toEqual(['purchase', 'purchase', 'purchase_return']);
  });

  it('adds up posted expenses, by category and over time', () => {
    const byCategory = run({ measure: 'expenses', dimension: 'category', period: { kind: 'this_month' } });
    expect(rows(byCategory)).toEqual([['اجاره', 4_000_000], ['حمل', 2_000_000]]);
    expect(byCategory.total).toBe(6_000_000);
    expect(byCategory.documentCount).toBe(3);
    expect(byCategory.sources[0]).toEqual({ kind: 'expense', id: 'e1', number: '', dateIso: '2026-12-02', amountRial: 4_000_000, label: 'هزینهٔ اجاره' });
    expect(run({ measure: 'expenses', period: { kind: 'last_months', months: 2 }, dimension: 'month' }).series[0].rows.map((row) => row.value)).toEqual([4_000_000, 6_000_000]);
  });

  it('adds up sale returns on their own', () => {
    const answer = run({ measure: 'sale_returns', period: { kind: 'this_month' } });
    expect(answer.total).toBe(3_000_000);
    expect(answer.documentCount).toBe(1);
  });

  it('counts posted documents, and drafts only when asked for drafts', () => {
    const sales = run({ measure: 'document_count', period: { kind: 'this_month' } });
    expect(sales.total).toBe(3);
    expect(sales.unit).toBe('count');
    expect(sales.summaryFa).toContain('۳');
    expect(sales.summaryFa).not.toContain('تومان');
    expect(run({ measure: 'document_count', period: { kind: 'all' }, filter: { document: 'purchase' } }).total).toBe(3);
    expect(run({ measure: 'document_count', period: { kind: 'all' }, filter: { document: 'expense' } }).total).toBe(4);
    const drafts = run({ measure: 'document_count', period: { kind: 'all' }, filter: { status: 'draft' } });
    expect(drafts.total).toBe(1);
    expect(drafts.basisFa).toMatch(/پیش‌نویس/);
  });

  it('gives the average size of a sale invoice, not the sum of the points', () => {
    const answer = run({ measure: 'average_invoice', period: { kind: 'this_month' } });
    // (5,000,000 + 9,000,000 + 2,500,000) / 3
    expect(answer.total).toBe(5_500_000);
    expect(answer.documentCount).toBe(3);
    const monthly = run({ measure: 'average_invoice', dimension: 'month', period: { kind: 'last_months', months: 2 } });
    // Aban: 7,000,000 and 4,000,000
    expect(monthly.series[0].rows.map((row) => row.value)).toEqual([5_500_000, 5_500_000]);
    expect(monthly.total).toBe(5_500_000);
  });
});

describe('gross profit', () => {
  it('is sales before tax less the recorded cost of what was sold', () => {
    const answer = run({ measure: 'gross_profit', period: { kind: 'this_month' } });
    // s1: 5,000,000 − 3,000,000; s2: 9,000,000 − 6,000,000; s3: 2,500,000 − 1,200,000; r1: −(3,000,000 − 2,000,000)
    expect(answer.total).toBe(5_300_000);
    expect(answer.caveatsFa).toEqual([]);
    expect(answer.basisFa).toMatch(/بهای تمام‌شده/);
    expect(answer.sources.find((source) => source.id === 's2')!.amountRial).toBe(3_000_000);
  });

  it('leaves out a sale whose cost was not recorded, and says how many and how much', () => {
    const answer = run({ measure: 'gross_profit', period: { kind: 'last_month' } });
    // s4: 7,000,000 − 5,000,000. s5 (4,000,000 of goods, no cost) is not counted.
    expect(answer.total).toBe(2_000_000);
    expect(answer.caveatsFa.join(' ')).toMatch(/۱ سند/);
    expect(answer.caveatsFa.join(' ')).toContain('۴۰۰٬۰۰۰ تومان');
    expect(answer.sources.map((source) => source.id)).toEqual(['s4']);
  });

  it('gives no figure at all when no sale of the period has a cost', () => {
    const result = refusal({ measure: 'gross_profit', period: { kind: 'range', fromIso: '2026-10-25', toIso: '2026-10-25' } });
    expect(result.reasonFa).toMatch(/بهای تمام‌شده/);
  });

  it('counts a sale of services alone as all profit, for there is no cost of goods in it', () => {
    const service = inv({ issueDateIso: '2026-12-16', lines: [line('install', 'نصب', 2, 500_000, 'service')] });
    expect(run({ measure: 'gross_profit', period: { kind: 'today' } }, OWNER, { ...data, invoices: [service] }).total).toBe(1_000_000);
  });

  it('breaks down by item from the cost recorded on each line', () => {
    const answer = run({ measure: 'gross_profit', dimension: 'product', period: { kind: 'this_month' } });
    // The return has no cost per line, so it is left out and mentioned.
    expect(rows(answer)).toEqual([['پنیر', 3_000_000], ['شیر', 2_800_000], ['نصب', 500_000]]);
    expect(answer.caveatsFa.join(' ')).toMatch(/۱ سند/);
  });

  it('is refused to someone who may not see cost, and to a caller who does not say', () => {
    for (const options of [{}, { access: { wholeBusiness: true } }, { access: { wholeBusiness: true, cost: false } }] as BiOptions[]) {
      const result = refusal({ measure: 'gross_profit', period: { kind: 'this_month' } }, options);
      expect(result.reasonFa).toMatch(/دسترسی|اجازه/);
      expect(result.reasonFa).not.toMatch(/\d|[۰-۹]/);
    }
  });

  it('agrees with the profit and loss statement when every sale has its cost', () => {
    const withCost = invoices.filter((i) => i.status === 'confirmed' && !i.docKind && (i.type === 'sale' || i.type === 'sale_return') && i.issueDateIso >= '2026-11-22');
    const pnl = computeProfitAndLoss(withCost.map((i) => generateJournalForInvoice(i, TODAY)), undefined, { fromIso: '2026-11-22', toIso: TODAY });
    expect(run({ measure: 'gross_profit', period: { kind: 'this_month' } }).total).toBe(pnl.grossProfitRial);
  });
});

describe('profit and loss of a period', () => {
  const journalEntries = [
    ...invoices.filter((i) => i.status === 'confirmed' && !i.docKind).map((i) => generateJournalForInvoice(i, TODAY, { trackInventoryInLedger: true })),
    ...expenses.filter((e) => e.status === 'confirmed').map((e) => generateJournalForExpense(e, 'u1', TODAY)),
  ];
  const withBooks = { ...data, journalEntries };

  it('reads the statement from the ledger for the period', () => {
    const answer = run({ measure: 'operating_profit', period: { kind: 'this_month' } }, OWNER, withBooks);
    const pnl = computeProfitAndLoss(journalEntries, undefined, { fromIso: '2026-11-22', toIso: TODAY });
    expect(answer.total).toBe(pnl.operatingProfitRial);
    expect(rows(answer)).toEqual([
      ['فروش خالص', pnl.netSalesRial],
      ['بهای تمام‌شدهٔ کالای فروش‌رفته', pnl.cogsRial],
      ['هزینه‌ها', pnl.expensesRial],
      ['سود عملیاتی', pnl.operatingProfitRial],
    ]);
    expect(answer.total).toBe(13_500_000 - 8_200_000 - 6_000_000);
    expect(answer.summaryFa).toMatch(/زیان/);
  });

  it('needs the ledger and the right to see it', () => {
    expect(refusal({ measure: 'operating_profit', period: { kind: 'this_month' } }).reasonFa).toMatch(/دفتر/);
    expect(refusal({ measure: 'operating_profit', period: { kind: 'this_month' } }, { access: { cost: true } }, withBooks).reasonFa).toMatch(/دسترسی|اجازه/);
  });
});

describe('what is owed, both ways', () => {
  it('lists open receivables from the ledger balances, largest first, with their total', () => {
    const answer = run({ measure: 'receivables', dimension: 'customer', period: { kind: 'all' } });
    expect(rows(answer)).toEqual([['رستوران باران', 6_000_000], ['فروشگاه نور', 3_000_000]]);
    expect(answer.total).toBe(9_000_000);
    expect(answer.summaryFa).toContain('رستوران باران');
    expect(answer.basisFa).toMatch(/دفتر کل/);
  });

  it('ages receivables into buckets', () => {
    const answer = run({ measure: 'receivables', dimension: 'ageing', period: { kind: 'all' } });
    expect(rows(answer)).toEqual([
      ['سررسید نشده', 1_000_000],
      ['۱ تا ۳۰ روز', 2_000_000],
      ['۳۱ تا ۶۰ روز', 0],
      ['۶۱ تا ۹۰ روز', 0],
      ['بیش از ۹۰ روز', 6_000_000],
    ]);
    expect(answer.total).toBe(9_000_000);
  });

  it('lists what the business owes each supplier, and ages it by the unpaid purchase invoices', () => {
    const bySupplier = run({ measure: 'payables', dimension: 'supplier', period: { kind: 'all' } });
    expect(rows(bySupplier)).toEqual([['لبنیات کوهستان', 12_000_000], ['بازرگانی شمال', 10_000_000]]);
    expect(bySupplier.total).toBe(22_000_000);
    const aged = run({ measure: 'payables', dimension: 'ageing', period: { kind: 'all' } });
    // B-1 (12,000,000) fell due 6 days ago; B-2 (10,000,000) is not due yet.
    expect(rows(aged)).toEqual([['سررسید نشده', 10_000_000], ['۱ تا ۳۰ روز', 12_000_000], ['۳۱ تا ۶۰ روز', 0], ['۶۱ تا ۹۰ روز', 0], ['بیش از ۹۰ روز', 0]]);
  });

  it('says there is nothing open when there is nothing open', () => {
    const answer = run({ measure: 'receivables', period: { kind: 'all' } }, OWNER, { ...data, partyBalances: [] });
    expect(answer.empty).toBe(true);
    expect(answer.summaryFa).toMatch(/وجود ندارد/);
  });

  it('is refused to someone who does not see the whole ledger, for their balances would read as zero', () => {
    expect(refusal({ measure: 'receivables', period: { kind: 'all' } }, { access: { cost: true } }).reasonFa).toMatch(/دسترسی|اجازه/);
    expect(refusal({ measure: 'payables', period: { kind: 'all' } }, {}).reasonFa).toMatch(/دسترسی|اجازه/);
  });
});

describe('cheques falling due', () => {
  it('adds up open cheques due in the period, each way', () => {
    const incoming = run({ measure: 'cheques_in', period: { kind: 'next_days', days: 30 } });
    expect(incoming.total).toBe(5_000_000);
    expect(incoming.documentCount).toBe(2);
    expect(incoming.sources).toEqual([
      { kind: 'cheque_in', id: 'k1', number: 'S-k1', dateIso: '2026-12-17', amountRial: 3_000_000, label: 'فروشگاه نور' },
      { kind: 'cheque_in', id: 'k2', number: 'S-k2', dateIso: '2026-12-25', amountRial: 2_000_000, label: 'فروشگاه نور' },
    ]);
    const outgoing = run({ measure: 'cheques_out', period: { kind: 'this_week' } });
    expect(outgoing.total).toBe(4_000_000);
    // The whole week, to its Friday, although today is Wednesday.
    expect(outgoing.basisFa).toContain('۱۴۰۵/۰۹/۲۷');
  });

  it('mentions open cheques already past their date, which the period leaves out', () => {
    const answer = run({ measure: 'cheques_in', period: { kind: 'next_days', days: 30 } });
    expect(answer.caveatsFa.join(' ')).toMatch(/۱ چک/);
    expect(answer.caveatsFa.join(' ')).toContain('۱۰۰٬۰۰۰ تومان');
  });

  it('shows both directions side by side when the question does not choose', () => {
    const answer = run({ measure: 'cheques_due', period: { kind: 'next_days', days: 30 } });
    expect(answer.series.map((series) => series.name)).toEqual(['چک‌های دریافتنی', 'چک‌های پرداختنی']);
    expect(answer.series[0].rows.reduce((sum, row) => sum + row.value, 0)).toBe(5_000_000);
    expect(answer.series[1].rows.reduce((sum, row) => sum + row.value, 0)).toBe(4_000_000);
    expect(answer.total).toBeUndefined();
    expect(answer.summaryFa).toContain('۵۰۰٬۰۰۰ تومان');
    expect(answer.summaryFa).toContain('۴۰۰٬۰۰۰ تومان');
  });

  it('takes "all" as every open cheque, whenever it falls due', () => {
    const outgoing = run({ measure: 'cheques_out', period: { kind: 'all' } });
    expect(outgoing.total).toBe(10_000_000);
    expect(outgoing.period.toIso).toBe('2027-02-20');
    const incoming = run({ measure: 'cheques_in', period: { kind: 'all' } });
    expect(incoming.total).toBe(6_000_000);
    expect(incoming.caveatsFa).toEqual([]);
    expect(incoming.basisFa).toContain('همهٔ تاریخ‌ها');
  });

  it('keeps cheques the business wrote from someone who does not see the whole business', () => {
    expect(refusal({ measure: 'cheques_out', period: { kind: 'this_week' } }, { access: { cost: true } }).reasonFa).toMatch(/دسترسی|اجازه/);
    expect(run({ measure: 'cheques_in', period: { kind: 'this_week' } }, {}).basisFa).toMatch(/در دسترس شما/);
  });
});

describe('stock', () => {
  it('values stock at cost, as the inventory report does', () => {
    const answer = run({ measure: 'stock_value', period: { kind: 'all' } });
    expect(answer.total).toBe(computeInventoryAnalytics(products, invoices).totalCostValuationRial);
    expect(answer.total).toBe(44_000_000);
    expect(rows(answer)).toEqual([['برنج', 20_000_000], ['زعفران', 16_000_000], ['شیر', 6_000_000], ['پنیر', 2_000_000]]);
    expect(rows(run({ measure: 'stock_value', dimension: 'category', period: { kind: 'all' } }))).toEqual([['خشکبار', 20_000_000], ['بدون دسته', 16_000_000], ['لبنیات', 8_000_000]]);
    expect(answer.sources).toEqual([]);
  });

  it('splits stock value by warehouse from the stock movements', () => {
    const movement = (productId: string, warehouseId: string, qtyDelta: number) =>
      ({ id: `${productId}${warehouseId}`, businessId: 'b1', productId, warehouseId, movementType: 'transfer_in', qtyDelta, unitCostRial: 0, createdBy: 'u', createdAt: TODAY }) as const;
    const answer = run({ measure: 'stock_value', dimension: 'warehouse', period: { kind: 'all' } }, OWNER, {
      ...data,
      inventoryMovements: [movement('rice', 'wh2', 3), movement('milk', 'wh2', 10)],
    });
    // Branch: 3 rice + 10 milk. Central: the rest (1 rice, 1 cheese, 2 saffron).
    expect(rows(answer)).toEqual([['انبار مرکزی', 23_000_000], ['انبار شعبه', 21_000_000]]);
  });

  it('is refused to someone who may not see cost', () => {
    const result = refusal({ measure: 'stock_value', period: { kind: 'all' } }, { access: { wholeBusiness: false, cost: false } });
    expect(result.reasonFa).toMatch(/دسترسی|اجازه/);
  });

  it('lists goods at or under their reorder point, never services', () => {
    const answer = run({ measure: 'low_stock', period: { kind: 'all' } }, {});
    expect(rows(answer)).toEqual([['پنیر', 1]]);
    expect(answer.unit).toBe('quantity');
    expect(answer.series[1]).toMatchObject({ name: 'نقطهٔ سفارش', rows: [{ label: 'پنیر', value: 3 }] });
    expect(answer.summaryFa).toContain('۱ قلم');
    expect(answer.summaryFa).not.toContain('تومان');
  });

  it('lists goods in stock that have not sold in the given days', () => {
    const answer = run({ measure: 'stale_stock', period: { kind: 'last_days', days: 30 } });
    // Rice last sold on 10 Nov, saffron never. Milk and cheese sold this month.
    expect(rows(answer)).toEqual([['برنج', 20_000_000], ['زعفران', 16_000_000]]);
    expect(answer.total).toBe(36_000_000);
    expect(answer.summaryFa).toContain('۳۰ روز');
    expect(run({ measure: 'stale_stock', period: { kind: 'last_days', days: 60 } }).series[0].rows.map((row) => row.label)).toEqual(['زعفران']);
  });

  it('shows quantities instead of value to someone who may not see cost', () => {
    const answer = run({ measure: 'stale_stock', period: { kind: 'last_days', days: 30 } }, { access: { wholeBusiness: true } });
    expect(answer.unit).toBe('quantity');
    expect(rows(answer)).toEqual([['برنج', 4], ['زعفران', 2]]);
    expect(JSON.stringify(answer)).not.toMatch(/20000000|16000000|تومان/);
  });

  it('is refused without the whole sales history, for then everything would look unsold', () => {
    expect(refusal({ measure: 'stale_stock', period: { kind: 'last_days', days: 30 } }, { access: { cost: true } }).reasonFa).toMatch(/دسترسی|اجازه/);
  });
});

describe('refusals at run time', () => {
  it('refuses a breakdown the measure does not have', () => {
    const result = refusal({ measure: 'expenses', dimension: 'customer', period: { kind: 'this_month' } });
    expect(result.reasonFa).toMatch(/هزینه/);
    expect(result.suggestionsFa.length).toBeLessThanOrEqual(3);
  });

  it('refuses when the snapshot does not hold what the measure needs', () => {
    const bare = { invoices, partyBalances, asOfIso: TODAY };
    expect(refusal({ measure: 'expenses', period: { kind: 'this_month' } }, OWNER, bare).reasonFa).toMatch(/در دسترس نیست/);
    expect(refusal({ measure: 'cheques_in', period: { kind: 'this_week' } }, OWNER, bare).reasonFa).toMatch(/در دسترس نیست/);
    expect(refusal({ measure: 'stock_value', period: { kind: 'all' } }, OWNER, bare).reasonFa).toMatch(/در دسترس نیست/);
    expect(refusal({ measure: 'sales', dimension: 'salesperson', period: { kind: 'all' } }, OWNER, bare).reasonFa).toMatch(/در دسترس نیست/);
  });

  it('refuses expenses to someone who is not sent them, rather than saying there are none', () => {
    expect(refusal({ measure: 'expenses', period: { kind: 'this_month' } }, {}, { ...data, expenses: [] }).reasonFa).toMatch(/دسترسی|اجازه/);
  });

  it('refuses a query it cannot read, without throwing', () => {
    for (const query of [
      { measure: 'nonsense', period: { kind: 'all' } },
      { measure: 'sales', period: { kind: 'last_days', days: -3 } },
      { measure: 'sales', period: { kind: 'range', fromIso: 'yesterday', toIso: 'today' } },
      { measure: 'sales', period: { kind: 'jalali_month', month: 13 } },
      { measure: 'sales', period: { kind: 'range', fromIso: '0001-01-01', toIso: '2026-12-16' } },
      { measure: 'document_count', period: { kind: 'all' }, filter: { document: 'payslip' } },
      { measure: 'document_count', period: { kind: 'all' }, filter: { status: 'deleted' } },
      { measure: 'sales', period: { kind: 'all' }, dimension: 'colour' },
      { measure: 'sales', period: { kind: 'all' }, comparison: 'next_year' },
      { measure: 'sales' },
      null,
    ]) {
      expect(runBiQuery(query as unknown as BiQuery, data, OWNER).kind, JSON.stringify(query)).toBe('refusal');
    }
  });

  it('never shows an internal name in a refusal or an answer', () => {
    const texts: string[] = [];
    for (const measure of ['sales', 'purchases', 'expenses', 'gross_profit', 'receivables', 'payables', 'cheques_due', 'stock_value', 'low_stock', 'stale_stock', 'document_count', 'average_invoice'] as const) {
      for (const options of [OWNER, {}]) {
        const result = runBiQuery({ measure, period: { kind: 'this_month' } }, data, options);
        texts.push(result.kind === 'answer' ? [result.titleFa, result.summaryFa, result.basisFa, ...result.caveatsFa, ...result.series.flatMap((s) => [s.name, ...s.rows.map((r) => r.label)])].join(' ') : [result.reasonFa, ...result.suggestionsFa].join(' '));
      }
    }
    expect(texts.join(' ')).not.toMatch(/[A-Za-z_]{3,}|undefined|NaN/);
  });
});

describe('what a scoped viewer is told', () => {
  it('says the figure covers only the documents they can see', () => {
    const answer = run({ measure: 'sales', period: { kind: 'this_month' } }, {});
    expect(answer.basisFa).toMatch(/در دسترس شما/);
    expect(run({ measure: 'sales', period: { kind: 'this_month' } }).basisFa).not.toMatch(/در دسترس شما/);
  });

  it('maps the sign-in permissions to what may be asked, closed by default', () => {
    expect(biAccessFromAuth(undefined)).toEqual({ wholeBusiness: false, cost: false });
    expect(biAccessFromAuth({ active: true, scopes: { customerScope: 'all', costPriceAllowed: true } })).toEqual({ wholeBusiness: true, cost: true });
    expect(biAccessFromAuth({ active: true, scopes: { customerScope: 'assigned_only', costPriceAllowed: false } })).toEqual({ wholeBusiness: false, cost: false });
    expect(biAccessFromAuth({ active: true, scopes: { customerScope: 'none', costPriceAllowed: true } })).toEqual({ wholeBusiness: false, cost: true });
    expect(biAccessFromAuth({ active: false, scopes: { customerScope: 'all', costPriceAllowed: true } })).toEqual({ wholeBusiness: false, cost: false });
  });
});

describe('from the question to the answer', () => {
  it('matches, then runs', () => {
    const answer = answerBusinessQuestion('فروش این ماه در مقایسه با ماه قبل', data, OWNER);
    expect(answer).toMatchObject({ kind: 'answer', total: 13_500_000, comparison: { value: 11_000_000 } });
  });

  it('knows the customers and items of the snapshot by name', () => {
    const answer = answerBusinessQuestion('فروش به رستوران باران در این ماه', data, OWNER);
    expect(answer).toMatchObject({ kind: 'answer', total: 6_000_000, query: { filter: { partyId: 'c2' } } });
    expect(answerBusinessQuestion('فروش برنج در آبان', data, OWNER)).toMatchObject({ kind: 'answer', total: 7_000_000 });
  });

  it('passes a refusal through', () => {
    expect(answerBusinessQuestion('هوا چطور است', data, OWNER).kind).toBe('refusal');
    expect(answerBusinessQuestion('سود ناخالص این ماه', data, {}).kind).toBe('refusal');
  });

  it('builds its snapshot from a workspace, with the balances the ledger gives', () => {
    const parties = [
      { id: 'sup2', name: 'بازرگانی شمال', type: 'supplier' },
      { id: 'c1', name: 'فروشگاه نور', type: 'customer' },
    ] as Party[];
    const journalEntries = [generateJournalForInvoice(invoices.find((i) => i.id === 'p2')!, TODAY, { trackInventoryInLedger: true })];
    const built = buildBiData({ invoices, parties, checks, expenses, products, warehouses, users, inventoryMovements: [], journalEntries }, TODAY);
    expect(built.asOfIso).toBe(TODAY);
    expect(built.partyBalances.find((balance) => balance.partyId === 'sup2')!.netReceivableRial).toBe(-10_000_000);
    expect(run({ measure: 'payables', period: { kind: 'all' } }, OWNER, built).total).toBe(10_000_000);
  });
});
