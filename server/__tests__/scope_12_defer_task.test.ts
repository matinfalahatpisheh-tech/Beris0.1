import { afterAll, beforeAll, expect, it } from 'vitest';
import { createWorkTaskTx } from '../services/workCenterService.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';
import { BIZ } from './helpers/teamFixture.ts';

let srv: LiveServer;
const owner = { userId: 'u_owner', businessId: BIZ, name: 'مالک', role: 'owner' as const };
const seller = { userId: 'u_sales', businessId: BIZ, name: 'فروشنده', role: 'salesperson' as const };

beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_acc', role: 'accountant' },
    { id: 'u_sales', role: 'sales', warehouses: ['wh_a'] },
    { id: 'u_keeper', role: 'warehouse', warehouses: ['wh_b'] },
  ]);
}, 60_000);
afterAll(() => srv?.stop());

const defer = async (who: string, taskId: string) =>
  (await srv.call(await srv.login(who), 'POST', '/api/experience/daily-closing/action', { action: 'defer_task_tomorrow', taskId })).status;
const due = (taskId: string) =>
  (srv.db.prepare('SELECT due_date_iso AS d FROM work_tasks WHERE id = ?').get(taskId) as { d: string | null }).d;
const seenBy = async (who: string, taskId: string) => {
  const inbox = await srv.call(await srv.login(who), 'GET', '/api/work-center/inbox');
  expect(inbox.status).toBe(200);
  return JSON.stringify(inbox.body).includes(taskId);
};

it('finding 2.12: an unassigned task the person does not see is not moved to tomorrow', async () => {
  const secret = createWorkTaskTx(srv.db, owner, { title: 'بازبینی محرمانه', sensitive: true, dueDateIso: '2026-12-01' }).task;
  const plain = createWorkTaskTx(srv.db, owner, { title: 'کار بدون مسئول', dueDateIso: '2026-12-01' }).task;
  for (const task of [secret, plain]) {
    expect(await seenBy('u_sales', task.id)).toBe(false);
    expect(await defer('u_sales', task.id)).toBe(403);
    expect(due(task.id)).toBe('2026-12-01');
  }
});

it('finding 2.12: an accountant does not move a task of another department that they do not see', async () => {
  const count = createWorkTaskTx(srv.db, owner, {
    title: 'شمارش قفسه', assigneeId: 'u_keeper', scopeWarehouseId: 'wh_b', dueDateIso: '2026-12-01',
  }).task;
  expect(await seenBy('u_acc', count.id)).toBe(false);
  expect(await defer('u_acc', count.id)).toBe(403);
  expect(due(count.id)).toBe('2026-12-01');
  expect(await defer('u_keeper', count.id)).toBe(200);
  expect(due(count.id)).not.toBe('2026-12-01');
});

it('finding 2.12: the creator and the owner still move a task', async () => {
  const mine = createWorkTaskTx(srv.db, seller, { title: 'پیگیری مشتری', dueDateIso: '2026-12-01' }).task;
  expect(await defer('u_sales', mine.id)).toBe(200);
  expect(await defer('u_owner', mine.id)).toBe(200);
});
