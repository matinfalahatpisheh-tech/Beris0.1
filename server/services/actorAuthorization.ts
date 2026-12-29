import type { DatabaseSync } from 'node:sqlite';
import {
  evaluateGranularPermission,
  invoiceConfirmPermissions,
  type EffectivePermissionContext,
  type GranularPermission,
  type ScopeCheckTarget,
} from '../../src/engine/authorization.ts';
import type { RoleId } from '../../src/engine/osContracts.ts';
import { evaluateUserPolicyAction } from '../../src/engine/policies.ts';
import { evaluateSegregationOfDuties, type SoDActionKind } from '../../src/engine/segregationOfDuties.ts';
import type { DocKind, InvoiceType, UserRole } from '../../src/engine/types.ts';
import { loadUserPolicyRow, prepareCached } from '../db.ts';
import { resolveEffectiveAuthContext } from './authorizationService.ts';
import { HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';

/**
 * The one place services ask "what may this person do?": base role, policy, extra positions and
 * delegations together. Every HTTP session is already matched to a `users` row by requireAuth, so the
 * branch without a row only serves in-process callers, which are held to their own role's template.
 */
export function resolveActorAuth(db: DatabaseSync, actor: LifecycleActor): EffectivePermissionContext {
  const row = prepareCached(db, 'SELECT role FROM users WHERE id = ? AND business_id = ?').get(
    actor.userId,
    actor.businessId
  ) as { role: UserRole } | undefined;
  return row
    ? resolveEffectiveAuthContext(db, actor)
    : resolveEffectiveAuthContext(db, actor, { userRole: actor.role, policy: null, enabledModules: [] });
}

/**
 * The role whose view of the business applies. An admin or accountant delegation widens it; any other
 * extra role adds permissions without replacing the person's own workspace.
 */
export function effectiveRoleOf(ctx: EffectivePermissionContext): RoleId {
  if (ctx.isOwnerOrAdmin || ctx.activeRoles.includes('admin')) return 'admin';
  return ctx.activeRoles.includes('accountant') ? 'accountant' : ctx.effectiveRoleId;
}

/** True for people whose work is not limited to their own customers or warehouses. */
export function seesWholeBusiness(ctx: EffectivePermissionContext): boolean {
  const role = effectiveRoleOf(ctx);
  return role === 'admin' || role === 'accountant';
}

/**
 * Throws 403 unless the person holds one of the permissions at all. For services that check the warehouse
 * or customer themselves once the document is loaded; otherwise use assertActorPermission.
 */
export function assertActorHolds(
  db: DatabaseSync,
  actor: LifecycleActor,
  permissions: readonly GranularPermission[],
  messageFa: string
): EffectivePermissionContext {
  const ctx = resolveActorAuth(db, actor);
  if (!ctx.active) throw new HttpServiceError(403, 'حساب کاربری شما غیرفعال است.');
  if (!permissions.some((p) => ctx.permissions.includes(p))) throw new HttpServiceError(403, messageFa);
  return ctx;
}

/** Throws 403 unless at least one of the permissions is granted for the target. */
export function assertActorPermission(
  db: DatabaseSync,
  actor: LifecycleActor,
  permissions: GranularPermission | readonly GranularPermission[],
  target: ScopeCheckTarget = {},
  messageFa?: string
): EffectivePermissionContext {
  const ctx = resolveActorAuth(db, actor);
  const list = typeof permissions === 'string' ? [permissions] : permissions;
  const decisions = list.map((p) => evaluateGranularPermission(ctx, p, target));
  if (!decisions.some((d) => d.allowed)) {
    throw new HttpServiceError(
      403,
      (ctx.active ? messageFa : undefined) ?? decisions[0]?.reasonFa ?? 'مجوز انجام این عملیات را ندارید.'
    );
  }
  return ctx;
}

/**
 * Amount ceiling for a document one person records and finalises alone. The owner has no ceiling.
 * Pass `alone: false` when somebody else already prepared the document.
 */
export function assertActorAmountLimit(
  ctx: EffectivePermissionContext,
  amountRial: number,
  options: { alone?: boolean } = {}
): void {
  if (ctx.isOwnerOrAdmin) return;
  if (amountRial > ctx.limits.approvalLimitRial) {
    throw new HttpServiceError(403, 'مبلغ از سقف تأیید شما بیشتر است؛ ثبت آن با مالک یا کاربری با سقف بالاتر است.', {
      requiresEscalation: true,
    });
  }
  const second = ctx.limits.requiresSecondApproverAboveRial;
  if (options.alone !== false && second !== null && second > 0 && amountRial > second) {
    throw new HttpServiceError(403, 'این مبلغ طبق سیاست دسترسی شما به تأیید نفر دوم نیاز دارد و به‌تنهایی قابل ثبت نیست.', {
      requiresEscalation: true,
    });
  }
}

export interface SodException {
  action: SoDActionKind;
  usedException: true;
  reasonFa: string;
}

const SOLO_BUSINESS_REASON_FA = 'کسب‌وکار یک‌نفره؛ نفر دومی برای تأیید وجود ندارد.';

function isOnlyActiveUser(db: DatabaseSync, businessId: string): boolean {
  const row = prepareCached(
    db,
    `SELECT COUNT(*) AS c FROM users u
     LEFT JOIN user_policies p ON p.user_id = u.id AND p.business_id = u.business_id
     WHERE u.business_id = ? AND COALESCE(p.active, 1) = 1`
  ).get(businessId) as { c: number };
  return row.c <= 1;
}

/**
 * Maker-checker for every sensitive step. Refuses self-approval, except for the owner; then it returns
 * the exception, which the caller must store in its audit entry (spread `sodAudit(...)` into afterJson).
 */
export function enforceSegregationOfDuties(
  db: DatabaseSync,
  actor: LifecycleActor,
  ctx: EffectivePermissionContext,
  params: {
    action: SoDActionKind;
    creatorUserId?: string | null;
    amountRial?: number;
    justification?: string | null;
    /** Tells the person what to do instead of the general refusal. */
    refusalFa?: string;
  }
): SodException | null {
  const result = evaluateSegregationOfDuties({
    action: params.action,
    creatorUserId: params.creatorUserId,
    actorUserId: actor.userId,
    actorRole: actor.role,
    isOwner: ctx.isOwnerOrAdmin,
    amountRial: params.amountRial,
    exceptionJustification: params.justification,
    authContext: ctx,
  });
  if (!result.allowed) {
    throw new HttpServiceError(
      403,
      (result.conflictDetected ? params.refusalFa : undefined) ?? result.reasonFa ?? 'تفکیک وظایف: تأیید کار خود مجاز نیست.',
      { selfApproval: true }
    );
  }
  if (!result.usedException) return null;
  return {
    action: params.action,
    usedException: true,
    reasonFa:
      !params.justification?.trim() && isOnlyActiveUser(db, actor.businessId)
        ? SOLO_BUSINESS_REASON_FA
        : result.reasonFa ?? 'استثنای مالک کسب‌وکار',
  };
}

/** The whole afterJson of an entry that has nothing else to record. */
export function sodAuditJson(exception: SodException | null): string | undefined {
  return exception ? JSON.stringify(sodAudit(exception)) : undefined;
}

/** Audit fields for an exception; empty when none was used. */
export function sodAudit(exception: SodException | null): { segregationOfDuties?: SodException } {
  return exception ? { segregationOfDuties: exception } : {};
}


/** Permission to prepare a document of this kind (draft, quote, proforma, order). */
export function assertCanPrepareInvoice(
  db: DatabaseSync,
  actor: LifecycleActor,
  type: InvoiceType,
  docKind: DocKind = 'invoice'
): EffectivePermissionContext {
  const own: GranularPermission =
    type === 'purchase' || type === 'purchase_return'
      ? 'procurement.purchase_order.create'
      : type === 'sale_return'
        ? 'sales.return.create'
        : docKind === 'quote'
          ? 'sales.quote.create'
          : 'sales.invoice.create';
  return assertActorPermission(
    db,
    actor,
    [own, 'finance.journal.create'],
    {},
    type === 'purchase' || type === 'purchase_return'
      ? 'نقش شما مجوز ثبت اسناد خرید را ندارد.'
      : 'نقش شما مجوز ثبت اسناد فروش را ندارد.'
  );
}

export interface InvoiceAuthorizationInput {
  type: InvoiceType;
  amountRial: number;
  warehouseId?: string;
  customerGroupId?: string;
}

/** Shift, warehouse, customer group and ceiling from the user's policy, widened by active delegations. */
export function assertActorPolicy(
  db: DatabaseSync,
  actor: LifecycleActor,
  ctx: EffectivePermissionContext,
  input: { amountRial?: number; warehouseId?: string; customerGroupId?: string; action: 'create_draft' | 'approve_posting' }
): { requiresSecondApprover: boolean } {
  const policy = loadUserPolicyRow(db, actor.businessId, actor.userId);
  if (!policy) return { requiresSecondApprover: false };
  const result = evaluateUserPolicyAction({
    policy: {
      ...policy,
      role: ctx.isOwnerOrAdmin ? 'admin' : ctx.activeRoles.includes('accountant') ? 'accountant' : policy.role,
      approvalLimitRial: ctx.limits.approvalLimitRial,
    },
    ...input,
  });
  if (!result.allowed) {
    throw new HttpServiceError(
      403,
      result.reasonFa || 'دسترسی شما برای این عملیات مجاز نیست.',
      result.requiresEscalation ? { requiresEscalation: true } : undefined
    );
  }
  return { requiresSecondApprover: result.requiresSecondApprover };
}

/**
 * Everything that must hold before an invoice is posted, whichever door it comes through: permission for
 * the document type, the user's policy, and maker-checker against the person who prepared it.
 */
export function authorizeInvoicePosting(
  db: DatabaseSync,
  actor: LifecycleActor,
  input: InvoiceAuthorizationInput & { creatorUserId: string }
): SodException | null {
  const ctx = assertActorPermission(
    db,
    actor,
    invoiceConfirmPermissions(input.type),
    {},
    'نقش شما مجوز ثبت قطعی این سند را ندارد؛ آن را به‌صورت پیش‌نویس ثبت کنید تا مالک یا حسابدار تأیید کند.'
  );
  const { requiresSecondApprover } = assertActorPolicy(db, actor, ctx, {
    amountRial: input.amountRial,
    warehouseId: input.warehouseId,
    customerGroupId: input.type === 'sale' ? input.customerGroupId : undefined,
    action: 'approve_posting',
  });
  if (requiresSecondApprover && !ctx.isOwnerOrAdmin && input.creatorUserId === actor.userId) {
    throw new HttpServiceError(403, 'این مبلغ طبق سیاست دسترسی شما به تأیید نفر دوم نیاز دارد.', {
      requiresEscalation: true,
      selfApproval: true,
    });
  }
  return enforceSegregationOfDuties(db, actor, ctx, {
    action: 'sales.invoice.confirm',
    creatorUserId: input.creatorUserId,
    amountRial: input.amountRial,
  });
}
