/**
 * Beris island — explicit state model and the role/permission-aware catalog it shows.
 *
 * Modes (one at a time):
 *   idle          the 52 px pill (search glyph, placeholder, mic, "+", attention badge)
 *   open-search   unified grouped list: نتایج · صفحه‌ها · کارها · «از بریس بپرس»
 *   create        the same panel filtered to actions, laid out as a grid
 *   conversation  the assistant thread (existing inline conversation component)
 *   attention     notifications, pending approvals and work queues
 *
 * Orthogonal to the mode: a "live activity" descriptor (recording, thinking, upload, message,
 * offline/sync) and a "minimised by scroll" flag, both owned by the component.
 */
import {
  Camera,
  CheckCircle2,
  ClipboardList,
  CreditCard,
  FileText,
  FileUp,
  Package,
  Receipt,
  Sparkles,
  Users,
} from 'lucide-react';
import type { RoleId } from '../../engine/osContracts.ts';
import type { QuickCreateActionDef, ShellPillarId } from '../../navigation/navigationRegistry.ts';
import type { CapsuleEvent } from '../os/capsuleTypes.ts';

export type IslandMode = 'idle' | 'open-search' | 'create' | 'conversation' | 'attention';
export type IslandOpenMode = Exclude<IslandMode, 'idle'>;

export type IslandAction =
  | { type: 'open'; mode: IslandOpenMode }
  | { type: 'toggle'; mode: IslandOpenMode }
  | { type: 'close' };

/** Other parts of the shell (the header search pill, the bell) ask the island to open through this. */
export const ISLAND_OPEN_EVENT = 'beris-island:open';

export function requestIslandOpen(mode: IslandOpenMode): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<{ mode: IslandOpenMode }>(ISLAND_OPEN_EVENT, { detail: { mode } }));
}

/** Pure transition function for the island mode. */
export function islandReducer(mode: IslandMode, action: IslandAction): IslandMode {
  switch (action.type) {
    case 'open':
      return action.mode;
    case 'toggle':
      return mode === action.mode ? 'idle' : action.mode;
    case 'close':
      return 'idle';
  }
}

export type LiveActivityKind = 'recording' | 'thinking' | 'upload' | 'message' | 'offline';

export interface IslandLiveActivity {
  kind: LiveActivityKind;
  text: string;
  tone: 'neutral' | 'success' | 'error' | 'warning';
  /** 0..1 from a real job only — never fabricated. */
  progress?: number;
  undoInvoiceId?: string;
  /** `takeover` replaces the pill's placeholder; `chip` is a small status beside it. */
  prominence: 'takeover' | 'chip';
  /** Panel opened when the activity is tapped. */
  target?: IslandOpenMode;
  count?: number;
}

export interface LiveActivityInput {
  isRecordingVoice: boolean;
  commandBusy: boolean;
  liveActivity: { message: string; undoInvoiceId?: string } | null;
  backgroundTasks: CapsuleEvent[];
  isOffline: boolean;
  pendingQueueCount: number;
  isEn: boolean;
  fmtNum: (n: number) => string;
}

const ERROR_PATTERN = /(خطا|ناموفق|مجاز نیست|error|failed|denied|invalid)/i;

/**
 * Derive the single live activity shown in the idle pill. Priority:
 * recording > assistant thinking > one-off message (with undo) > real background job > offline queue.
 */
export function deriveLiveActivity(input: LiveActivityInput): IslandLiveActivity | null {
  const tr = (fa: string, en: string) => (input.isEn ? en : fa);
  if (input.isRecordingVoice) {
    return { kind: 'recording', text: tr('در حال شنیدن…', 'Listening…'), tone: 'neutral', prominence: 'takeover' };
  }
  if (input.commandBusy) {
    return {
      kind: 'thinking',
      text: tr('بریس در حال بررسی درخواست', 'Beris is working on it'),
      tone: 'neutral',
      prominence: 'takeover',
      target: 'conversation',
    };
  }
  if (input.liveActivity) {
    const message = input.liveActivity.message;
    return {
      kind: 'message',
      text: message,
      tone: message.includes('✓') ? 'success' : ERROR_PATTERN.test(message) ? 'error' : 'neutral',
      undoInvoiceId: input.liveActivity.undoInvoiceId,
      prominence: 'takeover',
    };
  }
  const job = input.backgroundTasks.find((task) => typeof task.progress === 'number');
  if (job) {
    return {
      kind: 'upload',
      text: job.title,
      tone: 'neutral',
      progress: Math.max(0, Math.min(1, job.progress ?? 0)),
      prominence: 'takeover',
      target: 'attention',
    };
  }
  if (input.isOffline || input.pendingQueueCount > 0) {
    return {
      kind: 'offline',
      text:
        input.pendingQueueCount > 0
          ? tr(`آفلاین · ${input.fmtNum(input.pendingQueueCount)} در صف`, `Offline · ${input.fmtNum(input.pendingQueueCount)} queued`)
          : tr('آفلاین', 'Offline'),
      tone: 'warning',
      prominence: 'chip',
      target: 'attention',
      count: input.pendingQueueCount,
    };
  }
  return null;
}

