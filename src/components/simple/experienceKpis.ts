import type { RoleId } from '../../engine/osContracts.ts';
import type { PermissionKey } from '../../navigation/navigationRegistry.ts';
import type { HomeKpiItem } from '../../services/homeAggregation.ts';

/** The home aggregation picks a focused set of figures per role; these are the areas it knows. */
const AREA_LENSES: readonly RoleId[] = ['accountant', 'sales', 'buyer', 'warehouse'];

/**
 * Roles whose workspace data the server does not trim by role. Only they may read another area's
 * figures: for anyone else the missing records would turn into a false zero.
 */
const UNTRIMMED_ROLES: ReadonlySet<RoleId> = new Set<RoleId>(['admin', 'accountant']);

/** Figures another role scopes to itself; borrowed, they would count the wrong documents. */
const OWN_LENS_ONLY: ReadonlySet<string> = new Set(['kpi_open_orders', 'kpi_pending_decisions']);

/**
 * The figures a person sees outside the dashboard. Each still comes from the deterministic home
 * aggregation and carries its own permission key; one the person does not hold is dropped. Their own
 * role's figures always come first; an owner or accountant may also be given the other areas.
 */
export function composeExperienceKpis(
  build: (lens: RoleId) => HomeKpiItem[],
  roleId: RoleId,
  permissions: ReadonlySet<PermissionKey>,
  includeOtherAreas: boolean
): HomeKpiItem[] {
  const others = includeOtherAreas && UNTRIMMED_ROLES.has(roleId) ? AREA_LENSES.filter((area) => area !== roleId) : [];
  const byId = new Map<string, HomeKpiItem>();
  for (const lens of [roleId, ...others]) {
    let items: HomeKpiItem[];
    try {
      items = build(lens);
    } catch {
      continue; // one area failing must not blank the others
    }
    for (const item of items) {
      if (lens !== roleId && OWN_LENS_ONLY.has(item.id)) continue;
      if (!byId.has(item.id) && permissions.has(item.permission)) byId.set(item.id, item);
    }
  }
  return [...byId.values()];
}
