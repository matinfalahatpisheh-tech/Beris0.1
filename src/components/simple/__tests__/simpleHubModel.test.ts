import { describe, expect, it } from 'vitest';
import { formatToman } from '../../../engine/money.ts';
import type { CheckRecord } from '../../../engine/types.ts';
import {
  applyTeamShapeToNavGroups,
  getPermissionsForRole,
  getVisibleNavigationGroups,
  type NavigationItem,
} from '../../../navigation/navigationRegistry.ts';
import type { HomeKpiItem } from '../../../services/homeAggregation.ts';
import { buildSimpleHub, SIMPLE_TAB_IDS, simpleTabForLocation, simpleTabPlace, type SimpleHubInput } from '../simpleHubModel.ts';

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
    periodLabelFa: 'لحظه‌ای',
    periodLabelEn: 'Live',
    formulaFa: `فرمول ${id}`,
    formulaEn: `formula ${id}`,
    noDataReasonFa: 'هنوز داده‌ای نیست.',
    relatedRecords: [],
    ...extra,
  } as HomeKpiItem;
}

function navItems(role: 'admin' | 'restricted', shape: 'team' | 'solo' = 'team'): NavigationItem[] {
  return applyTeamShapeToNavGroups(getVisibleNavigationGroups(role, ['hr_payroll']), shape).flatMap((g) => g.items);
}

function input(overrides: Partial<SimpleHubInput> = {}): SimpleHubInput {
  return {
    kpis: [],
    checks: [],
    navItems: navItems('admin'),
    permissions: getPermissionsForRole('admin'),
    isEn: false,
    todayIso: '2026-12-29',
    formatMoney: (rial) => formatToman(rial),
    formatDate: (iso) => iso,
    ...overrides,
  };
}

describe('simple hubs', () => {
  it('reach every destination the person may open: nothing is hidden in Simple', () => {
    for (const shape of ['team', 'solo'] as const) {
      const items = navItems('admin', shape);
      const listed = SIMPLE_TAB_IDS.flatMap((tab) => buildSimpleHub(tab, input({ navItems: items })).more.map((row) => row.id));
      const expected = items.map((item) => item.id);
      expect([...listed].sort()).toEqual([...expected].sort());
      expect(new Set(listed).size).toBe(listed.length);
    }
  });

  it('never offers a destination or action the person is not permitted to use', () => {
    const hub = buildSimpleHub('money', input({ navItems: navItems('restricted'), permissions: getPermissionsForRole('restricted') }));
    expect(hub.primary).toBeUndefined();
    expect(hub.actions).toEqual([]);
    expect(hub.more.map((row) => row.id)).not.toContain('biz_accountant');
  });

  it('names money facts in everyday words and keeps the source formula', () => {
    const hub = buildSimpleHub(
      'money',
      input({
        kpis: [kpi('kpi_liquidity', 5_000_000, '۵۰۰٬۰۰۰ تومان'), kpi('kpi_receivables', 1_200_000, '۱۲۰٬۰۰۰ تومان'), kpi('kpi_payables', 0, '۰ تومان')],
      })
    );
    expect(hub.facts.map((fact) => fact.label)).toEqual(['پول در دسترس', 'طلب دارم', 'بدهکارم']);
    expect(hub.facts[0].value).toBe('۵۰۰٬۰۰۰ تومان');
    expect(hub.facts[0].source).toBe('فرمول kpi_liquidity');
  });

  it('shows the reason instead of a made-up zero when a figure has no data', () => {
    const hub = buildSimpleHub('money', input({ kpis: [kpi('kpi_liquidity', null, 'بدون داده')] }));
    expect(hub.facts[0].value).toBeNull();
    expect(hub.facts[0].hint).toBe('هنوز داده‌ای نیست.');
  });

  it('adds the unit to a count', () => {
    const hub = buildSimpleHub('goods', input({ kpis: [kpi('kpi_low_stock', 3, '۳', { valueType: 'count', unitFa: 'قلم' })] }));
    expect(hub.facts[0].value).toBe('۳ قلم');
  });

  it('lists open cheques soonest first and flags late and near ones', () => {
    const check = (id: string, dueDateIso: string, status: CheckRecord['status']): CheckRecord =>
      ({ id, dueDateIso, status, direction: 'receivable', partyName: `مشتری ${id}`, bankName: 'ملت', amountRial: 1_000_000 }) as CheckRecord;
    const hub = buildSimpleHub(
      'money',
      input({ checks: [check('far', '2027-03-01', 'in_flow'), check('late', '2026-12-20', 'in_flow'), check('done', '2026-12-25', 'cleared'), check('soon', '2026-12-31', 'deposited')] })
    );
    expect(hub.list?.rows.map((row) => row.id)).toEqual(['late', 'soon', 'far']);
    expect(hub.list?.rows.map((row) => row.tone)).toEqual(['danger', 'warning', 'neutral']);
  });

  it('leaves a list out when its figure is not available to this person', () => {
    expect(buildSimpleHub('goods', input()).list).toBeNull();
  });

  it('says how many items are waiting on the Today screen', () => {
    const waiting = buildSimpleHub('today', input({ kpis: [kpi('kpi_pending_decisions', 2, '۲', { valueType: 'count', unitFa: 'مورد' })] }));
    expect(waiting.lead).toBe('۲ کار منتظر شماست.');
    const calm = buildSimpleHub('today', input({ kpis: [kpi('kpi_pending_decisions', 0, '۰', { valueType: 'count', unitFa: 'مورد' })] }));
    expect(calm.lead).toBe('همه‌چیز مرتب است.');
  });
});

describe('simpleTabPlace', () => {
  it('takes a section to the first place this person may open there, never to one they may not', () => {
    expect(simpleTabPlace('today', input())).toEqual({ pillar: 'home' });
    expect(simpleTabPlace('money', input())).toEqual({ pillar: 'business_space', subTarget: 'checks' });
    const noFinance = navItems('admin').filter((item) => !['biz_checks', 'biz_receivables', 'biz_accountant'].includes(item.id));
    expect(simpleTabPlace('money', input({ navItems: noFinance }))).not.toEqual({ pillar: 'business_space', subTarget: 'checks' });
    expect(simpleTabPlace('money', input({ navItems: [] }))).toEqual({ pillar: 'home' });
  });
});

describe('simpleTabForLocation', () => {
  it('maps a place in the app to its Simple tab, or to none for a full view', () => {
    expect(simpleTabForLocation('home')).toBe('today');
    expect(simpleTabForLocation('business_space', 'sales')).toBe('sales');
    expect(simpleTabForLocation('business_space', 'checks')).toBe('money');
    expect(simpleTabForLocation('business_space', 'receivables')).toBe('money');
    expect(simpleTabForLocation('business_space', 'inventory')).toBe('goods');
    expect(simpleTabForLocation('business_space', 'parties')).toBe('people');
    expect(simpleTabForLocation('work_center', 'pods')).toBeNull();
  });
});
