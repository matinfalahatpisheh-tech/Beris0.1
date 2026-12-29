import type { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import type { RoleId } from '../../../src/engine/osContracts.ts';
import { addMember, BIZ, makeTeamDb, NOW, statusOf, type TeamActor } from '../../__tests__/helpers/teamFixture.ts';

import { createPurchaseOrderTx, createPurchaseRequisitionTx, decidePurchaseRequisitionTx, getProcurementOverview } from '../procurementService.ts';
import { createSalesOrderTx } from '../salesLogisticsService.ts';
import { createQuarantineReturnTx, createDocumentTx, getSupportOverview } from '../supportDocsService.ts';
import { getTreasuryOverview } from '../treasuryService.ts';


function delegate(db: DatabaseSync, to: TeamActor, role: RoleId, limitRial = 0): () => void {
  const id = `dlg_${to.userId}_${role}`;
  db.prepare(`INSERT INTO permission_delegations (id, business_id, from_user_id, to_user_id, scope_role, max_amount_rial, reason, starts_at_iso, ends_at_iso, active, created_at_iso)
    VALUES (?, ?, 'u_owner', ?, ?, ?, 'مرخصی', '2020-01-01', '2099-01-01', 1, ?)`).run(id, BIZ, to.userId, role, limitRial, NOW);
  return () => { db.prepare('UPDATE permission_delegations SET active = 0 WHERE id = ?').run(id); };
}

function setup() {
  const db = makeTeamDb();
  addMember(db, { id: 'u_owner', role: 'admin' });
  const buyer = addMember(db, { id: 'u_buyer', role: 'buyer' });
  const keeper = addMember(db, { id: 'u_keeper', role: 'warehouse', limitRial: 0 });
  return { db, buyer, keeper };
}

it('finding 11: a delegated accountant approves requests and sees treasury, only while the delegation is active', () => {
  const { db, buyer, keeper } = setup();
  const request = () => createPurchaseRequisitionTx(db, buyer, { lines: [{ productId: 'prd_x', qty: 1, unitPriceRial: 1_000_000 }] }).id;
  const approve = (prId: string) => statusOf(() => decidePurchaseRequisitionTx(db, keeper, { prId, decision: 'approve' }));

  expect(approve(request())).toBe(403);

  const revoke = delegate(db, keeper, 'accountant', 5_000_000);
  expect(approve(request())).toBe('ok');
  expect(getProcurementOverview(db, keeper).permissions.canApprove).toBe(true);
  expect(statusOf(() => getTreasuryOverview(db, keeper))).toBe('ok');


  revoke();
  expect(approve(request())).toBe(403);
  expect(statusOf(() => getTreasuryOverview(db, keeper))).toBe(403);

});

it('finding 11: an extra sales role opens sales work for the person’s own customers only', () => {
  const { db, keeper } = setup();
  db.prepare("UPDATE parties SET assigned_salesperson_id = 'u_keeper' WHERE id = 'pty_mine'").run();
  const order = (partyId: string) =>
    statusOf(() => createSalesOrderTx(db, keeper, { partyId, warehouseId: 'wh_a', lines: [{ productId: 'prd_x', qty: 1 }] }));
  const giveBack = (partyId: string) =>
    statusOf(() => createQuarantineReturnTx(db, keeper, { partyId, warehouseId: 'wh_a', reason: 'خرابی', lines: [{ productId: 'prd_x', qty: 1 }] }));
  expect([order('pty_mine'), giveBack('pty_mine')]).toEqual([403, 403]);
  delegate(db, keeper, 'sales');
  expect([order('pty_mine'), order('pty_other')]).toEqual(['ok', 403]);
  expect([giveBack('pty_mine'), giveBack('pty_other')]).toEqual(['ok', 403]);
  expect(statusOf(() => getSupportOverview(db, keeper))).toBe('ok');

});

it('finding 11: an extra buyer role issues purchase orders and files internal documents', () => {
  const { db, keeper } = setup();
  const order = () => statusOf(() => createPurchaseOrderTx(db, keeper, {
    supplierId: 'pty_sup', warehouseId: 'wh_a', lines: [{ productId: 'prd_x', qty: 1, unitPriceRial: 1_000_000 }],
  }));
  const file = () => statusOf(() => createDocumentTx(db, keeper, { title: 'قرارداد حمل' }));
  expect([order(), file()]).toEqual([403, 403]);
  delegate(db, keeper, 'buyer');
  expect([order(), file()]).toEqual(['ok', 'ok']);
});
