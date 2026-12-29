import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { OcrReviewItem } from '../../../src/engine/types.ts';
import { addMember, BIZ, DAY, lastAudit, makeTeamDb, NOW, statusOf, type TeamActor } from '../../__tests__/helpers/teamFixture.ts';
import { insertAuditLogRow } from '../../db.ts';
import { resolveReviewItemTx } from '../invoiceLifecycleService.ts';

function queue(db: DatabaseSync, id: string, o: { type?: 'sale' | 'purchase'; qty: number; by?: TeamActor; kind?: OcrReviewItem['kind'] }) {
  const type = o.type ?? 'sale';
  const item: OcrReviewItem = {
    id, businessId: BIZ, kind: o.kind ?? 'invoice_photo', title: 'سند', invoiceType: type,
    partyName: 'x', partyId: type === 'sale' ? 'pty_mine' : 'pty_sup', issueDateIso: DAY, dueDateIso: DAY,
    lines: [{ description: 'کالا', qty: o.qty, unit: 'عدد', unitPriceRial: 1_000_000, confidence: 0.99, productId: 'prd_x' }],
    fields: [], status: 'pending', createdAt: NOW, providerName: 'test',
  };
  db.prepare(`INSERT INTO review_queue (id, business_id, kind, title, image_data_url, data_json, status, created_at, provider_name)
    VALUES (?, ?, ?, 'سند', NULL, ?, 'pending', ?, 'test')`).run(id, BIZ, item.kind, JSON.stringify(item), NOW);
  if (o.by) {
    insertAuditLogRow(db, {
      businessId: BIZ, userId: o.by.userId, userName: o.by.name, userRole: o.by.role,
      action: 'ارسال تصویر به صف بررسی', targetType: 'review_queue', targetId: id, summary: 'x',
    });
  }
}

const approve = (db: DatabaseSync, actor: TeamActor, reviewId: string) =>
  statusOf(() => resolveReviewItemTx(db, { actor, reviewId, decision: 'approve' }));

describe('finding 5: the review queue follows the same rules as confirming an invoice', () => {
  it('refuses a salesperson posting a sale from the queue, whatever the amount or item kind', () => {
    const db = makeTeamDb();
    const sales = addMember(db, { id: 'u_sales', role: 'sales', limitRial: 2_000_000_000 });
    queue(db, 'r_big', { qty: 900 });
    queue(db, 'r_cmd', { qty: 1, kind: 'command_draft' });
    expect(approve(db, sales, 'r_big')).toBe(403);
    expect(approve(db, sales, 'r_cmd')).toBe(403);
    expect((db.prepare("SELECT status FROM review_queue WHERE id = 'r_big'").get() as { status: string }).status).toBe('pending');
  });

  it('applies the ceiling and the maker-checker rule to the accountant', () => {
    const db = makeTeamDb();
    const sales = addMember(db, { id: 'u_sales', role: 'sales' });
    const acc = addMember(db, { id: 'u_acc', role: 'accountant', limitRial: 500_000_000 });
    queue(db, 'r_over', { qty: 600, by: sales });
    queue(db, 'r_own', { qty: 60, by: acc });
    queue(db, 'r_unknown', { qty: 60 });
    queue(db, 'r_theirs', { qty: 60, by: sales });
    expect(approve(db, acc, 'r_over')).toBe(403);
    expect(approve(db, acc, 'r_own')).toBe(403);
    expect(approve(db, acc, 'r_unknown')).toBe(403);
    expect(approve(db, acc, 'r_theirs')).toBe('ok');
  });

  it('matches the role to the document type and respects the shift', () => {
    const db = makeTeamDb();
    const sales = addMember(db, { id: 'u_sales', role: 'sales' });
    const buyer = addMember(db, { id: 'u_buyer', role: 'buyer' });
    const off = addMember(db, { id: 'u_off', role: 'accountant' });
    db.prepare("UPDATE user_policies SET can_override_after_hours = 0, shift_json = ? WHERE user_id = 'u_off'")
      .run(JSON.stringify({ daysOfWeek: [], startTime: '00:00', endTime: '23:59', timezone: 'Asia/Tehran' }));
    queue(db, 'r_buy', { type: 'purchase', qty: 1 });
    queue(db, 'r_sale', { qty: 1, by: sales });
    expect(approve(db, sales, 'r_buy')).toBe(403);
    expect(statusOf(() => resolveReviewItemTx(db, { actor: sales, reviewId: 'r_buy', decision: 'reject' }))).toBe(403);
    expect(approve(db, buyer, 'r_sale')).toBe(403);
    expect(approve(db, off, 'r_sale')).toBe(403);
    expect(approve(db, buyer, 'r_buy')).toBe('ok');
  });

  it('never blocks a one-person business and records the exception', () => {
    const db = makeTeamDb();
    const owner = addMember(db, { id: 'u_owner', role: 'admin', limitRial: 1 });
    queue(db, 'r1', { qty: 60, by: owner });
    expect(approve(db, owner, 'r1')).toBe('ok');
    expect(JSON.parse(lastAudit(db).after_json!).segregationOfDuties.reasonFa).toContain('کسب‌وکار یک‌نفره');
  });
});
