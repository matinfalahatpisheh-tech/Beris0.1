import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runBusinessAgent } from '../agent.ts';
import { clearAiRuntimeCooldown, getActiveFallbackCooldown } from '../config.ts';
import type { AiSource } from '../sources.ts';
import type { AgentStart, AgentToolResult, AgentTurn } from '../transport.ts';
import type { WorkspaceSnapshot } from '../../../src/types/workspace.ts';

function makeSnapshot(permissions: string[]): WorkspaceSnapshot {
  return {
    business: { id: 'biz_byok', name: 'تست', tradeSegment: 'general', settings: {} },
    authContext: { permissions },
    parties: [{ id: 'p1', businessId: 'biz_byok', name: 'آقای رضایی', type: 'customer' }],
    products: [],
    invoices: [],
    checks: [],
    expenses: [],
    batches: [],
    warehouses: [],
    journalEntries: [],
    reviewQueue: [],
    aiMemories: [],
    workTasks: [],
  } as unknown as WorkspaceSnapshot;
}

const session = { userId: 'u_byok', role: 'owner' as const, name: 'مالک' };

function sourceWith(turns: Array<AgentTurn | Error>, seen: { start?: AgentStart; results: AgentToolResult[][] }): AiSource {
  let index = 0;
  return {
    kind: 'user',
    vendor: 'anthropic',
    label: 'Anthropic Claude',
    model: 'claude-opus-5-6',
    provider: {} as never,
    transport: {
      label: 'Claude',
      modelId: 'claude-opus-5-6',
      generateJson: vi.fn(),
      listModels: vi.fn(),
      startAgent: (start: AgentStart) => {
        seen.start = start;
        return {
          send: async (results?: AgentToolResult[]) => {
            if (results) seen.results.push(results);
            const next = turns[index++];
            if (next instanceof Error) throw next;
            return next;
          },
        };
      },
    } as never,
  };
}

describe("the assistant on a person's own account", () => {
  beforeEach(() => {
    vi.stubEnv('GEMINI_API_KEY', '');
    clearAiRuntimeCooldown();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('runs the tools the model asks for on the server and returns its answer', async () => {
    const seen: { start?: AgentStart; results: AgentToolResult[][] } = { results: [] };
    const res = await runBusinessAgent({
      question: 'حساب آقای رضایی چقدر است؟',
      snapshot: makeSnapshot(['sales.customer.read']),
      session,
      aiSources: [
        sourceWith(
          [
            { text: '', calls: [{ id: 'c1', name: 'search_parties', args: { query: 'رضایی' } }] },
            { text: 'آقای رضایی بدهی ندارد.', calls: [] },
          ],
          seen
        ),
      ],
    });
    expect(res.reply).toBe('آقای رضایی بدهی ندارد.');
    expect(res.toolsUsed).toEqual(['search_parties']);
    expect(res.aiStatus).toMatchObject({ mode: 'online', source: 'user', fallbackUsed: false });
    expect(res.providerName).toContain('Claude');
    // The model was offered only the tools this person's permissions allow.
    const offered = (seen.start?.tools ?? []).map((tool) => tool.name);
    expect(offered).toContain('search_parties');
    expect(offered).not.toContain('get_financial_snapshot');
    expect(offered).not.toContain('save_user_memory');
    // The tool result went back to the model, and it is the server's own data.
    expect(seen.results[0][0]).toMatchObject({ callId: 'c1', name: 'search_parties' });
    expect(seen.results[0][0].result).toContain('رضایی');
  });

  it("falls back to the built-in rules when the account fails, without starting the shared service's cool-down", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const seen = { results: [] as AgentToolResult[][] };
    const res = await runBusinessAgent({
      question: 'حساب آقای رضایی را بگو',
      snapshot: makeSnapshot(['sales.customer.read']),
      session,
      aiSources: [sourceWith([Object.assign(new Error('bad key sk-test-FAKE-0000000000000000wxyz'), { status: 401 })], seen)],
    });
    expect(res.aiStatus).toMatchObject({ mode: 'local', fallbackUsed: true });
    expect(res.aiStatus?.reason).toContain('کلید پذیرفته نشد');
    expect(JSON.stringify(res)).not.toContain('sk-test-FAKE');
    expect(res.reply.length).toBeGreaterThan(0);
    expect(getActiveFallbackCooldown()).toBeNull();
  });

  it('does not call the account when the person chose the offline rules', async () => {
    const seen: { start?: AgentStart; results: AgentToolResult[][] } = { results: [] };
    const res = await runBusinessAgent({
      question: 'حساب آقای رضایی را بگو',
      snapshot: makeSnapshot(['sales.customer.read']),
      session,
      providerMode: 'local',
      aiSources: [sourceWith([{ text: 'x', calls: [] }], seen)],
    });
    expect(seen.start).toBeUndefined();
    expect(res.aiStatus?.mode).toBe('local');
  });
});
