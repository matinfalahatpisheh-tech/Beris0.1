import type { DatabaseSync } from 'node:sqlite';
import type { NextFunction, Response } from 'express';
import {
  buildEffectivePermissionContext,
  evaluateGranularPermission,
  type EffectivePermissionContext,
  type GranularPermission,
  type ScopeCheckTarget,
} from '../../src/engine/authorization.ts';
import type { RoleId, UserPolicy } from '../../src/engine/osContracts.ts';
import { roleIdToUserRole, userRoleToRoleId } from '../../src/engine/policies.ts';
import type { EnabledModule, UserRole } from '../../src/engine/types.ts';
import type { AuthenticatedRequest } from '../auth.ts';
import { db as defaultDb, insertAuditLogRow, loadUserPolicyRow, prepareCached } from '../db.ts';
import type { LifecycleActor } from './invoiceLifecycleService.ts';
import { resolveEffectiveUserAuthorities } from './organizationService.ts';

function readEnabledModules(database: DatabaseSync, businessId: string): EnabledModule[] {
  try {
    const row = prepareCached(database, 'SELECT settings_json FROM businesses WHERE id = ?')
      .get(businessId) as { settings_json?: string } | undefined;
    if (!row?.settings_json) return [];
    const parsed = JSON.parse(row.settings_json) as { enabledModules?: EnabledModule[] };
    return Array.isArray(parsed.enabledModules) ? parsed.enabledModules : [];
  } catch {
    return [];
  }
}

/**
 * Resolves the authoritative server-side EffectivePermissionContext for an authenticated actor.
 * Combines:
 *   1. Verified `users` table row (tenant membership + base role)
 *   2. `user_policies` row (active flag, approval limit, scopes, explicit payroll grant)
 *   3. Active `position_assignments` & time-bounded `permission_delegations`
 *   4. Business `enabledModules` (module entitlements — never security roles!)
 */
export function resolveEffectiveAuthContext(
  database: DatabaseSync,
  actor: Pick<LifecycleActor, 'userId' | 'businessId' | 'role'>,
  /**
   * Optional values the caller has ALREADY resolved from the same database in the same request
   * (verified user role, loaded policy, enabled modules). Skips the duplicate lookups only;
   * authorities (positions/delegations) are always resolved here.
   */
  preResolved?: { userRole: UserRole; policy: UserPolicy | null; enabledModules: EnabledModule[] }
): EffectivePermissionContext {
  const userRow: { id: string; role: UserRole } | undefined = preResolved
    ? { id: actor.userId, role: preResolved.userRole }
    : (prepareCached(database, 'SELECT id, role FROM users WHERE id = ? AND business_id = ?')
        .get(actor.userId, actor.businessId) as { id: string; role: UserRole } | undefined);

  if (!userRow) {
    return buildEffectivePermissionContext({
      userId: actor.userId,
      businessId: actor.businessId,
      baseUserRole: 'restricted',
      effectiveRoleId: 'restricted',
      policy: {
        userId: actor.userId,
        fullName: '',
        role: 'restricted',
        active: false,
        shift: { daysOfWeek: [], startTime: '00:00', endTime: '00:00', timezone: 'Asia/Tehran' },
        approvalLimitRial: 0,
        allowedWarehouseIds: [],
        allowedCustomerGroupIds: [],
        canOverrideAfterHours: false,
        canAccessPayroll: false,
      },
      enabledModules: [],
    });
  }

  const policy = preResolved ? preResolved.policy : loadUserPolicyRow(database, actor.businessId, actor.userId);
  const effectiveRoleId: RoleId = policy?.role ?? userRoleToRoleId(userRow.role);
  const enabledModules = preResolved ? preResolved.enabledModules : readEnabledModules(database, actor.businessId);

  let extraRoles: RoleId[] = [];
  let maxApprovalLimitRial: number | undefined;
  try {
    const authorities = resolveEffectiveUserAuthorities(database, actor.businessId, actor.userId);
    extraRoles = authorities.activeRoles.filter((r): r is RoleId =>
      ['admin', 'accountant', 'buyer', 'warehouse', 'sales', 'hr', 'medical_plugin'].includes(r)
    );
    maxApprovalLimitRial = authorities.maxApprovalLimitRial;
  } catch (err) {
    // Allow isolated tests before migration 014 tables exist. Any other failure must NOT
    // silently drop delegated roles/limits: let it propagate (fail closed with a 500).
    if (!(err instanceof Error && /no such table/i.test(err.message))) throw err;
  }

  return buildEffectivePermissionContext({
    userId: actor.userId,
    businessId: actor.businessId,
    baseUserRole: userRow.role,
    effectiveRoleId,
    extraRoles,
    policy,
    enabledModules,
    maxApprovalLimitRial,
  });
}

