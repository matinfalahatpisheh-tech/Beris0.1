import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { UserRole } from '../../../src/engine/types.ts';
import { db, initDatabase } from '../../db.ts';
import { getUserScopedWorkspaceSnapshot } from '../../services/workspaceScopeService.ts';
import { runBusinessAgent } from '../agent.ts';
import { ANALYSIS_TOOL_NAMES, runAnalysisTool } from '../analysisTools.ts';
import { findUnsupportedFigures } from '../figureCheck.ts';
import type { LocalAiEndpoint } from '../localModels.ts';
import { localAiFrom } from '../sources.ts';
import { chatAnswer, type FakeAnswer, type FakeModelServer, startFakeModelServer } from './fakeModelServer.ts';

/** What a tool handed the model: money as integer rial, and the same amounts written out in toman. */
const toolResult = JSON.stringify({
  asOfIso: '2026-12-20',
  cashAndBankRial: 1_139_600_000,
  receivablesRial: 211_000_000,
  smallDebtRial: 25_000_000,
  itemCount: 1250,
  replyFa: 'نقد و بانک ۱۱۳٬۹۶۰٬۰۰۰ تومان است.',
  invoices: [{ id: 'inv_1001', number: 'F-1001', dateIso: '2026-12-19', totalRial: 161_000_000 }],
  party: { name: 'فروشگاه سپهر', phone: '09121000001' },
});
const unsupported = (reply: string, support: string[] = [toolResult]) => findUnsupportedFigures({ reply, support });

describe('figures in a model answer that the tool results back are left alone', () => {
  it.each([
    ['the toman of a rial amount, in Persian digits', 'نقد و بانک شما ۱۱۳٬۹۶۰٬۰۰۰ تومان است.'],
    ['the rial amount itself', 'نقد و بانک ۱٬۱۳۹٬۶۰۰٬۰۰۰ ریال است.'],
    ['Latin digits with commas', 'Cash and bank is 113,960,000 Toman.'],
    ['no thousands separator at all', 'مطالبات ۲۱۱۰۰۰۰۰ تومان است.'],
    ['the Persian comma as a separator', 'مطالبات ۲۱،۱۰۰،۰۰۰ تومان است.'],
    ['a figure rounded to millions', 'نقد و بانک حدود ۱۱۴ میلیون تومان است.'],
    ['a figure cut to millions', 'نقد و بانک بیش از ۱۱۳ میلیون تومان است.'],
    ['a decimal of millions', 'نقد و بانک ۱۱۳٫۹۶ میلیون تومان است.'],
    ['a decimal written with a slash', 'نقد و بانک ۱۱۳/۹۶ میلیون تومان است.'],
    ['millions and thousands said together', 'بدهی کوچک ۲ میلیون و ۵۰۰ هزار تومان است.'],
    ['a billion in rial', 'نقد و بانک نزدیک ۱٫۱۴ میلیارد ریال است.'],
    ['a rounded plain figure', 'نقد و بانک حدود ۱۱۴٬۰۰۰٬۰۰۰ تومان است.'],
    ['a count a tool returned', 'در انبار ۱٬۲۵۰ قلم کالا دارید.'],
    ['a document number a tool returned', 'فاکتور F-1001 و فاکتور ۱۰۰۱ را ببینید.'],
  ])('%s', (_name, reply) => {
    expect(unsupported(reply)).toEqual([]);
  });

  it.each([
    ['a Jalali date', 'تا تاریخ ۱۴۰۵/۰۹/۲۸ چیزی ثبت نشده است.'],
    ['an ISO date', 'The last invoice is dated 2026-12-19.'],
    ['a year', 'در سال ۱۴۰۵ فروش بهتر بود و در ۲۰۲۶ هم ادامه دارد.'],
    ['a mobile number', 'با شمارهٔ ۰۹۱۲۳۴۵۶۷۸۹ تماس بگیرید.'],
    ['a landline', 'تلفن دفتر ۰۲۱-۸۸۷۷۶۶۵۵ است.'],
    ['a document number no tool returned', 'سند شمارهٔ ۴۵۲۱ و حوالهٔ HV-20931 و فاکتور ۷۷۱۲ را باز کنید.'],
    ['a cheque serial', 'چک ۱۲۳۴۵۶۷۸۹۰۱۲۳۴۵۶ را پیگیری کنید.'],
    ['a percentage and a small count', 'سهم این مشتری ۴۰٪ است و ۳ فاکتور دارد؛ ۱۲ درصد رشد.'],
    ['a time', 'ساعت ۱۴:۳۰ جلسه است.'],
  ])('%s is not a money figure', (_name, reply) => {
    expect(unsupported(reply)).toEqual([]);
  });

  it('accepts a figure the person wrote in the question, and one from the prompt the model was given', () => {
    const reply = 'با وام ۲۰۰ میلیون تومانی و سقف ۱۵٬۰۰۰٬۰۰۰ تومان می‌شود ادامه داد.';
    expect(unsupported(reply)).toEqual(['۲۰۰ میلیون تومان', '۱۵٬۰۰۰٬۰۰۰ تومان']);
    expect(unsupported(reply, [toolResult, 'اگر ۲۰۰ میلیون تومان وام بگیرم چه می‌شود؟', 'سقف نسیه ۱۵ میلیون تومان است.'])).toEqual([]);
  });
});

