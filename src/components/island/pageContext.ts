/**
 * What the island says about the page it is on: one figure and the page's main action.
 *
 * Arrangement only. The figure is a deterministic KPI item (or a count the caller already holds);
 * a missing or empty figure is left out, never replaced with a number. The action is one of the
 * existing quick-create kinds and is offered only with the same permission the create menu uses.
 */
import {
  QUICK_CREATE_ACTIONS,
  type PermissionKey,
  type QuickCreateActionDef,
  type ShellPillarId,
} from '../../navigation/navigationRegistry.ts';
import type { HomeKpiItem, KpiTone } from '../../services/homeAggregation.ts';

type CreateKind = QuickCreateActionDef['kind'];
type Bilingual = { fa: string; en: string };

export interface IslandPageFact {
  label: string;
  value: string;
  tone: KpiTone;
}

export interface IslandPageAction {
  label: string;
  run: { type: 'create'; kind: CreateKind } | { type: 'scan' };
}

export interface IslandPageContext {
  /** Changes when the page changes, so the strip can cross-fade. */
  id: string;
  /** Shown in place of a figure, e.g. the name of the screen whose action this is. */
  title?: string;
  /** The part of the page under the header once the person has scrolled; shown in place of the figure. */
  section?: string;
  fact?: IslandPageFact;
  action?: IslandPageAction;
  /** Search hint scoped to the page; absent where the default hint fits. */
  placeholder?: string;
}

export interface IslandPageContextInput {
  pillar: ShellPillarId;
  subTarget?: string;
  kpis: HomeKpiItem[];
  /** Cheques still in progress, or null when the person may not see them. */
  openCheques: number | null;
  permissions: ReadonlySet<PermissionKey>;
  isEn: boolean;
  /** 'services' when the catalogue on screen holds services only: no stock figure, and a new item is a service. */
  catalogueHolds?: 'goods' | 'services';
}

interface PageDef {
  kpi?: string;
  factLabel?: Bilingual;
  action?: CreateKind | 'scan';
  scope?: Bilingual;
}

const ACTION_LABELS: Readonly<Record<CreateKind | 'scan', Bilingual>> = {
  sale: { fa: 'فروش جدید', en: 'New sale' },
  purchase: { fa: 'خرید جدید', en: 'New purchase' },
  check: { fa: 'ثبت چک', en: 'Record cheque' },
  settlement: { fa: 'دریافت یا پرداخت', en: 'Money in or out' },
  expense: { fa: 'ثبت هزینه', en: 'Record expense' },
  party: { fa: 'طرف حساب جدید', en: 'New party' },
  product: { fa: 'کالای جدید', en: 'New product' },
  scan: { fa: 'عکس فاکتور', en: 'Scan invoice' },
};

