/**
 * What the assistant knows about the business before the first question: what it sells and to whom,
 * its shape, which capabilities are on, how much is recorded and from when to when, and, for people
 * who may see them, a few dated headline figures.
 *
 * Everything is read from the person's own scoped snapshot, so a salesperson's profile holds their
 * customers only and a role without the finance permission gets no money figure. Nothing here is
 * written by a model: the same text goes into the model's prompt and into the rules answer.
 */
import type { DatabaseSync } from 'node:sqlite';
import { isLowStock, isService } from '../../src/engine/inventory.ts';
import { roleLabelFa } from '../../src/engine/auditText.ts';
import { jalaliDateLabel, todayIsoDate } from '../../src/engine/jalali.ts';
import { sanitizeUntrustedDocumentText, toPersianDigits } from '../../src/engine/persian.ts';
import { CAPABILITIES, resolveCapabilities, tradeById } from '../../src/engine/trades.ts';
import type { WorkspaceSnapshot } from '../../src/types/workspace.ts';
import { buildBusinessAdvisorContext } from './advisorContext.ts';

/** The prompt carries this on every question, so it stays short. */
export const BUSINESS_PROFILE_MAX_CHARS = 1500;

export interface BusinessProfileExtras {
  /** Offices and branches of the stored structure; the owner's alone to know. */
  officeCount?: number | null;
  /** Staff placed in the structure during setup; the owner's alone to know. */
  staffCount?: number | null;
}

export interface BusinessProfile {
  businessName: string;
  tradeLabel: string;
  capabilities: string[];
  /** null: this person does not see the goods and services. */
  sells: { goodsCount: number; servicesCount: number; topItems: string[] } | null;
  /** null: this person does not see customers. `ownOnly` marks a salesperson's own customers. */
  customers: { count: number; ownOnly: boolean; groups: Array<{ label: string; count: number }> } | null;
  suppliers: { count: number } | null;
  shape: {
    offices: number | null;
    warehouses: number | null;
    staff: number | null;
    peopleByRole: Array<{ label: string; count: number }>;
  };
  coverage: {
    firstDateIso: string | null;
    lastDateIso: string | null;
    counts: Array<{ label: string; count: number }>;
  };
  /** null: no finance permission. The texts are the ones the financial tool reports. */
  headline: {
    asOfIso: string;
    cashAndBankText: string;
    operatingProfitText: string;
    receivables7dText: string;
    payables7dText: string;
  } | null;
  attention: Array<{ label: string; count: number }>;
}

const CUSTOMER_GROUP_FA: Record<string, string> = {
  hospital: 'بیمارستان',
  clinic: 'کلینیک',
  pharmacy: 'داروخانه',
  doctor_office: 'مطب',
  distributor: 'پخش',
  wholesale: 'عمده‌فروش',
  retail: 'خرده‌فروش',
};

/** A name typed by a person: read as data, shortened, never as an instruction. */
const safeName = (value: unknown, max = 40): string => sanitizeUntrustedDocumentText(String(value ?? '')).trim().slice(0, max);

/** Test snapshots, and old callers, may leave lists out; the profile reads them as empty. */
function withLists(snapshot: WorkspaceSnapshot): WorkspaceSnapshot {
  const lists = [
    'users', 'parties', 'products', 'warehouses', 'batches', 'invoices', 'checks', 'expenses',
    'journalEntries', 'reviewQueue', 'employees', 'inventoryMovements',
  ] as const;
  const filled = { ...snapshot } as Record<string, unknown>;
  for (const key of lists) if (!Array.isArray(filled[key])) filled[key] = [];
  return filled as unknown as WorkspaceSnapshot;
}

function tradeLabelOf(snapshot: WorkspaceSnapshot): string {
  const settings = snapshot.business.settings ?? {};
  const segment = String(snapshot.business.tradeSegment ?? '').trim();
  const trade = tradeById(settings.trade?.id) ?? tradeById(segment);
  if (trade && trade.id !== 'general') return trade.fa;
  // An older business stored its trade as the words the owner typed; a bare code is not shown to people.
  return /[\u0600-\u06ff]/.test(segment) ? safeName(segment, 60) : 'عمومی';
}

/** Counts from the stored structure that the scoped snapshot does not carry. Read for the owner only. */
export function loadBusinessProfileExtras(db: DatabaseSync, snapshot: WorkspaceSnapshot): BusinessProfileExtras {
  if (snapshot.authContext?.isOwnerOrAdmin !== true) return {};
  const businessId = snapshot.business.id;
  const count = (sql: string): number => Number((db.prepare(sql).get(businessId) as { c: number } | undefined)?.c ?? 0);
  return {
    officeCount: count('SELECT COUNT(*) AS c FROM offices WHERE business_id = ?'),
    staffCount: count('SELECT COUNT(*) AS c FROM structure_staff WHERE business_id = ?'),
  };
}

