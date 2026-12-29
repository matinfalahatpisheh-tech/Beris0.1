import type { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { evaluateActionPolicy } from '../../../src/engine/policies.ts';
import type { OcrReviewItem } from '../../../src/engine/types.ts';
import { addMember, BIZ, makeTeamDb, NOW, statusOf } from '../../__tests__/helpers/teamFixture.ts';
import { loadUserPolicyRow } from '../../db.ts';
import { createPodHandoffTx, handoffOcrReviewToPodTx } from '../osOperationsService.ts';
import { actOnHandoffTx, listWorkApprovals } from '../workCenterService.ts';

function setup() {
  const db = makeTeamDb();
  const buyer = addMember(db, { id: 'u_buyer', role: 'buyer' });
  const keeper = addMember(db, { id: 'u_keeper', role: 'warehouse', limitRial: 5_000_000 });
  const seller = addMember(db, { id: 'u_sales', role: 'sales' });
  db.prepare(`INSERT INTO work_pods (id, business_id, name_fa, member_user_ids_json, allowed_kinds_json, auto_draft_for_target_role, pinned_notes_json, created_at, updated_at)
    VALUES ('pod_1', ?, 'اتاق', '["u_buyer","u_keeper","u_sales"]', '["task","purchase_invoice"]', 0, '[]', ?, ?)`).run(BIZ, NOW, NOW);
  return { db, buyer, keeper, seller };
}

function startHandoff(db: DatabaseSync, from: Parameters<typeof createPodHandoffTx>[1], to: typeof from, amountRial: number): string {
  const { item } = createPodHandoffTx(db, from, { podId: 'pod_1', kind: 'task', titleFa: 'تحویل پالت', assignedToUserId: to.userId, amountRial });
  actOnHandoffTx(db, to, { itemId: item.id, operation: 'accept' });
  actOnHandoffTx(db, to, { itemId: item.id, operation: 'start' });
  return item.id;
}

it('finding 10: warehouse, buyer and sales staff complete a handoff that carries an amount', () => {
  const { db, buyer, keeper, seller } = setup();
  for (const [from, to] of [[buyer, keeper], [keeper, buyer], [buyer, seller]] as const) {
    const id = startHandoff(db, from, to, 1_000_000);
    expect(listWorkApprovals(db, to).find((a) => a.entityId === id)?.canApprove).toBe(true);
    expect(statusOf(() => actOnHandoffTx(db, to, { itemId: id, operation: 'complete' }))).toBe('ok');
  }
});

it('finding 10: the personal ceiling still applies, and an unnamed warehouse on a document is still refused', () => {
  const { db, buyer, keeper } = setup();
  const id = startHandoff(db, buyer, keeper, 6_000_000);
  expect(statusOf(() => actOnHandoffTx(db, keeper, { itemId: id, operation: 'complete' }))).toBe(403);
  const policy = loadUserPolicyRow(db, BIZ, 'u_keeper')!;
  expect(evaluateActionPolicy({ policy, isWithinShift: true, action: 'approve_posting' }).allowed).toBe(false);
});

it('finding 10: a buyer can hand a scanned document to the warehouse', () => {
  const { db, buyer, keeper } = setup();
  const item = {
    id: 'rev_1', businessId: BIZ, title: 'فاکتور', invoiceType: 'purchase', status: 'pending', createdAt: NOW,
    partyName: 'تأمین‌کننده', totalRial: 1_000_000, lines: [], fields: [], verifiedFields: [], confidence: 0.99,
  } as unknown as OcrReviewItem;
  db.prepare(`INSERT INTO review_queue (id, business_id, kind, title, provider_name, status, data_json, created_at) VALUES ('rev_1', ?, 'invoice_ocr', 'فاکتور', 'x', 'pending', ?, ?)`).run(BIZ, JSON.stringify(item), NOW);
  expect(statusOf(() => handoffOcrReviewToPodTx(db, buyer, { reviewId: 'rev_1', podId: 'pod_1', targetWarehouseUserId: keeper.userId }))).toBe('ok');
});
