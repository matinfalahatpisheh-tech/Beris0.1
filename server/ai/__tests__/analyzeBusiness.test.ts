import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ReplyDocumentsPart, ReplySeriesPart } from '../../../src/engine/assistantReply.ts';
import type { UserRole } from '../../../src/engine/types.ts';
import type { WorkspaceSnapshot } from '../../../src/types/workspace.ts';
import { db, initDatabase } from '../../db.ts';
import { getUserScopedWorkspaceSnapshot } from '../../services/workspaceScopeService.ts';
import { runBusinessAgent } from '../agent.ts';
import { ANALYSIS_TOOL_NAMES, analysisToolAllowed, runAnalysisTool } from '../analysisTools.ts';

const BIZ = 'biz_bahar';
const TODAY = '2026-12-31';
const people: Record<string, { userId: string; role: UserRole; name: string }> = {
  owner: { userId: 'usr_owner', role: 'owner', name: 'مالک' },
  sales: { userId: 'usr_sales', role: 'salesperson', name: 'فروشنده' },
};
type Who = keyof typeof people;
const snapshotOf = (who: Who) => getUserScopedWorkspaceSnapshot(db, { ...people[who], businessId: BIZ }, { includeWorkTasks: true });
const ask = (who: Who, args: Record<string, unknown>, snapshot = snapshotOf(who)) =>
  runAnalysisTool('analyze_business', args, { db, snapshot, session: people[who], todayIso: TODAY });
type Answer = {
  answered: boolean;
  summary?: string;
  reason?: string;
  canAnswer?: string[];
  rows?: Array<{ label: string; value: number }>;
  total?: number;
};
const seriesOf = (parts: unknown[]) => parts.find((part) => (part as { kind: string }).kind === 'series') as ReplySeriesPart | undefined;
const documentsOf = (parts: unknown[]) => parts.find((part) => (part as { kind: string }).kind === 'documents') as ReplyDocumentsPart | undefined;
const noAccess = { business: { id: BIZ, name: 'تست', tradeSegment: 'general', settings: {} }, authContext: { permissions: [] } } as unknown as WorkspaceSnapshot;

const resetAssignment = () =>
  db.prepare("UPDATE parties SET assigned_salesperson_id = NULL WHERE business_id = ? AND id = 'pty_rezaei'").run(BIZ);

beforeAll(() => {
  initDatabase();
  db.prepare("UPDATE parties SET assigned_salesperson_id = 'usr_sales' WHERE business_id = ? AND id = 'pty_rezaei'").run(BIZ);
});
afterAll(resetAssignment);

describe('the assistant answers a business question with the engine behind «از داده‌ها بپرسید»', () => {
  it('is one of the analysis tools', () => {
    expect(ANALYSIS_TOOL_NAMES).toContain('analyze_business');
    expect(analysisToolAllowed('analyze_business', snapshotOf('owner'))).toBe(true);
    expect(analysisToolAllowed('analyze_business', noAccess)).toBe(false);
  });

  it('answers a ranking in one sentence, with bars and the documents the figure was read from', () => {
    const out = ask('owner', { question: 'بهترین مشتری‌ها' });
    const result = out.result as Answer;
    expect(result.answered).toBe(true);
    expect(result.rows!.length).toBeGreaterThanOrEqual(2);
    expect(out.replyFa).toContain(result.summary!);
    const bars = seriesOf(out.parts)!;
    expect(bars.unit).toBe('rial');
    expect(bars.points.map((point) => point.value)).toEqual(result.rows!.map((row) => row.value));
    expect(documentsOf(out.parts)!.documents.length).toBeGreaterThan(0);
    // Money is integer rial all the way.
    expect(result.rows!.every((row) => Number.isInteger(row.value))).toBe(true);
  });

  it('takes a query by its parts, so a model need not word a Persian sentence', () => {
    const byParts = ask('owner', { measure: 'sales', dimension: 'customer', period: 'all', limit: 2 }).result as Answer;
    expect(byParts.answered).toBe(true);
    expect(byParts.rows!.length).toBe(2);
    const worded = ask('owner', { question: 'بهترین مشتری‌ها' }).result as Answer;
    expect(byParts.rows![0]).toEqual(worded.rows![0]);
  });

  it('says what it cannot answer and what it can, without evidence', () => {
    for (const args of [{ question: 'حقوق کارکنان چقدر شد؟' }, { measure: 'nonsense' }, {}]) {
      const out = ask('owner', args);
      const result = out.result as Answer;
      expect(result.answered, JSON.stringify(args)).toBe(false);
      expect(result.reason!.length, JSON.stringify(args)).toBeGreaterThan(0);
      expect(out.parts, JSON.stringify(args)).toEqual([]);
    }
  });

  it('keeps a salesperson to their own customers and refuses what needs the whole business', () => {
    const own = ask('sales', { question: 'بهترین مشتری‌ها' });
    expect(JSON.stringify(own)).not.toContain('سپهر');
    const profit = ask('sales', { measure: 'operating_profit', period: 'this_month' });
    expect((profit.result as Answer).answered).toBe(false);
    expect(profit.parts).toEqual([]);
    const closed = ask('owner', { question: 'بهترین مشتری‌ها' }, noAccess);
    expect((closed.result as { unavailable?: boolean }).unavailable).toBe(true);
    expect(closed.parts).toEqual([]);
  });

  it('is how the rules path answers an analytic question, on a computer with no model', async () => {
    const breakdown = await runBusinessAgent({ question: 'فروش به تفکیک مشتری', snapshot: snapshotOf('owner'), session: people.owner, ai: null });
    expect(breakdown.toolsUsed).toEqual(['analyze_business']);
    expect(breakdown.evidence?.some((part) => part.kind === 'series')).toBe(true);

    // This used to be read as "repeat last month's invoice" because of the words «ماه قبل».
    const compare = await runBusinessAgent({ question: 'فروش این ماه در مقایسه با ماه قبل', snapshot: snapshotOf('owner'), session: people.owner, ai: null });
    expect(compare.toolsUsed).toEqual(['analyze_business']);
    expect(compare.preparedDraft).toBeUndefined();
  });

  it('leaves commands and lookups to their own rules', async () => {
    const cases: Array<[string, string]> = [
      ['فاکتور ماه قبل رو دوباره بزن', 'analyze_business'],
      ['یک فاکتور فروش برای آقای رضایی بزن', 'analyze_business'],
      ['تراز آزمایشی را نشان بده', 'analyze_business'],
      ['وضعیت کلی کسب‌وکار', 'analyze_business'],
    ];
    for (const [question, notThis] of cases) {
      const res = await runBusinessAgent({ question, snapshot: snapshotOf('owner'), session: people.owner, ai: null });
      expect(res.toolsUsed, question).not.toContain(notThis);
    }
  });

  it('falls back to the older rules when the engine cannot answer', async () => {
    // Payroll is not something the engine covers; the question still gets the older answer, not silence.
    const res = await runBusinessAgent({ question: 'حقوق کارکنان این ماه چقدر شد؟', snapshot: snapshotOf('owner'), session: people.owner, ai: null });
    expect(res.toolsUsed).not.toContain('analyze_business');
    expect(res.reply.length).toBeGreaterThan(0);
  });
});
