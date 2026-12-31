import { describe, expect, it } from 'vitest';
import { BI_QUERY_CATALOGUE, matchBiQuery, resolveBiPeriod, type BiPeriod, type BiQuery } from '../biQuery';

// Wednesday 25 Azar 1405. The week began on Saturday 2026-12-12, Azar on 2026-11-22, the year on 2026-03-21.
const TODAY = '2026-12-16';

const range = (period: BiPeriod, toDate = true) => {
  const resolved = resolveBiPeriod(period, TODAY, toDate);
  return [resolved.fromIso, resolved.toIso];
};
const ask = (text: string, options = {}) => {
  const result = matchBiQuery(text, { asOfIso: TODAY, ...options });
  if ('kind' in result) throw new Error(`refused: ${text}: ${result.reasonFa}`);
  return result as BiQuery;
};

describe('periods become dates on the Jalali calendar', () => {
  it('resolves the named spans', () => {
    expect(range({ kind: 'today' })).toEqual(['2026-12-16', '2026-12-16']);
    expect(range({ kind: 'yesterday' })).toEqual(['2026-12-15', '2026-12-15']);
    expect(range({ kind: 'this_week' })).toEqual(['2026-12-12', '2026-12-16']);
    expect(range({ kind: 'last_week' })).toEqual(['2026-12-05', '2026-12-11']);
    expect(range({ kind: 'this_month' })).toEqual(['2026-11-22', '2026-12-16']);
    expect(range({ kind: 'last_month' })).toEqual(['2026-10-23', '2026-11-21']);
    expect(range({ kind: 'this_year' })).toEqual(['2026-03-21', '2026-12-16']);
    expect(range({ kind: 'last_year' })).toEqual(['2025-03-21', '2026-03-20']);
    expect(range({ kind: 'last_days', days: 14 })).toEqual(['2026-12-03', '2026-12-16']);
    expect(range({ kind: 'last_months', months: 3 })).toEqual(['2026-09-23', '2026-12-16']);
    expect(range({ kind: 'range', fromIso: '2026-12-10', toIso: '2026-12-01' })).toEqual(['2026-12-01', '2026-12-10']);
  });

  it('runs a span that looks ahead to its end, for what falls due', () => {
    expect(range({ kind: 'this_week' }, false)).toEqual(['2026-12-12', '2026-12-18']);
    expect(range({ kind: 'this_month' }, false)).toEqual(['2026-11-22', '2026-12-21']);
    expect(range({ kind: 'next_week' })).toEqual(['2026-12-19', '2026-12-25']);
    expect(range({ kind: 'next_month' })).toEqual(['2026-12-22', '2027-01-20']);
    expect(range({ kind: 'next_days', days: 30 })).toEqual(['2026-12-16', '2027-01-15']);
  });

  it('takes a named month as the latest one that has begun, unless a year is given', () => {
    expect(range({ kind: 'jalali_month', month: 8 })).toEqual(['2026-10-23', '2026-11-21']);
    expect(range({ kind: 'jalali_month', month: 9 })).toEqual(['2026-11-22', '2026-12-21']);
    // Dey 1405 has not begun, so «دی» is Dey 1404.
    expect(range({ kind: 'jalali_month', month: 10 })).toEqual(['2025-12-22', '2026-01-20']);
    expect(range({ kind: 'jalali_month', month: 1, year: 1404 })).toEqual(['2025-03-21', '2025-04-20']);
  });

  it('names each span in Persian', () => {
    expect(resolveBiPeriod({ kind: 'this_month' }, TODAY).labelFa).toBe('این ماه');
    expect(resolveBiPeriod({ kind: 'jalali_month', month: 8 }, TODAY).labelFa).toBe('آبان ۱۴۰۵');
    expect(resolveBiPeriod({ kind: 'last_days', days: 14 }, TODAY).labelFa).toBe('۱۴ روز اخیر');
    expect(resolveBiPeriod({ kind: 'range', fromIso: '2026-11-22', toIso: '2026-12-06' }, TODAY).labelFa).toBe('از ۱۴۰۵/۰۹/۰۱ تا ۱۴۰۵/۰۹/۱۵');
  });
});

