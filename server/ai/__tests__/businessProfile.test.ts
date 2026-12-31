import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { tradeById } from '../../../src/engine/trades.ts';
import type { UserRole } from '../../../src/engine/types.ts';
import { toPersianDigits } from '../../../src/engine/persian.ts';
import { db, initDatabase } from '../../db.ts';
import { getUserScopedWorkspaceSnapshot } from '../../services/workspaceScopeService.ts';
import { runBusinessAgent } from '../agent.ts';
import { buildBusinessProfile, loadBusinessProfileExtras, renderBusinessProfile } from '../businessProfile.ts';
import type { LocalAiEndpoint } from '../localModels.ts';
import { localAiFrom } from '../sources.ts';
import { chatAnswer, type FakeModelServer, startFakeModelServer } from './fakeModelServer.ts';

const BIZ = 'biz_bahar';
const TODAY = '2026-12-31';
const people: Record<string, { userId: string; role: UserRole; name: string }> = {
  owner: { userId: 'usr_owner', role: 'owner', name: 'مالک' },
  accountant: { userId: 'usr_acc', role: 'accountant', name: 'حسابدار' },
  sales: { userId: 'usr_sales', role: 'salesperson', name: 'فروشنده' },
  warehouse: { userId: 'usr_wh', role: 'warehouse', name: 'انباردار' },
};
const snapshotOf = (who: keyof typeof people) =>
  getUserScopedWorkspaceSnapshot(db, { ...people[who], businessId: BIZ }, { includeWorkTasks: true });
const profileOf = (who: keyof typeof people) => {
  const snapshot = snapshotOf(who);
  return renderBusinessProfile(buildBusinessProfile(snapshot, loadBusinessProfileExtras(db, snapshot), TODAY));
};

const servers: FakeModelServer[] = [];
let officeAdded = false;

beforeAll(() => {
  initDatabase();
  // One customer of the demo business belongs to the salesperson; the other two stay with nobody.
  db.prepare("UPDATE parties SET assigned_salesperson_id = 'usr_sales' WHERE business_id = ? AND id = 'pty_rezaei'").run(BIZ);
  if (!db.prepare("SELECT 1 FROM offices WHERE id = 'ofc_profile_test'").get()) {
    db.prepare("INSERT INTO offices (id, business_id, name, location, activities, created_at) VALUES ('ofc_profile_test', ?, 'دفتر مرکزی', 'تهران', 'فروش', '2026-01-01')").run(BIZ);
    officeAdded = true;
  }
});
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});
afterAll(() => {
  db.prepare("UPDATE parties SET assigned_salesperson_id = NULL WHERE business_id = ? AND id = 'pty_rezaei'").run(BIZ);
  if (officeAdded) db.prepare("DELETE FROM offices WHERE id = 'ofc_profile_test'").run();
});

