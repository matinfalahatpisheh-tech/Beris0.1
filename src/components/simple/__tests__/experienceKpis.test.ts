import { describe, expect, it } from 'vitest';
import type { RoleId } from '../../../engine/osContracts.ts';
import type { PermissionKey } from '../../../navigation/navigationRegistry.ts';
import type { HomeKpiItem } from '../../../services/homeAggregation.ts';
import { composeExperienceKpis } from '../experienceKpis.ts';

const item = (id: string, permission: PermissionKey, formattedFa = id) => ({ id, permission, formattedFa }) as HomeKpiItem;
const ALL = new Set<PermissionKey>(['view_finance', 'view_inventory', 'view_sales', 'view_work_center']);

describe('composeExperienceKpis', () => {
  const byLens: Partial<Record<RoleId, HomeKpiItem[]>> = {
    admin: [item('kpi_liquidity', 'view_finance', 'from-admin')],
    accountant: [item('kpi_liquidity', 'view_finance', 'from-accountant'), item('kpi_payables', 'view_finance')],
    warehouse: [item('kpi_low_stock', 'view_inventory')],
    sales: [item('kpi_sales_total', 'view_sales'), item('kpi_open_orders', 'view_sales')],
    buyer: [item('kpi_pending_decisions', 'view_work_center', 'from-buyer')],
  };
  const build = (lens: RoleId) => byLens[lens] ?? [];

  it('gathers every area for an owner, whose data is not trimmed by role, their own role first', () => {
    const kpis = composeExperienceKpis(build, 'admin', ALL, true);
    expect(kpis.map((kpi) => kpi.id).sort()).toEqual(['kpi_liquidity', 'kpi_low_stock', 'kpi_payables', 'kpi_sales_total']);
    expect(kpis.find((kpi) => kpi.id === 'kpi_liquidity')?.formattedFa).toBe('from-admin');
  });

  it('gives every other role only its own figures, whatever permissions it holds', () => {
    // A salesperson holds view_finance but receives no ledger: an accountant-lens figure would be a false zero.
    const kpis = composeExperienceKpis(build, 'sales', ALL, true);
    expect(kpis.map((kpi) => kpi.id).sort()).toEqual(['kpi_open_orders', 'kpi_sales_total']);
  });

  it('never borrows a figure that another role scopes differently', () => {
    const ids = composeExperienceKpis(build, 'accountant', ALL, true).map((kpi) => kpi.id);
    expect(ids).not.toContain('kpi_open_orders');
    expect(ids).not.toContain('kpi_pending_decisions');
  });

  it('builds only the own role when the other areas are not asked for', () => {
    const built: RoleId[] = [];
    composeExperienceKpis((lens) => (built.push(lens), build(lens)), 'admin', ALL, false);
    expect(built).toEqual(['admin']);
  });

  it('drops every figure the person is not permitted to see', () => {
    const kpis = composeExperienceKpis(build, 'admin', new Set<PermissionKey>(['view_sales']), true);
    expect(kpis.map((kpi) => kpi.id)).toEqual(['kpi_sales_total']);
  });

  it('keeps the other areas when one of them fails', () => {
    const flaky = (lens: RoleId) => {
      if (lens === 'warehouse') throw new Error('boom');
      return build(lens);
    };
    const ids = composeExperienceKpis(flaky, 'admin', ALL, true).map((kpi) => kpi.id);
    expect(ids).toContain('kpi_sales_total');
    expect(ids).not.toContain('kpi_low_stock');
  });
});