describe('a question becomes a typed query by its words', () => {
  it('recognises each measure', () => {
    expect(ask('فروش این ماه چقدر بود؟')).toEqual({ measure: 'sales', period: { kind: 'this_month' } });
    expect(ask('خرید ماه قبل').measure).toBe('purchases');
    expect(ask('هزینه‌های امسال').measure).toBe('expenses');
    expect(ask('سود ناخالص این ماه').measure).toBe('gross_profit');
    expect(ask('حاشیه سود ماه قبل').measure).toBe('gross_profit');
    expect(ask('سود و زیان امسال').measure).toBe('operating_profit');
    expect(ask('برگشت از فروش این ماه').measure).toBe('sale_returns');
    expect(ask('چه کسانی بدهکارند؟').measure).toBe('receivables');
    expect(ask('به چه کسانی بدهکاریم؟').measure).toBe('payables');
    expect(ask('بدهی ما به تأمین‌کننده‌ها').measure).toBe('payables');
    expect(ask('چک‌های دریافتی این هفته').measure).toBe('cheques_in');
    expect(ask('چک‌های پرداختنی ماه آینده').measure).toBe('cheques_out');
    expect(ask('چک‌های این هفته').measure).toBe('cheques_due');
    expect(ask('ارزش موجودی انبار').measure).toBe('stock_value');
    expect(ask('کالاهای رو به اتمام').measure).toBe('low_stock');
    expect(ask('کدام کالاها ۹۰ روز است فروش نرفته‌اند؟')).toMatchObject({ measure: 'stale_stock', period: { kind: 'last_days', days: 90 } });
    expect(ask('تعداد فاکتورهای فروش این ماه')).toMatchObject({ measure: 'document_count', period: { kind: 'this_month' } });
    expect(ask('چند پیش‌نویس داریم؟')).toMatchObject({ measure: 'document_count', filter: { status: 'draft' } });
    expect(ask('تعداد فاکتورهای خرید امسال')).toMatchObject({ measure: 'document_count', filter: { document: 'purchase' } });
    expect(ask('میانگین مبلغ فاکتور این ماه').measure).toBe('average_invoice');
  });

  it('keeps the five questions the dashboard already answered', () => {
    expect(ask('بهترین مشتری‌های من کدامند؟')).toEqual({ measure: 'sales', dimension: 'customer', period: { kind: 'all' } });
    expect(ask('پرفروش ترین کالاها')).toEqual({ measure: 'sales', dimension: 'product', period: { kind: 'all' } });
    expect(ask('روند فروش این دو هفته چطور بوده')).toEqual({ measure: 'sales', dimension: 'day', period: { kind: 'last_days', days: 14 } });
    expect(ask('فروش ماهانه را نشان بده')).toEqual({ measure: 'sales', dimension: 'month', period: { kind: 'last_months', months: 6 } });
    expect(ask('چه کسانی بدهکارند')).toMatchObject({ measure: 'receivables', dimension: 'customer' });
    // What a customer bought from us is our sale.
    expect(ask('بیشترین خرید را کدام مشتری داشته')).toMatchObject({ measure: 'sales', dimension: 'customer' });
    expect(ask('بدهی مشتری‌ها به ما').measure).toBe('receivables');
    expect(ask('از چه کسانی طلبکاریم').measure).toBe('receivables');
  });

  it('reads the period in Persian', () => {
    expect(ask('فروش امروز').period).toEqual({ kind: 'today' });
    expect(ask('فروش دیروز').period).toEqual({ kind: 'yesterday' });
    expect(ask('فروش این هفته').period).toEqual({ kind: 'this_week' });
    expect(ask('فروش هفتهٔ گذشته').period).toEqual({ kind: 'last_week' });
    expect(ask('خرید ماه گذشته').period).toEqual({ kind: 'last_month' });
    expect(ask('فروش ۳۰ روز اخیر').period).toEqual({ kind: 'last_days', days: 30 });
    expect(ask('فروش هفت روز گذشته').period).toEqual({ kind: 'last_days', days: 7 });
    expect(ask('فروش سه ماه اخیر').period).toEqual({ kind: 'last_months', months: 3 });
    expect(ask('هزینه‌های امسال').period).toEqual({ kind: 'this_year' });
    expect(ask('فروش پارسال').period).toEqual({ kind: 'last_year' });
    expect(ask('فروش سال گذشته').period).toEqual({ kind: 'last_year' });
    expect(ask('فروش آبان').period).toEqual({ kind: 'jalali_month', month: 8 });
    expect(ask('فروش مهر ماه ۱۴۰۴').period).toEqual({ kind: 'jalali_month', month: 7, year: 1404 });
    expect(ask('فروش دی').period).toEqual({ kind: 'jalali_month', month: 10 });
    expect(ask('فروش از ۱۴۰۵/۰۹/۰۱ تا ۱۴۰۵/۰۹/۱۵').period).toEqual({ kind: 'range', fromIso: '2026-11-22', toIso: '2026-12-06' });
    expect(ask('فروش از ۱ آبان تا ۱۵ آذر').period).toEqual({ kind: 'range', fromIso: '2026-10-23', toIso: '2026-12-06' });
    expect(ask('فروش از مهر تا آبان').period).toEqual({ kind: 'range', fromIso: '2026-09-23', toIso: '2026-11-21' });
    expect(ask('چک‌های دریافتی ۱۰ روز آینده').period).toEqual({ kind: 'next_days', days: 10 });
  });

  it('reads the period in English', () => {
    expect(ask('sales today').period).toEqual({ kind: 'today' });
    expect(ask('sales yesterday').period).toEqual({ kind: 'yesterday' });
    expect(ask('purchases this week').period).toEqual({ kind: 'this_week' });
    expect(ask('expenses this month')).toEqual({ measure: 'expenses', period: { kind: 'this_month' } });
    expect(ask('sales last month').period).toEqual({ kind: 'last_month' });
    expect(ask('sales in the last 45 days').period).toEqual({ kind: 'last_days', days: 45 });
    expect(ask('sales last three months').period).toEqual({ kind: 'last_months', months: 3 });
    expect(ask('gross profit this year')).toEqual({ measure: 'gross_profit', period: { kind: 'this_year' } });
    expect(ask('sales last year').period).toEqual({ kind: 'last_year' });
    expect(ask('sales from 2026-11-01 to 2026-11-30').period).toEqual({ kind: 'range', fromIso: '2026-11-01', toIso: '2026-11-30' });
  });

  it('reads how the answer is to be broken down', () => {
    expect(ask('فروش روزانه این ماه')).toEqual({ measure: 'sales', dimension: 'day', period: { kind: 'this_month' } });
    expect(ask('خرید هفتگی').dimension).toBe('week');
    // A grain asked for in the words used for every other breakdown is a grain, whatever the period says.
    expect(ask('هزینه‌های سه ماه اخیر به تفکیک ماه')).toEqual({ measure: 'expenses', dimension: 'month', period: { kind: 'last_months', months: 3 } });
    expect(ask('فروش این ماه به تفکیک هفته')).toEqual({ measure: 'sales', dimension: 'week', period: { kind: 'this_month' } });
    expect(ask('فروش این ماه بر اساس روز').dimension).toBe('day');
    expect(ask('فروش این ماه').dimension).toBeUndefined();
    expect(ask('هزینه‌های ماهانه')).toEqual({ measure: 'expenses', dimension: 'month', period: { kind: 'last_months', months: 6 } });
    expect(ask('هزینه‌ها به تفکیک دسته').dimension).toBe('category');
    expect(ask('فروش به تفکیک دسته‌بندی کالا').dimension).toBe('category');
    expect(ask('خرید از هر تأمین‌کننده')).toMatchObject({ measure: 'purchases', dimension: 'supplier' });
    expect(ask('بهترین تأمین‌کننده‌ها')).toMatchObject({ measure: 'purchases', dimension: 'supplier' });
    expect(ask('فروش هر فروشنده در این ماه')).toMatchObject({ measure: 'sales', dimension: 'salesperson', period: { kind: 'this_month' } });
    expect(ask('فروش به تفکیک انبار').dimension).toBe('warehouse');
    expect(ask('موجودی هر انبار')).toMatchObject({ measure: 'stock_value', dimension: 'warehouse' });
    expect(ask('سن مطالبات')).toMatchObject({ measure: 'receivables', dimension: 'ageing' });
    expect(ask('۱۰ مشتری برتر امسال')).toEqual({ measure: 'sales', dimension: 'customer', period: { kind: 'this_year' }, limit: 10 });
  });

  it('reads a comparison, and keeps its words out of the period', () => {
    expect(ask('فروش این ماه در مقایسه با ماه قبل')).toEqual({ measure: 'sales', period: { kind: 'this_month' }, comparison: 'last_month' });
    expect(ask('فروش این ماه نسبت به پارسال')).toEqual({ measure: 'sales', period: { kind: 'this_month' }, comparison: 'last_year' });
    expect(ask('هزینه‌های این هفته نسبت به دورهٔ قبل')).toEqual({ measure: 'expenses', period: { kind: 'this_week' }, comparison: 'previous_period' });
    expect(ask('مقایسه فروش امروز با دیروز')).toEqual({ measure: 'sales', period: { kind: 'today' }, comparison: 'previous_period' });
    expect(ask('sales this month compared with last year')).toEqual({ measure: 'sales', period: { kind: 'this_month' }, comparison: 'last_year' });
    expect(ask('فروش نسبت به ماه قبل')).toEqual({ measure: 'sales', period: { kind: 'this_month' }, comparison: 'last_month' });
  });

  it('narrows to one customer or one item it is told the name of', () => {
    const names = {
      knownParties: [{ id: 'p1', name: 'فروشگاه نور' }, { id: 'p2', name: 'فروشگاه نور شعبهٔ دو' }],
      knownProducts: [{ id: 'prd_milk', name: 'شیر پرچرب' }],
    };
    expect(ask('فروش به فروشگاه نور در این ماه', names)).toEqual({ measure: 'sales', period: { kind: 'this_month' }, filter: { partyId: 'p1' } });
    expect(ask('فروش به فروشگاه نور شعبه دو', names).filter).toEqual({ partyId: 'p2' });
    expect(ask('فروش شیر پرچرب در آبان', names)).toEqual({ measure: 'sales', period: { kind: 'jalali_month', month: 8 }, filter: { productId: 'prd_milk' } });
    // Without the names, the same words are an ordinary question.
    expect(ask('فروش به فروشگاه نور در این ماه').filter).toBeUndefined();
  });

  it('refuses in plain Persian, with up to three questions it can answer', () => {
    for (const text of ['', '   ', 'هوا چطور است', 'موجودی صندوق چقدر است', 'حقوق این ماه', 'مالیات فصل پاییز', 'پیش‌بینی فروش ماه بعد']) {
      const result = matchBiQuery(text, { asOfIso: TODAY });
      expect(result, text).toMatchObject({ kind: 'refusal' });
      if (!('kind' in result)) continue;
      expect(result.reasonFa).toMatch(/[\u0600-\u06ff]/);
      expect(result.reasonFa).not.toMatch(/[a-z_]{3,}/i);
      expect(result.suggestionsFa.length).toBeGreaterThan(0);
      expect(result.suggestionsFa.length).toBeLessThanOrEqual(3);
      for (const suggestion of result.suggestionsFa) expect('kind' in matchBiQuery(suggestion, { asOfIso: TODAY }), suggestion).toBe(false);
    }
  });

  it('says it never estimates when asked for a forecast', () => {
    const result = matchBiQuery('پیش‌بینی فروش ماه بعد', { asOfIso: TODAY });
    expect('kind' in result && result.reasonFa).toMatch(/پیش‌بینی|برآورد/);
  });
});

