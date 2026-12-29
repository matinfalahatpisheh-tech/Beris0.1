import type { DatabaseSync } from 'node:sqlite';
import {
  evaluateGranularPermission,
  type EffectivePermissionContext,
  type GranularPermission,
  type ScopeCheckTarget,
} from '../../src/engine/authorization.ts';
import type { UserRole } from '../../src/engine/types.ts';
import { prepareCached } from '../db.ts';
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