/**
 * Centralized Express middleware enforcing a granular server-side permission and optional scope.
 * Never trusts role IDs, user IDs, or permissions supplied by the client.
 */
export function requirePermission(
  permission: GranularPermission,
  options?: {
    database?: DatabaseSync;
    getTarget?: (req: AuthenticatedRequest) => ScopeCheckTarget;
    auditDenied?: boolean;
  }
) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const session = req.session;
    if (!session) {
      res.status(401).json({ error: 'نشست کاربری معتبر نیست. لطفاً وارد شوید.' });
      return;
    }

    const database = options?.database ?? defaultDb;
    const ctx = resolveEffectiveAuthContext(database, {
      userId: session.userId,
      businessId: session.businessId,
      role: session.role,
    });

    const target = options?.getTarget ? options.getTarget(req) : {};
    const decision = evaluateGranularPermission(ctx, permission, target);

    if (!decision.allowed) {
      if (options?.auditDenied !== false) {
        try {
          insertAuditLogRow(database, {
            businessId: session.businessId,
            userId: session.userId,
            userName: session.name,
            userRole: session.role,
            action: 'رد دسترسی سرور (Authorization Denied)',
            targetType: 'security',
            targetId: permission,
            summary: `تلاش ناموفق برای ${req.method} ${req.path} — ${decision.reasonFa ?? 'فاقد مجوز'}`,
          });
        } catch {
          // Never crash request handling if audit logging fails
        }
      }
      res.status(403).json({ error: decision.reasonFa ?? 'مجوز انجام این عملیات را ندارید.' });
      return;
    }

    next();
  };
}

/**
 * Allows a request when any one declared permission is valid for the target scope.
 * Used for shared workflows where Sales and Warehouse have separate valid capabilities.
 */
export function requireAnyPermission(
  permissions: readonly GranularPermission[],
  options?: {
    database?: DatabaseSync;
    getTarget?: (req: AuthenticatedRequest) => ScopeCheckTarget;
    auditDenied?: boolean;
  }
) {
  if (permissions.length === 0) {
    throw new Error('requireAnyPermission needs at least one permission.');
  }

  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const session = req.session;
    if (!session) {
      res.status(401).json({ error: 'نشست کاربری معتبر نیست. لطفاً وارد شوید.' });
      return;
    }

    const database = options?.database ?? defaultDb;
    const ctx = resolveEffectiveAuthContext(database, {
      userId: session.userId,
      businessId: session.businessId,
      role: session.role,
    });
    const target = options?.getTarget ? options.getTarget(req) : {};
    const decisions = permissions.map((permission) => ({
      permission,
      decision: evaluateGranularPermission(ctx, permission, target),
    }));

    if (!decisions.some((item) => item.decision.allowed)) {
      const reason = decisions
        .map((item) => item.decision.reasonFa)
        .find(Boolean) ?? 'مجوز انجام این عملیات را ندارید.';
      if (options?.auditDenied !== false) {
        try {
          insertAuditLogRow(database, {
            businessId: session.businessId,
            userId: session.userId,
            userName: session.name,
            userRole: session.role,
            action: 'رد دسترسی سرور (Authorization Denied)',
            targetType: 'security',
            targetId: permissions.join(','),
            summary: `تلاش ناموفق برای ${req.method} ${req.path} — ${reason}`,
          });
        } catch {
          // Audit logging must never crash request handling.
        }
      }
      res.status(403).json({ error: reason });
      return;
    }

    next();
  };
}

/**
 * Guard for routes that are not described by a single permission. It looks at the roles the person holds
 * right now (own role, extra positions, delegations), so it cannot disagree with requirePermission:
 *   - ownership is never delegated; a delegated admin passes everything except owner-only routes;
 *   - medical_plugin is stored as a salesperson but holds none of the salesperson's rights.
 */
export function requireRole(allowedRoles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const session = req.session;
    if (!session) {
      res.status(401).json({ error: 'لطفاً ابتدا وارد شوید.' });
      return;
    }
    const ctx = resolveEffectiveAuthContext(defaultDb, session);
    const allowed =
      ctx.active &&
      (ctx.isOwnerOrAdmin
        ? allowedRoles.includes('owner')
        : ctx.activeRoles.some((roleId) => {
            if (roleId === 'admin') return allowedRoles.some((r) => r !== 'owner');
            return roleId !== 'medical_plugin' && allowedRoles.includes(roleIdToUserRole(roleId));
          }));
    if (!allowed) {
      res.status(403).json({ error: 'نقش کاربری شما مجوز انجام این عملیات را ندارد.' });
      return;
    }
    next();
  };
}