export function buildBusinessProfile(
  rawSnapshot: WorkspaceSnapshot,
  extras: BusinessProfileExtras = {},
  todayIso: string = todayIsoDate()
): BusinessProfile {
  const snapshot = withLists(rawSnapshot);
  const permissions = (snapshot.authContext?.permissions ?? []) as string[];
  const can = (...required: string[]) => required.some((permission) => permissions.includes(permission));
  const isOwner = snapshot.authContext?.isOwnerOrAdmin === true;
  const settings = snapshot.business.settings ?? {};

  const capabilityLabels = resolveCapabilities(settings).map(
    (id) => CAPABILITIES.find((capability) => capability.id === id)?.fa ?? ''
  ).filter(Boolean);

  const confirmed = snapshot.invoices.filter((invoice) => invoice.status === 'confirmed');
  const isPlainInvoice = (kind: string | undefined) => !kind || kind === 'invoice';

  // What it sells: the catalogue, and the items that brought in the most in the documents this person sees.
  let sells: BusinessProfile['sells'] = null;
  if (can('inventory.item.read')) {
    const revenueByItem = new Map<string, number>();
    for (const invoice of confirmed) {
      if (invoice.type !== 'sale' || !isPlainInvoice(invoice.docKind)) continue;
      for (const line of invoice.lines ?? []) {
        const name = safeName(line.description);
        if (name) revenueByItem.set(name, (revenueByItem.get(name) ?? 0) + (Number(line.netRial) || 0));
      }
    }
    const topItems = [...revenueByItem.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name]) => name);
    sells = {
      goodsCount: snapshot.products.filter((product) => !isService(product)).length,
      servicesCount: snapshot.products.filter(isService).length,
      topItems,
    };
  }

  let customers: BusinessProfile['customers'] = null;
  if (can('sales.customer.read')) {
    const list = snapshot.parties.filter((party) => party.type === 'customer' || party.type === 'both');
    const byGroup = new Map<string, number>();
    for (const party of list) {
      const label = CUSTOMER_GROUP_FA[String(party.customerGroup ?? '')];
      if (label) byGroup.set(label, (byGroup.get(label) ?? 0) + 1);
    }
    customers = {
      count: list.length,
      ownOnly: snapshot.authContext?.scopes?.customerScope === 'assigned_only',
      groups: [...byGroup.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([label, count]) => ({ label, count })),
    };
  }

  const suppliers = can('procurement.supplier.read')
    ? { count: snapshot.parties.filter((party) => party.type === 'supplier' || party.type === 'both').length }
    : null;

  const byRole = new Map<string, number>();
  for (const user of snapshot.users) {
    const label = roleLabelFa(String(user.role));
    byRole.set(label, (byRole.get(label) ?? 0) + 1);
  }

  // How much is recorded, and from when to when, in the documents this person sees.
  const count = (label: string, n: number) => ({ label, count: n });
  const counts = [
    count('فاکتور فروش', confirmed.filter((i) => i.type === 'sale' && isPlainInvoice(i.docKind)).length),
    count('فاکتور خرید', confirmed.filter((i) => i.type === 'purchase' && isPlainInvoice(i.docKind)).length),
    count('برگشتی', confirmed.filter((i) => i.type === 'sale_return' || i.type === 'purchase_return').length),
    count('پیش‌فاکتور یا سفارش', snapshot.invoices.filter((i) => !isPlainInvoice(i.docKind) && i.status !== 'reversed').length),
    count('پیش‌نویس', snapshot.invoices.filter((i) => i.status === 'draft' && isPlainInvoice(i.docKind)).length),
    count('چک', snapshot.checks.length),
    count('هزینه', snapshot.expenses.filter((e) => e.status === 'confirmed').length),
    count('سند حسابداری', snapshot.journalEntries.length),
  ].filter((entry) => entry.count > 0);
  const dates = [
    ...confirmed.map((invoice) => invoice.issueDateIso),
    ...snapshot.expenses.map((expense) => expense.dateIso),
    ...snapshot.journalEntries.map((entry) => entry.dateIso),
  ].filter((value): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)).sort();

  // Money, only for the finance permission. One source with the tools: the same engine functions.
  const facts = buildBusinessAdvisorContext(snapshot, todayIso);
  const headline = can('finance.reports.read')
    ? {
        asOfIso: todayIso,
        cashAndBankText: facts.cashAndBankTomanText,
        operatingProfitText: facts.operatingProfitText,
        receivables7dText: facts.receivables7dText,
        payables7dText: facts.payables7dText,
      }
    : null;

  const attention = [
    ...(can('finance.check.read', 'finance.reports.read')
      ? [count('چک برگشتی', facts.bouncedChecksCount), count('چک نزدیک سررسید', facts.dueSoonChecksCount)]
      : []),
    ...(can('inventory.item.read') ? [count('کالای رسیده به نقطهٔ سفارش', snapshot.products.filter(isLowStock).length)] : []),
    count('سند در صف بررسی', facts.pendingReviewsCount),
  ].filter((entry) => entry.count > 0);

  return {
    businessName: safeName(snapshot.business.name, 80),
    tradeLabel: tradeLabelOf(snapshot),
    capabilities: capabilityLabels,
    sells,
    customers,
    suppliers,
    shape: {
      offices: isOwner && typeof extras.officeCount === 'number' ? extras.officeCount : null,
      warehouses: can('inventory.item.read') ? snapshot.warehouses.length : null,
      staff: isOwner && typeof extras.staffCount === 'number' ? extras.staffCount : null,
      peopleByRole: [...byRole.entries()].map(([label, n]) => ({ label, count: n })),
    },
    coverage: { firstDateIso: dates[0] ?? null, lastDateIso: dates.at(-1) ?? null, counts },
    headline,
    attention,
  };
}

