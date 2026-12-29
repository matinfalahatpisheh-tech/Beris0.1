import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { runBusinessAgent } from '../agent.ts';
import type { LocalAiEndpoint } from '../localModels.ts';
import { localAiFrom } from '../sources.ts';
import type { WorkspaceSnapshot } from '../../../src/types/workspace.ts';
import { db, initDatabase } from '../../db.ts';
import { createBankAccountTx, importBankStatementsTx } from '../../services/treasuryService.ts';
import { chatAnswer, type FakeAnswer, type FakeModelServer, startFakeModelServer } from './fakeModelServer.ts';

const BIZ = 'biz_local_agent';
const session = { userId: 'u_local_agent', role: 'owner' as const, name: 'مالک' };
const actor = { ...session, businessId: BIZ };

function makeSnapshot(permissions: string[]): WorkspaceSnapshot {
  return {
    business: { id: BIZ, name: 'تست', tradeSegment: 'general', settings: {} },
    authContext: { permissions },
    parties: [{ id: 'p1', businessId: BIZ, name: 'آقای رضایی', type: 'customer' }],
    products: [], invoices: [], checks: [], expenses: [], batches: [], warehouses: [],
    journalEntries: [], reviewQueue: [], aiMemories: [], workTasks: [],
  } as unknown as WorkspaceSnapshot;
}

const servers: FakeModelServer[] = [];
async function aiAnswering(...turns: FakeAnswer[]) {
  let index = 0;
  const server = await startFakeModelServer(() => turns[Math.min(index++, turns.length - 1)]);
  servers.push(server);
  const chat: LocalAiEndpoint = { baseUrl: server.baseUrl, apiKey: 'local', model: 'qwen', isOllama: true, declared: true, tools: true };
  return { server, ai: localAiFrom({ chat, vision: null, hear: null, speak: null, missingChoices: [] })! };
}
const offered = (server: FakeModelServer) =>
  ((server.chats()[0].json!.tools ?? []) as Array<{ function: { name: string } }>).map((tool) => tool.function.name);
const toolResult = (server: FakeModelServer) => {
  const messages = server.chats()[1].json!.messages as Array<{ role: string; content: string }>;
  return messages.find((message) => message.role === 'tool')!.content;
};

beforeAll(() => {
  initDatabase();
  db.prepare("INSERT OR IGNORE INTO businesses (id, name, trade_segment, owner_name, settings_json, created_at) VALUES (?, 'تست', 'general', 'مالک', '{}', '2026-01-01')").run(BIZ);
  db.prepare("INSERT OR IGNORE INTO users (id, business_id, name, phone_or_email, role, password_hash, created_at) VALUES (?, ?, 'مالک', '0999', 'owner', 'x', '2026-01-01')").run(session.userId, BIZ);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map((server) => server.close()));
});
afterAll(() => {
  for (const table of ['bank_statements', 'bank_accounts', 'settlement_payments', 'ai_workbook_analyses']) db.prepare(`DELETE FROM ${table} WHERE business_id = ?`).run(BIZ);
  db.prepare('DELETE FROM users WHERE id = ?').run(session.userId);
});

describe('the assistant on the local model', () => {
  it('runs the tools the model asks for on the server and returns its answer', async () => {
    const { server, ai } = await aiAnswering(chatAnswer('', [{ id: 'c1', name: 'search_parties', args: { query: 'رضایی' } }]), chatAnswer('آقای رضایی بدهی ندارد.'));
    const res = await runBusinessAgent({ question: 'حساب آقای رضایی چقدر است؟', snapshot: makeSnapshot(['sales.customer.read']), session, ai });
    expect(res.reply).toBe('آقای رضایی بدهی ندارد.');
    expect(res.toolsUsed).toEqual(['search_parties']);
    expect(res.aiStatus).toMatchObject({ mode: 'online', source: 'server_local', fallbackUsed: false });
    expect(offered(server)).toContain('search_parties');
    expect(offered(server)).not.toContain('get_financial_snapshot');
    expect(offered(server)).not.toContain('preview_bank_reconciliation');
    expect(toolResult(server)).toContain('رضایی');
  });

  it('refuses a tool the model calls without being offered it', async () => {
    const { server, ai } = await aiAnswering(chatAnswer('', [{ id: 'c1', name: 'preview_bank_reconciliation', args: {} }]), chatAnswer('دسترسی ندارید.'));
    await runBusinessAgent({ question: 'مغایرت بانکی را بگیر', snapshot: makeSnapshot([]), session, ai });
    expect(toolResult(server)).toContain('unavailable');
  });

  it('answers from the built-in rules when the model fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { ai } = await aiAnswering({ status: 500, json: { error: 'boom' } });
    const res = await runBusinessAgent({ question: 'حساب آقای رضایی را بگو', snapshot: makeSnapshot(['sales.customer.read']), session, ai });
    expect(res.aiStatus).toMatchObject({ mode: 'local', fallbackUsed: true });
    expect(res.aiStatus?.reason).toContain('هوش مصنوعی بریس');
    expect(res.reply).toContain('رضایی');
  });

  it('does not ask the model when the person chose the built-in rules', async () => {
    const { server, ai } = await aiAnswering(chatAnswer('x'));
    const res = await runBusinessAgent({ question: 'حساب آقای رضایی را بگو', snapshot: makeSnapshot(['sales.customer.read']), session, providerMode: 'local', ai });
    expect(server.seen).toHaveLength(0);
    expect(res.aiStatus?.mode).toBe('local');
  });
});

