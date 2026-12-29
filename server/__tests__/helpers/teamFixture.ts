import { DatabaseSync } from 'node:sqlite';
import type { RoleId } from '../../../src/engine/osContracts.ts';
import { roleIdToUserRole } from '../../../src/engine/policies.ts';
import type { UserRole } from '../../../src/engine/types.ts';
import { hashPassword } from '../../auth.ts';
import { runMigrations } from '../../migrations.ts';

export const BIZ = 'biz_team';
export const NOW = '2026-12-22T08:00:00.000Z';
export const DAY = '2026-12-22';
/** Always inside the shift, so tests never depend on the wall clock. */
export const ALWAYS_ON_SHIFT = JSON.stringify({
  daysOfWeek: [0, 1, 2, 3, 4, 5, 6], startTime: '00:00', endTime: '23:59', timezone: 'Asia/Tehran',
});

export interface TeamActor {
  userId: string;
  businessId: string;
  name: string;
  role: UserRole;
}

export interface MemberOptions {
  id: string;
  role: RoleId;
  limitRial?: number;
  secondApproverRial?: number | null;
  warehouses?: string[];
  customerGroups?: string[];
  payroll?: boolean;
  active?: boolean;
  password?: string;
}

export function addMember(db: DatabaseSync, o: MemberOptions): TeamActor {
  const role = roleIdToUserRole(o.role);
  db.prepare(
    `INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(o.id, BIZ, `کاربر ${o.id}`, `${o.id}@t`, o.password ? hashPassword(o.password) : 'h', role, NOW);
  db.prepare(
    `INSERT INTO user_policies (user_id, business_id, full_name, role, active, shift_json, approval_limit_rial,
      allowed_warehouse_ids_json, allowed_customer_group_ids_json, can_override_after_hours,
      requires_second_approver_above_rial, can_access_payroll, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
  ).run(
    o.id, BIZ, `کاربر ${o.id}`, o.role, o.active === false ? 0 : 1, ALWAYS_ON_SHIFT, o.limitRial ?? 1_000_000_000,
    JSON.stringify(o.warehouses ?? ['wh_a']), JSON.stringify(o.customerGroups ?? ['retail', 'clinic']),
    o.secondApproverRial ?? null, o.payroll ? 1 : 0, NOW
  );
  return { userId: o.id, businessId: BIZ, name: `کاربر ${o.id}`, role };
}

/** A business with two warehouses, one customer per salesperson, a supplier and one stocked product. */
export function seedTeamBusiness(db: DatabaseSync): void {
  db.prepare(
    `INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at) VALUES (?, 'تیم تست', 'general', 'مالک', ?, 1, ?)`
  ).run(BIZ, JSON.stringify({
    lockedUntilIso: null, enableMoadianPrep: false, defaultTaxRateBps: 0, language: 'fa', currencyDisplay: 'toman',
    enabledModules: ['hr_payroll', 'medical_supplies'], uiMode: 'pro', inventoryValuationMethod: 'fifo',
  }), NOW);
  const wh = db.prepare(
    `INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at) VALUES (?, ?, ?, ?, '', ?, ?)`
  );
  wh.run('wh_a', BIZ, 'انبار الف', 'WH-A', 1, NOW);
  wh.run('wh_b', BIZ, 'انبار ب', 'WH-B', 0, NOW);
  const party = db.prepare(
    `INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, customer_group, assigned_salesperson_id, created_at)
     VALUES (?, ?, ?, ?, '', '', 0, 'retail', ?, ?)`
  );
  party.run('pty_mine', BIZ, 'مشتری من', 'customer', 'u_sales', NOW);
  party.run('pty_other', BIZ, 'مشتری دیگری', 'customer', 'u_other_sales', NOW);
  party.run('pty_sup', BIZ, 'تأمین‌کننده', 'supplier', null, NOW);
  db.prepare(
    `INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
     VALUES ('prd_x', ?, 'SKU-X', 'کالا', 'عدد', 1000000, 700000, 1000, 0, 0)`
  ).run(BIZ);
}

export function makeTeamDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  seedTeamBusiness(db);
  return db;
}

export function saleParams(actor: TeamActor, qty: number, confirmNow: boolean, partyId = 'pty_mine') {
  return {
    actor, type: 'sale' as const, partyId, issueDateIso: DAY, confirmNow,
    lines: [{ productId: 'prd_x', description: 'کالا', qty, unit: 'عدد', unitPriceRial: 1_000_000 }],
  };
}

/** Runs fn and returns the HTTP status of the error it threw, or 'ok'. */
export function statusOf(fn: () => unknown): number | 'ok' {
  try {
    fn();
    return 'ok';
  } catch (err) {
    const code = (err as { statusCode?: number }).statusCode;
    if (typeof code !== 'number') throw err;
    return code;
  }
}

export function lastAudit(db: DatabaseSync): { action: string; summary: string; after_json: string | null } {
  return db.prepare('SELECT action, summary, after_json FROM audit_logs ORDER BY rowid DESC LIMIT 1').get() as {
    action: string; summary: string; after_json: string | null;
  };
}