describe('figures the tool results do not back are named', () => {
  it('names a made-up amount the way the model wrote it', () => {
    expect(unsupported('سود این ماه ۱۲٬۵۰۰٬۰۰۰ تومان بود.')).toEqual(['۱۲٬۵۰۰٬۰۰۰ تومان']);
    expect(unsupported('Profit this month was 12,500,000 Toman.')).toEqual(['12,500,000 Toman']);
    expect(unsupported('سود این ماه ۱۲۵۰۰۰۰۰ بود.')).toEqual(['۱۲۵۰۰۰۰۰']);
  });

  it('catches two digits swapped in a real figure', () => {
    expect(unsupported('نقد و بانک ۱۱۳٬۶۹۰٬۰۰۰ تومان است.')).toEqual(['۱۱۳٬۶۹۰٬۰۰۰ تومان']);
  });

  it('catches a rial amount said in toman, which is ten times the recorded figure', () => {
    expect(unsupported('نقد و بانک ۱٬۱۳۹٬۶۰۰٬۰۰۰ تومان است.')).toEqual(['۱٬۱۳۹٬۶۰۰٬۰۰۰ تومان']);
  });

  it('does not take a round figure far from every result as a rounding', () => {
    expect(unsupported('نقد و بانک حدود ۲۵۰ میلیون تومان است.')).toEqual(['۲۵۰ میلیون تومان']);
    expect(unsupported('نقد و بانک حدود ۱۲۰ میلیون تومان است.')).toEqual(['۱۲۰ میلیون تومان']);
    expect(unsupported('نقد و بانک ۲ میلیارد تومان است.')).toEqual(['۲ میلیارد تومان']);
  });

  it('names a sum the model worked out itself: it is not in the recorded data', () => {
    // 113,960,000 + 21,100,000
    expect(unsupported('جمع نقد و مطالبات ۱۳۵٬۰۶۰٬۰۰۰ تومان می‌شود.')).toEqual(['۱۳۵٬۰۶۰٬۰۰۰ تومان']);
  });

  it('checks an amount that follows a word such as cheque or invoice when it is written as money', () => {
    expect(unsupported('چک ۵۰٬۰۰۰٬۰۰۰ تومانی برگشت خورده است.')).toEqual(['۵۰٬۰۰۰٬۰۰۰ تومان']);
    expect(unsupported('مبلغ فاکتور ۹٬۹۹۹٬۰۰۰ است.')).toEqual(['۹٬۹۹۹٬۰۰۰']);
  });

  it('names each figure once, three at most, and leaves the supported ones out', () => {
    const reply =
      'نقد ۱۱۳٬۹۶۰٬۰۰۰ تومان، سود ۱۲٬۵۰۰٬۰۰۰ تومان، هزینه ۳٬۳۳۳٬۰۰۰ تومان، باز هم سود ۱۲٬۵۰۰٬۰۰۰ تومان، خرید ۴٬۴۴۴٬۰۰۰ تومان و مالیات ۵٬۵۵۵٬۰۰۰ تومان.';
    expect(unsupported(reply)).toEqual(['۱۲٬۵۰۰٬۰۰۰ تومان', '۳٬۳۳۳٬۰۰۰ تومان', '۴٬۴۴۴٬۰۰۰ تومان']);
  });

  it('has nothing to say about an answer with no figures, or with no text', () => {
    expect(unsupported('همه چیز مرتب است.')).toEqual([]);
    expect(unsupported('')).toEqual([]);
  });
});

