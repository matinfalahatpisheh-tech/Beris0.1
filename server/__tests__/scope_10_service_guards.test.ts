import { afterAll, beforeAll, expect, it } from 'vitest';
import type { OcrReviewItem } from '../../src/engine/types.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';
import { BIZ, DAY, NOW } from './helpers/teamFixture.ts';

let srv: LiveServer;
const SECRET_NOTE = 'رمز درب انبار ب';
const SUPPLIER_ON_PHOTO = 'تأمین‌کننده محرمانه';

beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_acc', role: 'accountant' },
    { id: 'u_sales', role: 'sales', warehouses: ['wh_a'] },
    { id: 'u_buyer', role: 'buyer', warehouses: ['wh_a'] },
    { id: 'u_keeper_a', role: 'warehouse', warehouses: ['wh_a'] },
    { id: 'u_keeper_b', role: 'warehouse', warehouses: ['wh_b'] },
  ]);
  const pod = srv.db.prepare(
    `INSERT INTO work_pods (id, business_id, name_fa, member_user_ids_json, allowed_kinds_json, auto_draft_for_target_role, pinned_notes_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, '["purchase_invoice","warehouse_receipt","task"]', 1, ?, ?, ?)`
  );
  pod.run('pod_b', BIZ, 'انبار ب', '["u_keeper_b"]', JSON.stringify([SECRET_NOTE]), NOW, NOW);
  pod.run('pod_buy', BIZ, 'خرید', '["u_buyer","u_keeper_a"]', '[]', NOW, NOW);
  const item: OcrReviewItem = {
    id: 'rev_p', businessId: BIZ, kind: 'invoice_photo', title: 'فاکتور خرید', invoiceType: 'purchase',
    partyName: SUPPLIER_ON_PHOTO, partyId: 'pty_sup', issueDateIso: DAY, dueDateIso: DAY,
    lines: [{ description: 'کالا', qty: 3, unit: 'عدد', unitPriceRial: 700_000, confidence: 0.99, productId: 'prd_x' }],
    fields: [], status: 'pending', createdAt: NOW, providerName: 'test',
  };
  srv.db.prepare(
    `INSERT INTO review_queue (id, business_id, kind, title, image_data_url, data_json, status, created_at, provider_name)
     VALUES ('rev_p', ?, 'invoice_photo', 'فاکتور خرید', NULL, ?, 'pending', ?, 'test')`
  ).run(BIZ, JSON.stringify(item), NOW);
}, 60_000);
afterAll(() => srv?.stop());

const post = async (who: string, url: string, body: object) => srv.call(await srv.login(who), 'POST', url, body);
const count = (sql: string) => (srv.db.prepare(sql).get() as { c: number }).c;

it('finding 2.10: only a pod’s members pin a note in it, and only they get its notes back', async () => {
  for (const who of ['u_sales', 'u_buyer', 'u_acc']) {
    const res = await post(who, '/api/os/pods/pod_b/notes', { noteFa: 'یادداشت بیگانه' });
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).not.toContain(SECRET_NOTE);
  }
  expect((srv.db.prepare("SELECT pinned_notes_json AS j FROM work_pods WHERE id = 'pod_b'").get() as { j: string }).j).not.toContain('بیگانه');
  expect((await post('u_keeper_b', '/api/os/pods/pod_b/notes', { noteFa: 'کلید نزد نگهبان' })).status).toBe(200);
  expect((await post('u_owner', '/api/os/pods/pod_b/notes', { noteFa: 'دیده شد' })).status).toBe(200);
});

it('finding 2.10: a salesperson neither confirms fields of, nor forwards, a purchase photo they cannot see', async () => {
  const verified = await post('u_sales', '/api/os/review-queue/rev_p/verify-fields', { fieldKeys: ['vendorOrPartyName'] });
  expect(verified.status).toBe(403);
  expect(JSON.stringify(verified.body)).not.toContain(SUPPLIER_ON_PHOTO);
  expect((srv.db.prepare("SELECT verified_fields_json AS j FROM review_queue WHERE id = 'rev_p'").get() as { j: string | null }).j ?? '[]').toBe('[]');

  const forwarded = await post('u_sales', '/api/os/review-queue/rev_p/handoff-to-pod', { podId: 'pod_buy' });
  expect(forwarded.status).toBe(403);
  expect(count('SELECT COUNT(*) AS c FROM pod_handoff_items')).toBe(0);
});

it('finding 2.10: a scanned document is forwarded only into a pod the person belongs to', async () => {
  const fields = { fieldKeys: ['vendorOrPartyName', 'issueDateJalali', 'totalAmountRial'] };
  expect((await post('u_acc', '/api/os/review-queue/rev_p/verify-fields', fields)).status).toBe(200);

  expect((await post('u_buyer', '/api/os/review-queue/rev_p/handoff-to-pod', { podId: 'pod_b' })).status).toBe(403);
  expect(count('SELECT COUNT(*) AS c FROM pod_handoff_items')).toBe(0);
  expect((await post('u_buyer', '/api/os/review-queue/rev_p/handoff-to-pod', { podId: 'pod_buy' })).status).toBe(201);
});

it('finding 2.10: a keeper gives lot numbers only to stock of their own warehouse', async () => {
  const lot = { productId: 'prd_x', warehouseId: 'wh_a', lotNumber: 'L-1', expiryDateIso: '2030-01-01', qty: 5, existingStock: true };
  expect((await post('u_keeper_b', '/api/inventory/batches', lot)).status).toBe(403);
  expect(count('SELECT COUNT(*) AS c FROM product_batches')).toBe(0);
  expect((srv.db.prepare("SELECT track_batches AS t FROM products WHERE id = 'prd_x'").get() as { t: number }).t).toBe(0);
  expect((await post('u_keeper_a', '/api/inventory/batches', lot)).status).toBe(200);
  expect((await post('u_acc', '/api/inventory/batches', { ...lot, lotNumber: 'L-2' })).status).toBe(200);
});
