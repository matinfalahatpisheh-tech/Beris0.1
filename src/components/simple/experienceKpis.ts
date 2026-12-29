import type { RoleId } from '../../engine/osContracts.ts';
import type { PermissionKey } from '../../navigation/navigationRegistry.ts';
import type { HomeKpiItem } from '../../services/homeAggregation.ts';

/** The home aggregation picks a focused set of figures per role; these are the areas it knows. */
const AREA_LENSES: readonly RoleId[] = ['accountant', 'sales', 'buyer', 'warehouse'];

/**
 * Gathers the figures of every area the person may see. Each figure still comes from the
 * deterministic home aggregation and carries its own permission key; one the person does not hold
 * is dropped, whatever lens produced it. Their own role's version of a figure wins.
 */
export function composeExperienceKpis(
  build: (lens: RoleId) => HomeKpiItem[],
  roleId: RoleId,
  permissions: ReadonlySet<PermissionKey>
): HomeKpiItem[] {
  const byId = new Map<string, HomeKpiItem>();
  for (const lens of [roleId, ...AREA_LENSES.filter((area) => area !== roleId)]) {
    let items: HomeKpiItem[];
    try {
      items = build(lens);
    } catch {
      continue; // one area failing must not blank the others
    }
    for (const item of items) {
      if (!byId.has(item.id) && permissions.has(item.permission)) byId.set(item.id, item);
    }
  }
  return [...byId.values()];
}