describe('the assistant marks a model answer whose figure is not in what the tools returned', () => {
  const BIZ = 'biz_bahar';
  const owner: { userId: string; role: UserRole; name: string } = { userId: 'usr_owner', role: 'owner', name: 'مالک' };
  const snapshot = () => getUserScopedWorkspaceSnapshot(db, { ...owner, businessId: BIZ }, { includeWorkTasks: true });
  const servers: FakeModelServer[] = [];
  async function aiAnswering(...turns: FakeAnswer[]) {
    let index = 0;
    const server = await startFakeModelServer(() => turns[Math.min(index++, turns.length - 1)]);
    servers.push(server);
    const chat: LocalAiEndpoint = { baseUrl: server.baseUrl, apiKey: 'local', model: 'qwen', isOllama: true, declared: true, tools: true };
    return localAiFrom({ chat, vision: null, hear: null, speak: null, missingChoices: [] })!;
  }
  const callSnapshot = chatAnswer('', [{ id: 'c1', name: 'get_financial_snapshot', args: {} }]);

  beforeAll(() => initDatabase());
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
  });

  it('says nothing when the model repeats the figure the tool gave', async () => {
    const ai = await aiAnswering(callSnapshot, chatAnswer('نقد و بانک شما ۱۱۳٬۹۶۰٬۰۰۰ تومان است.'));
    const res = await runBusinessAgent({ question: 'نقد و بانک چقدر است؟', snapshot: snapshot(), session: owner, ai });
    expect(res.toolsUsed).toEqual(['get_financial_snapshot']);
    expect(res.figureCaution).toBeUndefined();
  });

  it('names the figure when the model writes one no tool returned', async () => {
    const ai = await aiAnswering(callSnapshot, chatAnswer('نقد و بانک شما ۱۱۳٬۹۶۰٬۰۰۰ تومان و سود ماه ۸۷٬۶۵۴٬۰۰۰ تومان است.'));
    const res = await runBusinessAgent({ question: 'نقد و بانک و سود چقدر است؟', snapshot: snapshot(), session: owner, ai });
    expect(res.figureCaution).toEqual({ figures: ['۸۷٬۶۵۴٬۰۰۰ تومان'] });
    // The answer itself is not rewritten: the person sees what the model said, and the caution beside it.
    expect(res.reply).toContain('۸۷٬۶۵۴٬۰۰۰');
  });

  it('names a figure in an answer the model gave without calling any tool', async () => {
    const ai = await aiAnswering(chatAnswer('فروش امسال ۹۸۷٬۶۵۴٬۰۰۰ تومان بود.'));
    const res = await runBusinessAgent({ question: 'فروش امسال؟', snapshot: snapshot(), session: owner, ai });
    expect(res.figureCaution).toEqual({ figures: ['۹۸۷٬۶۵۴٬۰۰۰ تومان'] });
  });

  it('says nothing when a model repeats what a tool told it, whichever tool it was', async () => {
    for (const name of ANALYSIS_TOOL_NAMES) {
      const out = runAnalysisTool(name, {}, { db, snapshot: snapshot(), session: owner, todayIso: '2026-12-31' });
      expect(findUnsupportedFigures({ reply: out.replyFa, support: [JSON.stringify(out.result)] }), name).toEqual([]);
    }
    // The rules write each of these answers from one tool; a model that calls the same tool and says the same is not cautioned.
    const sameTool: Array<[string, string]> = [
      ['get_financial_snapshot', 'خلاصه مالی را بگو'],
      ['search_products_and_stock', 'کدام کالاها زیر نقطه سفارش هستند؟'],
      ['simulate_check_bounce', 'اگر چک برگشت بخورد چه می‌شود؟'],
      ['get_business_profile', 'وضعیت کلی'],
    ];
    for (const [tool, question] of sameTool) {
      const byRules = await runBusinessAgent({ question, snapshot: snapshot(), session: owner, ai: null });
      expect(byRules.toolsUsed, question).toEqual([tool]);
      const ai = await aiAnswering(chatAnswer('', [{ id: 'c1', name: tool, args: {} }]), chatAnswer(byRules.reply));
      const res = await runBusinessAgent({ question, snapshot: snapshot(), session: owner, ai });
      expect(res.reply, tool).toBe(byRules.reply);
      expect(res.figureCaution, tool).toBeUndefined();
    }
  });

  it('never marks an answer the rules wrote', async () => {
    const res = await runBusinessAgent({ question: 'وضعیت نقدینگی و سود', snapshot: snapshot(), session: owner, ai: null });
    expect(res.reply).toMatch(/[۰-۹]{3}/);
    expect(res.figureCaution).toBeUndefined();
  });
});