describe('the business profile the assistant always has', () => {
  it('tells the owner what the business is, its shape, how much is recorded and from when to when', () => {
    const text = profileOf('owner');
    expect(text).toContain('پخش و فروشگاه لبنیات بهار');
    // The trade is the one recorded for the business, in words: a fresh demo is a dairy distributor, and the
    // demo database kept in the repository has had its trade changed since.
    const business = snapshotOf('owner').business;
    const trade = tradeById(business.settings.trade?.id) ?? tradeById(business.tradeSegment);
    expect(trade?.fa ?? business.tradeSegment).toMatch(/پخش مواد غذایی/);
    expect(text).toContain(`صنف: ${trade?.fa ?? business.tradeSegment}`);
    expect(text).toContain('کالا و انبار');
    // Shape, as counts: one office, two warehouses, four people who sign in.
    expect(text).toMatch(/۱ دفتر/);
    expect(text).toMatch(/۲ انبار/);
    expect(text).toContain('مالک');
    // Coverage: how many posted sale and purchase invoices there are today, with the first and the last date.
    // Counted from the business itself: the demo database is a working copy and gains documents as it is used.
    const posted = snapshotOf('owner').invoices.filter((invoice) => invoice.status === 'confirmed' && (invoice.docKind ?? 'invoice') === 'invoice');
    const sales = posted.filter((invoice) => invoice.type === 'sale').length;
    const purchases = posted.filter((invoice) => invoice.type === 'purchase').length;
    expect(sales).toBeGreaterThan(0);
    expect(purchases).toBeGreaterThan(0);
    expect(text).toContain(`${toPersianDigits(sales)} فاکتور فروش`);
    expect(text).toContain(`${toPersianDigits(purchases)} فاکتور خرید`);
    expect(text).toContain('۱۴۰۵');
    // Headline figures are dated.
    expect(text).toContain('نقد و بانک');
    expect(text).toContain('سود عملیاتی');
    expect(text.length).toBeLessThanOrEqual(1500);
  });

  it('gives a salesperson no cash, profit or cost, and none of the customers of somebody else', () => {
    const text = profileOf('sales');
    expect(text).toContain('پخش و فروشگاه لبنیات بهار');
    expect(text).not.toContain('نقد و بانک');
    expect(text).not.toContain('سود');
    expect(text).not.toContain('دفتر');
    // Their own customer counts; the other two customers and both suppliers do not.
    expect(text).toMatch(/۱ مشتری/);
    expect(text).not.toContain('محمدی');
    expect(text).not.toContain('سپهر');
    expect(text).not.toContain('تأمین‌کننده');
    const profile = buildBusinessProfile(snapshotOf('sales'), loadBusinessProfileExtras(db, snapshotOf('sales')), TODAY);
    expect(profile.headline).toBeNull();
    expect(profile.shape.offices).toBeNull();
  });

  it('gives the warehouse role stock and suppliers only: no customers, no money', () => {
    const profile = buildBusinessProfile(snapshotOf('warehouse'), loadBusinessProfileExtras(db, snapshotOf('warehouse')), TODAY);
    expect(profile.headline).toBeNull();
    expect(profile.customers).toBeNull();
    expect(profile.sells?.goodsCount).toBe(6);
    const text = renderBusinessProfile(profile);
    expect(text).not.toContain('تومان');
    expect(text).not.toContain('مشتری');
  });

  it('shows the accountant the same headline figures the financial tool reports', async () => {
    const snapshot = snapshotOf('accountant');
    const profile = buildBusinessProfile(snapshot, loadBusinessProfileExtras(db, snapshot));
    const viaRules = await runBusinessAgent({ question: 'خلاصه مالی', snapshot, session: people.accountant, ai: null });
    expect(profile.headline).not.toBeNull();
    expect(viaRules.reply).toContain(profile.headline!.cashAndBankText);
    expect(viaRules.reply).toContain(profile.headline!.operatingProfitText);
    // The office count belongs to the owner alone.
    expect(profile.shape.offices).toBeNull();
  });

  it('stays readable for a snapshot that carries almost nothing', () => {
    const bare = { business: { id: 'x', name: 'تست', tradeSegment: 'general', settings: {} }, authContext: { permissions: [] } } as never;
    const text = renderBusinessProfile(buildBusinessProfile(bare, {}, TODAY));
    expect(text).toContain('تست');
    expect(text).not.toContain('undefined');
    expect(text).not.toContain('NaN');
  });
});

describe('the profile inside a conversation', () => {
  it('is in the prompt the model receives, scoped to the person asking', async () => {
    const server = await startFakeModelServer(() => chatAnswer('باشد.'));
    servers.push(server);
    const chat: LocalAiEndpoint = { baseUrl: server.baseUrl, apiKey: 'local', model: 'qwen', isOllama: true, declared: true, tools: true };
    const ai = localAiFrom({ chat, vision: null, hear: null, speak: null, missingChoices: [] })!;
    const systemOf = async (who: keyof typeof people) => {
      await runBusinessAgent({ question: 'سلام، چه خبر؟', snapshot: snapshotOf(who), session: people[who], ai });
      const messages = server.chats().at(-1)!.json!.messages as Array<{ role: string; content: string }>;
      return messages.find((message) => message.role === 'system')!.content;
    };
    const forOwner = await systemOf('owner');
    expect(forOwner).toContain("شناخت کسب‌وکار (از سندهای ثبت‌شده");
    expect(forOwner).toMatch(/۳ فاکتور فروش/);
    expect(forOwner).toContain('نقد و بانک');
    const forSales = await systemOf('sales');
    expect(forSales).toContain("شناخت کسب‌وکار (از سندهای ثبت‌شده");
    expect(forSales).not.toContain('نقد و بانک');
    expect(forSales).not.toContain('محمدی');
  });

  it('answers «کسب‌وکار من را چطور می‌بینی؟» from the same profile when no model is connected', async () => {
    for (const question of ['کسب‌وکار من را چطور می‌بینی؟', 'وضعیت کلی', 'یک نمای کلی از کسب و کارم بده']) {
      const res = await runBusinessAgent({ question, snapshot: snapshotOf('owner'), session: people.owner, ai: null });
      expect(res.toolsUsed, question).toEqual(['get_business_profile']);
      expect(res.reply, question).toContain('پخش و فروشگاه لبنیات بهار');
      expect(res.reply, question).toMatch(/۳ فاکتور فروش/);
      expect(res.reply, question).toContain('نقد و بانک');
    }
    const forSales = await runBusinessAgent({ question: 'وضعیت کلی', snapshot: snapshotOf('sales'), session: people.sales, ai: null });
    expect(forSales.toolsUsed).toEqual(['get_business_profile']);
    expect(forSales.reply).not.toContain('نقد و بانک');
    expect(forSales.reply).not.toContain('سپهر');
    expect(forSales.reply).toMatch(/۱ مشتری/);
  });
});
