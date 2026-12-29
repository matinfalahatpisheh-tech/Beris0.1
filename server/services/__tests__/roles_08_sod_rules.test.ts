import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { addMember, BIZ, DAY, lastAudit, makeTeamDb, NOW, statusOf, type TeamActor } from '../../__tests__/helpers/teamFixture.ts';
import { createPayrollRunTx, transitionPayrollRunTx } from '../osOperationsService.ts';
import { createPurchaseOrderTx, createPurchaseRequisitionTx, decidePurchaseRequisitionTx } from '../procurementService.ts';
import { createMixedSettlementTx, reverseSettlementPaymentTx } from '../settlementService.ts';
import { runMultiSignalReconciliationTx } from '../treasuryService.ts';
import { actOnHandoffTx, listWorkApprovals } from '../workCenterService.ts';

const sod = (db: DatabaseSync) => JSON.parse(lastAudit(db).after_json ?? '{}').segregationOfDuties;
const SOLO = 'کسب‌وکار یک‌نفره؛ نفر دومی برای تأیید وجود ندارد.';

function team() {
  const db = makeTeamDb();
  return {
    db,
    owner: addMember(db, { id: 'u_owner', role: 'admin' }),
    acc: addMember(db, { id: 'u_acc', role: 'accountant', payroll: true }),
    acc2: addMember(db, { id: 'u_acc2', role: 'accountant', payroll: true }),
    buyer: addMember(db, { id: 'u_buyer', role: 'buyer' }),
    hr: addMember(db, { id: 'u_hr', role: 'hr' }),
  };
}
const line = (qty: number) => [{ productId: 'prd_x', qty, unitPriceRial: 1_000_000 }];
const po = (qty: number, requisitionId?: string) => ({ supplierId: 'pty_sup', warehouseId: 'wh_a', lines: line(qty), requisitionId });

function pay(db: DatabaseSync, actor: TeamActor, amountRial: number): string {
  createMixedSettlementTx(db, actor, {
    direction: 'pay', partyId: 'pty_sup', dateIso: DAY, instruments: [{ kind: 'bank_transfer', amountRial }],
  });
  return (db.prepare('SELECT id FROM settlement_payments ORDER BY rowid DESC LIMIT 1').get() as { id: string }).id;
}
function statement(db: DatabaseSync, id: string, amount: number) {
  db.prepare(`INSERT OR IGNORE INTO bank_accounts (id, business_id, label, account_type, bank_name, iban_or_number, opening_balance_rial, active, created_at_iso)
    VALUES ('bank_1', ?, 'ملت', 'bank', 'ملت', '', 0, 1, ?)`).run(BIZ, NOW);
  db.prepare(`INSERT INTO bank_statements (id, business_id, bank_account_id, tx_date_iso, direction, amount_rial, reference_number, counterparty_name, description, status, created_at_iso)
    VALUES (?, ?, 'bank_1', ?, 'out', ?, '', '', '', 'unmatched', ?)`).run(id, BIZ, DAY, amount, NOW);
}
function handoff(db: DatabaseSync, id: string, by: string, to: string, amountRial: number) {
  db.prepare(`INSERT OR IGNORE INTO work_pods (id, business_id, name_fa, member_user_ids_json, allowed_kinds_json, auto_draft_for_target_role, pinned_notes_json, created_at, updated_at)
    VALUES ('pod_1', ?, 'اتاق', '[]', '["task"]', 0, '[]', ?, ?)`).run(BIZ, NOW, NOW);
  db.prepare(`INSERT INTO pod_handoff_items (id, pod_id, business_id, kind, title_fa, stage, action_state, created_by_user_id, assigned_to_user_id, amount_rial, trace_json, low_confidence_fields_json, created_at_jalali, updated_at_jalali, created_at, updated_at)
    VALUES (?, 'pod_1', ?, 'task', 'کار', 'handed_off', 'in_progress', ?, ?, ?, '{}', '[]', '', '', ?, ?)`).run(id, BIZ, by, to, amountRial, NOW, NOW);
}

