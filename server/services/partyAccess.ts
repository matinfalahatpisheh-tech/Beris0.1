import type { DatabaseSync } from 'node:sqlite';
import type { EffectivePermissionContext } from '../../src/engine/authorization.ts';
import type { PartyType } from '../../src/engine/types.ts';
import { resolveActorAuth, seesWholeBusiness } from './actorAuthorization.ts';
import { HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';

function canEditParty(ctx: EffectivePermissionContext, type: PartyType, assignedSalespersonId: string | null): boolean {
  if (!ctx.active) return false;
  if (seesWholeBusiness(ctx)) return true;
  if (type !== 'supplier' && ctx.permissions.includes('sales.customer.manage') && assignedSalespersonId === ctx.userId) {
    return true;
  }
  return type !== 'customer' && ctx.activeRoles.includes('buyer');
}

/** The owner and accountant work with every party, a salesperson with their own customers, a buyer with suppliers. */
export function assertCanEditParty(
  db: DatabaseSync,
  actor: LifecycleActor,
  party: { type: PartyType; assignedSalespersonId: string | null }
): EffectivePermissionContext {
  const ctx = resolveActorAuth(db, actor);
  if (!canEditParty(ctx, party.type, party.assignedSalespersonId)) {
    throw new HttpServiceError(403, 'این طرف‌حساب در محدوده کاری شما نیست.');
  }
  return ctx;
}

/** Credit, discount, payment terms, price tier and assignee: decided by the owner or accountant. */
export function canSetPartyTerms(ctx: EffectivePermissionContext): boolean {
  return seesWholeBusiness(ctx);
}

type PartyRow = Record<string, unknown>;

/**
 * Drops the commercial terms from an edit by someone who may not set them. The form always sends them back,
 * rounded to whole tomans and percents, so only a real difference is refused.
 */
export function withoutPartyTerms(existing: PartyRow, body: Record<string, unknown>): Record<string, unknown> {
  const credit = Number(existing.credit_limit_rial ?? 0);
  const discount = Number(existing.contract_discount_bps ?? 0);
  const unchanged: Record<string, unknown[]> = {
    creditLimitRial: [credit, Math.floor(credit / 10) * 10, Math.round(credit / 10) * 10],
    contractDiscountBps: [discount, Math.round(discount / 100) * 100],
    paymentTermsDays: [Number(existing.payment_terms_days ?? 30)],
    pricingTier: [existing.pricing_tier ?? 'standard'],
    assignedSalespersonId: [existing.assigned_salesperson_id ?? ''],
  };
  const next = { ...body };
  for (const [field, accepted] of Object.entries(unchanged)) {
    if (body[field] === undefined) continue;
    const sent = typeof accepted[0] === 'number' ? Number(body[field]) : String(body[field] ?? '').trim();
    if (!accepted.includes(sent)) {
      throw new HttpServiceError(
        403,
        'تغییر سقف اعتبار، تخفیف، مهلت پرداخت، سطح قیمت و مسئول فروش فقط با مالک یا حسابدار است.'
      );
    }
    delete next[field];
  }
  delete next.assignedSalespersonName;
  return next;
}
