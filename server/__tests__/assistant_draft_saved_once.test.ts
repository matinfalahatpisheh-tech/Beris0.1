import { afterAll, beforeAll, expect, it } from 'vitest';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
let owner = '';

beforeAll(async () => {
  srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }]);
  owner = await srv.login('u_owner');
}, 60_000);
afterAll(async () => {
  await srv?.stop();
});

const draft = {
  type: 'sale',
  docKind: 'invoice',
  partyId: 'pty_mine',
  issueDateIso: '2026-12-30',
  dueDateIso: '2027-01-29',
  lines: [{ productId: 'prd_x', description: 'کالا', qty: 2, unit: 'عدد', unitPriceRial: 1_000_000 }],
  idempotencyKey: 'assistant-draft:agd_saved_once',
};
const documents = () =>
  srv.db.prepare("SELECT id, status FROM invoices WHERE party_id = 'pty_mine'").all() as Array<{ id: string; status: string }>;

it('a draft from the assistant saved twice stays one document, and the second answer says it was already there', async () => {
  const first = await srv.call(owner, 'POST', '/api/invoices', { ...draft, confirmNow: false });
  expect(first.status).toBe(200);
  expect(first.body.replayed).toBe(false);

  // The same draft comes back when the conversation is opened again; this time the person presses "confirm".
  const second = await srv.call(owner, 'POST', '/api/invoices', { ...draft, confirmNow: true });
  expect(second.status).toBe(200);
  expect(second.body.replayed).toBe(true);
  expect(second.body.invoice.id).toBe(first.body.invoice.id);

  const saved = documents();
  expect(saved).toHaveLength(1);
  expect(saved[0].status).toBe('draft');
});
