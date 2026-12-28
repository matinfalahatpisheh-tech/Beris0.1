import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  AlertCircle,
  ArrowUp,
  ArrowUpLeft,
  Bell,
  Bot,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Command,
  FileUp,
  History,
  Inbox,
  LayoutGrid,
  Loader2,
  Mic,
  Plus,
  RotateCcw,
  ShieldCheck,
  Square,
  WifiOff,
  X,
} from 'lucide-react';
import { toPersianDigits } from '../../engine/persian.ts';
import { useI18n } from '../../i18n/index.tsx';
import {
  CAPSULE_CONTENT_EASE,
  CAPSULE_SPRING,
  canShowSplitBubble,
  filterPermittedCapsuleActions,
  getCapsuleAnnouncementFa,
  type CapsuleEvent,
  type CapsuleState,
} from './capsuleTypes.ts';

export type AiDockIntent = 'idle' | 'search' | 'transaction' | 'policy';

export interface AiDockLiveActivity {
  message: string;
  undoInvoiceId?: string;
}

interface AiDockProps {
  workspaceContextLabel?: string;
  activePillar?: string;
  activeSubTarget?: string;
  commandInput?: string;
  onCommandInputChange?: (val: string) => void;
  onSubmitCommand?: (text: string) => void;
  onCancelCommand?: () => void;
  commandBusy?: boolean;
  intent?: AiDockIntent;
  intentLabel?: string | null;
  isRecordingVoice: boolean;
  onToggleVoice: () => void;
  onTriggerScanCamera: () => void;
  onTriggerUploadFile?: () => void;
  onOpenAiConversation?: () => void;
  onOpenAiWorkspace?: () => void;
  onOpenQuickAdd?: () => void;
  onOpenCommandPalette?: () => void;
  onOpenNotifications?: () => void;
  onOpenApprovals?: () => void;
  isOffline?: boolean;
  pendingQueueCount?: number;
  approvalBadgeCount?: number;
  notificationCount?: number;
  liveActivity?: AiDockLiveActivity | null;
  /** Optional structured Live Capsule event from Beris AI / OCR / approvals. */
  capsuleEvent?: CapsuleEvent | null;
  /** Real background tasks displayed in the split 56px bubble on idle/confirmed. */
  backgroundTasks?: CapsuleEvent[];
  /** Server-derived permission keys for gating capsule draft/alert actions. */
  grantedPermissions?: ReadonlySet<string> | null;
  /** Triggers when user taps a capsule draft/alert action or clarifying option. */
  onCapsuleAction?: (event: CapsuleEvent, actionId: string, answerOption?: string) => void;
  onDismissCapsuleEvent?: () => void;
  onUndoInvoice?: (invoiceId: string) => void;
  onDismissLiveActivity?: () => void;
  /** Suppresses floating pill above dock when inline Siri conversation card is open. */
  inlineConversationOpen?: boolean;
  sidebarCollapsed?: boolean;
  isEn?: boolean;
}

const WAVE_BARS = [
  { delay: '0ms', height: 'h-2' },
  { delay: '120ms', height: 'h-3.5' },
  { delay: '240ms', height: 'h-2.5' },
  { delay: '80ms', height: 'h-4' },
  { delay: '300ms', height: 'h-3' },
  { delay: '160ms', height: 'h-5' },
  { delay: '50ms', height: 'h-3.5' },
  { delay: '260ms', height: 'h-4' },
  { delay: '130ms', height: 'h-3' },
  { delay: '320ms', height: 'h-3.5' },
  { delay: '190ms', height: 'h-2' },
];

interface SmartPromptChip {
  id: string;
  labelFa: string;
  labelEn: string;
  promptFa: string;
  promptEn: string;
  categoryFa: string;
  categoryEn: string;
}

const CORE_PROMPTS: SmartPromptChip[] = [
  {
    id: 'today_brief',
    labelFa: 'خلاصه امروز کسب‌وکار',
    labelEn: 'Today briefing',
    promptFa: 'خلاصه وضعیت امروز کسب‌وکار، چک‌ها و نقدینگی چطوره؟',
    promptEn: 'How is our business doing today? Summarize cash, checks, and alerts.',
    categoryFa: 'هوشمند',
    categoryEn: 'Pulse',
  },
  {
    id: 'sale_draft',
    labelFa: 'پیش‌نویس فروش نسیه',
    labelEn: 'Credit sale draft',
    promptFa: 'به آقای رضایی ۱۰ جعبه دستکش نسیه بفروش',
    promptEn: 'Sell 10 boxes of gloves on credit to Rezaei',
    categoryFa: 'فروش',
    categoryEn: 'Sales',
  },
  {
    id: 'purchase_draft',
    labelFa: 'پیش‌نویس خرید کالا',
    labelEn: 'Purchase draft',
    promptFa: 'از شرکت پارس ۵ کارتن سرم خرید کن',
    promptEn: 'Purchase 5 cartons of saline from Pars Co',
    categoryFa: 'خرید',
    categoryEn: 'Purchase',
  },
  {
    id: 'checks_due',
    labelFa: 'تحلیل چک‌های سررسید',
    labelEn: 'Due checks summary',
    promptFa: 'چک‌های سررسید این هفته را بررسی کن',
    promptEn: 'Review checks due this week',
    categoryFa: 'مالی',
    categoryEn: 'Finance',
  },
  {
    id: 'policy_rule',
    labelFa: 'تغییر سقف تأیید دسترسی',
    labelEn: 'Update approval policy',
    promptFa: 'سقف تایید حسابدار را ۲۰ میلیون کن',
    promptEn: 'Set accountant approval limit to 20M',
    categoryFa: 'سیاست',
    categoryEn: 'Policy',
  },
  {
    id: 'low_stock',
    labelFa: 'کالاهای رو به اتمام',
    labelEn: 'Low stock items',
    promptFa: 'کالاهای رو به اتمام انبار را نشان بده',
    promptEn: 'Show low stock warehouse items',
    categoryFa: 'انبار',
    categoryEn: 'Stock',
  },
];

