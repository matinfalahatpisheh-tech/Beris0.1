import { isWarehouseAllowedFailClosed, type EffectivePermissionContext } from '../../src/engine/authorization.ts';
import type { RoleId } from '../../src/engine/osContracts.ts';
import type { InvoiceType, OcrReviewItem } from '../../src/engine/types.ts';

/**
 * Who may see which audit entry, draft and scanned document. Used by both the workspace snapshot and
 * the Work Center lists, so a record hidden in one cannot appear in the other. Anything not named here
 * is hidden.
 */

const PAYROLL_TEXT_RE = /حقوق|دستمزد|payroll|فیش\s*حقوق|مساعده|بیمه\s*تامین/i;
const SENSITIVE_AUDIT_RE =
  /حقوق|دستمزد|payroll|فیش\s*حقوق|مالیات|tax|بکاپ|backup|پشتیبان|سیاست\s*دسترسی|user_policy|کد\s*ورود|رمز/i;
const PAYROLL_TARGETS = ['payroll_run', 'employee'];
const WAREHOUSE_TARGETS = ['product', 'batch', 'inventory', 'pod_handoff', 'work_task'];

export function isPayrollText(text: string): boolean {
  return PAYROLL_TEXT_RE.test(text);
}

export interface AuditEntryFacts {
  userId: string;
  targetType: string;
  action: string;
  summary: string;
}

export function canSeeAuditEntry(ctx: EffectivePermissionContext, entry: AuditEntryFacts): boolean {
  if (!ctx.active) return false;
  if (ctx.isOwnerOrAdmin) return true;
  const text = `${entry.action} ${entry.summary}`;
  const isPayroll = PAYROLL_TARGETS.includes(entry.targetType);
  const has = (role: RoleId) => ctx.activeRoles.includes(role);

  if (isPayroll) return ctx.scopes.payrollAllowed;
  if (entry.targetType === 'user_policy') return false;
  if (has('accountant')) return ctx.scopes.payrollAllowed || !isPayrollText(text);
  if (has('hr')) return entry.userId === ctx.userId;
  if (SENSITIVE_AUDIT_RE.test(text)) return false;
  return entry.userId === ctx.userId || (has('warehouse') && WAREHOUSE_TARGETS.includes(entry.targetType));
}

const isPurchase = (type: InvoiceType) => type === 'purchase' || type === 'purchase_return';

export function canSeeInvoice(
  ctx: EffectivePermissionContext,
  invoice: { type: InvoiceType; createdBy: string; partyId: string; warehouseId?: string },
  isAssignedCustomer: (partyId: string) => boolean
): boolean {
  if (!ctx.active) return false;
  if (ctx.isOwnerOrAdmin || ctx.activeRoles.includes('accountant')) return true;
  if (isPurchase(invoice.type)) {
    return (
      (ctx.activeRoles.includes('buyer') || ctx.activeRoles.includes('warehouse')) &&
      isWarehouseAllowedFailClosed(ctx.scopes.warehouseScope, ctx.scopes.allowedWarehouseIds, invoice.warehouseId)
    );
  }
  return (
    (ctx.activeRoles.includes('sales') || ctx.activeRoles.includes('medical_plugin')) &&
    (invoice.createdBy === ctx.userId || isAssignedCustomer(invoice.partyId))
  );
}

export function canSeeReviewItem(
  ctx: EffectivePermissionContext,
  item: Pick<OcrReviewItem, 'kind' | 'invoiceType'>
): boolean {
  if (!ctx.active) return false;
  if (ctx.isOwnerOrAdmin || ctx.activeRoles.includes('accountant')) return true;
  if (ctx.activeRoles.includes('sales') && (item.kind === 'check_photo' || !isPurchase(item.invoiceType))) return true;
  return (
    (ctx.activeRoles.includes('buyer') || ctx.activeRoles.includes('warehouse')) &&
    item.kind !== 'check_photo' &&
    isPurchase(item.invoiceType)
  );
}
