import { afterAll, beforeAll, expect, it } from 'vitest';
import { BIZ } from './helpers/teamFixture.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
let owner: string;
beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_acc', role: 'accountant' },
  ]);
  owner = await srv.login('u_owner');
}, 60_000);
afterAll(() => srv?.stop());

const newcomer = { name: 'سارا انباردار', phoneOrEmail: '۰۹۱۲۰۰۰۰۰۰۱', role: 'warehouse', password: 'first-pass', warehouseIds: ['wh_b'] };
const login = (password: string, newPassword?: string) =>
  srv.call(null, 'POST', '/api/auth/login', { businessId: BIZ, phoneOrEmail: '09120000001', password, newPassword });

let userId = '';

it('finding 2: only the owner adds a user, and the user starts with a policy and warehouse', async () => {
  expect((await srv.call(await srv.login('u_acc'), 'POST', '/api/os/users', newcomer)).status).toBe(403);
  expect((await srv.call(owner, 'POST', '/api/os/users', { ...newcomer, password: '123' })).status).toBe(400);
  expect((await srv.call(owner, 'POST', '/api/os/users', { ...newcomer, role: 'root' })).status).toBe(400);
  expect((await srv.call(owner, 'POST', '/api/os/users', { ...newcomer, warehouseIds: ['wh_foreign'] })).status).toBe(400);
  const res = await srv.call(owner, 'POST', '/api/os/users', newcomer);
  expect(res.status).toBe(201);
  expect(res.body.policy).toMatchObject({ role: 'warehouse', active: true, allowedWarehouseIds: ['wh_b'] });
  userId = res.body.policy.userId;
  expect((await srv.call(owner, 'POST', '/api/os/users', newcomer)).status).toBe(409);
});

it('finding 2: the first sign-in must replace the initial password', async () => {
  const blocked = await login('first-pass');
  expect([blocked.status, blocked.body.token]).toEqual([428, undefined]);
  expect((await login('wrong', 'my-own-pass')).status).toBe(401);
  expect((await login('first-pass', 'first-pass')).status).toBe(400);
  const ok = await login('first-pass', 'my-own-pass');
  expect(ok.status).toBe(200);
  expect((await srv.call(ok.body.token, 'GET', '/api/workspace')).status).toBe(200);
  expect((await login('first-pass')).status).toBe(401);
  expect((await login('my-own-pass')).status).toBe(200);
});

it('finding 2: a reset password signs the user out everywhere and must be replaced again', async () => {
  const token = (await login('my-own-pass')).body.token as string;
  const reset = (who: string, id: string) => srv.call(who, 'POST', `/api/os/users/${id}/reset-password`, { password: 'second-pass' }).then((r) => r.status);
  expect(await reset(await srv.login('u_acc'), userId)).toBe(403);
  expect(await reset(owner, 'u_owner')).toBe(400);
  expect(await reset(owner, 'nobody')).toBe(404);
  expect(await reset(owner, userId)).toBe(200);
  expect((await srv.call(token, 'GET', '/api/workspace')).status).toBe(401);
  expect((await login('second-pass')).status).toBe(428);
  expect((await login('second-pass', 'my-own-pass')).status).toBe(200);
});

it('finding 2: a deactivated user cannot sign in until reactivated', async () => {
  const token = (await login('my-own-pass')).body.token as string;
  const setActive = (active: boolean) => srv.call(owner, 'PUT', `/api/os/policies/${userId}`, { active }).then((r) => r.status);
  expect(await setActive(false)).toBe(200);
  expect((await srv.call(token, 'GET', '/api/workspace')).status).toBeGreaterThanOrEqual(401);
  expect((await login('my-own-pass')).status).toBe(403);
  expect(await setActive(true)).toBe(200);
  expect((await login('my-own-pass')).status).toBe(200);
});

it('finding 2: every step is in the audit log and no password is', async () => {
  const rows = srv.db.prepare("SELECT * FROM audit_logs WHERE target_id = ?").all(userId) as Array<{ action: string }>;
  const actions = rows.map((r) => r.action);
  expect(actions).toEqual(expect.arrayContaining(['افزودن کاربر جدید', 'بازنشانی رمز کاربر', 'تعیین رمز شخصی', 'به‌روزرسانی سیاست دسترسی کاربر']));
  expect(JSON.stringify(rows)).not.toMatch(/first-pass|second-pass|my-own-pass/);
});