function getContextualPrompts(pillar?: string, subTarget?: string): SmartPromptChip[] {
  if (pillar === 'business_space' && subTarget === 'sales') {
    return [
      {
        id: 'ctx_receivables',
        labelFa: 'پیگیری مطالبات معوق',
        labelEn: 'Overdue receivables',
        promptFa: 'مشتریان بدهکار و مطالبات سررسیدگذشته را با اولویت پیگیری مرتب کن.',
        promptEn: 'Prioritize overdue customer balances and receivables for follow-up.',
        categoryFa: 'فروش',
        categoryEn: 'Sales',
      },
      {
        id: 'ctx_proforma',
        labelFa: 'آماده‌سازی پیش‌فاکتور',
        labelEn: 'Prepare proforma',
        promptFa: 'برای مشتری و اقلامی که می‌گویم پیش‌فاکتور فروش آماده کن.',
        promptEn: 'Prepare a sales proforma for the customer and items I specify.',
        categoryFa: 'پیش‌نویس',
        categoryEn: 'Draft',
      },
      ...CORE_PROMPTS.filter((p) => p.id !== 'sale_draft').slice(0, 4),
    ];
  }
  if (pillar === 'business_space' && subTarget === 'inventory') {
    return [
      {
        id: 'ctx_expiry',
        labelFa: 'بررسی کمبود و انقضا',
        labelEn: 'Low stock & expiry',
        promptFa: 'موجودی زیر نقطه سفارش و بچ‌های نزدیک انقضا را مرتب کن.',
        promptEn: 'Review low-stock items and batches nearing expiry.',
        categoryFa: 'انبار',
        categoryEn: 'Stock',
      },
      ...CORE_PROMPTS.filter((p) => p.id !== 'low_stock').slice(0, 5),
    ];
  }
  if (pillar === 'business_space' && subTarget === 'accountant') {
    return [
      {
        id: 'ctx_recon',
        labelFa: 'مغایرت‌های مالی',
        labelEn: 'Financial discrepancies',
        promptFa: 'مغایرت‌های مالی، اسناد تکراری و موارد نیازمند تطبیق را گزارش کن.',
        promptEn: 'Report financial discrepancies, duplicate docs, and reconciliation gaps.',
        categoryFa: 'مالی',
        categoryEn: 'Finance',
      },
      ...CORE_PROMPTS.slice(0, 5),
    ];
  }
  if (pillar === 'business_space' && subTarget === 'purchases') {
    return [
      {
        id: 'ctx_purchase_review',
        labelFa: 'بررسی سفارش‌های خرید باز',
        labelEn: 'Open purchase orders',
        promptFa: 'سفارش‌های خرید باز و تأمین‌کنندگان دارای تعهد معوق را نشان بده.',
        promptEn: 'Show open purchase orders and pending supplier deliveries.',
        categoryFa: 'خرید',
        categoryEn: 'Purchase',
      },
      ...CORE_PROMPTS.filter((p) => p.id !== 'purchase_draft').slice(0, 5),
    ];
  }
  return CORE_PROMPTS;
}

function triggerHaptic(kind: 'tap' | 'success' = 'tap') {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  try {
    navigator.vibrate(kind === 'success' ? [12, 30, 18] : 8);
  } catch {
    // Haptics optional on unsupported devices
  }
}

/** Detect weak/reduced-transparency environments so the capsule degrades cleanly to solid glass. */
function useCapsuleNoBlur(): boolean {
  const [noBlur, setNoBlur] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia?.('(prefers-reduced-transparency: reduce)');
    const nav = navigator as Navigator & {
      deviceMemory?: number;
      connection?: { saveData?: boolean };
    };
    const compute = () => {
      const lowMem = typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 2;
      const saveData = Boolean(nav.connection?.saveData);
      setNoBlur(Boolean(mq?.matches || lowMem || saveData));
    };
    compute();
    mq?.addEventListener?.('change', compute);
    return () => mq?.removeEventListener?.('change', compute);
  }, []);
  return noBlur;
}

/**
 * Beris Live Capsule v1 — unified AI entry point & live status surface.
 * One persistent morphing dark/graphite glass shape anchored bottom-center:
 * - Spring physics via `motion/react` (stiffness 320, damping 25)
 * - Supports all 8 spec states + split background bubble
 * - Zero layout shift, zero collision with inline Siri panel, zero auto-commit
 */