/** Badge count on the idle pill: approvals + unread notifications (incl. sync conflicts). */
export function attentionCount(approvalCount: number, notificationCount: number): number {
  return Math.max(0, approvalCount) + Math.max(0, notificationCount);
}

// ---------------------------------------------------------------------------------------------
// Role-aware one-click session tasks (moved unchanged from the old QuickCreateMenu).
// ---------------------------------------------------------------------------------------------

export type SessionNavSection =
  | 'home'
  | 'checks'
  | 'inventory'
  | 'review'
  | 'parties'
  | 'sales'
  | 'purchases'
  | 'work_center'
  | 'settings';

export interface SessionTaskDef {
  id: string;
  labelFa: string;
  labelEn: string;
  descFa: string;
  descEn: string;
  icon: typeof Sparkles;
  runType: 'ai' | 'scan' | 'nav' | 'action';
  aiPromptFa?: string;
  aiPromptEn?: string;
  navSection?: SessionNavSection;
  actionKind?: QuickCreateActionDef['kind'];
}

export function getSessionQuickTasks(roleId: RoleId): SessionTaskDef[] {
  switch (roleId) {
    case 'sales':
      return [
        { id: 'sales_draft', labelFa: 'ثبت سریع فروش', labelEn: 'Quick Sale Draft', descFa: 'ایجاد فاکتور یا پیش‌فاکتور جدید', descEn: 'Start a new sales invoice', icon: FileText, runType: 'action', actionKind: 'sale' },
        { id: 'sales_overdue', labelFa: 'پیگیری بدهی مشتریان', labelEn: 'Follow Up Overdue AR', descFa: 'تحلیل فوری بدهکاران برتر با دستیار', descEn: 'Ask AI for top overdue clients', icon: Sparkles, runType: 'ai', aiPromptFa: 'مشتریان دارای بدهی سررسید گذشته را لیست کن', aiPromptEn: 'List customers with overdue balances' },
        { id: 'sales_stock', labelFa: 'استعلام موجودی کالا', labelEn: 'Check Stock Levels', descFa: 'مشاهده سریع موجودی انبار', descEn: 'View live stock availability', icon: Package, runType: 'nav', navSection: 'inventory' },
        { id: 'sales_client', labelFa: 'افزودن مشتری جدید', labelEn: 'Add New Customer', descFa: 'ثبت مشخصات و سقف اعتبار', descEn: 'Create party with credit limit', icon: Users, runType: 'action', actionKind: 'party' },
      ];
    case 'warehouse':
      return [
        { id: 'wh_scan', labelFa: 'اسکن رسید / حواله', labelEn: 'Scan Receipt', descFa: 'تشخیص خودکار برگه با دوربین', descEn: 'Auto-read slip with camera', icon: Camera, runType: 'scan' },
        { id: 'wh_low', labelFa: 'کالاهای رو به اتمام', labelEn: 'Low Stock Alert', descFa: 'لیست فوری اقلام نیازمند سفارش', descEn: 'Ask AI for low-stock items', icon: Sparkles, runType: 'ai', aiPromptFa: 'کالاهای رو به اتمام انبار را نشان بده', aiPromptEn: 'Show low stock warehouse items' },
        { id: 'wh_inventory', labelFa: 'شمارش و انبارگردانی', labelEn: 'Stock Overview', descFa: 'ورود سریع به موجودی انبار', descEn: 'Open warehouse inventory', icon: Package, runType: 'nav', navSection: 'inventory' },
        { id: 'wh_tasks', labelFa: 'کارهای تحویل و ارسال', labelEn: 'Pending Dispatches', descFa: 'مشاهده حواله‌های در صف اقدام', descEn: 'Open work center queue', icon: ClipboardList, runType: 'nav', navSection: 'work_center' },
      ];
    case 'accountant':
      return [
        { id: 'acc_check', labelFa: 'ثبت چک صیادی', labelEn: 'Record Sayad Check', descFa: 'ثبت سریع چک دریافتی یا پرداختی', descEn: 'Add incoming or outgoing check', icon: CreditCard, runType: 'action', actionKind: 'check' },
        { id: 'acc_due', labelFa: 'چک‌های نزدیک سررسید', labelEn: 'Due Checks Briefing', descFa: 'گزارش فوری چک‌های این هفته', descEn: 'Ask AI for due checks summary', icon: Sparkles, runType: 'ai', aiPromptFa: 'وضعیت چک‌های نزدیک سررسید و نقدینگی این هفته چطوره؟', aiPromptEn: 'Summarize due checks and cash flow this week' },
        { id: 'acc_expense', labelFa: 'ثبت هزینه روزانه', labelEn: 'Log Expense', descFa: 'ثبت سریع کرایه، قبض یا پیک', descEn: 'Record daily operational expense', icon: Receipt, runType: 'action', actionKind: 'expense' },
        { id: 'acc_review', labelFa: 'بازبینی اسناد اسکن‌شده', labelEn: 'Review Scanned Docs', descFa: 'تأیید و تطبیق صف بررسی', descEn: 'Inspect OCR review queue', icon: CheckCircle2, runType: 'nav', navSection: 'review' },
      ];
    case 'buyer':
      return [
        { id: 'buy_scan', labelFa: 'اسکن فاکتور خرید', labelEn: 'Scan Supplier Invoice', descFa: 'خواندن عکس یا PDF فاکتور', descEn: 'Extract invoice image or PDF', icon: Camera, runType: 'scan' },
        { id: 'buy_new', labelFa: 'ثبت خرید جدید', labelEn: 'New Purchase Draft', descFa: 'ایجاد فاکتور خرید کالا', descEn: 'Create a purchase invoice', icon: FileText, runType: 'action', actionKind: 'purchase' },
        { id: 'buy_low', labelFa: 'چه کالاهایی کم داریم؟', labelEn: 'Reorder Suggestions', descFa: 'پرسش آنی از موجودی بحرانی', descEn: 'Ask AI what to reorder now', icon: Sparkles, runType: 'ai', aiPromptFa: 'کالاهای رو به اتمام انبار را نشان بده', aiPromptEn: 'Which items need reordering now?' },
        { id: 'buy_parties', labelFa: 'لیست تأمین‌کنندگان', labelEn: 'Suppliers Directory', descFa: 'مشاهده حساب و مانده طرف‌حساب‌ها', descEn: 'Open supplier balances', icon: Users, runType: 'nav', navSection: 'parties' },
      ];
    case 'restricted':
      return [];
    default:
      return [
        { id: 'own_pulse', labelFa: 'خلاصه امروز با AI', labelEn: 'AI Today Briefing', descFa: 'تحلیل فوری نقدینگی، چک و فروش', descEn: 'Instant cash, checks & sales summary', icon: Sparkles, runType: 'ai', aiPromptFa: 'خلاصه وضعیت امروز کسب‌وکار، چک‌ها و نقدینگی چطوره؟', aiPromptEn: 'Give me a quick summary of today’s cash, checks, and alerts' },
        { id: 'own_scan', labelFa: 'اسکن سریع فاکتور', labelEn: 'Quick Scan Invoice', descFa: 'استخراج فوری از دوربین یا PDF', descEn: 'Scan photo or upload PDF', icon: Camera, runType: 'scan' },
        { id: 'own_review', labelFa: 'بررسی موارد منتظر تأیید', labelEn: 'Open Pending Approvals', descFa: 'ورود به صف بررسی اسناد', descEn: 'Review waiting documents', icon: CheckCircle2, runType: 'nav', navSection: 'review' },
        { id: 'own_sale', labelFa: 'ثبت فاکتور فروش', labelEn: 'New Sales Invoice', descFa: 'شروع سریع یک فروش جدید', descEn: 'Draft a new sale quickly', icon: FileText, runType: 'action', actionKind: 'sale' },
      ];
  }
}

