import type { DatabaseSync } from 'node:sqlite';
import { isWarehouseAllowedFailClosed } from '../../src/engine/authorization.ts';
import type { RoleId, UserPolicy } from '../../src/engine/osContracts.ts';
import {
  ROLE_WORKSPACE_CONFIGS,

  userRoleToRoleId,
} from '../../src/engine/policies.ts';
import type {
  AuditLogEntry,
  JournalEntry,
  Party,
  Product,
  UserAccount,
  UserRole,
} from '../../src/engine/types.ts';
import type { WorkspaceSnapshot } from '../../src/types/workspace.ts';
import { getInternalBusinessSnapshot, loadUserPolicyRow, prepareCached } from '../db.ts';
import { effectiveRoleOf } from './actorAuthorization.ts';
import { resolveEffectiveAuthContext } from './authorizationService.ts';
import { HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { canSeeAuditEntry, canSeeReviewItem, isPayrollText } from './recordVisibility.ts';
import { listWorkTasks } from './workCenterService.ts';


function isPayrollJournalEntry(entry: JournalEntry): boolean {
  if (isPayrollText(entry.description)) return true;
  if (entry.referenceId && entry.referenceId.startsWith('pr_')) return true;
  if (entry.lines.some((l) => l.accountCode === '6100' && /حقوق|دستمزد/.test(l.accountName))) {
    return true;
  }
  return false;
}

function sanitizeAuditLog(log: AuditLogEntry, includeRawDiff: boolean): AuditLogEntry {
  if (includeRawDiff) return log;
  return {
    id: log.id,
    businessId: log.businessId,
    userId: log.userId,
    userName: log.userName,
    userRole: log.userRole,
    actorType: log.actorType,
    action: log.action,
    targetType: log.targetType,
    targetId: log.targetId,
    summary: log.summary,
    timestampIso: log.timestampIso,
    requestId: log.requestId,
  };
}

function sanitizePartyForWarehouse(party: Party): Party {
  return {
    ...party,
    creditLimitRial: 0,
    contractDiscountBps: 0,
    nationalOrEconomicId: '',
    followUpNote: undefined,
    notes: '',
  };
}

function sanitizeProductCost(product: Product): Product {
  return {
    ...product,
    costPriceRial: 0,
  };
}

function resolveUserAndPolicy(
  targetDb: DatabaseSync,
  actor: LifecycleActor
): { effectiveRoleId: RoleId; policy: UserPolicy | null; userRole: UserRole } {
  const userRow = prepareCached(targetDb, 'SELECT id, role FROM users WHERE id = ? AND business_id = ?')
    .get(actor.userId, actor.businessId) as { id: string; role: UserRole } | undefined;

  if (!userRow) {
    throw new HttpServiceError(403, 'کاربر عضو این کسب‌وکار نیست یا دسترسی آن لغو شده است.');
  }

  const policy = loadUserPolicyRow(targetDb, actor.businessId, actor.userId);
  if (policy && !policy.active) {
    throw new HttpServiceError(403, 'حساب کاربری شما غیرفعال است.');
  }

  const effectiveRoleId: RoleId = policy?.role ?? userRoleToRoleId(userRow.role);
  return { effectiveRoleId, policy, userRole: userRow.role };
}

export function filterWorkPodsForActor<
  T extends {
    memberUserIds: string[];
    items: Array<{ createdByUserId: string; assignedToUserId?: string | null }>;
  },
>(workPods: readonly T[], userId: string, isAdmin: boolean): T[] {
  return workPods
    .filter((pod) =>
      isAdmin ||
      pod.memberUserIds.includes(userId) ||
      pod.items.some((item) => item.createdByUserId === userId || item.assignedToUserId === userId)
    )
    .map((pod) => {
      if (isAdmin || pod.memberUserIds.includes(userId)) return pod;
      return {
        ...pod,
        items: pod.items.filter(
          (item) => item.createdByUserId === userId || item.assignedToUserId === userId
        ),
      };
    });
}

export interface ScopedSnapshotOptions {
  includeWorkTasks?: boolean;
}

/**
 * User-Scoped Workspace DTO builder.
 * Always derives access strictly from verified server-side user membership, role,
 * effective UserPolicy, warehouse scope, and explicit sensitive permissions.
 */
export function getUserScopedWorkspaceSnapshot(
  targetDb: DatabaseSync,
  actor: LifecycleActor,
  options: ScopedSnapshotOptions = {}
): WorkspaceSnapshot {
  const { effectiveRoleId, policy, userRole } = resolveUserAndPolicy(targetDb, actor);
  const full = getInternalBusinessSnapshot(
    actor.businessId,
    {
      id: actor.userId,
      role: actor.role,
    },
    { includeAllBusinesses: false }
  );

  if (!full) {
    throw new HttpServiceError(404, 'کسب‌وکار یافت نشد.');
  }

  // Reuse the already-verified user row, policy and the already-parsed business settings.
  const enabledModules = full.business.settings?.enabledModules;
  const authContext = resolveEffectiveAuthContext(targetDb, actor, {
    userRole,
    policy,
    enabledModules: Array.isArray(enabledModules) ? enabledModules : [],
  });

  // Extra positions and delegations widen the view while they are active; each role still adds only its own part.
  const role = effectiveRoleOf(authContext);
  const active = new Set(authContext.activeRoles);
  const isAdmin = role === 'admin';
  const isAccountant = role === 'accountant';
  const isHr = active.has('hr');
  const hasStockRole = isAdmin || isAccountant || [...active].some((r) => r !== 'hr');
  const isWarehouse = active.has('warehouse');
  const isSales = active.has('sales');
  const isMedical = active.has('medical_plugin');
  const isBuyer = active.has('buyer');
  const payrollAllowed = authContext.scopes.payrollAllowed;

  // Strict fail-closed warehouse scoping:
  // - Non-privileged roles with EMPTY allowedWarehouseIds get ZERO warehouses (never unrestricted!)
  // - Records with missing/null warehouseId NEVER bypass warehouse restrictions!
  const allowedWarehouseIds = authContext.scopes.allowedWarehouseIds;
  const warehouseScope = authContext.scopes.warehouseScope;
  const hasWarehouseRestriction = warehouseScope !== 'all';
  const warehouseAllowed = (warehouseId?: string | null): boolean =>
    isWarehouseAllowedFailClosed(warehouseScope, allowedWarehouseIds, warehouseId);

  // 1. Tenant isolation: NEVER expose other businesses
  const businesses = [full.business];

  // 2. User Policies: Admin sees all; HR sees team metadata; others see ONLY their own policy
  const activeUserPolicy =
    policy ?? full.userPolicies?.find((p) => p.userId === actor.userId) ?? null;
  const userPolicies: UserPolicy[] = isAdmin
    ? full.userPolicies ?? []
    : isHr
      ? (full.userPolicies ?? []).map((p) => ({
          ...p,
          // HR doesn't need approval thresholds/warehouse financial overrides of admins
          approvalLimitRial: p.userId === actor.userId ? p.approvalLimitRial : 0,
        }))
      : activeUserPolicy
        ? [activeUserPolicy]
        : [];

  // 3. Users: strip contact info of other users for non-admin/accountant/hr roles
  const users: UserAccount[] = full.users.map((u) => {
    if (isAdmin || isAccountant || isHr || u.id === actor.userId) return u;
    return {
      ...u,
      phoneOrEmail: '',
    };
  });

  // 4. Payroll & Employees: explicit permission required for accountant
  const employees = payrollAllowed ? full.employees : [];
  const payrollRuns = payrollAllowed ? full.payrollRuns ?? [] : [];

  // 5. Parties, Activities, Contracts
  let parties: Party[] = [];
  if (isAdmin || isAccountant) {
    parties = full.parties;
  } else {
    // Sales and medical_plugin get strictly assigned customers only
    parties = full.parties.flatMap((p) => {
      const ownCustomer =
        (isSales || isMedical) &&
        (p.type === 'customer' || p.type === 'both') &&
        p.assignedSalespersonId === actor.userId;
      const supplier = p.type === 'supplier' || p.type === 'both';
      if (ownCustomer || (isBuyer && supplier)) return [p];
      return isWarehouse && supplier ? [sanitizePartyForWarehouse(p)] : [];
    });
  }
  const allowedPartyIds = new Set(
    parties.filter((p) => isAdmin || isAccountant || isBuyer || p.type !== 'supplier').map((p) => p.id)
  );
  const ownCustomerIds = new Set(
    isSales || isMedical ? parties.filter((p) => p.assignedSalespersonId === actor.userId).map((p) => p.id) : []
  );

  const partyActivities =
    isAdmin || isAccountant
      ? full.partyActivities ?? []
      : isSales || isBuyer
        ? (full.partyActivities ?? []).filter((a) => allowedPartyIds.has(a.partyId))
        : [];

  const contracts =
    isAdmin || isAccountant
      ? full.contracts
      : isSales || isBuyer
        ? full.contracts.filter((c) => allowedPartyIds.has(c.partyId))
        : [];

  // 6. Warehouses, Batches, Inventory Movements, Valuation Layers
  const warehouses =
    !hasStockRole
      ? []
      : hasWarehouseRestriction
        ? full.warehouses.filter((w) => allowedWarehouseIds.includes(w.id))
        : full.warehouses;

  const costVisible = authContext.scopes.costPriceAllowed;
  const visibleBatches =
    !hasStockRole
      ? []
      : hasWarehouseRestriction
        ? full.batches.filter((b) => warehouseAllowed(b.warehouseId))
        : full.batches;
  const batches = costVisible ? visibleBatches : visibleBatches.map((b) => ({ ...b, costPriceRial: 0 }));

  const visibleMovements =
    !hasStockRole
      ? []
      : hasWarehouseRestriction
        ? full.inventoryMovements.filter((m) => warehouseAllowed(m.warehouseId))
        : full.inventoryMovements;
  const inventoryMovements = costVisible ? visibleMovements : visibleMovements.map((m) => ({ ...m, unitCostRial: 0 }));

  const stockValuationLayers =
    isAdmin || isAccountant || isBuyer
      ? (full.stockValuationLayers ?? []).filter((l) => warehouseAllowed(l.warehouseId))
      : [];

  // 7. Products & Suppliers: cost and supplier quotes only where the permission scope allows them
  const products: Product[] = !hasStockRole
    ? []
    : costVisible
      ? full.products
      : full.products.map(sanitizeProductCost);

  const productSuppliers =
    isAdmin || isAccountant || isBuyer || isWarehouse
      ? (full.productSuppliers ?? []).map((l) => (costVisible ? l : { ...l, lastQuotedPriceRial: 0 }))
      : [];

  // 8. Invoices
  let invoices = full.invoices;
  if (isAdmin || isAccountant) {
    invoices = full.invoices;
  } else {
    invoices = full.invoices.filter((inv) =>
      inv.type === 'sale' || inv.type === 'sale_return'
        ? (isSales || isMedical) && (inv.createdBy === actor.userId || ownCustomerIds.has(inv.partyId))
        : (isBuyer || isWarehouse) && warehouseAllowed(inv.warehouseId)
    );
  }

  // 9. Accounting, Expenses, Loans, Fixed Assets
  const journalEntries: JournalEntry[] = isAdmin
    ? full.journalEntries
    : isAccountant
      ? payrollAllowed
        ? full.journalEntries
        : full.journalEntries.filter((j) => !isPayrollJournalEntry(j))
      : [];

  const expenses = isAdmin || isAccountant ? full.expenses : [];
  const loans = isAdmin || isAccountant ? full.loans : [];
  const fixedAssets = isAdmin || isAccountant ? full.fixedAssets : [];

  // 10. Checks & Payment Promises
  const checks =
    isAdmin || isAccountant
      ? full.checks
      : isSales
        ? full.checks.filter((c) => ownCustomerIds.has(c.partyId))
        : [];

  const paymentPromises =
    isAdmin || isAccountant
      ? full.paymentPromises
      : isSales
        ? full.paymentPromises.filter((pp) => ownCustomerIds.has(pp.partyId))
        : [];

  // 11. Messages
  const messages =
    isAdmin || isAccountant
      ? full.messages
      : isSales || isBuyer
        ? full.messages.filter((m) => allowedPartyIds.has(m.partyId))
        : [];

  // 12. Review Queue (OCR)
  const reviewQueue = full.reviewQueue.filter((r) => canSeeReviewItem(authContext, r));

  // 13. Audit Logs
  let auditLogs: AuditLogEntry[] = [];
  if (isAdmin) {
    auditLogs = full.auditLogs;
  } else {
    auditLogs = full.auditLogs
      .filter((log) => canSeeAuditEntry(authContext, log))
      .map((log) => sanitizeAuditLog(log, false));
  }

  // 14. AI Memories & Automations
  const aiMemories =
    isAdmin || isAccountant
      ? full.aiMemories
      : isWarehouse || isBuyer
        ? full.aiMemories.filter((m) => m.scope === 'inventory')
        : isSales
          ? full.aiMemories.filter((m) => m.scope === 'customer' || m.scope === 'pricing')
          : [];

  const automations =
    isAdmin || isAccountant
      ? full.automations
      : isWarehouse || isBuyer
        ? full.automations.filter(
            (a) => a.triggerType === 'expiry_watch' || a.triggerType === 'low_stock'
          )
        : isSales
          ? full.automations.filter(
              (a) => a.triggerType === 'overdue_check' || a.triggerType === 'low_stock'
            )
          : [];

  // 15. WorkPods & Handoffs
  const workPods = filterWorkPodsForActor(full.workPods ?? [], actor.userId, isAdmin);

  // 16. Canonical Work Tasks shared with Work Center
  const workTasks =
    options.includeWorkTasks === false ? undefined : listWorkTasks(targetDb, actor);

  return {
    business: full.business,
    businesses,
    users,
    parties,
    partyActivities,
    products,
    productSuppliers,
    warehouses,
    batches,
    stockValuationLayers,
    inventoryMovements,
    contracts,
    invoices,
    checks,
    expenses,
    journalEntries,
    reviewQueue,
    auditLogs,
    messages,
    aiMemories,
    automations,
    paymentPromises,
    employees,
    fixedAssets,
    loans,
    userPolicies,
    activeUserPolicy,
    roleWorkspaceConfig: (() => {
      const baseCfg = ROLE_WORKSPACE_CONFIGS[effectiveRoleId] ?? ROLE_WORKSPACE_CONFIGS.restricted;
      if (isAccountant && !payrollAllowed) {
        return {
          ...baseCfg,
          hiddenModules: [...new Set([...baseCfg.hiddenModules, 'payroll'])],
          navItems: baseCfg.navItems.filter((item) => item.id !== 'payroll'),
        };
      }
      return baseCfg;
    })(),
    workPods,
    workTasks,
    payrollRuns,
    authContext,
  };
}
