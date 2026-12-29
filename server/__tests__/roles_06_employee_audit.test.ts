import { afterAll, beforeAll, expect, it } from 'vitest';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
beforeAll(async () => { srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }]); }, 60_000);
afterAll(() => srv?.stop());

it('finding 6: the audit entry for a new employee does not carry the salary', async () => {
  const token = await srv.login('u_owner');
  const res = await srv.call(token, 'POST', '/api/hr/employees', { fullName: 'مریم رضایی', roleTitle: 'صندوقدار', baseSalaryRial: 450_000_000 });
  expect(res.status).toBe(200);
  const row = srv.db.prepare("SELECT summary, after_json FROM audit_logs WHERE target_type = 'employee'").get() as { summary: string; after_json: string | null };
  expect(row.summary).toContain('مریم رضایی');
  expect(row.summary).not.toMatch(/حقوق|[۴4][۵5]/);
  expect(row.after_json).toBeNull();
});
