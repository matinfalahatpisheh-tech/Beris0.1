import { afterAll, beforeAll, expect, it } from 'vitest';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_acc', role: 'accountant' },
    { id: 'u_sales', role: 'sales' },
    { id: 'u_buyer', role: 'buyer' },
  ]);
  srv.db.exec("UPDATE parties SET credit_limit_rial = 1000005, contract_discount_bps = 250 WHERE id = 'pty_mine'");
}, 60_000);
afterAll(() => srv?.stop());

const row = (id: string) => srv.db.prepare('SELECT * FROM parties WHERE id = ?').get(id) as Record<string, unknown>;

it('finding 13: a salesperson edits only their own customers and a buyer only suppliers', async () => {
  const [sales, buyer] = [await srv.login('u_sales'), await srv.login('u_buyer')];
  const put = (token: string, id: string, body: object) => srv.call(token, 'PUT', `/api/parties/${id}`, body);
  expect((await put(sales, 'pty_mine', { phone: '0912' })).status).toBe(200);
  expect((await put(buyer, 'pty_sup', { phone: '0913' })).status).toBe(200);
  expect((await put(sales, 'pty_sup', { phone: '1' })).status).toBe(403);
  expect((await put(buyer, 'pty_mine', { phone: '1' })).status).toBe(403);
  // A wrong version must not hand over somebody else's record.
  const conflict = await put(sales, 'pty_other', { phone: '1', expectedVersion: 99 });
  expect([conflict.status, conflict.body.serverRecord]).toEqual([403, undefined]);
  const note = { title: 'تماس' };
  expect((await srv.call(sales, 'POST', '/api/parties/pty_other/activities', note)).status).toBe(403);
  expect((await srv.call(sales, 'POST', '/api/parties/pty_mine/activities', note)).status).toBe(200);
});

it('finding 13: credit, discount, terms and assignee are changed by the owner or accountant only', async () => {
  const [sales, acc] = [await srv.login('u_sales'), await srv.login('u_acc')];
  const put = (token: string, body: object) => srv.call(token, 'PUT', '/api/parties/pty_mine', body).then((r) => r.status);
  for (const change of [
    { creditLimitRial: 9_000_000 }, { contractDiscountBps: 5000 }, { paymentTermsDays: 200 },
    { pricingTier: 'vip' }, { assignedSalespersonId: 'u_acc' }, { type: 'supplier' },
  ]) expect([change, await put(sales, change)]).toEqual([change, 403]);
  // The form sends every field back, rounded to whole tomans and percents; that is not a change.
  expect(await put(sales, { city: 'شیراز', creditLimitRial: 1_000_000, contractDiscountBps: 300, paymentTermsDays: 30, assignedSalespersonId: 'u_sales' })).toBe(200);
  expect(row('pty_mine')).toMatchObject({ city: 'شیراز', credit_limit_rial: 1_000_005, contract_discount_bps: 250 });
  expect(await put(acc, { creditLimitRial: 9_000_000 })).toBe(200);
  const contract = { partyId: 'pty_mine', title: 'قرارداد', discountBps: 5000 };
  expect((await srv.call(sales, 'POST', '/api/contracts', contract)).status).toBe(403);
  expect((await srv.call(acc, 'POST', '/api/contracts', contract)).status).toBe(200);
});

it('finding 13: a new customer starts with standard terms and belongs to the salesperson who added it', async () => {
  const [sales, buyer] = [await srv.login('u_sales'), await srv.login('u_buyer')];
  const terms = { creditLimitRial: 500_000_000, contractDiscountBps: 5000, pricingTier: 'vip', assignedSalespersonId: 'u_owner' };
  const created = await srv.call(sales, 'POST', '/api/parties', { name: 'مشتری تازه', ...terms });
  expect(created.status).toBe(200);
  expect(row(created.body.id)).toMatchObject({
    credit_limit_rial: 0, contract_discount_bps: 0, pricing_tier: 'standard', payment_terms_days: 30, assigned_salesperson_id: 'u_sales',
  });
  expect((await srv.call(sales, 'POST', '/api/parties', { name: 'تأمین تازه', type: 'supplier' })).status).toBe(403);
  expect((await srv.call(buyer, 'POST', '/api/parties', { name: 'تأمین تازه', type: 'supplier' })).status).toBe(200);
});
