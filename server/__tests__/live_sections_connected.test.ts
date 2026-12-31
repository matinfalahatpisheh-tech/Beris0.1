import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

/**
 * One purchase, followed through every part of the app on the real server: the stock, the books, the
 * supplier's account, the open screens of colleagues in other roles and the assistant. The parts are
 * not copies kept in step; they read the same posted documents, so they cannot disagree.
 */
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

type Line = { accountCode?: string; accountName?: string; debitRial: number; creditRial: number };
type Workspace = {
  changeMark: string;
  products: Array<{ id: string; stockQty: number }>;
  invoices: Array<{ id: string; type: string; status: string; grandTotalRial: number }>;
  journalEntries: Array<{ id: string; sourceId?: string; referenceId?: string; lines: Line[] }>;
};
const workspaceOf = async (token: string) => (await srv.call(token, 'GET', '/api/workspace')).body as Workspace;
const stockOf = (ws: Workspace) => ws.products.find((product) => product.id === 'prd_x')!.stockQty;
const sum = (entries: Workspace['journalEntries'], side: 'debitRial' | 'creditRial') =>
  entries.reduce((total, entry) => total + entry.lines.reduce((s, line) => s + line[side], 0), 0);

describe('a purchase reaches the warehouse, the books, the supplier and every open screen at once', () => {
  it('posts once and shows everywhere', async () => {
    const before = await workspaceOf(owner);
    const salesMarkBefore = (await srv.call(sales, 'GET', '/api/workspace/pulse')).body.mark;

    const posted = await srv.call(owner, 'POST', '/api/invoices', {
      type: 'purchase',
      partyId: 'pty_sup',
      confirmNow: true,
      idempotencyKey: 'connected-purchase-1',
      lines: [{ productId: 'prd_x', description: 'کالا', qty: 40, unit: 'عدد', unitPriceRial: 700_000 }],
    });
    expect(posted.status).toBe(200);
    const invoice = posted.body.invoice as { id: string; status: string; grandTotalRial: number };
    expect(invoice.status).toBe('confirmed');
    expect(invoice.grandTotalRial).toBe(28_000_000);

    const after = await workspaceOf(owner);

    // Warehouse: forty more on the shelf.
    expect(stockOf(after)).toBe(stockOf(before) + 40);

    // Books: new entries for this document, and they balance.
    const added = after.journalEntries.filter((entry) => !before.journalEntries.some((old) => old.id === entry.id));
    expect(added.length).toBeGreaterThan(0);
    expect(sum(added, 'debitRial')).toBe(sum(added, 'creditRial'));
    expect(sum(added, 'debitRial')).toBeGreaterThanOrEqual(28_000_000);
    // The whole ledger still balances.
    expect(sum(after.journalEntries, 'debitRial')).toBe(sum(after.journalEntries, 'creditRial'));

    // Every open screen is told, in any role: the salesperson's mark moved with the owner's purchase.
    const salesMarkAfter = (await srv.call(sales, 'GET', '/api/workspace/pulse')).body.mark;
    expect(salesMarkAfter).not.toBe(salesMarkBefore);
    expect(salesMarkAfter).toBe(after.changeMark);
    // And what the salesperson then loads has the new stock, inside what a salesperson may see.
    expect(stockOf(await workspaceOf(sales))).toBe(stockOf(before) + 40);

    // The assistant: what is owed to suppliers now includes this purchase.
    const answer = await srv.call(owner, 'POST', '/api/ai/advisor', {
      providerMode: 'local',
      question: 'خلاصه مالی را بگو',
      requestId: 'req_connected_1',
    });
    expect(answer.status).toBe(200);
    const rows = answer.body.evidence.find((part: { kind: string }) => part.kind === 'table').rows as Array<{ label: string; amount: number }>;
    const payable = rows.find((row) => /پرداختنی|بدهی/.test(row.label));
    expect(payable?.amount).toBeGreaterThanOrEqual(28_000_000);
  }, 90_000);

  it('a sale takes the goods out, books the income and the customer owes it', async () => {
    const before = await workspaceOf(owner);
    const posted = await srv.call(owner, 'POST', '/api/invoices', {
      type: 'sale',
      partyId: 'pty_mine',
      confirmNow: true,
      idempotencyKey: 'connected-sale-1',
      lines: [{ productId: 'prd_x', description: 'کالا', qty: 5, unit: 'عدد', unitPriceRial: 1_000_000 }],
    });
    expect(posted.status).toBe(200);
    const after = await workspaceOf(owner);
    expect(stockOf(after)).toBe(stockOf(before) - 5);
    const added = after.journalEntries.filter((entry) => !before.journalEntries.some((old) => old.id === entry.id));
    expect(added.length).toBeGreaterThan(0);
    expect(sum(added, 'debitRial')).toBe(sum(added, 'creditRial'));

    const answer = await srv.call(owner, 'POST', '/api/ai/advisor', {
      providerMode: 'local',
      question: 'فروش به تفکیک مشتری',
      requestId: 'req_connected_2',
    });
    expect(answer.status).toBe(200);
    expect(answer.body.answer.reply).toContain('مشتری من');
  }, 90_000);
});