export function AiDock({
  workspaceContextLabel,
  activePillar,
  activeSubTarget,
  commandInput = '',
  onCommandInputChange,
  onSubmitCommand,
  onCancelCommand,
  commandBusy = false,
  intent = 'idle',
  intentLabel = null,
  isRecordingVoice,
  onToggleVoice,
  onTriggerScanCamera,
  onTriggerUploadFile,
  onOpenAiConversation,
  onOpenAiWorkspace,
  onOpenQuickAdd,
  onOpenCommandPalette,
  onOpenNotifications,
  onOpenApprovals,
  isOffline = false,
  pendingQueueCount = 0,
  approvalBadgeCount = 0,
  notificationCount = 0,
  liveActivity = null,
  capsuleEvent = null,
  backgroundTasks = [],
  grantedPermissions = null,
  onCapsuleAction,
  onDismissCapsuleEvent,
  onUndoInvoice,
  onDismissLiveActivity,
  inlineConversationOpen = false,
  sidebarCollapsed = false,
  isEn = false,
}: AiDockProps) {
  const tr = (fa: string, en: string) => (isEn ? en : fa);
  const fmtNum = (n: number) => (isEn ? String(n) : toPersianDigits(n));
  const { formatMoney } = useI18n();
  const prefersReducedMotion = useReducedMotion();
  const noBlur = useCapsuleNoBlur();

  const [minimized, setMinimized] = useState(false);
  const [trayOpen, setTrayOpen] = useState(false);
  const [sourceOpen, setSourceOpen] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const iconRefs = useRef<Array<HTMLElement | null>>([]);
  const [iconScales, setIconScales] = useState<number[]>([1, 1, 1, 1, 1]);

  const hasText = commandInput.trim().length > 0;
  const aiState = isRecordingVoice
    ? 'listening'
    : commandBusy
      ? 'thinking'
      : hasText
        ? 'ready'
        : 'idle';

  // Derive the canonical Spec v1 CapsuleState for aria-live announcements & overlay cards
  const capsuleState: CapsuleState = useMemo(() => {
    if (isRecordingVoice) return 'listening';
    if (commandBusy) return 'working';
    if (capsuleEvent?.draft) return 'draft';
    if (capsuleEvent?.items) return 'answer';
    if (capsuleEvent?.priority === 'attention') return 'alert';
    if (capsuleEvent?.undoInvoiceId) return 'confirmed';
    if (liveActivity?.undoInvoiceId) return 'confirmed';
    if (hasText || trayOpen) return 'typing';
    return 'idle';
  }, [isRecordingVoice, commandBusy, capsuleEvent, liveActivity, hasText, trayOpen]);

  const announcement = useMemo(
    () => getCapsuleAnnouncementFa(capsuleState, capsuleEvent, isEn),
    [capsuleState, capsuleEvent, isEn]
  );

  // Subtle haptic pulse on key real state transitions
  const prevStateRef = useRef<CapsuleState>('idle');
  useEffect(() => {
    const prev = prevStateRef.current;
    if (prev !== capsuleState) {
      if (capsuleState === 'confirmed') triggerHaptic('success');
      else if (capsuleState === 'listening' || capsuleState === 'draft') triggerHaptic('tap');
      prevStateRef.current = capsuleState;
      setSourceOpen(false);
    }
  }, [capsuleState]);

  const contextualPrompts = useMemo(
    () => getContextualPrompts(activePillar, activeSubTarget),
    [activePillar, activeSubTarget]
  );

  // Close capabilities tray or capsule draft on outside click / Escape
  // Listeners are registered once; the changing values are read through a ref.
  const dismissStateRef = useRef({ trayOpen, hasCapsuleEvent: Boolean(capsuleEvent), onDismissCapsuleEvent });
  useEffect(() => {
    dismissStateRef.current = { trayOpen, hasCapsuleEvent: Boolean(capsuleEvent), onDismissCapsuleEvent };
  });
  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (
        dismissStateRef.current.trayOpen &&
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setTrayOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const state = dismissStateRef.current;
        if (state.trayOpen) setTrayOpen(false);
        else if (state.hasCapsuleEvent) state.onDismissCapsuleEvent?.();
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  // Ctrl+J focuses the Live Capsule; Alt+A expands the connected capabilities deck
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const wantsFocus = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j';
      const wantsTray = e.altKey && e.key.toLowerCase() === 'a';
      if (wantsFocus || wantsTray) {
        e.preventDefault();
        setMinimized(false);
        if (wantsTray) setTrayOpen((v) => !v);
        window.setTimeout(() => inputRef.current?.focus(), 0);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Desktop Gaussian icon magnification (σ ≈ 58px, peak ×1.38) per Spec §2.
  // Icon centers are measured once per hover (and after resize) and the scale update is
  // throttled to one per animation frame, so mouse moves never read layout.
  const iconCentersRef = useRef<Array<number | null> | null>(null);
  const pendingPointerXRef = useRef<number | null>(null);
  const magnifyFrameRef = useRef<number | null>(null);

  const measureIconCenters = useCallback(() => {
    iconCentersRef.current = iconRefs.current.map((el) => {
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return rect.left + rect.width / 2;
    });
  }, []);

  useEffect(() => {
    const invalidate = () => {
      iconCentersRef.current = null;
    };
    window.addEventListener('resize', invalidate);
    return () => {
      window.removeEventListener('resize', invalidate);
      if (magnifyFrameRef.current !== null) window.cancelAnimationFrame(magnifyFrameRef.current);
    };
  }, []);

  const handleIconPointerMove = useCallback(
    (clientX: number) => {
      if (prefersReducedMotion) return;
      pendingPointerXRef.current = clientX;
      if (magnifyFrameRef.current !== null) return;
      magnifyFrameRef.current = window.requestAnimationFrame(() => {
        magnifyFrameRef.current = null;
        const pointer = pendingPointerXRef.current;
        if (pointer === null) return;
        if (!iconCentersRef.current) measureIconCenters();
        const sigma = 58;
        const next = (iconCentersRef.current ?? []).map((center) => {
          if (center === null) return 1;
          const dist = pointer - center;
          const gain = Math.exp(-(dist * dist) / (2 * sigma * sigma));
          return Number((1 + 0.34 * gain).toFixed(3));
        });
        while (next.length < 5) next.push(1);
        setIconScales((prev) => (prev.length === next.length && prev.every((v, i) => v === next[i]) ? prev : next));
      });
    },
    [prefersReducedMotion, measureIconCenters]
  );

  const resetIconMagnification = useCallback(() => {
    pendingPointerXRef.current = null;
    if (magnifyFrameRef.current !== null) {
      window.cancelAnimationFrame(magnifyFrameRef.current);
      magnifyFrameRef.current = null;
    }
    iconCentersRef.current = null;
    setIconScales((prev) => (prev.every((v) => v === 1) ? prev : [1, 1, 1, 1, 1]));
  }, []);

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = commandInput.trim();
    if (!trimmed || commandBusy) return;
    setTrayOpen(false);
    onSubmitCommand?.(trimmed);
  };

  const handlePromptClick = (promptText: string) => {
    onCommandInputChange?.(promptText);
    setTrayOpen(false);
    if (onSubmitCommand && !commandBusy) {
      onSubmitCommand(promptText);
    } else {
      inputRef.current?.focus();
    }
  };

  const resolvedIntentChip = useMemo(() => {
    if (!hasText) return null;
    if (intentLabel) return intentLabel;
    if (intent === 'transaction') return tr('سند و تراکنش', 'Transaction');
    if (intent === 'policy') return tr('سیاست دسترسی', 'Policy');
    return null;
  }, [hasText, intent, intentLabel, isEn]); // eslint-disable-line react-hooks/exhaustive-deps

  const isSuccessActivity = Boolean(liveActivity?.message.includes('✓'));
  const isErrorActivity = Boolean(
    liveActivity?.message &&
      /(خطا|ناموفق|مجاز نیست|error|failed|denied|invalid)/i.test(liveActivity.message)
  );

  // Permitted actions for structured draft/alert capsule card
  const permittedEventActions = useMemo(
    () =>
      capsuleEvent ? filterPermittedCapsuleActions(capsuleEvent.actions, grantedPermissions) : [],
    [capsuleEvent, grantedPermissions]
  );

  // Split 56px background bubble (Spec §2 & §3): real offline queue, background job, or pending approvals
  const synthesizedBgTasks = useMemo(() => {
    if (backgroundTasks.length > 0) return backgroundTasks;
    const items: CapsuleEvent[] = [];
    if (isOffline || pendingQueueCount > 0) {
      items.push({
        id: 'bg-offline-queue',
        kind: 'sync',
        priority: 'background',
        title: pendingQueueCount > 0
          ? isEn ? `Offline · ${fmtNum(pendingQueueCount)} queued` : `آفلاین · ${fmtNum(pendingQueueCount)} در صف`
          : tr('حالت آفلاین', 'Offline'),
        actions: [],
      });
    }
    if (approvalBadgeCount > 0) {
      items.push({
        id: 'bg-approvals',
        kind: 'approval',
        priority: 'background',
        title: isEn
          ? `${fmtNum(approvalBadgeCount)} pending approval`
          : `${fmtNum(approvalBadgeCount)} تأیید در انتظار`,
        actions: [],
      });
    }
    return items.slice(0, 2);
  }, [backgroundTasks, isOffline, pendingQueueCount, approvalBadgeCount, isEn]); // eslint-disable-line react-hooks/exhaustive-deps

  // Avoid duplicate floating pills & collisions whenever inline Siri conversation panel is open
  const showFloatingSatellite = !inlineConversationOpen;
  const showWorkingIsland = showFloatingSatellite && (isRecordingVoice || commandBusy);
  const showLiveActivityPill =
    showFloatingSatellite &&
    Boolean(liveActivity) &&
    !isRecordingVoice &&
    !commandBusy &&
    !capsuleEvent;

  const showSplitBubble =
    showFloatingSatellite &&
    !minimized &&
    !hasText &&
    !liveActivity &&
    !capsuleEvent &&
    !isRecordingVoice &&
    !commandBusy &&
    canShowSplitBubble(capsuleState, synthesizedBgTasks, trayOpen);

  const springTransition = prefersReducedMotion ? { duration: 0.01 } : CAPSULE_SPRING;
  const contentTransition = prefersReducedMotion
    ? { duration: 0.01 }
    : { duration: 0.28, ease: CAPSULE_CONTENT_EASE };

  // Dynamic Island fluid max-width morphs per active state
  const shellWidthClass = minimized
    ? 'w-auto'
    : trayOpen || capsuleEvent?.draft || capsuleEvent?.items
      ? 'w-full max-w-[min(calc(100vw-24px),640px)]'
      : isRecordingVoice
        ? 'w-full max-w-[min(calc(100vw-24px),460px)]'
        : commandBusy
          ? 'w-full max-w-[min(calc(100vw-24px),440px)]'
          : hasText
            ? 'w-full max-w-[min(calc(100vw-24px),620px)]'
            : 'w-full max-w-[min(calc(100vw-24px),540px)]';

  // The shell only needs layout measurement when something that can change its size changes,
  // not on every keystroke re-render.
  const shellLayoutKey = [
    shellWidthClass,
    trayOpen,
    Boolean(capsuleEvent),
    showWorkingIsland,
    showLiveActivityPill,
    showSplitBubble,
    hasText,
    isRecordingVoice,
    commandBusy,
    Boolean(resolvedIntentChip),
    sourceOpen,
    capsuleEvent?.id ?? '',
  ].join('|');

  const capsuleBaseClass =`beris-live-capsule ${noBlur ? 'capsule-no-blur' : ''}`;

  const primaryBgTask = synthesizedBgTasks[0] ?? null;

  return (
    <div
      data-testid="beris-ai-dock"
      role="region"
      aria-label={tr('نوار ابزار هوشمند پایین صفحه', 'Bottom AI dock')}
      className={`no-print fixed inset-x-0 md:inset-x-auto md:end-0 ${
        sidebarCollapsed ? 'md:start-[74px]' : 'md:start-[248px]'
      } bottom-[calc(4.75rem+env(safe-area-inset-bottom))] md:bottom-4 z-[35] w-full md:w-auto flex justify-center px-3 sm:px-6 pb-1 pointer-events-none`}
    >
      {/* Screen-reader live region announcing every state change in plain Persian */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      <motion.div
        ref={containerRef}
        layout={!prefersReducedMotion}
        layoutDependency={shellLayoutKey}
        transition={springTransition}
        data-ai-state={aiState}
        data-capsule-state={capsuleState}
        className={`pointer-events-auto ai-dock-shell ${shellWidthClass}`}
      >
        {minimized ? (
          <motion.button
            type="button"
            layout={!prefersReducedMotion}
            layoutDependency={shellLayoutKey}
            transition={springTransition}
            onClick={() => setMinimized(false)}
            aria-label={tr('باز کردن نوار هوشمند', 'Expand AI dock')}
            className={`${capsuleBaseClass} rounded-full h-10 px-3.5 flex items-center gap-2 text-[12px] font-medium cursor-pointer`}
          >
            {isRecordingVoice ? (
              <span className="ai-dynamic-island-dot ai-dynamic-island-dot-live" />
            ) : commandBusy ? (
              <span className="ai-dynamic-island-loader" />
            ) : isOffline ? (
              <span className="w-2 h-2 rounded-full bg-[#E4B24C] shrink-0" />
            ) : (
              <span className="capsule-orb-core w-3.5 h-3.5 rounded-full shrink-0" />
            )}
            <span>
              {isRecordingVoice
                ? tr('در حال شنیدن', 'Listening')
                : commandBusy
                  ? tr('در حال پردازش', 'Thinking')
                  : tr('دستیار', 'Assistant')}
            </span>
            {approvalBadgeCount > 0 && !isRecordingVoice && !commandBusy && (
              <span className="px-1.5 py-0.5 rounded-full bg-white/14 text-[10px] font-semibold tabular-nums text-white">
                {fmtNum(approvalBadgeCount)}
              </span>
            )}
            <ChevronUp className="w-3.5 h-3.5 text-white/60" />
          </motion.button>
        ) : (
          <div className="relative flex flex-col items-center gap-2">
            {/* Expanded Capabilities & Connected OS Deck */}
            <AnimatePresence>
              {trayOpen && (
                <motion.div
                  key="capabilities-tray"
                  data-testid="ai-capabilities-tray"
                  initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.97 }}
                  transition={contentTransition}
                  className={`${capsuleBaseClass} w-full max-h-[min(62vh,520px)] overflow-y-auto overscroll-contain rounded-[28px] p-4 space-y-3.5`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="capsule-orb-core w-6 h-6 rounded-full shrink-0" aria-hidden="true" />
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold text-white truncate">
                          {tr('مرکز قابلیت‌های هوشمند بریس', 'Beris AI Capabilities')}
                        </div>
                        <div className="text-[11px] text-white/55 truncate">
                          {workspaceContextLabel
                            ? tr(
                                `فعال روی فضای کاری: ${workspaceContextLabel}`,
                                `Active workspace: ${workspaceContextLabel}`
                              )
                            : tr(
                                'تشخیص خودکار فرمان، پیش‌نویس، تحلیل و قوانین دسترسی',
                                'Auto-detects intents, drafts, analytics & policy rules'
                              )}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {isOffline && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#E4B24C]/18 text-[#E4B24C] text-[10.5px] font-medium tabular-nums">
                          <WifiOff className="w-3 h-3" />
                          {pendingQueueCount > 0 ? fmtNum(pendingQueueCount) : tr('آفلاین', 'Offline')}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => setTrayOpen(false)}
                        aria-label={tr('بستن پنل قابلیت‌های هوشمند', 'Close AI capabilities tray')}
                        className="w-8 h-8 rounded-full hover:bg-white/12 text-white/65 hover:text-white flex items-center justify-center cursor-pointer transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Direct Connected OS Actions Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {onOpenAiWorkspace && (
                      <button
                        type="button"
                        onClick={() => {
                          setTrayOpen(false);
                          onOpenAiWorkspace();
                        }}
                        className="p-2.5 rounded-2xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-start transition-colors cursor-pointer"
                      >
                        <Bot className="w-4 h-4 text-[#34C4B3] mb-1.5" strokeWidth={1.75} />
                        <div className="text-[11.5px] font-semibold text-white">
                          {tr('مرکز فرمان AI', 'AI Command Center')}
                        </div>
                        <div className="text-[10px] text-white/50 truncate">
                          {tr('برنامه‌ریزی و اجرا', 'Plan & execute')}
                        </div>
                      </button>
                    )}
                    {onOpenAiConversation && (
                      <button
                        type="button"
                        onClick={() => {
                          setTrayOpen(false);
                          onOpenAiConversation();
                        }}
                        className="p-2.5 rounded-2xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-start transition-colors cursor-pointer"
                      >
                        <History className="w-4 h-4 text-white/85 mb-1.5" strokeWidth={1.75} />
                        <div className="text-[11.5px] font-semibold text-white">
                          {tr('گفتگو و تاریخچه', 'Conversation & History')}
                        </div>
                        <div className="text-[10px] text-white/50 truncate">
                          {tr('پاسخ و مکالمات قبلی', 'Answers & past chats')}
                        </div>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setTrayOpen(false);
                        onTriggerScanCamera();
                      }}
                      className="p-2.5 rounded-2xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-start transition-colors cursor-pointer"
                    >
                      <Camera className="w-4 h-4 text-white/85 mb-1.5" strokeWidth={1.75} />
                      <div className="text-[11.5px] font-semibold text-white">
                        {tr('اسکن هوشمند فاکتور', 'Camera OCR Scan')}
                      </div>
                      <div className="text-[10px] text-white/50 truncate">
                        {tr('خواندن عکس و رسید', 'Scan receipt photo')}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTrayOpen(false);
                        (onTriggerUploadFile ?? onTriggerScanCamera)();
                      }}
                      className="p-2.5 rounded-2xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-start transition-colors cursor-pointer"
                    >
                      <FileUp className="w-4 h-4 text-white/85 mb-1.5" strokeWidth={1.75} />
                      <div className="text-[11.5px] font-semibold text-white">
                        {tr('تحلیل تصویر یا PDF', 'Analyze Image/PDF')}
                      </div>
                      <div className="text-[10px] text-white/50 truncate">
                        {tr('چک و اسناد رسمی', 'Cheque & documents')}
                      </div>
                    </button>
                  </div>

                  {/* Live OS Shortcut Strip */}
                  {(onOpenQuickAdd ||
                    onOpenCommandPalette ||
                    (approvalBadgeCount > 0 && onOpenApprovals) ||
                    (notificationCount > 0 && onOpenNotifications)) && (
                    <div className="flex flex-wrap gap-1.5">
                      {onOpenQuickAdd && (
                        <button
                          type="button"
                          onClick={() => {
                            setTrayOpen(false);
                            onOpenQuickAdd();
                          }}
                          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-[#34C4B3] text-[#07211e] hover:bg-[#49d2c2] text-[11px] font-semibold cursor-pointer transition-colors"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>{tr('ایجاد سریع', 'Quick create')}</span>
                        </button>
                      )}
                      {onOpenCommandPalette && (
                        <button
                          type="button"
                          onClick={() => {
                            setTrayOpen(false);
                            onOpenCommandPalette();
                          }}
                          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-white/[0.08] hover:bg-white/[0.15] text-white/90 text-[11px] font-medium cursor-pointer transition-colors"
                        >
                          <Command className="w-3 h-3" />
                          <span>{tr('پالت فرمان (Ctrl+K)', 'Palette (Ctrl+K)')}</span>
                        </button>
                      )}
                      {approvalBadgeCount > 0 && onOpenApprovals && (
                        <button
                          type="button"
                          onClick={() => {
                            setTrayOpen(false);
                            onOpenApprovals();
                          }}
                          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-white/[0.08] hover:bg-white/[0.15] text-white text-[11px] font-medium tabular-nums cursor-pointer transition-colors"
                        >
                          <Inbox className="w-3 h-3" />
                          <span>
                            {isEn
                              ? `${fmtNum(approvalBadgeCount)} approvals waiting`
                              : `${fmtNum(approvalBadgeCount)} تأیید در انتظار`}
                          </span>
                        </button>
                      )}
                      {notificationCount > 0 && onOpenNotifications && (
                        <button
                          type="button"
                          onClick={() => {
                            setTrayOpen(false);
                            onOpenNotifications();
                          }}
                          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-white/[0.08] hover:bg-white/[0.15] text-white text-[11px] font-medium tabular-nums cursor-pointer transition-colors"
                        >
                          <Bell className="w-3 h-3" />
                          <span>
                            {isEn
                              ? `${fmtNum(notificationCount)} alerts`
                              : `${fmtNum(notificationCount)} اعلان`}
                          </span>
                        </button>
                      )}
                    </div>
                  )}

                  {/* Context-Adaptive Smart Commands */}
                  <div className="space-y-2 pt-0.5">
                    <div className="flex items-center justify-between text-[11px] font-medium text-white/55 px-0.5">
                      <span>{tr('پیشنهادهای هوشمند این صفحه', 'Smart commands for this view')}</span>
                      <span className="inline-flex items-center gap-1 text-[10.5px] text-white/65">
                        <ShieldCheck className="w-3 h-3 text-[#34C4B3]" />
                        <span>{tr('نیاز به تأیید انسانی', 'Human-approved')}</span>
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {contextualPrompts.map((chip) => (
                        <button
                          key={chip.id}
                          type="button"
                          onClick={() => handlePromptClick(isEn ? chip.promptEn : chip.promptFa)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/[0.07] hover:bg-white/[0.14] border border-white/[0.08] text-[11.5px] text-white/90 transition-colors cursor-pointer"
                        >
                          <span className="text-[10px] font-medium text-[#34C4B3]">
                            {isEn ? chip.categoryEn : chip.categoryFa}
                          </span>
                          <span>{isEn ? chip.labelEn : chip.labelFa}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Structured Live Capsule Draft / Answer / Alert Card (when not in full Siri panel) */}
            <AnimatePresence>
              {showFloatingSatellite && capsuleEvent && !trayOpen && !isRecordingVoice && !commandBusy && (
                <motion.div
                  key={`capsule-evt-${capsuleEvent.id}`}
                  data-testid={`capsule-card-${capsuleState}`}
                  initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 10, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.97 }}
                  transition={contentTransition}
                  className={`${capsuleBaseClass} w-full max-w-[min(calc(100vw-24px),420px)] rounded-[28px] p-4 space-y-3`}
                >
                  {capsuleEvent.draft ? (
                    <>
                      <div className="flex items-start justify-between gap-2">
                        <div className="space-y-0.5 min-w-0">
                          <div className="flex items-center gap-2 text-[11px] text-white/60 tabular-nums">
                            <span className="text-[#34C4B3] font-medium">
                              {tr('پیش‌نویس', 'Draft')}
                            </span>
                            {typeof capsuleEvent.confidence === 'number' && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>
                                  {tr(
                                    `اطمینان ${fmtNum(Math.round(capsuleEvent.confidence * 100))}٪`,
                                    `${Math.round(capsuleEvent.confidence * 100)}% confident`
                                  )}
                                </span>
                              </>
                            )}
                          </div>
                          <div className="text-[14px] font-semibold text-white truncate">
                            {capsuleEvent.title}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={onDismissCapsuleEvent}
                          aria-label={tr('بستن پیش‌نویس', 'Dismiss draft')}
                          className="w-7 h-7 rounded-full hover:bg-white/12 text-white/55 hover:text-white flex items-center justify-center shrink-0 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="divide-y divide-white/[0.08]">
                        {capsuleEvent.draft.fields.slice(0, 3).map((field) => (
                          <div
                            key={field.label}
                            className="py-1.5 flex items-center justify-between gap-3 text-[13px]"
                          >
                            <span className="text-white/60">{field.label}</span>
                            <span className="font-medium text-white tabular-nums truncate">
                              {field.value}
                            </span>
                          </div>
                        ))}
                      </div>

                      {capsuleEvent.draft.total && (
                        <div className="pt-1 flex items-baseline justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => setSourceOpen((v) => !v)}
                            className="text-[11px] text-[#34C4B3] hover:underline font-medium cursor-pointer"
                          >
                            {tr('منبع', 'Source')}
                          </button>
                          <div className="text-[20px] font-bold text-white tabular-nums">
                            {formatMoney(capsuleEvent.draft.total.amountRial)}
                          </div>
                        </div>
                      )}

                      {sourceOpen && capsuleEvent.draft.total && (
                        <div className="text-[11px] text-white/60 rounded-xl bg-white/[0.05] px-3 py-2 tabular-nums">
                          {capsuleEvent.sourceLabel || capsuleEvent.draft.total.sourceId}
                        </div>
                      )}

                      {capsuleEvent.question && (
                        <div className="rounded-2xl bg-[#E4B24C]/12 border border-[#E4B24C]/25 p-2.5 space-y-2">
                          <p className="text-[12px] text-[#f5d38c] leading-relaxed">
                            {capsuleEvent.question.text}
                          </p>
                          <div className="flex flex-wrap gap-1.5">
                            {capsuleEvent.question.options.map((opt) => (
                              <button
                                key={opt}
                                type="button"
                                onClick={() => onCapsuleAction?.(capsuleEvent, 'clarify', opt)}
                                className="min-h-[34px] px-3 rounded-full bg-white/12 hover:bg-white/22 text-white text-[12px] font-medium cursor-pointer"
                              >
                                {opt}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {permittedEventActions.length > 0 && (
                        <div className="flex items-center gap-2 pt-1">
                          {permittedEventActions.map((act) => (
                            <button
                              key={act.id}
                              type="button"
                              onClick={() => onCapsuleAction?.(capsuleEvent, act.id)}
                              className={`flex-1 min-h-[44px] px-4 rounded-full text-[13px] font-semibold cursor-pointer transition-colors ${
                                act.intent === 'primary'
                                  ? 'bg-[#34C4B3] hover:bg-[#49d2c2] text-[#07211e]'
                                  : 'bg-white/10 hover:bg-white/18 text-white'
                              }`}
                            >
                              {act.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  ) : capsuleEvent.items ? (
                    <>
                      <div className="flex items-start justify-between gap-2">
                        <div className="text-[14px] font-semibold text-white">{capsuleEvent.title}</div>
                        <button
                          type="button"
                          onClick={onDismissCapsuleEvent}
                          aria-label={tr('بستن پاسخ', 'Dismiss answer')}
                          className="w-7 h-7 rounded-full hover:bg-white/12 text-white/55 hover:text-white flex items-center justify-center shrink-0 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="divide-y divide-white/[0.08]">
                        {capsuleEvent.items.slice(0, 3).map((item) => (
                          <div key={item.label} className="py-1.5 flex items-center justify-between gap-3 text-[13px]">
                            <span className="text-white/65 truncate">{item.label}</span>
                            <span className="text-white font-semibold tabular-nums shrink-0">{item.value}</span>
                          </div>
                        ))}
                      </div>
                      {permittedEventActions.length > 0 && (
                        <button
                          type="button"
                          onClick={() => onCapsuleAction?.(capsuleEvent, permittedEventActions[0].id)}
                          className="w-full min-h-[40px] rounded-full bg-white/10 hover:bg-white/18 text-white text-[12.5px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <span>{permittedEventActions[0].label}</span>
                          <ArrowUpLeft className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </>
                  ) : (
                    /* Attention alert state */
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="capsule-alert-dot shrink-0" aria-hidden="true" />
                        <div className="min-w-0">
                          <div className="text-[13px] font-semibold text-white truncate">
                            {capsuleEvent.title}
                          </div>
                          {capsuleEvent.subtitle && (
                            <div className="text-[11.5px] text-white/60 truncate tabular-nums">
                              {capsuleEvent.subtitle}
                            </div>
                          )}
                        </div>
                      </div>
                      {permittedEventActions[0] && (
                        <button
                          type="button"
                          onClick={() => onCapsuleAction?.(capsuleEvent, permittedEventActions[0].id)}
                          className="min-h-[34px] px-3.5 rounded-full bg-[#E4B24C] text-[#1a1405] text-[12px] font-semibold shrink-0 cursor-pointer"
                        >
                          {permittedEventActions[0].label}
                        </button>
                      )}
                    </div>
                  )}
                </motion.div>
              )}
            </AnimatePresence>

            {/* Minimal Active Working / Listening Island (suppressed when Siri inline card is open) */}
            <AnimatePresence>
              {showWorkingIsland && (
                <motion.div
                  key="working-island"
                  data-testid="ai-dynamic-island"
                  data-state={isRecordingVoice ? 'listening' : 'thinking'}
                  aria-live="polite"
                  initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.92 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.94 }}
                  transition={contentTransition}
                  className={`${capsuleBaseClass} inline-flex items-center justify-center gap-2.5 px-4 py-1.5 rounded-full text-[12px] font-medium`}
                >
                  {isRecordingVoice ? (
                    <>
                      <span className="ai-dynamic-island-dot ai-dynamic-island-dot-live" />
                      <span>{tr('در حال شنیدن', 'Listening')}</span>
                      <span aria-hidden="true" className="flex items-center gap-[2.5px] h-3">
                        {WAVE_BARS.slice(2, 7).map((bar, idx) => (
                          <span
                            key={idx}
                            style={{ animationDelay: bar.delay }}
                            className="ai-wave-bar w-[2px] h-3 rounded-full bg-[#34C4B3]"
                          />
                        ))}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="ai-dynamic-island-loader" />
                      <span>{tr('در حال بررسی درخواست', 'Working on your request')}</span>
                      {onCancelCommand && (
                        <button
                          type="button"
                          onClick={onCancelCommand}
                          aria-label={tr('لغو درخواست', 'Cancel request')}
                          className="text-[11px] text-white/60 hover:text-white ms-1 cursor-pointer"
                        >
                          {tr('لغو', 'Cancel')}
                        </button>
                      )}
                    </>
                  )}
                </motion.div>
              )}
            </AnimatePresence>

            {/* Confirmed / Live Activity Pill with 6-second Undo countdown bar */}
            <AnimatePresence>
              {showLiveActivityPill && liveActivity && (
                <motion.div
                  key={liveActivity.message}
                  data-testid="ai-live-activity"
                  role="status"
                  aria-live="polite"
                  initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.94 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.95 }}
                  transition={contentTransition}
                  className={`${capsuleBaseClass} relative overflow-hidden max-w-[min(calc(100vw-24px),500px)] inline-flex items-center gap-2.5 px-4 py-2 rounded-full text-[12.5px] font-medium`}
                >
                  {isSuccessActivity ? (
                    <Check className="w-3.5 h-3.5 text-[#34C4B3] shrink-0" strokeWidth={2.5} />
                  ) : isErrorActivity ? (
                    <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                  ) : (
                    <span className="w-1.5 h-1.5 rounded-full bg-white/80 shrink-0" />
                  )}
                  <span className="truncate">{liveActivity.message}</span>
                  {liveActivity.undoInvoiceId && onUndoInvoice && (
                    <button
                      type="button"
                      onClick={() => onUndoInvoice(liveActivity.undoInvoiceId!)}
                      className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white/15 hover:bg-white/25 text-white text-[11px] font-semibold shrink-0 cursor-pointer transition-colors"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>{tr('برگردان', 'Undo')}</span>
                    </button>
                  )}
                  {onDismissLiveActivity && (
                    <button
                      type="button"
                      onClick={onDismissLiveActivity}
                      aria-label={tr('بستن پیام', 'Dismiss message')}
                      className="w-5 h-5 rounded-full hover:bg-white/12 text-white/55 hover:text-white flex items-center justify-center shrink-0 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                  {liveActivity.undoInvoiceId && (
                    <span
                      aria-hidden="true"
                      className="capsule-undo-bar absolute inset-x-4 bottom-0 h-[2px] rounded-full bg-[#34C4B3]"
                    />
                  )}
                </motion.div>
              )}
            </AnimatePresence>

            {/* Primary Live Capsule Row + Split 56px Background Activity Bubble */}
            <div className="w-full flex items-center justify-center gap-2">
              <form
                onSubmit={handleSubmit}
                onMouseEnter={measureIconCenters}
                onMouseMove={(e) => handleIconPointerMove(e.clientX)}
                onMouseLeave={resetIconMagnification}
                className={`${capsuleBaseClass} flex-1 min-w-0 rounded-full px-1.5 sm:px-2 flex items-center gap-1 sm:gap-1.5 transition-[border-color] duration-200 ${
                  isRecordingVoice
                    ? 'h-[60px]'
                    : hasText
                      ? 'h-[58px]'
                      : commandBusy
                        ? 'h-[56px]'
                        : 'h-[56px]'
                }`}
              >
                {/* Start: crisp action icons with Gaussian hover magnification on desktop */}
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    ref={(el) => {
                      iconRefs.current[0] = el;
                    }}
                    type="button"
                    onClick={onToggleVoice}
                    style={{ transform: `scale(${iconScales[0]})` }}
                    aria-label={
                      isRecordingVoice
                        ? tr('توقف ضبط صدا', 'Stop recording')
                        : tr('دستور صوتی', 'Voice command')
                    }
                    title={
                      isRecordingVoice
                        ? tr('توقف ضبط صدا', 'Stop recording')
                        : tr('دستور صوتی', 'Voice command')
                    }
                    className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 cursor-pointer transition-[background-color,color,transform] duration-150 ${
                      isRecordingVoice
                        ? 'bg-rose-500 text-white shadow-sm'
                        : 'text-white/75 hover:text-white hover:bg-white/10'
                    }`}
                  >
                    {isRecordingVoice ? (
                      <Square className="w-3 h-3 fill-current" />
                    ) : (
                      <Mic className="w-[16px] h-[16px]" strokeWidth={1.8} />
                    )}
                  </button>

                  <button
                    ref={(el) => {
                      iconRefs.current[1] = el;
                    }}
                    type="button"
                    onClick={onTriggerScanCamera}
                    style={{ transform: `scale(${iconScales[1]})` }}
                    aria-label={tr('اسکن فوری با دوربین', 'Quick camera scan')}
                    title={tr('اسکن فوری با دوربین', 'Quick camera scan')}
                    className="w-9 h-9 rounded-full text-white/70 hover:text-white hover:bg-white/10 flex items-center justify-center shrink-0 cursor-pointer transition-[background-color,color,transform] duration-150"
                  >
                    <Camera className="w-[16px] h-[16px]" strokeWidth={1.8} />
                  </button>

                  <button
                    ref={(el) => {
                      iconRefs.current[2] = el;
                    }}
                    type="button"
                    onClick={onTriggerUploadFile ?? onTriggerScanCamera}
                    style={{ transform: `scale(${iconScales[2]})` }}
                    aria-label={tr('آپلود تصویر یا فایل PDF', 'Upload image or PDF')}
                    title={tr('آپلود چک، تصویر یا فایل PDF', 'Upload cheque, image or PDF')}
                    className="w-9 h-9 rounded-full text-white/70 hover:text-white hover:bg-white/10 flex items-center justify-center shrink-0 cursor-pointer transition-[background-color,color,transform] duration-150"
                  >
                    <FileUp className="w-[15px] h-[15px]" strokeWidth={1.8} />
                  </button>

                  {onOpenAiConversation && (
                    <button
                      ref={(el) => {
                        iconRefs.current[3] = el;
                      }}
                      type="button"
                      onClick={onOpenAiConversation}
                      style={{ transform: `scale(${iconScales[3]})` }}
                      aria-label={tr('گفتگو و تاریخچه', 'Conversation and history')}
                      title={tr('گفتگو و تاریخچه', 'Conversation and history')}
                      className="w-9 h-9 rounded-full text-white/70 hover:text-white hover:bg-white/10 flex items-center justify-center shrink-0 cursor-pointer transition-[background-color,color,transform] duration-150"
                    >
                      <History className="w-[15px] h-[15px]" strokeWidth={1.8} />
                    </button>
                  )}

                  <button
                    ref={(el) => {
                      iconRefs.current[4] = el;
                    }}
                    type="button"
                    onClick={() => setTrayOpen((v) => !v)}
                    style={{ transform: `scale(${iconScales[4]})` }}
                    aria-label={tr('قابلیت‌ها و فرمان‌های آماده هوشمند', 'AI capabilities & prompts')}
                    aria-expanded={trayOpen}
                    title={tr('قابلیت‌ها و فرمان‌های آماده هوشمند (Alt+A)', 'AI capabilities & prompts (Alt+A)')}
                    className={`hidden sm:flex w-9 h-9 rounded-full items-center justify-center shrink-0 cursor-pointer transition-[background-color,color,transform] duration-150 ${
                      trayOpen
                        ? 'bg-[#34C4B3] text-[#07211e]'
                        : 'text-white/70 hover:text-white hover:bg-white/10'
                    }`}
                  >
                    <LayoutGrid className="w-[15px] h-[15px]" strokeWidth={1.8} />
                  </button>
                </div>

                <span aria-hidden="true" className="w-px h-5 bg-white/12 mx-0.5 shrink-0" />

                {/* Center: acoustic wave | calm working step | command input */}
                <div className="flex-1 min-w-0 flex items-center px-1.5">
                  {isRecordingVoice ? (
                    <div
                      data-testid="ai-voice-waveform"
                      className="w-full flex items-center justify-center gap-2.5"
                    >
                      <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-white whitespace-nowrap shrink-0">
                        <span className="ai-orb-pulse w-1.5 h-1.5 rounded-full bg-rose-400" />
                        <span className="hidden sm:inline">{tr('در حال شنیدن…', 'Listening…')}</span>
                      </span>
                      <div aria-hidden="true" className="flex items-center justify-center gap-[3.5px] h-5">
                        {WAVE_BARS.map((bar, idx) => (
                          <span
                            key={idx}
                            style={{ animationDelay: bar.delay }}
                            className={`ai-wave-bar w-[2px] ${bar.height} rounded-full bg-[#34C4B3]`}
                          />
                        ))}
                      </div>
                    </div>
                  ) : commandBusy ? (
                    <div
                      data-testid="ai-processing-fx"
                      className="w-full flex items-center gap-2.5 min-w-0"
                    >
                      <span className="capsule-orb-core w-3.5 h-3.5 rounded-full shrink-0" aria-hidden="true" />
                      <span className="text-[13px] font-medium truncate ai-text-shimmer">
                        {tr('در حال تحلیل و اجرا…', 'Analyzing & executing…')}
                      </span>
                    </div>
                  ) : (
                    <div className="w-full flex items-center gap-1.5 min-w-0">
                      <input
                        ref={inputRef}
                        type="text"
                        value={commandInput}
                        onChange={(e) => onCommandInputChange?.(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape' && hasText) {
                            onCommandInputChange?.('');
                          }
                        }}
                        aria-label={tr('کنسول فرمان هوش مصنوعی', 'AI command console')}
                        placeholder={
                          workspaceContextLabel
                            ? tr(`از بریس بپرسید (${workspaceContextLabel})…`, `Ask Beris (${workspaceContextLabel})…`)
                            : tr('از بریس بپرسید یا کاری بخواهید…', 'Ask Beris anything…')
                        }
                        className="w-full min-w-0 bg-transparent text-[13.5px] text-white placeholder:text-white/48 py-1.5 focus:outline-none"
                      />
                      {resolvedIntentChip && (
                        <span className="di-intent-chip hidden sm:inline-flex items-center h-5 px-2 rounded-full bg-[#34C4B3]/18 text-[#7be0d4] text-[10px] font-medium whitespace-nowrap shrink-0">
                          {resolvedIntentChip}
                        </span>
                      )}
                      {hasText && (
                        <button
                          type="button"
                          onClick={() => {
                            onCommandInputChange?.('');
                            inputRef.current?.focus();
                          }}
                          aria-label={tr('پاک کردن دستور', 'Clear command')}
                          className="w-6 h-6 rounded-full hover:bg-white/12 text-white/55 hover:text-white flex items-center justify-center shrink-0 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* End: turquoise breathing orb send button + quiet minimize */}
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="submit"
                    disabled={!hasText || commandBusy || isRecordingVoice}
                    aria-label={tr('اجرای دستور هوش مصنوعی', 'Execute AI command')}
                    title={tr('اجرای دستور هوش مصنوعی', 'Execute AI command')}
                    className={`ai-send-btn w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
                      commandBusy
                        ? 'bg-white/14 text-white cursor-wait'
                        : hasText && !isRecordingVoice
                          ? 'bg-[#34C4B3] text-[#07211e] hover:bg-[#49d2c2] shadow-sm cursor-pointer'
                          : 'capsule-orb-core text-[#07211e] opacity-90 cursor-not-allowed'
                    }`}
                  >
                    {commandBusy ? (
                      <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                    ) : (
                      <ArrowUp className="w-4 h-4 shrink-0" strokeWidth={2.4} />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setTrayOpen(false);
                      setMinimized(true);
                    }}
                    aria-label={tr('جمع کردن نوار هوشمند', 'Minimize AI dock')}
                    title={tr('جمع کردن نوار هوشمند', 'Minimize AI dock')}
                    className="hidden sm:flex w-7 h-7 rounded-full hover:bg-white/10 text-white/45 hover:text-white/85 items-center justify-center shrink-0 cursor-pointer transition-colors"
                  >
                    <ChevronDown className="w-3.5 h-3.5" />
                  </button>
                </div>
              </form>

              {/* Spec §2 & §3 Split 56px Background Activity Bubble (idle/confirmed only) */}
              <AnimatePresence>
                {showSplitBubble && primaryBgTask && (
                  <motion.button
                    key={primaryBgTask.id}
                    type="button"
                    data-testid="capsule-split-bubble"
                    title={primaryBgTask.title}
                    aria-label={primaryBgTask.title}
                    onClick={() => {
                      if (primaryBgTask.id === 'bg-offline-queue') onOpenNotifications?.();
                      else if (primaryBgTask.id === 'bg-approvals') onOpenApprovals?.();
                      else onOpenNotifications?.();
                    }}
                    initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, width: 0, scale: 0.6 }}
                    animate={{ opacity: 1, width: 56, scale: 1 }}
                    exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, width: 0, scale: 0.6 }}
                    transition={springTransition}
                    className={`${capsuleBaseClass} hidden sm:flex h-[56px] w-[56px] rounded-full items-center justify-center shrink-0 cursor-pointer relative overflow-hidden`}
                  >
                    {primaryBgTask.id === 'bg-offline-queue' ? (
                      <WifiOff className="w-4 h-4 text-[#E4B24C]" strokeWidth={2} />
                    ) : (
                      <Inbox className="w-4 h-4 text-[#34C4B3]" strokeWidth={2} />
                    )}
                    {primaryBgTask.id === 'bg-approvals' && approvalBadgeCount > 0 && (
                      <span className="absolute top-2 end-2 min-w-[16px] h-[16px] px-1 rounded-full bg-[#34C4B3] text-[#07211e] text-[9.5px] font-bold flex items-center justify-center tabular-nums">
                        {fmtNum(Math.min(approvalBadgeCount, 99))}
                      </span>
                    )}
                    {primaryBgTask.id === 'bg-offline-queue' && pendingQueueCount > 0 && (
                      <span className="absolute top-2 end-2 min-w-[16px] h-[16px] px-1 rounded-full bg-[#E4B24C] text-[#1a1405] text-[9.5px] font-bold flex items-center justify-center tabular-nums">
                        {fmtNum(Math.min(pendingQueueCount, 99))}
                      </span>
                    )}
                  </motion.button>
                )}
              </AnimatePresence>
            </div>
          </div>
        )}
      </motion.div>
    </div>
  );
}
