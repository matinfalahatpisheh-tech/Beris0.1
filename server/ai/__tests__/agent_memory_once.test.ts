import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSnapshot } from '../../../src/types/workspace.ts';
import { db, initDatabase } from '../../db.ts';
import { runBusinessAgent } from '../agent.ts';
import type { LocalAiEndpoint } from '../localModels.ts';
import { localAiFrom } from '../sources.ts';
import { chatAnswer, type FakeAnswer, type FakeModelServer, startFakeModelServer } from './fakeModelServer.ts';

const BIZ = `biz_memory_once_${Date.now()}`;
const owner = { userId: `${BIZ}_owner`, role: 'owner' as const, name: 'مالک' };

function makeSnapshot(): WorkspaceSnapshot {
  return {
    business: { id: BIZ, name: 'تست', tradeSegment: 'general', settings: {} },
    authContext: { permissions: ['sales.customer.read', 'sales.invoice.create'] },
    parties: [{ id: 'p1', businessId: BIZ, name: 'آقای رضایی', type: 'customer' }],
    products: [{ id: 'pr1', name: 'شیر', sku: 'S1', unit: 'عدد', stockQty: 10, minStockThreshold: 1, unitPriceRial: 1000, costPriceRial: 500 }],
    invoices: [], checks: [], expenses: [], batches: [], warehouses: [],
    journalEntries: [], reviewQueue: [], aiMemories: [], workTasks: [],
  } as unknown as WorkspaceSnapshot;
}

const servers: FakeModelServer[] = [];
async function aiAnswering(...turns: FakeAnswer[]) {
  let index = 0;
  const server = await startFakeModelServer(() => turns[Math.min(index++, turns.length - 1)]);
  servers.push(server);
  const chat: LocalAiEndpoint = { baseUrl: server.baseUrl, apiKey: 'local', model: 'qwen', isOllama: true, declared: true, tools: true };
  return localAiFrom({ chat, vision: null, hear: null, speak: null, missingChoices: [] })!;
}
const count = (table: string) =>
  (db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE business_id = ?`).get(BIZ) as { c: number }).c;

beforeAll(() => {
  initDatabase();
  db.prepare("INSERT OR IGNORE INTO businesses (id, name, trade_segment, owner_name, settings_json, created_at) VALUES (?, 'تست', 'general', 'مالک', '{}', '2026-01-01')").run(BIZ);
  db.prepare("INSERT OR IGNORE INTO users (id, business_id, name, phone_or_email, role, password_hash, created_at) VALUES (?, ?, 'مالک', ?, 'owner', 'x', '2026-01-01')").run(owner.userId, BIZ, owner.userId);
});
afterEach(async () => {
  vi.restoreAllMocks();
  db.prepare('DELETE FROM ai_memories WHERE business_id = ?').run(BIZ);
  db.prepare('DELETE FROM ai_user_memories WHERE business_id = ?').run(BIZ);
  await Promise.all(servers.splice(0).map((server) => server.close()));
});
afterAll(() => {
  db.prepare('DELETE FROM users WHERE business_id = ?').run(BIZ);
  db.prepare('DELETE FROM businesses WHERE id = ?').run(BIZ);
});

describe('one request to remember, when the model stops half-way and the built-in rules take over', () => {
  it('keeps the rule the model already wrote to the business memory and does not write it again as a personal note', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const ai = await aiAnswering(
      chatAnswer('', [{ id: 'c1', name: 'save_business_memory', args: { title: 'مهلت نسیه', content: 'نسیه بیشتر از ۳۰ روز نمی‌دهیم', scope: 'policy' } }]),
      { status: 500, json: { error: 'boom' } }
    );
    const res = await runBusinessAgent({ question: 'به خاطر بسپار که نسیه بیشتر از ۳۰ روز نمی‌دهیم', snapshot: makeSnapshot(), session: owner, ai });
    expect(res.aiStatus).toMatchObject({ fallbackUsed: true });
    expect(count('ai_memories')).toBe(1);
    expect(count('ai_user_memories')).toBe(0);
    expect(res.reply).toContain('حافظه کسب‌وکار');
    expect(res.memorySaved?.title).toBe('مهلت نسیه');
  });

  it('keeps one personal note when the model wrote it before it stopped', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const ai = await aiAnswering(
      chatAnswer('', [{ id: 'c1', name: 'save_user_memory', args: { title: 'گزارش کوتاه', content: 'گزارش‌ها را کوتاه بنویس', memoryType: 'preference' } }]),
      { status: 500, json: { error: 'boom' } }
    );
    await runBusinessAgent({ question: 'به خاطر بسپار که گزارش‌ها را کوتاه بنویسی', snapshot: makeSnapshot(), session: owner, ai });
    expect(count('ai_user_memories')).toBe(1);
  });
});

describe('a draft the assistant prepares', () => {
  it('carries its own identity, so saving it a second time can be recognised', async () => {
    const prepare = chatAnswer('', [{ id: 'c1', name: 'prepare_document_draft', args: { invoiceType: 'sale', partyName: 'رضایی', items: [{ productName: 'شیر', qty: 2 }] } }]);
    const first = await runBusinessAgent({ question: 'برای رضایی ۲ شیر فاکتور کن', snapshot: makeSnapshot(), session: owner, ai: await aiAnswering(prepare, chatAnswer('آماده شد.')) });
    const second = await runBusinessAgent({ question: 'برای رضایی ۲ شیر فاکتور کن', snapshot: makeSnapshot(), session: owner, ai: await aiAnswering(prepare, chatAnswer('آماده شد.')) });
    // If the fake model did not answer, this says why, instead of a bare "undefined" below.
    expect(first.aiStatus).toMatchObject({ fallbackUsed: false });
    expect(second.aiStatus).toMatchObject({ fallbackUsed: false });
    expect(first.preparedDraft?.draftId).toMatch(/^agd_.{8,}/);
    expect(second.preparedDraft?.draftId).toMatch(/^agd_.{8,}/);
    expect(second.preparedDraft?.draftId).not.toBe(first.preparedDraft?.draftId);
  });
});
