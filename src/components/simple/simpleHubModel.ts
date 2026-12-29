/**
 * Simple mode: five task-led screens over the same data, permissions and engine as Pro.
 *
 * This module only arranges and names things. Every figure comes from the deterministic home
 * aggregation (HomeKpiItem), every destination from the permitted navigation, and every action is
 * gated by the same permission keys as the island's quick-create. Nothing is computed here and
 * nothing is hidden: each destination the person may open is listed under exactly one screen.
 */
import {
  Banknote,
  Camera,
  CreditCard,
  FileText,
  Home,
  Package,
  PackagePlus,
  Receipt,
  ShoppingBag,
  UserPlus,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import type { CheckRecord } from '../../engine/types.ts';
import {
  QUICK_CREATE_ACTIONS,
  type NavigationItem,
  type PermissionKey,
  type QuickCreateActionDef,
  type ShellPillarId,
} from '../../navigation/navigationRegistry.ts';
import type { HomeKpiItem, KpiTone } from '../../services/homeAggregation.ts';

export type SimpleTabId = 'today' | 'sales' | 'money' | 'goods' | 'people';
export const SIMPLE_TAB_IDS: readonly SimpleTabId[] = ['today', 'sales', 'money', 'goods', 'people'];

type Bilingual = { fa: string; en: string };
type CreateKind = QuickCreateActionDef['kind'];

export const SIMPLE_TAB_META: Readonly<Record<SimpleTabId, { label: Bilingual; icon: LucideIcon; pillar: ShellPillarId; subTarget?: string }>> = {
  today: { label: { fa: 'امروز', en: 'Today' }, icon: Home, pillar: 'home' },
  sales: { label: { fa: 'فروش', en: 'Sales' }, icon: FileText, pillar: 'business_space', subTarget: 'sales' },
  money: { label: { fa: 'پول', en: 'Money' }, icon: Wallet, pillar: 'business_space', subTarget: 'checks' },
  goods: { label: { fa: 'کالا', en: 'Goods' }, icon: Package, pillar: 'business_space', subTarget: 'inventory' },
  people: { label: { fa: 'آدم‌ها', en: 'People' }, icon: Users, pillar: 'business_space', subTarget: 'parties' },
};

export type SimpleRun =
  | { type: 'create'; kind: CreateKind }
  | { type: 'scan' }
  | { type: 'open'; pillar: ShellPillarId; subTarget?: string };

export interface SimpleAction {
  id: string;
  label: string;
  icon: LucideIcon;
  run: SimpleRun;
}

export interface SimpleFact {
  id: string;
  label: string;
  /** null means there is no underlying data; the screen shows `hint`, never a zero. */
  value: string | null;
  hint: string;
  /** The deterministic formula behind the figure (the «منبع» of the number). */
  source: string;
  tone: KpiTone;
}

export interface SimpleRow {
  id: string;
  title: string;
  detail?: string;
  value?: string;
  tone?: 'neutral' | 'warning' | 'danger';
  icon?: LucideIcon;
  run?: SimpleRun;
}

export interface SimpleHubModel {
  id: SimpleTabId;
  title: string;
  lead: string;
  primary?: SimpleAction;
  actions: SimpleAction[];
  facts: SimpleFact[];
  list: { title: string; rows: SimpleRow[]; empty: string } | null;
  moreTitle: string;
  more: SimpleRow[];
}

export interface SimpleHubInput {
  kpis: HomeKpiItem[];
  checks: CheckRecord[];
  /** Already filtered by permission, workspace and team shape. */
  navItems: NavigationItem[];
  permissions: ReadonlySet<PermissionKey>;
  isEn: boolean;
  todayIso: string;
  formatMoney: (rial: number) => string;
  formatDate: (iso: string) => string;
}

// ---------------------------------------------------------------------------------------------
// Everyday words for accounting terms. Anything not listed keeps its own label.
// ---------------------------------------------------------------------------------------------

const FACT_LABELS: Readonly<Record<string, Bilingual>> = {
  kpi_liquidity: { fa: 'پول در دسترس', en: 'Money on hand' },
  kpi_receivables: { fa: 'طلب دارم', en: 'Owed to me' },
  kpi_payables: { fa: 'بدهکارم', en: 'I owe' },
  kpi_sales_total: { fa: 'فروش ثبت‌شده', en: 'Sales recorded' },
  kpi_unpaid_sales: { fa: 'هنوز پرداخت نشده', en: 'Not paid yet' },
  kpi_open_orders: { fa: 'سفارش‌های باز', en: 'Open orders' },
  kpi_available_stock: { fa: 'موجودی انبار', en: 'In stock' },
  kpi_low_stock: { fa: 'رو به اتمام', en: 'Running low' },
  kpi_expiring: { fa: 'نزدیک انقضا', en: 'Expiring soon' },
  kpi_open_purchases: { fa: 'خریدهای باز', en: 'Open purchases' },
};

const TAB_FACTS: Readonly<Record<SimpleTabId, readonly string[]>> = {
  today: ['kpi_liquidity', 'kpi_receivables', 'kpi_payables'],
  sales: ['kpi_sales_total', 'kpi_unpaid_sales', 'kpi_open_orders'],
  money: ['kpi_liquidity', 'kpi_receivables', 'kpi_payables'],
  goods: ['kpi_available_stock', 'kpi_low_stock', 'kpi_expiring', 'kpi_open_purchases'],
  people: ['kpi_receivables', 'kpi_payables'],
};

const ACTION_COPY: Readonly<Record<CreateKind | 'scan', { label: Bilingual; icon: LucideIcon }>> = {
  sale: { label: { fa: 'فروش جدید', en: 'New sale' }, icon: FileText },
  purchase: { label: { fa: 'خرید جدید', en: 'New purchase' }, icon: ShoppingBag },
  check: { label: { fa: 'ثبت چک', en: 'Record a cheque' }, icon: CreditCard },
  settlement: { label: { fa: 'دریافت یا پرداخت', en: 'Money in or out' }, icon: Banknote },
  expense: { label: { fa: 'ثبت هزینه', en: 'Record an expense' }, icon: Receipt },
  party: { label: { fa: 'مشتری یا تأمین‌کنندهٔ جدید', en: 'New customer or supplier' }, icon: UserPlus },
  product: { label: { fa: 'کالای جدید', en: 'New product' }, icon: PackagePlus },
  scan: { label: { fa: 'عکس فاکتور', en: 'Photo of an invoice' }, icon: Camera },
};

/** First entry is the screen's main action; the rest are offered beside it. */
const TAB_ACTIONS: Readonly<Record<SimpleTabId, ReadonlyArray<CreateKind | 'scan'>>> = {
  today: ['sale', 'scan', 'settlement', 'expense'],
  sales: ['sale', 'party'],
  money: ['settlement', 'check', 'expense'],
  goods: ['product', 'purchase', 'scan'],
  people: ['party', 'sale'],
};

/** Where each destination is listed. Anything unlisted falls to Today, so new pages are never lost. */
const TAB_FOR_NAV: Readonly<Record<string, SimpleTabId>> = {
  biz_sales: 'sales',
  biz_purchases: 'goods',
  biz_inventory: 'goods',
  biz_parties: 'people',
  biz_checks: 'money',
  biz_receivables: 'money',
  biz_accountant: 'money',
  biz_hr_assets: 'money',
  intel_reports: 'money',
  intel_simulator: 'money',
};

const NAV_LABELS: Readonly<Record<string, Bilingual>> = {
  home_overview: { fa: 'داشبورد کامل', en: 'Full dashboard' },
  wc_ocr_review: { fa: 'عکس‌های منتظر بازبینی', en: 'Photos waiting for review' },
  biz_sales: { fa: 'همهٔ فاکتورهای فروش', en: 'All sales invoices' },
  biz_purchases: { fa: 'خریدها', en: 'Purchases' },
  biz_inventory: { fa: 'انبار و موجودی', en: 'Warehouse and stock' },
  biz_parties: { fa: 'همهٔ مشتری‌ها و تأمین‌کننده‌ها', en: 'All customers and suppliers' },
  biz_checks: { fa: 'چک‌ها', en: 'Cheques' },
  biz_receivables: { fa: 'طلب‌ها و تسویه', en: 'Money owed and settlements' },
  biz_accountant: { fa: 'دفتر حساب‌ها و بستن ماه', en: 'Account books and closing the month' },
  biz_hr_assets: { fa: 'حقوق و دارایی‌ها', en: 'Payroll and assets' },
  intel_reports: { fa: 'سود و زیان و گزارش‌ها', en: 'Profit, loss and reports' },
  intel_simulator: { fa: 'پیش‌بینی پول', en: 'Cash forecast' },
  intel_overview: { fa: 'تحلیل کسب‌وکار', en: 'Business insights' },
  intel_automations: { fa: 'کارهای خودکار', en: 'Automations' },
  ai_assistant: { fa: 'دستیار بریس', en: 'Beris assistant' },
  admin_policies: { fa: 'همکاران و دسترسی‌ها', en: 'Colleagues and access' },
  admin_modules: { fa: 'افزونه‌ها و اتصال‌ها', en: 'Add-ons and connections' },
  admin_settings: { fa: 'تنظیمات', en: 'Settings' },
};

const TAB_COPY: Readonly<Record<SimpleTabId, { lead: Bilingual; more: Bilingual }>> = {
  today: {
    lead: { fa: 'خلاصهٔ امروز کسب‌وکار شما.', en: 'Your business today.' },
    more: { fa: 'بیشتر', en: 'More' },
  },
  sales: {
    lead: { fa: 'فاکتور بزنید و ببینید چه کسی هنوز پرداخت نکرده است.', en: 'Invoice a customer and see who has not paid yet.' },
    more: { fa: 'همهٔ امکانات فروش', en: 'Everything in sales' },
  },
  money: {
    lead: { fa: 'پولی که دارید، طلب‌ها، بدهی‌ها و چک‌ها.', en: 'What you have, what you are owed, what you owe, and cheques.' },
    more: { fa: 'همهٔ امکانات مالی', en: 'Everything in money' },
  },
  goods: {
    lead: { fa: 'موجودی انبار و کالاهایی که باید سفارش بدهید.', en: 'What is in stock and what needs reordering.' },
    more: { fa: 'همهٔ امکانات کالا و خرید', en: 'Everything in goods and purchases' },
  },
  people: {
    lead: { fa: 'مشتری‌ها و تأمین‌کننده‌ها و حسابشان با شما.', en: 'Customers and suppliers, and where you stand with each.' },
    more: { fa: 'همهٔ امکانات این بخش', en: 'Everything in people' },
  },
};

const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------------------------

/** Which Simple tab a place in the app belongs to; null means it is shown as a full view. */
export function simpleTabForLocation(pillar: ShellPillarId, subTarget?: string): SimpleTabId | null {
  if (pillar === 'home') return 'today';
  if (pillar !== 'business_space') return null;
  switch (subTarget) {
    case 'sales':
      return 'sales';
    case 'inventory':
      return 'goods';
    case 'parties':
      return 'people';
    case 'checks':
    case 'receivables':
      return 'money';
    default:
      return null;
  }
}

/**
 * Where the app goes for a section: the first place this person may open there. A section can be
 * visible through an action alone (say, recording an expense) without any permitted place; it then
 * rests on home, never on a page the person may not open.
 */
export function simpleTabPlace(tab: SimpleTabId, input: Pick<SimpleHubInput, 'navItems'>): { pillar: ShellPillarId; subTarget?: string } {
  if (tab === 'today') return { pillar: 'home' };
  const first = input.navItems.find((item) => (TAB_FOR_NAV[item.id] ?? 'today') === tab);
  if (!first) return { pillar: 'home' };
  return first.subTarget ? { pillar: first.pillar, subTarget: first.subTarget } : { pillar: first.pillar };
}

function buildActions(tab: SimpleTabId, permissions: ReadonlySet<PermissionKey>, isEn: boolean): SimpleAction[] {
  const canCreate = (kind: CreateKind) => {
    const def = QUICK_CREATE_ACTIONS.find((action) => action.kind === kind);
    return Boolean(def && permissions.has(def.requiredPermission));
  };
  return TAB_ACTIONS[tab]
    .filter((kind) => (kind === 'scan' ? canCreate('sale') || canCreate('purchase') : canCreate(kind)))
    .map((kind) => ({
      id: kind,
      label: isEn ? ACTION_COPY[kind].label.en : ACTION_COPY[kind].label.fa,
      icon: ACTION_COPY[kind].icon,
      run: kind === 'scan' ? { type: 'scan' } : { type: 'create', kind },
    }));
}

function buildFact(kpi: HomeKpiItem, isEn: boolean): SimpleFact {
  const copy = FACT_LABELS[kpi.id];
  const formatted = isEn ? kpi.formattedEn : kpi.formattedFa;
  const unit = isEn ? kpi.unitEn : kpi.unitFa;
  const hasData = kpi.value !== null;
  return {
    id: kpi.id,
    label: copy ? (isEn ? copy.en : copy.fa) : isEn ? kpi.labelEn : kpi.labelFa,
    value: hasData ? (kpi.valueType === 'count' ? `${formatted} ${unit}` : formatted) : null,
    hint: hasData
      ? isEn
        ? kpi.periodLabelEn
        : kpi.periodLabelFa
      : (isEn ? kpi.noDataReasonEn : kpi.noDataReasonFa) ?? (isEn ? 'No data yet.' : 'هنوز داده‌ای نیست.'),
    source: isEn ? kpi.formulaEn : kpi.formulaFa,
    tone: kpi.tone,
  };
}

function rowsFromKpi(kpi: HomeKpiItem, input: SimpleHubInput, run: SimpleRun): SimpleRow[] {
  return kpi.relatedRecords.map((record) => ({
    id: record.id,
    title: record.title,
    detail: record.meta,
    value: typeof record.amountRial === 'number' ? input.formatMoney(record.amountRial) : undefined,
    run,
  }));
}

function upcomingChequeRows(input: SimpleHubInput): SimpleRow[] {
  const today = Date.parse(input.todayIso);
  return input.checks
    .filter((check) => check.status === 'in_flow' || check.status === 'deposited')
    .sort((a, b) => a.dueDateIso.localeCompare(b.dueDateIso))
    .slice(0, 5)
    .map((check) => {
      const daysLeft = Math.round((Date.parse(check.dueDateIso) - today) / DAY_MS);
      const direction =
        check.direction === 'receivable' ? (input.isEn ? 'Incoming' : 'دریافتی') : input.isEn ? 'Outgoing' : 'پرداختی';
      return {
        id: check.id,
        title: check.partyName,
        detail: `${direction} · ${check.bankName} · ${input.formatDate(check.dueDateIso)}`,
        value: input.formatMoney(check.amountRial),
        tone: daysLeft < 0 ? 'danger' : daysLeft <= 7 ? 'warning' : 'neutral',
        run: { type: 'open', pillar: 'business_space', subTarget: 'checks' },
      } satisfies SimpleRow;
    });
}

function buildList(tab: SimpleTabId, input: SimpleHubInput): SimpleHubModel['list'] {
  const tr = (fa: string, en: string) => (input.isEn ? en : fa);
  const kpi = (id: string) => input.kpis.find((item) => item.id === id);
  const fromKpi = (id: string, title: string, empty: string, run: SimpleRun): SimpleHubModel['list'] => {
    const item = kpi(id);
    return item ? { title, empty, rows: rowsFromKpi(item, input, run) } : null;
  };
  switch (tab) {
    case 'today':
      return fromKpi('kpi_pending_decisions', tr('کارهای باز', 'Open items'), tr('کار بازی ندارید.', 'Nothing is waiting.'), {
        type: 'open',
        pillar: 'work_center',
        subTarget: 'approvals',
      });
    case 'sales':
      return fromKpi('kpi_sales_total', tr('آخرین فروش‌ها', 'Latest sales'), tr('هنوز فروشی ثبت نشده است.', 'No sales recorded yet.'), {
        type: 'open',
        pillar: 'business_space',
        subTarget: 'sales',
      });
    case 'money':
      return input.permissions.has('view_finance')
        ? {
            title: tr('چک‌های پیش رو', 'Upcoming cheques'),
            empty: tr('چک در جریانی ندارید.', 'No cheques in progress.'),
            rows: upcomingChequeRows(input),
          }
        : null;
    case 'goods':
      return fromKpi('kpi_low_stock', tr('رو به اتمام', 'Running low'), tr('همهٔ کالاها موجودی کافی دارند.', 'Everything is well stocked.'), {
        type: 'open',
        pillar: 'business_space',
        subTarget: 'inventory',
      });
    case 'people':
      return fromKpi('kpi_receivables', tr('بیشترین طلب‌ها', 'Largest amounts owed to you'), tr('کسی به شما بدهکار نیست.', 'Nobody owes you money.'), {
        type: 'open',
        pillar: 'business_space',
        subTarget: 'receivables',
      });
  }
}

function buildLead(tab: SimpleTabId, input: SimpleHubInput): string {
  const copy = TAB_COPY[tab].lead;
  if (tab !== 'today') return input.isEn ? copy.en : copy.fa;
  const pending = input.kpis.find((item) => item.id === 'kpi_pending_decisions');
  if (!pending || pending.value === null) return input.isEn ? copy.en : copy.fa;
  if (pending.value === 0) return input.isEn ? 'Everything is in order.' : 'همه‌چیز مرتب است.';
  return input.isEn
    ? `${pending.formattedEn} item${pending.value === 1 ? '' : 's'} waiting for you.`
    : `${pending.formattedFa} کار منتظر شماست.`;
}

export function buildSimpleHub(tab: SimpleTabId, input: SimpleHubInput): SimpleHubModel {
  const { isEn } = input;
  const [primary, ...actions] = buildActions(tab, input.permissions, isEn);
  const facts = TAB_FACTS[tab]
    .map((id) => input.kpis.find((item) => item.id === id))
    .filter((item): item is HomeKpiItem => Boolean(item))
    .map((item) => buildFact(item, isEn));
  const more = input.navItems
    .filter((item) => (TAB_FOR_NAV[item.id] ?? 'today') === tab)
    .map((item): SimpleRow => {
      const copy = NAV_LABELS[item.id];
      return {
        id: item.id,
        title: copy ? (isEn ? copy.en : copy.fa) : isEn ? item.labelEn : item.labelFa,
        icon: item.icon,
        run: { type: 'open', pillar: item.pillar, subTarget: item.subTarget },
      };
    });

  return {
    id: tab,
    title: isEn ? SIMPLE_TAB_META[tab].label.en : SIMPLE_TAB_META[tab].label.fa,
    lead: buildLead(tab, input),
    primary,
    actions,
    facts,
    list: buildList(tab, input),
    moreTitle: isEn ? TAB_COPY[tab].more.en : TAB_COPY[tab].more.fa,
    more,
  };
}
