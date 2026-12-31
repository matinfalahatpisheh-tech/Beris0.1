import { afterAll, beforeAll, expect, it } from 'vitest';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

const PHONE = '09120001122';

let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_acc', role: 'accountant' },
    { id: 'u_sales', role: 'sales' },
  ]);
  srv.db.prepare('UPDATE parties SET phone = ?').run(PHONE);
}, 60_000);
afterAll(() => srv?.stop());

const send = async (who: string, partyId: string) =>
  srv.call(await srv.login(who), 'POST', '/api/messages', { partyId, channel: 'sms', body: 'یادآوری سررسید' });
const messagesTo = (partyId: string) =>
  (srv.db.prepare('SELECT COUNT(*) AS c FROM messages WHERE party_id = ?').get(partyId) as { c: number }).c;

it('finding 2.13: a salesperson cannot message a party outside their own customers, nor learn its number', async () => {
  for (const partyId of ['pty_other', 'pty_sup']) {
    const refused = await send('u_sales', partyId);
    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.body)).not.toContain(PHONE);
    expect(messagesTo(partyId)).toBe(0);
  }
});

it('finding 2.13: their own customers, and everybody for the owner and accountant, still work', async () => {
  expect((await send('u_sales', 'pty_mine')).status).toBe(200);
  expect((await send('u_owner', 'pty_other')).status).toBe(200);
  expect((await send('u_acc', 'pty_sup')).status).toBe(200);
});