describe('finding 8: every segregation-of-duties rule is enforced where the work happens', () => {
  it('procurement.po.approve: a large order needs a request somebody else approved', () => {
    const { db, owner, acc, buyer } = team();
    expect(statusOf(() => createPurchaseOrderTx(db, buyer, po(60)))).toBe(403);
    expect(statusOf(() => createPurchaseOrderTx(db, buyer, po(40)))).toBe('ok');
    const pr = createPurchaseRequisitionTx(db, buyer, { lines: line(60) });
    decidePurchaseRequisitionTx(db, acc, { prId: pr.id, decision: 'approve' });
    // More than was approved is a new decision.
    expect(statusOf(() => createPurchaseOrderTx(db, buyer, po(61, pr.id)))).toBe(403);
    expect(statusOf(() => createPurchaseOrderTx(db, buyer, po(60, pr.id)))).toBe('ok');
    expect(lastAudit(db).after_json).toBeNull();
    expect(statusOf(() => createPurchaseOrderTx(db, owner, po(60)))).toBe('ok');
    expect(sod(db).action).toBe('procurement.po.approve');
  });

  it('procurement.pr.approve: the owner approving their own request leaves a trace, and the ceiling applies', () => {
    const { db, owner, buyer } = team();
    const small = addMember(db, { id: 'u_small', role: 'accountant', limitRial: 10_000_000 });
    const theirs = createPurchaseRequisitionTx(db, buyer, { lines: line(20) });
    expect(statusOf(() => decidePurchaseRequisitionTx(db, small, { prId: theirs.id, decision: 'approve' }))).toBe(403);
    const own = createPurchaseRequisitionTx(db, owner, { lines: line(1) });
    decidePurchaseRequisitionTx(db, owner, { prId: own.id, decision: 'approve' });
    expect(sod(db)).toMatchObject({ action: 'procurement.pr.approve', usedException: true });
  });

  it('finance.payment.approve: the person who recorded a large settlement does not reverse it', () => {
    const { db, acc, acc2, owner } = team();
    const big = pay(db, acc, 60_000_000);
    expect(statusOf(() => reverseSettlementPaymentTx(db, acc, { paymentId: big, reason: 'اشتباه' }))).toBe(403);
    expect(statusOf(() => reverseSettlementPaymentTx(db, acc2, { paymentId: big, reason: 'اشتباه' }))).toBe('ok');
    const own = pay(db, owner, 60_000_000);
    reverseSettlementPaymentTx(db, owner, { paymentId: own, reason: 'اشتباه' });
    expect(sod(db).action).toBe('finance.payment.approve');
  });

  it('treasury.reconciliation.approve: an accountant does not reconcile payments they recorded', () => {
    const { db, acc, acc2, owner } = team();
    pay(db, acc, 7_000_000);
    statement(db, 'st_1', 7_000_000);
    const first = runMultiSignalReconciliationTx(db, acc);
    expect([first.matchedCount, first.skippedOwnPayments]).toEqual([0, 1]);
    expect(runMultiSignalReconciliationTx(db, acc2).matchedCount).toBe(1);
    pay(db, owner, 8_000_000);
    statement(db, 'st_2', 8_000_000);
    expect(runMultiSignalReconciliationTx(db, owner).matchedCount).toBe(1);
    expect(sod(db).action).toBe('treasury.reconciliation.approve');
  });

  it('pod_handoff.complete: uses the shared rule and records the owner exception', () => {
    const { db, acc, owner } = team();
    handoff(db, 'h1', 'u_acc', 'u_acc', 60_000_000);
    expect(listWorkApprovals(db, acc).find((a) => a.entityId === 'h1')?.isSelfApprovalBlocked).toBe(true);
    expect(statusOf(() => actOnHandoffTx(db, acc, { itemId: 'h1', operation: 'complete' }))).toBe(403);
    handoff(db, 'h2', 'u_owner', 'u_owner', 60_000_000);
    actOnHandoffTx(db, owner, { itemId: 'h2', operation: 'complete' });
    expect(sod(db).action).toBe('pod_handoff.complete');
  });

  it('payroll.approve: a one-person business finishes payroll and the log says why', () => {
    const db = makeTeamDb();
    const owner = addMember(db, { id: 'u_owner', role: 'admin' });
    db.prepare(`INSERT INTO employees (id, business_id, full_name, role_title, phone, base_salary_rial, advances_rial, hire_date_iso, status, created_at)
      VALUES ('emp_1', ?, 'مریم', '', '', 1000000, 0, ?, 'active', ?)`).run(BIZ, DAY, NOW);
    const runId = createPayrollRunTx(db, owner, { periodJalali: '1405/10' }).payrollRun.id;
    for (const nextStatus of ['accountant_review', 'approved'] as const) transitionPayrollRunTx(db, owner, { runId, nextStatus });
    expect(sod(db)).toEqual({ action: 'payroll.approve', usedException: true, reasonFa: SOLO });
    for (const nextStatus of ['batch_paid', 'posted'] as const) transitionPayrollRunTx(db, owner, { runId, nextStatus });
  });
});
