import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { changeMarkOf, markBusinessChanged } from '../services/changeMark.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
let owner = '';
let sales = '';

beforeAll(async () => {
  srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }, { id: 'u_sales', role: 'sales' }]);
  owner = await srv.login('u_owner');
  sales = await srv.login('u_sales');
}, 60_000);
afterAll(async () => {
  await srv?.stop();
});

const pulse = async (token: string | null) => srv.call(token, 'GET', '/api/workspace/pulse');

describe('every business has a mark that moves when its data changes', () => {
  it('keeps the marks of two businesses apart', () => {
    const a = changeMarkOf('biz_a');
    const b = changeMarkOf('biz_b');
    markBusinessChanged('biz_a');
    expect(changeMarkOf('biz_a')).not.toBe(a);
    expect(changeMarkOf('biz_b')).toBe(b);
  });

  it('comes with the workspace, and the pulse repeats it while nothing changes', async () => {
    const workspace = await srv.call(owner, 'GET', '/api/workspace');
    expect(typeof workspace.body.changeMark).toBe('string');
    const first = await pulse(owner);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ mark: workspace.body.changeMark });
    // Reading is not a change.
    await srv.call(owner, 'GET', '/api/workspace');
    expect((await pulse(owner)).body.mark).toBe(first.body.mark);
  }, 60_000);

  it('moves for everyone in the business when a colleague records something', async () => {
    const before = (await pulse(owner)).body.mark;
    const created = await srv.call(sales, 'POST', '/api/parties', { name: 'مشتری تازه', type: 'customer', phone: '02155550000' });
    expect(created.status).toBe(200);
    const after = (await pulse(owner)).body.mark;
    expect(after).not.toBe(before);
    // The snapshot loaded after the change carries the new mark, so the screen that loads it is up to date.
    const workspace = await srv.call(owner, 'GET', '/api/workspace');
    expect(workspace.body.changeMark).toBe(after);
    expect(workspace.body.parties.some((party: { name: string }) => party.name === 'مشتری تازه')).toBe(true);
  }, 60_000);

  it('does not move for a change that was refused', async () => {
    const before = (await pulse(owner)).body.mark;
    const refused = await srv.call(sales, 'POST', '/api/parties', {});
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect((await pulse(owner)).body.mark).toBe(before);
  }, 60_000);

  it('is told only to a signed-in person', async () => {
    expect((await pulse(null)).status).toBe(401);
  }, 60_000);

  it('tells every role of the business, whoever made the change', async () => {
    expect((await pulse(sales)).body.mark).toBe((await pulse(owner)).body.mark);
    const before = (await pulse(sales)).body.mark;
    const created = await srv.call(owner, 'POST', '/api/parties', { name: 'تأمین‌کنندهٔ تازه', type: 'supplier', phone: '02155551111' });
    expect(created.status).toBe(200);
    const after = (await pulse(sales)).body.mark;
    expect(after).not.toBe(before);
    expect(after).toBe((await pulse(owner)).body.mark);
  }, 60_000);
});

describe('the assistant reads the business as it is at the moment of the question', () => {
  const ask = (requestId: string) =>
    srv.call(owner, 'POST', '/api/ai/advisor', { providerMode: 'local', question: 'خلاصه مالی را بگو', requestId });
  const expensesIn = (res: { body: { evidence: Array<{ kind: string; rows: Array<{ label: string; amount: number }> }> } }) =>
    res.body.evidence.find((part) => part.kind === 'table')!.rows.find((row) => /هزینه/.test(row.label))!.amount;

  it('counts an expense recorded a moment ago in its very next answer', async () => {
    const first = await ask('req_live_1');
    expect(first.status).toBe(200);
    const before = expensesIn(first);

    const expense = await srv.call(owner, 'POST', '/api/expenses', {
      title: 'کرایه بار',
      category: 'حمل‌ونقل',
      amountRial: 2_500_000,
      paymentSource: 'cash',
      idempotencyKey: 'live-expense-1',
    });
    expect(expense.status).toBe(200);

    const second = await ask('req_live_2');
    expect(expensesIn(second)).toBe(before + 2_500_000);
  }, 60_000);
});
