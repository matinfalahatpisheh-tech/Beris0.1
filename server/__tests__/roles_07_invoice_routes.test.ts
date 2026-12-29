import { afterAll, beforeAll, expect, it } from 'vitest';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';
import { DAY } from './helpers/teamFixture.ts';

let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }, { id: 'u_sales', role: 'sales' }, { id: 'u_other_sales', role: 'sales' }]);
}, 60_000);
afterAll(() => srv?.stop());

it('finding 7: the invoice routes refuse a foreign draft, a salesperson reversal and a reversal without a reason', async () => {
  const [owner, sales, other] = [await srv.login('u_owner'), await srv.login('u_sales'), await srv.login('u_other_sales')];
  const body = (confirmNow: boolean) => ({
    type: 'sale', partyId: 'pty_other', issueDateIso: DAY, confirmNow,
    lines: [{ productId: 'prd_x', description: 'کالا', qty: 1, unit: 'عدد', unitPriceRial: 1_000_000 }],
  });
  const draft = (await srv.call(other, 'POST', '/api/invoices', body(false))).body.invoice;
  expect((await srv.call(sales, 'DELETE', `/api/invoices/${draft.id}`)).status).toBe(403);
  expect((await srv.call(other, 'DELETE', `/api/invoices/${draft.id}`)).status).toBe(200);

  const posted = (await srv.call(owner, 'POST', '/api/invoices', body(true))).body.invoice;
  expect((await srv.call(sales, 'POST', `/api/invoices/${posted.id}/reverse`, { reason: 'اشتباه' })).status).toBe(403);
  expect((await srv.call(owner, 'POST', `/api/invoices/${posted.id}/reverse`, {})).status).toBe(400);
  expect((await srv.call(owner, 'POST', `/api/invoices/${posted.id}/reverse`, { reason: 'اشتباه در قیمت' })).status).toBe(200);
});
