// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { HomeKpiItem } from '../../../services/homeAggregation';
import { CalmHome } from '../CalmHome';

const kpi = (over: Partial<HomeKpiItem>): HomeKpiItem =>
  ({
    id: 'k', labelFa: 'نقدینگی', labelEn: 'Liquidity', value: 12_000_000, valueType: 'money_rial',
    formattedFa: '۱٬۲۰۰٬۰۰۰ تومان', formattedEn: '1,200,000 Toman', tone: 'neutral', ...over,
  }) as HomeKpiItem;

function show(isEn: boolean, kpis: HomeKpiItem[]) {
  const nothing = () => undefined;
  render(
    <CalmHome
      greeting="سلام" dateLabel="" roleLabel="" asOfIso="2026-12-19" isEn={isEn}
      priorities={[]} kpis={kpis} insights={[]} activities={[]} invoices={[]} partyBalances={[]}
      formatMoney={(rial) => `${rial.toLocaleString('en-US')} IRR`}
      onOpenTarget={nothing} onOpenAllAttention={nothing} onScan={nothing} onInspectKpi={nothing} onInspectInsight={nothing}
    />
  );
}

describe('calm home: the two money figures', () => {
  afterEach(cleanup);

  it('shows money in English the way the detailed figures below do, in the unit the business chose', () => {
    show(true, [kpi({ id: 'cash' }), kpi({ id: 'due', labelEn: 'Receivables', value: 5_000_000, formattedEn: '500,000 Toman' })]);
    expect(screen.getByRole('button', { name: /Liquidity/ }).textContent).toContain('12,000,000 IRR');
    expect(screen.getByRole('button', { name: /Receivables/ }).textContent).toContain('5,000,000 IRR');
  });

  it('keeps counts and the Persian wording as the detailed figures have them', () => {
    show(true, [kpi({ id: 'n', labelEn: 'Open orders', value: 3, valueType: 'count', formattedEn: '3' })]);
    expect(screen.getByRole('button', { name: /Open orders/ }).textContent).toContain('3');
    cleanup();
    show(false, [kpi({ id: 'cash' }), kpi({ id: 'due', labelFa: 'مطالبات' })]);
    expect(screen.getByRole('button', { name: /نقدینگی/ }).textContent).toContain('۱٬۲۰۰٬۰۰۰ تومان');
  });
});
