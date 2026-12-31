import { afterAll, beforeAll, expect, it } from 'vitest';
import { DAY } from './helpers/teamFixture.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_sales', role: 'sales' },
    { id: 'u_other_sales', role: 'sales' },
  ]);
}, 60_000);
afterAll(() => srv?.stop());

const draft = (partyId: string, qty: number, idempotencyKey: string) => ({
  type: 'sale', partyId, issueDateIso: DAY, idempotencyKey,
  lines: [{ productId: 'prd_x', description: 'کالا', qty, unit: 'عدد', unitPriceRial: 1_000_000 }],
});
const invoiceCount = () => (srv.db.prepare('SELECT COUNT(*) AS c FROM invoices').get() as { c: number }).c;

it('finding 2.15: a key another person used does not hand over their answer', async () => {
  const [mine, theirs] = [await srv.login('u_sales'), await srv.login('u_other_sales')];
  const first = await srv.call(mine, 'POST', '/api/invoices', draft('pty_mine', 2, 'key-shared'));
  expect(first.status).toBe(200);
  expect(first.body.invoice.partyId).toBe('pty_mine');

  const second = await srv.call(theirs, 'POST', '/api/invoices', draft('pty_other', 1, 'key-shared'));
  expect(second.status).toBe(409);
  expect(JSON.stringify(second.body)).not.toContain('pty_mine');
  expect(invoiceCount()).toBe(1);
});

it('finding 2.15: the same key with different contents is refused, and an honest retry still gets the first answer', async () => {
  const mine = await srv.login('u_sales');
  const first = await srv.call(mine, 'POST', '/api/invoices', draft('pty_mine', 3, 'key-retry'));
  expect(first.status).toBe(200);
  const before = invoiceCount();

  const retry = await srv.call(mine, 'POST', '/api/invoices', draft('pty_mine', 3, 'key-retry'));
  expect(retry.status).toBe(200);
  expect(retry.body.invoice.id).toBe(first.body.invoice.id);

  const changed = await srv.call(mine, 'POST', '/api/invoices', draft('pty_mine', 9, 'key-retry'));
  expect(changed.status).toBe(409);
  expect(changed.body.invoice).toBeUndefined();
  expect(typeof changed.body.error).toBe('string');
  expect(invoiceCount()).toBe(before);
});