describe('the catalogue of what can be asked', () => {
  it('names every measure and dimension in Persian', () => {
    for (const entry of [...BI_QUERY_CATALOGUE.measures, ...BI_QUERY_CATALOGUE.dimensions]) {
      expect(entry.labelFa, entry.id).toMatch(/[\u0600-\u06ff]/);
      expect(entry.labelEn, entry.id).toMatch(/[A-Za-z]/);
    }
    expect(BI_QUERY_CATALOGUE.measures.map((m) => m.id)).toEqual(expect.arrayContaining([
      'sales', 'purchases', 'expenses', 'gross_profit', 'sale_returns', 'receivables', 'payables', 'cheques_in', 'cheques_out',
      'stock_value', 'low_stock', 'stale_stock', 'document_count', 'average_invoice',
    ]));
    expect(BI_QUERY_CATALOGUE.dimensions.map((d) => d.id)).toEqual(expect.arrayContaining([
      'day', 'week', 'month', 'customer', 'supplier', 'product', 'category', 'warehouse', 'salesperson',
    ]));
  });

  it('gives each measure a ready question, in both languages, that matches the measure', () => {
    for (const measure of BI_QUERY_CATALOGUE.measures) {
      expect(ask(measure.questionFa).measure, measure.questionFa).toBe(measure.id);
      expect(ask(measure.questionEn).measure, measure.questionEn).toBe(measure.id);
      for (const dimension of measure.dimensions) expect(BI_QUERY_CATALOGUE.dimensions.some((d) => d.id === dimension), dimension).toBe(true);
    }
  });

  it('offers a few questions to start from, each matching its measure in both languages', () => {
    expect(BI_QUERY_CATALOGUE.starters.length).toBeGreaterThanOrEqual(5);
    for (const starter of BI_QUERY_CATALOGUE.starters) {
      expect(ask(starter.questionFa).measure, starter.questionFa).toBe(starter.measure);
      expect(ask(starter.questionEn), starter.questionEn).toEqual(ask(starter.questionFa));
    }
  });
});
