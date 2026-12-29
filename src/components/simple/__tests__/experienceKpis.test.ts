import { describe, expect, it } from 'vitest';
import type { RoleId } from '../../../engine/osContracts.ts';
import type { PermissionKey } from '../../../navigation/navigationRegistry.ts';
import type { HomeKpiItem } from '../../../services/homeAggregation.ts';
import { composeExperienceKpis } from '../experienceKpis.ts';

const item = (id: string, permission: PermissionKey, formattedFa = id) => ({ id, permission, formattedFa }) as HomeKpiItem;

describe('composeExperienceKpis', () => {
  const byLens: Partial<Record<RoleId, HomeKpiItem[]>> = {
    admin: [item('kpi_liquidity', 'view_finance', 'from-admin')],
    accountant: [item('kpi_liquidity', 'view_finance', 'from-accountant'), item('kpi_payables', 'view_finance')],
    warehouse: [item('kpi_low_stock', 'view_inventory')],
    sales: [item('kpi_sales_total', 'view_sales')],
  };
  const build = (lens: RoleId) => byLens[lens] ?? [];

  it('gathers the figures of every area the person may see, their own role first', () => {
    const all = new Set<PermissionKey>(['view_finance', 'view_inventory', 'view_sales']);
    const kpis = composeExperienceKpis(build, 'admin', all);
    expect(kpis.map((kpi) => kpi.id).sort()).toEqual(['kpi_liquidity', 'kpi_low_stock', 'kpi_payables', 'kpi_sales_total']);
    expect(kpis.find((kpi) => kpi.id === 'kpi_liquidity')?.formattedFa).toBe('from-admin');
  });

  it('drops every figure the person is not permitted to see', () => {
    const kpis = composeExperienceKpis(build, 'sales', new Set<PermissionKey>(['view_sales']));
    expect(kpis.map((kpi) => kpi.id)).toEqual(['kpi_sales_total']);
  });

  it('keeps the other areas when one of them fails', () => {
    const flaky = (lens: RoleId) => {
      if (lens === 'warehouse') throw new Error('boom');
      return build(lens);
    };
    const kpis = composeExperienceKpis(flaky, 'admin', new Set<PermissionKey>(['view_finance', 'view_inventory', 'view_sales']));
    expect(kpis.map((kpi) => kpi.id)).toContain('kpi_sales_total');
    expect(kpis.map((kpi) => kpi.id)).not.toContain('kpi_low_stock');
  });
});
