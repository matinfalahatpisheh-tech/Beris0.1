import { afterAll, beforeAll, expect, it } from 'vitest';
import { BIZ, NOW } from './helpers/teamFixture.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_medical', role: 'medical_plugin' },
    { id: 'u_keeper', role: 'warehouse' },
    { id: 'u_sales', role: 'sales' },
  ]);
}, 60_000);
afterAll(() => srv?.stop());

it('finding 11: the medical plugin role does not pass as a salesperson', async () => {
  const [medical, sales] = [await srv.login('u_medical'), await srv.login('u_sales')];
  const party = { name: 'درمانگاه نمونه', type: 'customer' };
  const message = { partyId: 'pty_mine', body: 'سلام' };
  expect((await srv.call(medical, 'POST', '/api/parties', party)).status).toBe(403);
  expect((await srv.call(medical, 'POST', '/api/messages', message)).status).toBe(403);
  expect((await srv.call(medical, 'POST', '/api/invoices/none/confirm')).status).toBe(403);
  expect((await srv.call(sales, 'POST', '/api/parties', party)).status).toBe(200);
});

it('finding 11: role-guarded routes honour an active delegation and never treat it as ownership', async () => {
  const keeper = await srv.login('u_keeper');
  const partyIds = async () =>
    ((await srv.call(keeper, 'GET', '/api/workspace')).body.parties as Array<{ id: string }>).map((p) => p.id).filter((id) => id.startsWith('pty_') && id.length < 11).sort();
  expect(await partyIds()).toEqual(['pty_sup']);
  const batches = () => srv.call(keeper, 'GET', '/api/onboarding/import/batches').then((r) => r.status);
  expect(await batches()).toBe(403);
  const add = srv.db.prepare(`INSERT INTO permission_delegations (id, business_id, from_user_id, to_user_id, scope_role, max_amount_rial, reason, starts_at_iso, ends_at_iso, active, created_at_iso)
    VALUES (?, ?, 'u_owner', 'u_keeper', ?, 0, 'مرخصی', '2020-01-01', '2099-01-01', 1, ?)`);
  srv.db.prepare("UPDATE parties SET assigned_salesperson_id = 'u_keeper' WHERE id = 'pty_mine'").run();
  add.run('dlg_0', BIZ, 'sales', NOW);
  expect(await partyIds()).toEqual(['pty_mine', 'pty_sup']);
  add.run('dlg_1', BIZ, 'accountant', NOW);
  expect(await batches()).toBe(200);
  expect(await partyIds()).toEqual(['pty_mine', 'pty_other', 'pty_sup']);
  add.run('dlg_2', BIZ, 'admin', NOW);
  expect((await srv.call(keeper, 'POST', '/api/auth/set-owner-password', { newPassword: 'secret-1' })).status).toBe(403);
});
