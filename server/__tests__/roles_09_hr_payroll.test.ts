import { afterAll, beforeAll, expect, it } from 'vitest';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_hr', role: 'hr' },
    { id: 'u_acc', role: 'accountant', payroll: true },
    { id: 'u_acc_nopay', role: 'accountant' },
  ]);
}, 60_000);
afterAll(() => srv?.stop());

it('finding 9: HR registers staff and prepares payroll, an accountant with payroll access approves and posts it', async () => {
  const [hr, acc, noPay] = [await srv.login('u_hr'), await srv.login('u_acc'), await srv.login('u_acc_nopay')];
  const employee = { fullName: 'مریم رضایی', roleTitle: 'صندوقدار', baseSalaryRial: 100_000_000 };
  expect((await srv.call(hr, 'POST', '/api/hr/employees', employee)).status).toBe(200);
  expect((await srv.call(noPay, 'POST', '/api/hr/employees', employee)).status).toBe(403);

  const period = { periodJalali: '1405/10' };
  expect((await srv.call(acc, 'POST', '/api/hr/payroll-runs', period)).status).toBe(403);
  const created = await srv.call(hr, 'POST', '/api/hr/payroll-runs', period);
  expect(created.status).toBe(201);
  const move = (token: string, nextStatus: string) =>
    srv.call(token, 'POST', `/api/hr/payroll-runs/${created.body.payrollRun.id}/transition`, { nextStatus }).then((r) => r.status);

  expect(await move(hr, 'accountant_review')).toBe(200);
  expect(await move(hr, 'approved')).toBe(403);
  expect(await move(noPay, 'approved')).toBe(403);
  expect(await move(acc, 'approved')).toBe(200);
  expect(await move(hr, 'batch_paid')).toBe(403);
  expect(await move(acc, 'batch_paid')).toBe(200);
  expect(await move(acc, 'posted')).toBe(200);
});