describe('bank reconciliation through the assistant', () => {
  const allowed = ['finance.bank_reconciliation.manage'];
  const statuses = () => db.prepare('SELECT status, matched_payment_id FROM bank_statements WHERE business_id = ?').all(BIZ);

  beforeAll(() => {
    const account = createBankAccountTx(db, actor, { label: 'ملت' });
    db.prepare(
      `INSERT INTO settlement_payments (id, business_id, direction, party_id, party_name, date_iso, method, total_amount_rial, allocated_amount_rial,
        unallocated_amount_rial, reference_number, bank_account_label, instruments_json, status, notes, created_by_user_id, created_at_iso, updated_at_iso)
       VALUES ('pay_la', ?, 'receive', 'p1', 'آقای رضایی', '2026-12-10', 'bank_transfer', 25000000, 0, 25000000, 'TR9', '', '[]', 'posted', '', 'someone_else', '2026-12-10', '2026-12-10')`
    ).run(BIZ);
    importBankStatementsTx(db, actor, {
      bankAccountId: account.id,
      rows: [
        { txDateIso: '2026-12-10', direction: 'in', amountRial: 25_000_000, referenceNumber: 'TR9' },
        { txDateIso: '2026-12-11', direction: 'out', amountRial: 990 },
      ],
    });
  });

  it('gives the model a proposal with reasons, posts nothing, and points to the screen where a person accepts it', async () => {
    const before = statuses();
    const { server, ai } = await aiAnswering(chatAnswer('', [{ id: 'c1', name: 'preview_bank_reconciliation', args: {} }]), chatAnswer('یک مورد تطبیق دارد.'));
    const res = await runBusinessAgent({ question: 'مغایرت بانکی را بگیر', snapshot: makeSnapshot(allowed), session, ai });
    expect(offered(server)).toContain('preview_bank_reconciliation');
    const result = toolResult(server);
    expect(result).toContain('رضایی');
    expect(result).toContain('شماره پیگیری');
    expect(result).toContain('"postedNothing":true');
    expect(statuses()).toEqual(before);
    expect(res.suggestedActions[0]).toMatchObject({ targetSection: 'settings', targetSubTab: 'treasury' });
  });

  it('works on the built-in rules too', async () => {
    const before = statuses();
    const res = await runBusinessAgent({ question: 'مغایرت‌گیری بانکی را انجام بده', snapshot: makeSnapshot(allowed), session, ai: null });
    expect(res.toolsUsed).toEqual(['preview_bank_reconciliation']);
    expect(res.reply).toContain('۱');
    expect(res.reply).toContain('رضایی');
    expect(statuses()).toEqual(before);
    const refused = await runBusinessAgent({ question: 'مغایرت‌گیری بانکی را انجام بده', snapshot: makeSnapshot([]), session, ai: null });
    expect(refused.reply).toContain('مجاز نیست');
  });
});

describe('an uploaded Excel file through the assistant', () => {
  const save = (id: string, userId: string, name: string) =>
    db.prepare(
      `INSERT INTO ai_workbook_analyses (id, business_id, created_by_user_id, source_name, source_sha256, evidence_json, interpretation_json, provider_name, model_id, created_at_iso)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'p', 'm', '2026-12-20T00:00:00Z')`
    ).run(id, BIZ, userId, name, id, JSON.stringify({ sheetCount: 2, estimatedDataRows: 120, warnings: [], sheets: [] }),
      JSON.stringify({ summaryFa: `خلاصهٔ ${name}`, workbookPurpose: 'فروش', sheets: [{ sheetName: 'S', businessRole: 'فروش', rowMeaning: 'یک فروش' }], dataRisks: [], recommendedNextSteps: [], warnings: [] }));

  it("explains the person's own file and nobody else's", async () => {
    save('wba_mine', session.userId, 'mine.xlsx');
    save('wba_theirs', 'another', 'theirs.xlsx');
    const { server, ai } = await aiAnswering(chatAnswer('', [{ id: 'c1', name: 'get_uploaded_workbook', args: {} }]), chatAnswer('ok'));
    await runBusinessAgent({ question: 'فایل اکسلی که فرستادم چیست؟', snapshot: makeSnapshot([]), session, ai });
    expect(toolResult(server)).toContain('خلاصهٔ mine.xlsx');
    expect(toolResult(server)).not.toContain('theirs');
  });

  it('is only for the owner and the accountant, like the screen itself', async () => {
    const { server, ai } = await aiAnswering(chatAnswer('ok'));
    await runBusinessAgent({ question: 'فایل اکسل', snapshot: makeSnapshot([]), session: { ...session, role: 'salesperson' }, ai });
    expect(offered(server)).not.toContain('get_uploaded_workbook');
  });
});
