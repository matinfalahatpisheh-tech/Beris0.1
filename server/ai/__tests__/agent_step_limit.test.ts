import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSnapshot } from '../../../src/types/workspace.ts';
import { db, initDatabase } from '../../db.ts';
import { runBusinessAgent } from '../agent.ts';
import type { LocalAiEndpoint } from '../localModels.ts';
import { localAiFrom } from '../sources.ts';
import { chatAnswer, type FakeAnswer, type FakeModelServer, type SeenRequest, startFakeModelServer } from './fakeModelServer.ts';

const BIZ = 'biz_agent_steps';
const session = { userId: 'u_agent_steps', role: 'owner' as const, name: 'مالک' };

function makeSnapshot(): WorkspaceSnapshot {
  return {
    business: { id: BIZ, name: 'تست', tradeSegment: 'general', settings: {} },
    authContext: { permissions: ['sales.customer.read'] },
    parties: [{ id: 'p1', businessId: BIZ, name: 'آقای رضایی', type: 'customer' }],
    products: [], invoices: [], checks: [], expenses: [], batches: [], warehouses: [],
    journalEntries: [], reviewQueue: [], aiMemories: [], workTasks: [],
  } as unknown as WorkspaceSnapshot;
}

const servers: FakeModelServer[] = [];
async function aiAnswering(answer: (request: SeenRequest) => FakeAnswer) {
  const server = await startFakeModelServer(answer);
  servers.push(server);
  const chat: LocalAiEndpoint = { baseUrl: server.baseUrl, apiKey: 'local', model: 'qwen', isOllama: true, declared: true, tools: true };
  return { server, ai: localAiFrom({ chat, vision: null, hear: null, speak: null, missingChoices: [] })! };
}
const lookUp = () => chatAnswer('', [{ id: `c_${Math.random()}`, name: 'search_parties', args: { query: 'رضایی' } }]);
const offersTools = (request: SeenRequest) => Array.isArray(request.json?.tools) && (request.json!.tools as unknown[]).length > 0;

beforeAll(() => {
  initDatabase();
  db.prepare("INSERT OR IGNORE INTO businesses (id, name, trade_segment, owner_name, settings_json, created_at) VALUES (?, 'تست', 'general', 'مالک', '{}', '2026-01-01')").run(BIZ);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map((server) => server.close()));
});
afterAll(() => {
  db.prepare('DELETE FROM businesses WHERE id = ?').run(BIZ);
});

describe('a model that keeps asking for tools', () => {
  it('is asked once more, without tools, to answer from what it has, and that answer reaches the person', async () => {
    const { server, ai } = await aiAnswering((request) => (offersTools(request) ? lookUp() : chatAnswer('آقای رضایی بدهی ندارد.')));
    const res = await runBusinessAgent({ question: 'حساب آقای رضایی چقدر است؟', snapshot: makeSnapshot(), session, ai });
    expect(res.reply).toBe('آقای رضایی بدهی ندارد.');
    const last = server.chats().at(-1)!.json!;
    expect(last.tools ?? []).toHaveLength(0);
    // The results of the last tools it asked for are in front of it when it answers.
    const messages = last.messages as Array<{ role: string }>;
    expect(messages.filter((m) => m.role === 'tool').length).toBe(messages.filter((m) => m.role === 'assistant').length);
  });

  it('is not reported as a finished analysis when it never gives an answer', async () => {
    const { ai } = await aiAnswering(() => lookUp());
    const res = await runBusinessAgent({ question: 'حساب آقای رضایی چقدر است؟', snapshot: makeSnapshot(), session, ai });
    expect(res.reply).not.toContain('انجام شد');
    expect(res.reply).toContain('جواب');
    expect(res.reply).toContain('دوباره');
  });

  it('still tells the person about a draft it prepared, with the total Beris computed', async () => {
    const snapshot = {
      ...makeSnapshot(),
      authContext: { permissions: ['sales.invoice.create'] },
      products: [{ id: 'pr1', name: 'شیر', sku: 'S1', unit: 'عدد', stockQty: 10, minStockThreshold: 1, unitPriceRial: 1_000_000, costPriceRial: 500_000 }],
    } as unknown as WorkspaceSnapshot;
    let asked = 0;
    const { ai } = await aiAnswering(() =>
      asked++ === 0
        ? chatAnswer('', [{ id: 'c1', name: 'prepare_document_draft', args: { invoiceType: 'sale', partyName: 'رضایی', items: [{ productName: 'شیر', qty: 2 }] } }])
        : chatAnswer('')
    );
    const res = await runBusinessAgent({ question: 'برای رضایی ۲ شیر فاکتور کن', snapshot, session, ai });
    expect(res.preparedDraft?.grandTotalRial).toBeGreaterThan(0);
    expect(res.reply).toContain('پیش‌نویس');
    expect(res.reply).toContain('رضایی');
    expect(res.reply).toContain('تأیید');
  });

  it('is not reported as a finished analysis when it answers with nothing at all', async () => {
    const { ai } = await aiAnswering(() => chatAnswer(''));
    const res = await runBusinessAgent({ question: 'حساب آقای رضایی چقدر است؟', snapshot: makeSnapshot(), session, ai });
    expect(res.reply).not.toContain('انجام شد');
    expect(res.reply).toContain('دوباره');
  });
});
