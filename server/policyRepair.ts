import type { DatabaseSync } from 'node:sqlite';

/** Written into a new user's policy while the business has no warehouse of its own yet. */
const PLACEHOLDER_WAREHOUSE_ID = 'wh_default';

/**
 * Replaces the placeholder warehouse in user policies once the business has real warehouses.
 * Admin and accountant get every warehouse. A warehouse-scoped user gets the warehouse only when
 * there is exactly one; with several, none is guessed and the owner has to assign it.
 * Idempotent: a policy without the placeholder is never touched.
 */
export function repairPlaceholderWarehousePolicies(db: DatabaseSync, onlyBusinessId?: string): number {
  const rows = db
    .prepare(
      `SELECT user_id, business_id, role, allowed_warehouse_ids_json AS ids FROM user_policies
       WHERE allowed_warehouse_ids_json LIKE '%wh_default%'${onlyBusinessId ? ' AND business_id = ?' : ''}`
    )
    .all(...(onlyBusinessId ? [onlyBusinessId] : [])) as Array<{
    user_id: string;
    business_id: string;
    role: string;
    ids: string;
  }>;
  const update = db.prepare(
    'UPDATE user_policies SET allowed_warehouse_ids_json = ?, updated_at = ? WHERE user_id = ? AND business_id = ?'
  );
  const nowIso = new Date().toISOString();
  let repaired = 0;
  for (const row of rows) {
    const real = (
      db
        .prepare('SELECT id FROM warehouses WHERE business_id = ? ORDER BY is_default DESC, created_at ASC')
        .all(row.business_id) as Array<{ id: string }>
    ).map((w) => w.id);
    if (real.length === 0 || real.includes(PLACEHOLDER_WAREHOUSE_ID)) continue;
    let current: string[];
    try {
      current = (JSON.parse(row.ids) as unknown[]).map(String);
    } catch {
      continue;
    }
    if (!current.includes(PLACEHOLDER_WAREHOUSE_ID)) continue;
    const kept = current.filter((id) => id !== PLACEHOLDER_WAREHOUSE_ID);
    const next =
      row.role === 'admin' || row.role === 'accountant'
        ? real
        : kept.length === 0 && real.length === 1
          ? real
          : kept;
    update.run(JSON.stringify(next), nowIso, row.user_id, row.business_id);
    repaired += 1;
  }
  return repaired;
}
