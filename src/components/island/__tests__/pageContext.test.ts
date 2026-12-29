import { describe, expect, it } from 'vitest';
import { getPermissionsForRole } from '../../../navigation/navigationRegistry.ts';
import type { HomeKpiItem } from '../../../services/homeAggregation.ts';
import { buildIslandPageContext, type IslandPageContextInput } from '../pageContext.ts';

function kpi(id: string, value: number | null, formattedFa: string, extra: Partial<HomeKpiItem> = {}): HomeKpiItem {
  return {
    id,
    value,
    formattedFa,
    formattedEn: formattedFa,
    valueType: 'money_rial',
    unitFa: 'تومان',
    unitEn: 'Toman',
    labelFa: id,
    labelEn: id,
    tone: 'neutral',
    relatedRecords: [],
    ...extra,
  } as HomeKpiItem;
}

function input(overrides: Partial<IslandPageContextInput> = {}): IslandPageContextInput {
  return {
    pillar: 'home',
    kpis: [],
    openCheques: null,
    permissions: getPermissionsForRole('admin'),
    isEn: false,
    ...overrides,
  };
}

describe('island page context', () => {
  it('gives each page its own figure and main action', () => {
    const kpis = [
      kpi('kpi_sales_total', 9_000_000, '۹۰۰٬۰۰۰ تومان'),
      kpi('kpi_low_stock', 4, '۴', { valueType: 'count', unitFa: 'قلم', tone: 'warning' }),
      kpi('kpi_receivables', 1_000_000, '۱۰۰٬۰۰۰ تومان'),
    ];
    const sales = buildIslandPageContext(input({ pillar: 'business_space', subTarget: 'sales', kpis }));
    expect(sales?.fact).toEqual({ label: 'فروش ثبت‌شده', value: '۹۰۰٬۰۰۰ تومان', tone: 'neutral' });
    expect(sales?.action).toMatchObject({ label: 'فروش جدید', run: { type: 'create', kind: 'sale' } });

    const stock = buildIslandPageContext(input({ pillar: 'business_space', subTarget: 'inventory', kpis }));
    expect(stock?.fact).toEqual({ label: 'رو به اتمام', value: '۴ قلم', tone: 'warning' });
    expect(stock?.action).toMatchObject({ run: { type: 'create', kind: 'product' } });

    const people = buildIslandPageContext(input({ pillar: 'business_space', subTarget: 'parties', kpis }));
    expect(people?.fact?.label).toBe('طلب دارم');
    expect(people?.action).toMatchObject({ run: { type: 'create', kind: 'party' } });

    expect(new Set([sales?.id, stock?.id, people?.id]).size).toBe(3);
  });

  it('shows the action alone when the figure has no data, never a made-up number', () => {
    const context = buildIslandPageContext(
      input({ pillar: 'business_space', subTarget: 'sales', kpis: [kpi('kpi_sales_total', null, 'بدون داده')] })
    );
    expect(context?.fact).toBeUndefined();
    expect(context?.action).toMatchObject({ run: { type: 'create', kind: 'sale' } });
  });

  it('counts open cheques on the cheques page from the given count', () => {
    const context = buildIslandPageContext(input({ pillar: 'business_space', subTarget: 'checks', openCheques: 3 }));
    expect(context?.fact).toEqual({ label: 'چک در جریان', value: '۳ فقره', tone: 'neutral' });
    expect(buildIslandPageContext(input({ pillar: 'business_space', subTarget: 'checks', openCheques: null }))?.fact).toBeUndefined();
  });

  it('offers no action the person is not permitted to take', () => {
    const context = buildIslandPageContext(
      input({
        pillar: 'business_space',
        subTarget: 'sales',
        permissions: getPermissionsForRole('restricted'),
        kpis: [kpi('kpi_sales_total', 1, '۱ تومان')],
      })
    );
    expect(context?.action).toBeUndefined();
  });

  it('stays out of the way on pages with nothing to say', () => {
    expect(buildIslandPageContext(input({ pillar: 'system_admin', subTarget: 'settings' }))).toBeNull();
    expect(buildIslandPageContext(input({ pillar: 'ai_workforce' }))).toBeNull();
    expect(
      buildIslandPageContext(input({ pillar: 'business_space', subTarget: 'sales', permissions: getPermissionsForRole('restricted') }))
    ).toBeNull();
  });

  it('names the search field after the page', () => {
    expect(buildIslandPageContext(input({ pillar: 'business_space', subTarget: 'inventory', kpis: [kpi('kpi_low_stock', 0, '۰', { valueType: 'count', unitFa: 'قلم' })] }))?.placeholder).toBe(
      'جست‌وجو در کالا و انبار…'
    );
  });
});

describe('the catalogue page of a business that only sells services', () => {
  const page = () =>
    buildIslandPageContext(
      input({
        pillar: 'business_space',
        subTarget: 'inventory',
        kpis: [kpi('kpi_low_stock', 4, '۴', { valueType: 'count', unitFa: 'قلم', tone: 'warning' })],
        catalogueHolds: 'services',
      })
    );

  it('offers a new service, not a new product', () => {
    expect(page()?.action?.label).toBe('خدمت جدید');
    expect(page()?.action?.run).toEqual({ type: 'create', kind: 'product' });
  });

  it('searches services and shows no stock figure', () => {
    expect(page()?.placeholder).toBe('جست‌وجو در خدمات…');
    expect(page()?.fact).toBeUndefined();
  });

  it('is unchanged for a business that keeps goods', () => {
    const goods = buildIslandPageContext(input({ pillar: 'business_space', subTarget: 'inventory' }));
    expect(goods?.action?.label).toBe('کالای جدید');
    expect(goods?.placeholder).toBe('جست‌وجو در کالا و انبار…');
  });
});
