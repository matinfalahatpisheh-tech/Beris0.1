import type { DatabaseSync } from 'node:sqlite';
import type { UserPolicy } from '../../../src/engine/osContracts.ts';
import { isWithinShiftWindow, userRoleToRoleId } from '../../../src/engine/policies.ts';
import { normalizePersianText } from '../../../src/engine/persian.ts';
import type { UserRole } from '../../../src/engine/types.ts';
import { loadUserPolicyRow } from '../../db.ts';
import type { ActiveUiContext, CommandActor, ResolvedBusinessContext } from './types.ts';

/**
 * No policy, an after-hours override, or no configured shift = allowed.
 * Otherwise the shift window (shift.timezone, default Asia/Tehran) is enforced.
 */
function isWithinShift(policy: UserPolicy | null, now: Date = new Date()): boolean {
  if (!policy || policy.canOverrideAfterHours) return true;
  if (!policy.shift?.startTime || !policy.shift?.endTime) return true;
  return isWithinShiftWindow(policy.shift, now);
}

const PARTY_SUMMARY_CAP = 120;
const PARTY_CANDIDATE_CAP = 60;
const MAX_NAME_TOKENS = 8;

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Name fragments of the command text used to pre-select parties in SQL. */
function extractNameTokens(commandText: string): string[] {
  const tokens = normalizePersianText(commandText)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length >= 3);
  return [...new Set(tokens)].slice(0, MAX_NAME_TOKENS);
}

/** Persian ↔ Arabic yeh/kaf variants, since stored names may use either. */
function likeVariants(token: string): string[] {
  const arabic = token.replace(/ی/g, 'ي').replace(/ک/g, 'ك');
  return arabic === token ? [token] : [token, arabic];
}

/**
 * Builds the minimal scoped Business Context for the AI Command Center.
 * Never passes the full DB snapshot, secrets, password hashes, payroll details,
 * audit logs, or cross-tenant data to the parser or LLM.
 */