/** Map a session-task destination to the shell pillar/sub-target the sidebar uses. */
export function sessionNavTarget(section: SessionNavSection): { pillar: ShellPillarId; subTarget?: string } {
  switch (section) {
    case 'home':
      return { pillar: 'home' };
    case 'work_center':
      return { pillar: 'work_center' };
    case 'review':
      return { pillar: 'work_center', subTarget: 'review' };
    case 'settings':
      return { pillar: 'system_admin' };
    default:
      return { pillar: 'business_space', subTarget: section };
  }
}

// ---------------------------------------------------------------------------------------------
// Context-aware "ask Beris" suggestions (moved from the old capsule's capabilities tray).
// ---------------------------------------------------------------------------------------------

export interface SmartPrompt {
  id: string;
  labelFa: string;
  labelEn: string;
  promptFa: string;
  promptEn: string;
}

const CORE_PROMPTS: SmartPrompt[] = [
  { id: 'today_brief', labelFa: 'خلاصه امروز کسب‌وکار', labelEn: 'Today briefing', promptFa: 'خلاصه وضعیت امروز کسب‌وکار، چک‌ها و نقدینگی چطوره؟', promptEn: 'How is our business doing today? Summarize cash, checks, and alerts.' },
  { id: 'sale_draft', labelFa: 'پیش‌نویس فروش نسیه', labelEn: 'Credit sale draft', promptFa: 'برای مشتری و کالایی که می‌گویم پیش‌نویس فروش نسیه آماده کن.', promptEn: 'Prepare a credit sale draft for the customer and items I specify.' },
  { id: 'purchase_draft', labelFa: 'پیش‌نویس خرید کالا', labelEn: 'Purchase draft', promptFa: 'از تأمین‌کننده و برای کالایی که می‌گویم پیش‌نویس خرید آماده کن.', promptEn: 'Prepare a purchase draft for the supplier and items I specify.' },
  { id: 'checks_due', labelFa: 'تحلیل چک‌های سررسید', labelEn: 'Due checks summary', promptFa: 'چک‌های سررسید این هفته را بررسی کن', promptEn: 'Review checks due this week' },
  { id: 'policy_rule', labelFa: 'تغییر سقف تأیید دسترسی', labelEn: 'Update approval policy', promptFa: 'سقف تأیید همکاری را که می‌گویم تغییر بده.', promptEn: 'Change the approval limit of the colleague I specify.' },
  { id: 'low_stock', labelFa: 'کالاهای رو به اتمام', labelEn: 'Low stock items', promptFa: 'کالاهای رو به اتمام انبار را نشان بده', promptEn: 'Show low stock warehouse items' },
];