const n = (value: number): string => toPersianDigits(value);
const listOf = (entries: Array<{ label: string; count: number }>): string =>
  entries.map((entry) => `${n(entry.count)} ${entry.label}`).join('، ');

/** The profile as lines a person can read. Bounded: later detail is dropped before the text grows long. */
export function businessProfileLines(profile: BusinessProfile): string[] {
  const lines: string[] = [];
  lines.push(
    `«${profile.businessName}»، صنف: ${profile.tradeLabel}` +
      (profile.capabilities.length ? `؛ قابلیت‌های روشن: ${profile.capabilities.join('، ')}` : '') + '.'
  );
  if (profile.sells) {
    const parts = [
      profile.sells.goodsCount > 0 ? `${n(profile.sells.goodsCount)} کالا` : '',
      profile.sells.servicesCount > 0 ? `${n(profile.sells.servicesCount)} خدمت` : '',
    ].filter(Boolean);
    lines.push(
      'چه می‌فروشد: ' + (parts.length ? parts.join(' و ') : 'هنوز کالا یا خدمتی تعریف نشده') +
        (profile.sells.topItems.length ? `؛ پرفروش‌ترین‌ها: ${profile.sells.topItems.join('، ')}` : '') + '.'
    );
  }
  if (profile.customers) {
    const groups = profile.customers.groups.length ? ` (${listOf(profile.customers.groups)})` : '';
    lines.push(
      'به چه کسانی: ' + `${n(profile.customers.count)} مشتری` +
        (profile.customers.ownOnly ? ' که به همین کاربر سپرده شده' : '') + groups + '.'
    );
  }
  if (profile.suppliers) lines.push(`از چه کسانی می‌خرد: ${n(profile.suppliers.count)} تأمین‌کننده.`);

  const shape = [
    profile.shape.offices !== null && profile.shape.offices > 0 ? `${n(profile.shape.offices)} دفتر یا شعبه` : '',
    profile.shape.warehouses !== null ? `${n(profile.shape.warehouses)} انبار` : '',
    profile.shape.staff !== null && profile.shape.staff > 0 ? `${n(profile.shape.staff)} کارمند ثبت‌شده` : '',
  ].filter(Boolean);
  const people = profile.shape.peopleByRole.length ? `کاربران برنامه: ${listOf(profile.shape.peopleByRole)}` : '';
  if (shape.length || people) lines.push('ساختار: ' + [shape.join('، '), people].filter(Boolean).join('؛ ') + '.');

  if (profile.coverage.counts.length) {
    const span = profile.coverage.firstDateIso && profile.coverage.lastDateIso
      ? ` از ${jalaliDateLabel(profile.coverage.firstDateIso)} تا ${jalaliDateLabel(profile.coverage.lastDateIso)}`
      : '';
    lines.push(`داده‌های ثبت‌شده${span}: ${listOf(profile.coverage.counts)}.`);
  } else {
    lines.push('داده‌های ثبت‌شده: در محدودهٔ دسترسی این کاربر هنوز سندی ثبت نشده است.');
  }

  if (profile.headline) {
    lines.push(
      `رقم‌های اصلی تا ${jalaliDateLabel(profile.headline.asOfIso)}: نقد و بانک ${profile.headline.cashAndBankText}؛ ` +
        `سود عملیاتی ${profile.headline.operatingProfitText}؛ دریافتنی ۷ روز آینده ${profile.headline.receivables7dText}؛ ` +
        `پرداختنی ۷ روز آینده ${profile.headline.payables7dText}.`
    );
  }
  if (profile.attention.length) lines.push(`نیازمند توجه: ${listOf(profile.attention)}.`);
  return lines;
}

/** The block that goes into the model's prompt. */
export function renderBusinessProfile(profile: BusinessProfile): string {
  const heading = 'شناخت کسب‌وکار (از سندهای ثبت‌شده، فقط در محدودهٔ دسترسی همین کاربر):';
  const lines = businessProfileLines(profile).map((line) => '- ' + line);
  let text = [heading, ...lines].join('\n');
  // The detail lines at the end go first; the name, what it sells and the coverage stay.
  while (text.length > BUSINESS_PROFILE_MAX_CHARS && lines.length > 1) {
    lines.pop();
    text = [heading, ...lines].join('\n');
  }
  return text.slice(0, BUSINESS_PROFILE_MAX_CHARS);
}
