import { describe, expect, it } from 'vitest';
import { getPermissionsForRole, getVisibleNavigationGroups, getVisibleNavigationGroupsForContext } from '../navigationRegistry.ts';
import { shellFeaturesFor } from '../../engine/trades.ts';

const ids = (groups: ReturnType<typeof getVisibleNavigationGroups>) =>
  groups.flatMap((group) => group.items.map((item) => item.id));

describe('a business that does not keep goods', () => {
  it('still sees the inventory when nothing says otherwise', () => {
    expect(ids(getVisibleNavigationGroups('admin'))).toContain('biz_inventory');
    expect(ids(getVisibleNavigationGroups('admin', ['hr_payroll']))).toContain('biz_inventory');
  });

  it('does not get the inventory in its menus', () => {
    const groups = getVisibleNavigationGroups('admin', ['without_goods']);
    expect(ids(groups)).not.toContain('biz_inventory');
    expect(ids(groups)).toContain('biz_sales');
  });

  it('is filtered the same way through the server-verified resolver', () => {
    const permissions = getPermissionsForRole('admin');
    expect(ids(getVisibleNavigationGroupsForContext('admin', permissions, ['without_goods']))).not.toContain('biz_inventory');
    expect(ids(getVisibleNavigationGroupsForContext('admin', permissions, []))).toContain('biz_inventory');
  });
});

describe('shellFeaturesFor', () => {
  it('passes the modules of a business from before trades existed unchanged', () => {
    expect(shellFeaturesFor({ enabledModules: ['hr_payroll'] })).toEqual(['hr_payroll']);
    expect(shellFeaturesFor({})).toEqual([]);
  });

  it('marks a business whose trade keeps no goods', () => {
    expect(shellFeaturesFor({ trade: { id: 'consulting', withoutGoods: true }, enabledModules: ['services'] })).toEqual([
      'services',
      'without_goods',
    ]);
  });

  it('does not mark a business whose trade keeps goods', () => {
    expect(shellFeaturesFor({ trade: { id: 'cafe', withoutGoods: false }, enabledModules: ['production'] })).toEqual(['production']);
  });
});