export function getContextualPrompts(pillar?: string, subTarget?: string): SmartPrompt[] {
  if (pillar === 'business_space' && subTarget === 'sales') {
    return [
      { id: 'ctx_receivables', labelFa: 'پیگیری مطالبات معوق', labelEn: 'Overdue receivables', promptFa: 'مشتریان بدهکار و مطالبات سررسیدگذشته را با اولویت پیگیری مرتب کن.', promptEn: 'Prioritize overdue customer balances and receivables for follow-up.' },
      { id: 'ctx_proforma', labelFa: 'آماده‌سازی پیش‌فاکتور', labelEn: 'Prepare proforma', promptFa: 'برای مشتری و اقلامی که می‌گویم پیش‌فاکتور فروش آماده کن.', promptEn: 'Prepare a sales proforma for the customer and items I specify.' },
      ...CORE_PROMPTS.filter((p) => p.id !== 'sale_draft').slice(0, 4),
    ];
  }
  if (pillar === 'business_space' && subTarget === 'inventory') {
    return [
      { id: 'ctx_expiry', labelFa: 'بررسی کمبود و انقضا', labelEn: 'Low stock & expiry', promptFa: 'موجودی زیر نقطه سفارش و بچ‌های نزدیک انقضا را مرتب کن.', promptEn: 'Review low-stock items and batches nearing expiry.' },
      ...CORE_PROMPTS.filter((p) => p.id !== 'low_stock').slice(0, 5),
    ];
  }
  if (pillar === 'business_space' && subTarget === 'accountant') {
    return [
      { id: 'ctx_recon', labelFa: 'مغایرت‌های مالی', labelEn: 'Financial discrepancies', promptFa: 'مغایرت‌های مالی، اسناد تکراری و موارد نیازمند تطبیق را گزارش کن.', promptEn: 'Report financial discrepancies, duplicate docs, and reconciliation gaps.' },
      ...CORE_PROMPTS.slice(0, 5),
    ];
  }
  if (pillar === 'business_space' && subTarget === 'purchases') {
    return [
      { id: 'ctx_purchase_review', labelFa: 'بررسی سفارش‌های خرید باز', labelEn: 'Open purchase orders', promptFa: 'سفارش‌های خرید باز و تأمین‌کنندگان دارای تعهد معوق را نشان بده.', promptEn: 'Show open purchase orders and pending supplier deliveries.' },
      ...CORE_PROMPTS.filter((p) => p.id !== 'purchase_draft').slice(0, 5),
    ];
  }
  return CORE_PROMPTS;
}

/** Capture/upload capabilities offered as quick actions (the single invoice-scan entry in the island). */
export const CAPTURE_ICONS = { camera: Camera, upload: FileUp } as const;