const PAGES: Readonly<Record<string, PageDef>> = {
  home: {
    kpi: 'kpi_pending_decisions',
    factLabel: { fa: 'منتظر شما', en: 'Waiting for you' },
    action: 'sale',
  },
  work_center: {
    kpi: 'kpi_pending_decisions',
    factLabel: { fa: 'منتظر شما', en: 'Waiting for you' },
    scope: { fa: 'کارها', en: 'work items' },
  },
  'work_center/ocr': {
    kpi: 'kpi_pending_decisions',
    factLabel: { fa: 'منتظر شما', en: 'Waiting for you' },
    action: 'scan',
    scope: { fa: 'اسناد عکس‌برداری‌شده', en: 'scanned documents' },
  },
  'business_space/sales': {
    kpi: 'kpi_sales_total',
    factLabel: { fa: 'فروش ثبت‌شده', en: 'Sales recorded' },
    action: 'sale',
    scope: { fa: 'فروش', en: 'sales' },
  },
  'business_space/purchases': {
    kpi: 'kpi_open_purchases',
    factLabel: { fa: 'خرید باز', en: 'Open purchases' },
    action: 'purchase',
    scope: { fa: 'خریدها', en: 'purchases' },
  },
  'business_space/inventory': {
    kpi: 'kpi_low_stock',
    factLabel: { fa: 'رو به اتمام', en: 'Running low' },
    action: 'product',
    scope: { fa: 'کالا و انبار', en: 'goods and stock' },
  },
  'business_space/parties': {
    kpi: 'kpi_receivables',
    factLabel: { fa: 'طلب دارم', en: 'Owed to me' },
    action: 'party',
    scope: { fa: 'مشتری‌ها و تأمین‌کننده‌ها', en: 'customers and suppliers' },
  },
  'business_space/checks': {
    factLabel: { fa: 'چک در جریان', en: 'Cheques in progress' },
    action: 'check',
    scope: { fa: 'چک‌ها', en: 'cheques' },
  },
  'business_space/receivables': {
    kpi: 'kpi_receivables',
    factLabel: { fa: 'طلب دارم', en: 'Owed to me' },
    action: 'settlement',
    scope: { fa: 'طلب‌ها و تسویه', en: 'receivables' },
  },
  'business_space/accountant': {
    kpi: 'kpi_liquidity',
    factLabel: { fa: 'پول در دسترس', en: 'Money on hand' },
    action: 'expense',
    scope: { fa: 'دفتر حساب‌ها', en: 'the books' },
  },
  intelligence: {
    kpi: 'kpi_liquidity',
    factLabel: { fa: 'پول در دسترس', en: 'Money on hand' },
    scope: { fa: 'گزارش‌ها', en: 'reports' },
  },
};

/** The catalogue of a business without goods: services have no stock, so there is no figure to show. */
const SERVICES_PAGE: PageDef = { action: 'product', scope: { fa: 'خدمات', en: 'services' } };
const NEW_SERVICE_LABEL: Bilingual = { fa: 'خدمت جدید', en: 'New service' };

function canRun(action: CreateKind | 'scan', permissions: ReadonlySet<PermissionKey>): boolean {
  const allowed = (kind: CreateKind) => {
    const def = QUICK_CREATE_ACTIONS.find((item) => item.kind === kind);
    return Boolean(def && permissions.has(def.requiredPermission));
  };
  return action === 'scan' ? allowed('sale') || allowed('purchase') : allowed(action);
}

export function buildIslandPageContext(input: IslandPageContextInput): IslandPageContext | null {
  const { pillar, subTarget, isEn } = input;
  const key = subTarget && PAGES[`${pillar}/${subTarget}`] ? `${pillar}/${subTarget}` : pillar;
  const servicesOnly = key === 'business_space/inventory' && input.catalogueHolds === 'services';
  const def = servicesOnly ? SERVICES_PAGE : PAGES[key];
  if (!def) return null;
  const say = (text: Bilingual) => (isEn ? text.en : text.fa);

  let fact: IslandPageFact | undefined;
  if (def.factLabel) {
    if (def.kpi) {
      const item = input.kpis.find((kpi) => kpi.id === def.kpi);
      if (item && item.value !== null) {
        const formatted = isEn ? item.formattedEn : item.formattedFa;
        const unit = isEn ? item.unitEn : item.unitFa;
        fact = {
          label: say(def.factLabel),
          value: item.valueType === 'count' ? `${formatted} ${unit}` : formatted,
          tone: item.tone,
        };
      }
    } else if (key === 'business_space/checks' && input.openCheques !== null) {
      fact = {
        label: say(def.factLabel),
        value: isEn ? String(input.openCheques) : `${input.openCheques.toLocaleString('fa-IR')} فقره`,
        tone: 'neutral',
      };
    }
  }

  const action: IslandPageAction | undefined =
    def.action && canRun(def.action, input.permissions)
      ? {
          label: say(servicesOnly ? NEW_SERVICE_LABEL : ACTION_LABELS[def.action]),
          run: def.action === 'scan' ? { type: 'scan' } : { type: 'create', kind: def.action },
        }
      : undefined;

  if (!fact && !action) return null;
  return {
    id: key,
    fact,
    action,
    placeholder: def.scope ? (isEn ? `Search ${def.scope.en}…` : `جست‌وجو در ${def.scope.fa}…`) : undefined,
  };
}