export function resolveBusinessContext(
  db: DatabaseSync,
  actor: CommandActor,
  uiContext: ActiveUiContext = {},
  options: { commandText?: string; now?: Date } = {}
): { ctx: ResolvedBusinessContext; policy: UserPolicy | null } {
  const biz = db
    .prepare('SELECT id, name FROM businesses WHERE id = ?')
    .get(actor.businessId) as { id: string; name: string } | undefined;

  const policy = loadUserPolicyRow(db, actor.businessId, actor.userId);
  const effectiveRole = policy?.role ?? userRoleToRoleId(actor.role);
  const isPrivileged = effectiveRole === 'admin' || actor.role === 'owner';
  const isAccountant = effectiveRole === 'accountant';
  const policyActive = policy ? policy.active : true;
  const allowedWarehouseIds = isPrivileged || isAccountant ? [] : (policy?.allowedWarehouseIds ?? []);
  const canAccessPayroll =
    effectiveRole === 'admin' ||
    actor.role === 'owner' ||
    effectiveRole === 'hr' ||
    Boolean(policy?.canAccessPayroll);

  type PartyRow = {
    id: string;
    name: string;
    type: 'customer' | 'supplier' | 'both';
    assigned_salesperson_id: string | null;
  };
  const basePartiesRows = db
    .prepare(
      `SELECT id, name, type, assigned_salesperson_id FROM parties WHERE business_id = ? ORDER BY name LIMIT ${PARTY_SUMMARY_CAP}`
    )
    .all(actor.businessId) as PartyRow[];

  // Parties beyond the summary cap must still be matchable: pre-select by name fragments of the
  // command text (parameterised LIKE, tenant-filtered, same role scoping as the filter below).
  let candidateRows: PartyRow[] = [];
  const tokens = options.commandText ? extractNameTokens(options.commandText) : [];
  if (tokens.length > 0) {
    let scopeSql = '';
    const scopeParams: string[] = [];
    if (isPrivileged || isAccountant) {
      scopeSql = '';
    } else if (effectiveRole === 'sales' || effectiveRole === 'medical_plugin') {
      scopeSql = " AND type IN ('customer', 'both') AND assigned_salesperson_id = ?";
      scopeParams.push(actor.userId);
    } else if (effectiveRole === 'buyer' || effectiveRole === 'warehouse') {
      scopeSql = " AND type IN ('supplier', 'both')";
    } else {
      scopeSql = ' AND 0';
    }
    if (scopeSql !== ' AND 0') {
      const scoreParts: string[] = [];
      const scoreParams: string[] = [];
      for (const t of tokens) {
        const variants = likeVariants(t);
        scoreParts.push(
          `(CASE WHEN ${variants.map(() => "name LIKE ? ESCAPE '\\'").join(' OR ')} THEN 1 ELSE 0 END)`
        );
        for (const v of variants) scoreParams.push(`%${escapeLike(v)}%`);
      }
      const scoreExpr = scoreParts.join(' + ');
      candidateRows = db
        .prepare(
          `SELECT id, name, type, assigned_salesperson_id FROM parties
           WHERE business_id = ?${scopeSql} AND (${scoreExpr}) > 0
           ORDER BY (${scoreExpr}) DESC, name LIMIT ${PARTY_CANDIDATE_CAP}`
        )
        .all(actor.businessId, ...scopeParams, ...scoreParams, ...scoreParams) as PartyRow[];
    }
  }
  const seenPartyIds = new Set(basePartiesRows.map((p) => p.id));
  const allPartiesRows = [...basePartiesRows, ...candidateRows.filter((p) => !seenPartyIds.has(p.id))];
  if (candidateRows.length > 0) allPartiesRows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const partiesRows = allPartiesRows
    .filter((p) => {
      if (isPrivileged || isAccountant) return true;
      if (effectiveRole === 'sales' || effectiveRole === 'medical_plugin') {
        return (p.type === 'customer' || p.type === 'both') && p.assigned_salesperson_id === actor.userId;
      }
      if (effectiveRole === 'buyer' || effectiveRole === 'warehouse') {
        return p.type === 'supplier' || p.type === 'both';
      }
      return false;
    })
    .map(({ id, name, type }) => ({ id, name, type }));

  const usersRows = db
    .prepare('SELECT id, name, role FROM users WHERE business_id = ? ORDER BY name LIMIT 60')
    .all(actor.businessId) as Array<{ id: string; name: string; role: UserRole }>;

  const podsRows = db
    .prepare('SELECT id, name_fa, member_user_ids_json FROM work_pods WHERE business_id = ? ORDER BY name_fa LIMIT 40')
    .all(actor.businessId) as Array<{ id: string; name_fa: string; member_user_ids_json: string }>;

  const allowedPods = podsRows.filter((p) => {
    if (isPrivileged) return true;
    try {
      const members = JSON.parse(p.member_user_ids_json || '[]') as string[];
      return Array.isArray(members) && members.includes(actor.userId);
    } catch {
      return false;
    }
  });

  const whRows = db
    .prepare('SELECT id, name FROM warehouses WHERE business_id = ? ORDER BY name LIMIT 40')
    .all(actor.businessId) as Array<{ id: string; name: string }>;

  const allowedWarehouses =
    isPrivileged || isAccountant
      ? whRows
      : effectiveRole === 'hr' || effectiveRole === 'restricted'
        ? []
        : allowedWarehouseIds.length > 0
          ? whRows.filter((w) => allowedWarehouseIds.includes(w.id))
          : [];

  // Sanitize UI context (never allow arbitrary long strings)
  const cleanUi: ActiveUiContext = {
    activeWorkspace: uiContext.activeWorkspace ? String(uiContext.activeWorkspace).slice(0, 60) : undefined,
    activeSubTab: uiContext.activeSubTab ? String(uiContext.activeSubTab).slice(0, 60) : undefined,
    selectedEntityType: uiContext.selectedEntityType ? String(uiContext.selectedEntityType).slice(0, 60) : undefined,
    selectedEntityId: uiContext.selectedEntityId ? String(uiContext.selectedEntityId).slice(0, 80) : undefined,
  };

  return {
    policy,
    ctx: {
      businessId: actor.businessId,
      businessName: biz?.name ?? 'کسب‌وکار',
      actorUserId: actor.userId,
      actorName: actor.name,
      userRole: actor.role,
      effectiveRole,
      policyActive,
      canAccessPayroll,
      allowedWarehouseIds,
      policyLimits: {
        approvalLimitRial: isPrivileged ? Number.MAX_SAFE_INTEGER : (policy?.approvalLimitRial ?? 0),
        requiresSecondApproverAboveRial: policy?.requiresSecondApproverAboveRial,
        canOverrideAfterHours: isPrivileged || Boolean(policy?.canOverrideAfterHours),
      },
      allowedPodIds: allowedPods.map((p) => p.id),
      activeShift: isPrivileged || isWithinShift(policy, options.now),
      uiContext: cleanUi,
      partiesSummary: partiesRows,
      teamSummary: usersRows,
      podsSummary: allowedPods.map((p) => ({ id: p.id, nameFa: p.name_fa })),
      warehousesSummary: allowedWarehouses,
    },
  };
}
