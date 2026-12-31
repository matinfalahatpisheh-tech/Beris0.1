import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ReplyDocumentsPart, ReplyTablePart } from '../../../src/engine/assistantReply.ts';
import type { UserRole } from '../../../src/engine/types.ts';
import { db, initDatabase } from '../../db.ts';
import { getUserScopedWorkspaceSnapshot } from '../../services/workspaceScopeService.ts';
import { runBusinessAgent } from '../agent.ts';
import type { LocalAiEndpoint } from '../localModels.ts';
import { localAiFrom } from '../sources.ts';
import { chatAnswer, type FakeAnswer, type FakeModelServer, startFakeModelServer } from './fakeModelServer.ts';

const BIZ = 'biz_bahar';
const people: Record<string, { userId: string; role: UserRole; name: string }> = {
  owner: { userId: 'usr_owner', role: 'owner', name: 'مالک' },
  sales: { userId: 'usr_sales', role: 'salesperson', name: 'فروشنده' },
};
const snapshotOf = (who: keyof typeof people) => getUserScopedWorkspaceSnapshot(db, { ...people[who], businessId: BIZ }, { includeWorkTasks: true });
const servers: FakeModelServer[] = [];
async function aiAnswering(...turns: FakeAnswer[]) {
  let index = 0;
  const server = await startFakeModelServer(() => turns[Math.min(index++, turns.length - 1)]);
  servers.push(server);
  const chat: LocalAiEndpoint = { baseUrl: server.baseUrl, apiKey: 'local', model: 'qwen', isOllama: true, declared: true, tools: true };
  return localAiFrom({ chat, vision: null, hear: null, speak: null, missingChoices: [] })!;
}

beforeAll(() => {
  initDatabase();
  db.prepare("UPDATE parties SET assigned_salesperson_id = 'usr_sales' WHERE business_id = ? AND id = 'pty_rezaei'").run(BIZ);
});
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});
afterAll(() => {
  db.prepare("UPDATE parties SET assigned_salesperson_id = NULL WHERE business_id = ? AND id = 'pty_rezaei'").run(BIZ);
});

describe('replies that carry their evidence', () => {
  it('puts the figures of the financial answer in a table of integer rial, and gives a refused person none', async () => {
    const res = await runBusinessAgent({ question: 'خلاصه مالی را بگو', snapshot: snapshotOf('owner'), session: people.owner, ai: null });
    const table = res.evidence?.find((part) => part.kind === 'table') as ReplyTablePart;
    expect(table.columns.map((column) => column.format)).toEqual(['text', 'money']);
    expect(table.rows.length).toBeGreaterThanOrEqual(4);
    for (const row of table.rows) expect(Number.isSafeInteger(row.amount)).toBe(true);
    expect(table.rows.find((row) => row.label === 'نقد و بانک')!.amount).toBe(1_139_600_000);

    const refused = await runBusinessAgent({ question: 'خلاصه مالی را بگو', snapshot: snapshotOf('sales'), session: people.sales, ai: null });
    expect(refused.reply).toContain('مجاز نیست');
    expect(refused.evidence).toBeUndefined();
  });

  it('shows the business overview with the count of each kind of document as a series', async () => {
    const res = await runBusinessAgent({ question: 'وضعیت کلی', snapshot: snapshotOf('owner'), session: people.owner, ai: null });
    const series = res.evidence?.find((part) => part.kind === 'series');
    expect(series).toMatchObject({ unit: 'count' });
    expect((series as { points: Array<{ label: string; value: number }> }).points).toContainEqual({ label: 'فاکتور فروش', value: 3 });
  });

  it('lists the invoices a search found as source documents, inside what the person may see', async () => {
    const turns = () => [chatAnswer('', [{ id: 'c1', name: 'query_invoices', args: { status: 'confirmed' } }]), chatAnswer('فاکتورها پیدا شد.')];
    const forOwner = await runBusinessAgent({ question: 'فاکتورهای تأییدشده', snapshot: snapshotOf('owner'), session: people.owner, ai: await aiAnswering(...turns()) });
    const all = forOwner.evidence?.find((part) => part.kind === 'documents') as ReplyDocumentsPart;
    // Every posted invoice the owner sees, however many the working demo database holds today.
    const posted = snapshotOf('owner').invoices.filter((invoice) => invoice.status === 'confirmed').map((invoice) => invoice.id);
    expect(posted).toEqual(expect.arrayContaining(['inv_1001', 'inv_1002', 'inv_1003', 'inv_1004']));
    expect(all.totalCount).toBe(posted.length);
    expect(posted).toEqual(expect.arrayContaining(all.documents.map((d) => d.id)));
    expect(all.documents.map((d) => d.id)).toContain('inv_1004');
    expect(all.documents.find((d) => d.id === 'inv_1004')).toMatchObject({ kind: 'invoice', target: { section: 'business', subTab: 'purchases' } });
    expect(all.documents.every((d) => Number.isSafeInteger(d.amountRial) && /^\d{4}-\d{2}-\d{2}$/.test(d.dateIso ?? ''))).toBe(true);

    const forSales = await runBusinessAgent({ question: 'فاکتورهای تأییدشده', snapshot: snapshotOf('sales'), session: people.sales, ai: await aiAnswering(...turns()) });
    const own = forSales.evidence?.find((part) => part.kind === 'documents') as ReplyDocumentsPart;
    expect(own.documents.map((d) => d.id)).toEqual(['inv_1001']);
  });

  it('drops the evidence a model run had gathered when the rules have to answer instead', async () => {
    const ai = await aiAnswering(chatAnswer('', [{ id: 'c1', name: 'get_trial_balance', args: {} }]), { status: 500, json: { error: 'boom' } });
    const res = await runBusinessAgent({ question: 'حساب آقای رضایی را بگو', snapshot: snapshotOf('owner'), session: people.owner, ai });
    expect(res.aiStatus).toMatchObject({ fallbackUsed: true });
    expect(res.toolsUsed).toEqual(['search_parties']);
    expect((res.evidence ?? []).some((part) => part.title === 'تراز آزمایشی')).toBe(false);
  });
});
