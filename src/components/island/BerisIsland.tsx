import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { AnimatePresence, motion, useMotionValue, useReducedMotion } from 'motion/react';
import {
  AlertCircle,
  ArrowUp,
  Bell,
  CalendarDays,
  Camera,
  Check,
  ChevronDown,
  Clock,
  FileText,
  History,
  Inbox,
  LayoutGrid,
  Loader2,
  MessageCircle,
  Mic,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Timer,
  SlidersHorizontal,
  WifiOff,
  X,
  type LucideIcon,
} from 'lucide-react';
import { toPersianDigits, createPersianMatcher } from '../../engine/persian.ts';
import type { TeamShape } from '../../engine/experience.ts';
import type { RoleId } from '../../engine/osContracts.ts';
import type { ShellFeature } from '../../engine/types.ts';
import { motionFor, reducedFade, spring } from '../../lib/motion.ts';
import {
  applyTeamShapeToNavGroups,
  getAuthorizedQuickCreateActions,
  getVisibleNavigationGroupsForContext,
  type PermissionKey,
  type QuickCreateActionDef,
  type ShellPillarId,
} from '../../navigation/navigationRegistry.ts';
import { useFocusTrap } from '../os/GlassPrimitives.tsx';
import { getCapsuleAnnouncementFa, type CapsuleEvent } from '../os/capsuleTypes.ts';
import type { IslandAttentionQueue, IslandNotification } from './IslandAttention.tsx';
import { IslandEventCard } from './IslandEventCard.tsx';
import {
  CAPTURE_ICONS,
  ISLAND_OPEN_EVENT,
  attentionCount,
  deriveLiveActivity,
  getContextualPrompts,
  getSessionQuickTasks,
  islandReducer,
  sessionNavTarget,
  type IslandAction,
  type IslandMode,
  type IslandOpenMode,
} from './islandModel.ts';
import type { IslandPageContext } from './pageContext.ts';
import type { CommandIntent, GlobalSearchResultItem } from './searchTypes.ts';
import { SEARCH_DEBOUNCE_MS, clearRecentSearches, loadRecentSearches, saveRecentSearch, useScopedSearch } from './useScopedSearch.ts';
import { useSheetDrag } from './useSheetDrag.ts';
import { requestCapsulePreferences, requestPersonalTimer } from './slotIds.ts';
import './island.css';

const IslandAttention = lazy(() => import('./IslandAttention.tsx'));

/** No live status is rendered in the dock; BerisActivityCapsule owns that presentation. */
function getDockTakeover(): ReturnType<typeof deriveLiveActivity> {
  return null;
}

export type { IslandAttentionQueue, IslandNotification } from './IslandAttention.tsx';

export interface BerisIslandProps {
  isEn?: boolean;
  sidebarCollapsed?: boolean;
  /** Role and server-derived navigation permissions (same inputs the sidebar uses). */
  roleId: RoleId;
  navPermissions: Set<PermissionKey>;
  enabledModules?: readonly ShellFeature[];
  /** The same workspace and team-shape lens the sidebar uses, so search never lists a page the menu hides. */
  allowedPillars?: readonly ShellPillarId[];
  teamShape?: TeamShape;
  activePillar?: string;
  activeSubTarget?: string;

  // Search
  authToken?: string | null;
  businessId?: string;
  userId?: string;
  onSearchQueryChange?: (query: string) => void;
  onOpenSearchResult?: (item: GlobalSearchResultItem) => void;
  onNavigate: (pillar: ShellPillarId, subTarget?: string) => void;

  // Create
  onCreateAction?: (kind: QuickCreateActionDef['kind']) => void;
  /** Role session tasks that ask the command engine directly (kept separate from the conversation). */
  onRunAiPrompt?: (prompt: string) => void;
  canCreate?: boolean;

  // Assistant
  onAsk: (text: string) => void;
  classifyIntent?: (text: string) => CommandIntent;
  /** The existing inline conversation, rendered inside the panel. Always mounted so a request survives closing. */
  assistantThread?: ReactNode;
  conversationOpen?: boolean;
  onOpenConversation?: () => void;
  onCloseConversation?: () => void;
  commandBusy?: boolean;
  onCancelCommand?: () => void;
  isRecordingVoice?: boolean;
  onToggleVoice?: () => void;
  onTriggerScanCamera?: () => void;
  onTriggerUploadFile?: () => void;

  // Live activity & structured events
  liveActivity?: { message: string; undoInvoiceId?: string } | null;
  onUndoInvoice?: (invoiceId: string) => void;
  onDismissLiveActivity?: () => void;
  capsuleEvent?: CapsuleEvent | null;
  backgroundTasks?: CapsuleEvent[];
  grantedPermissions?: ReadonlySet<string> | null;
  onCapsuleAction?: (event: CapsuleEvent, actionId: string, answerOption?: string) => void;
  onDismissCapsuleEvent?: () => void;
  isOffline?: boolean;
  pendingQueueCount?: number;

  // Attention
  approvalCount?: number;
  notificationCount?: number;
  notifications?: IslandNotification[];
  notificationError?: string | null;
  onMarkNotificationRead?: (notificationId?: string) => void;
  attentionQueues?: IslandAttentionQueue[];
  onAttentionOpenChange?: (open: boolean) => void;

  /** Mobile: the bottom tab bar rendered inside the same surface, under the island row. */
  mobileTabs?: ReactNode;
  /** Keep the tab bar at every width (Simple mode). The island then never minimises. */
  tabsPersistent?: boolean;
  /** The shell has no sidebar, so the island centres on the whole window. */
  noRail?: boolean;
  /** The current page's figure and main action, shown as a strip above the resting row. */
  pageContext?: IslandPageContext | null;
  /** Runs when the person presses the name of the part of the page they are in. */
  onBackToTop?: () => void;
  /** Show the Alt+N hint beside the page action (Pro mode at a desk). The shortcut itself always works. */
  showPageShortcut?: boolean;
}

interface IslandOption {
  id: string;
  group: 'ask' | 'results' | 'pages' | 'actions' | 'recent' | 'attention' | 'prompts';
  title: string;
  subtitle?: string;
  meta?: string;
  chip?: string;
  shortcut?: string;
  icon: LucideIcon;
  onSelect: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  const tag = el.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(el.isContentEditable);
}

function useMediaQuery(query: string): boolean {
  const get = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? Boolean(window.matchMedia(query)?.matches) : false);
  const [matches, setMatches] = useState(get);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    if (!mq) return;
    const update = () => setMatches(Boolean(mq.matches));
    update();
    mq.addEventListener?.('change', update);
    return () => mq.removeEventListener?.('change', update);
  }, [query]);
  return matches;
}

/** Weak devices and "reduce transparency" get an opaque island (no backdrop blur). */
function useSolidMaterial(): boolean {
  const reducedTransparency = useMediaQuery('(prefers-reduced-transparency: reduce)');
  const [weakDevice] = useState(() => {
    if (typeof navigator === 'undefined') return false;
    const nav = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } };
    return (typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 2) || Boolean(nav.connection?.saveData);
  });
  return reducedTransparency || weakDevice;
}

const WAVE_DELAYS = ['0ms', '120ms', '240ms', '80ms', '300ms'];
/** The short waveform sits in the collapsed pill; the long one fills the row while recording. */
const WAVE_SHORT = 5;
const WAVE_LONG = 22;

/**
 * The Beris assistant dock: deliberate search, text, voice, file and tool input.
 * Live activity status is rendered by BerisActivityCapsule in the independent header slot.
 */
/** The header element the island moves into on a desk screen. */
export const ISLAND_HEADER_SLOT_ID = 'beris-island-slot';

export function BerisDock(props: BerisIslandProps) {
  const {
    isEn = false,
    sidebarCollapsed = false,
    roleId,
    navPermissions,
    enabledModules = [],
    allowedPillars,
    teamShape = 'team',
    activePillar,
    activeSubTarget,
    authToken = null,
    businessId = 'default',
    userId = 'anon',
    onSearchQueryChange,
    onOpenSearchResult,
    onNavigate,
    onCreateAction,
    onRunAiPrompt,
    canCreate,
    onAsk,
    classifyIntent,
    assistantThread,
    conversationOpen = false,
    commandBusy = false,
    onCancelCommand,
    isRecordingVoice = false,
    onToggleVoice,
    onTriggerScanCamera,
    onTriggerUploadFile,
    liveActivity = null,
    onUndoInvoice,
    onDismissLiveActivity,
    capsuleEvent = null,
    backgroundTasks = [],
    grantedPermissions = null,
    onCapsuleAction,
    onDismissCapsuleEvent,
    isOffline = false,
    pendingQueueCount = 0,
    approvalCount = 0,
    notificationCount = 0,
    notifications = [],
    notificationError = null,
    onMarkNotificationRead,
    attentionQueues = [],
    mobileTabs,
    tabsPersistent = false,
    noRail = false,
    pageContext = null,
    onBackToTop,
    showPageShortcut = false,
  } = props;

  const tr = useCallback((fa: string, en: string) => (isEn ? en : fa), [isEn]);
  const fmtNum = useCallback((n: number) => (isEn ? String(n) : toPersianDigits(n)), [isEn]);
  const reduced = Boolean(useReducedMotion());
  const isMobile = useMediaQuery('(max-width: 767px)');
  const solid = useSolidMaterial();
  const listboxId = useId();
  const scopeKey = `${businessId}.${userId}`;

  const [mode, setMode] = useState<IslandMode>('idle');
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [minimized, setMinimized] = useState(false);
  const [recent, setRecent] = useState<string[]>(() => loadRecentSearches(scopeKey));

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const invokerRef = useRef<HTMLElement | null>(null);
  const modeRef = useRef<IslandMode>('idle');
  /** Collapsed with its own button: only a click brings it back, not the pointer or a scroll. */
  const manualMiniRef = useRef(false);
  const focusAfterRenderRef = useRef<'input' | 'restore' | null>(null);
  const propsRef = useRef(props);
  useEffect(() => {
    propsRef.current = props;
  });

  const isOpen = mode !== 'idle';

  // The composer is always a bottom dock. The separate status capsule owns the header slot.
  const topDocked = false;

  useEffect(() => {
    setRecent(loadRecentSearches(scopeKey));
  }, [scopeKey]);

  // ---------------------------------------------------------------------------------------
  // Mode transitions (all side effects live here so every entry point behaves the same).
  // ---------------------------------------------------------------------------------------
  const go = useCallback((action: IslandAction, opts: { invoker?: HTMLElement | null; silentConversation?: boolean } = {}) => {
    const prev = modeRef.current;
    const next = islandReducer(prev, action);
    if (next === prev) {
      if (next !== 'idle') focusAfterRenderRef.current = 'input';
      return;
    }
    const p = propsRef.current;
    if (prev === 'idle') {
      const active = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
      invokerRef.current = opts.invoker ?? active;
    }
    if (prev === 'conversation') p.onCloseConversation?.();
    if (prev === 'attention') p.onAttentionOpenChange?.(false);
    if (next === 'conversation' && !p.conversationOpen && !opts.silentConversation) p.onOpenConversation?.();
    if (next === 'attention') p.onAttentionOpenChange?.(true);
    modeRef.current = next;
    focusAfterRenderRef.current = next === 'idle' ? 'restore' : 'input';
    setMode(next);
    setActiveIndex(0);
    manualMiniRef.current = false;
    setMinimized(false);
  }, []);

  const close = useCallback(() => go({ type: 'close' }), [go]);

  // The header's search pill, bell and command button open this same surface.
  useEffect(() => {
    const onRequest = (event: Event) => {
      const requested = (event as CustomEvent<{ mode?: IslandOpenMode }>).detail?.mode;
      if (requested) go({ type: 'open', mode: requested });
    };
    window.addEventListener(ISLAND_OPEN_EVENT, onRequest);
    return () => window.removeEventListener(ISLAND_OPEN_EVENT, onRequest);
  }, [go]);

  // Focus: move into the input on open; give focus back to the invoker on close.
  useEffect(() => {
    const pending = focusAfterRenderRef.current;
    if (!pending) return;
    focusAfterRenderRef.current = null;
    if (pending === 'input') {
      inputRef.current?.focus({ preventScroll: true });
      return;
    }
    const invoker = invokerRef.current;
    invokerRef.current = null;
    if (invoker && invoker !== document.body && invoker.isConnected && invoker !== inputRef.current) {
      invoker.focus({ preventScroll: true });
    } else if (containerRef.current?.contains(document.activeElement)) {
      (document.activeElement as HTMLElement | null)?.blur?.();
    }
  });

  // The app opens/closes the conversation too (e.g. "ask" from the record inspector).
  const prevConversationOpenRef = useRef(conversationOpen);
  useEffect(() => {
    const prev = prevConversationOpenRef.current;
    prevConversationOpenRef.current = conversationOpen;
    if (conversationOpen && !prev && modeRef.current !== 'conversation') {
      go({ type: 'open', mode: 'conversation' }, { silentConversation: true });
    } else if (!conversationOpen && prev && modeRef.current === 'conversation' && !propsRef.current.capsuleEvent) {
      go({ type: 'close' });
    }
  }, [conversationOpen, go]);

  // A dismissed draft card with no open thread returns the island to rest.
  const prevEventRef = useRef(capsuleEvent);
  useEffect(() => {
    const prev = prevEventRef.current;
    prevEventRef.current = capsuleEvent;
    if (prev && !capsuleEvent && modeRef.current === 'conversation' && !propsRef.current.conversationOpen) {
      go({ type: 'close' });
    }
  }, [capsuleEvent, go]);

  useFocusTrap(containerRef, isOpen);

  // Outside click closes the open panel.
  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (containerRef.current && event.target instanceof Node && !containerRef.current.contains(event.target)) close();
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [isOpen, close]);

  // Global shortcuts: "/" and Ctrl+K search, Ctrl+N create, Alt+N this page's own action,
  // Ctrl+J / Alt+A conversation.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const key = (event.key ?? '').toLowerCase();
      const code = event.code ?? '';
      const mod = event.ctrlKey || event.metaKey;
      const insideIsland = event.target instanceof Node && Boolean(containerRef.current?.contains(event.target));
      const editable = isEditableTarget(event.target);
      if (mod && !event.altKey && (key === 'k' || code === 'KeyK')) {
        event.preventDefault();
        go({ type: 'toggle', mode: 'open-search' });
      } else if (mod && !event.altKey && (key === 'n' || code === 'KeyN') && (!editable || insideIsland)) {
        event.preventDefault();
        go({ type: 'toggle', mode: 'create' });
      } else if (event.altKey && !mod && (key === 'n' || code === 'KeyN')) {
        const run = propsRef.current.pageContext?.action?.run;
        // Not while typing, and not over an open dialog: the action would open behind it.
        if (!run || editable || document.querySelector('[aria-modal="true"]')) return;
        event.preventDefault();
        if (run.type === 'scan') propsRef.current.onTriggerScanCamera?.();
        else propsRef.current.onCreateAction?.(run.kind);
      } else if ((mod && !event.altKey && (key === 'j' || code === 'KeyJ')) || (event.altKey && !mod && (key === 'a' || code === 'KeyA'))) {
        event.preventDefault();
        go({ type: 'open', mode: 'conversation' });
      } else if (key === '/' && !mod && !event.altKey && !editable) {
        event.preventDefault();
        go({ type: 'open', mode: 'open-search' });
      } else if (key === 'escape' && modeRef.current === 'idle' && propsRef.current.capsuleEvent) {
        if (insideIsland || event.target === document.body) propsRef.current.onDismissCapsuleEvent?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [go]);

  // ---------------------------------------------------------------------------------------
  // Minimise on scroll down (desktop), restore on scroll up / pointer approach / focus.
  // ---------------------------------------------------------------------------------------
  useEffect(() => {
    if (tabsPersistent || topDocked) setMinimized(false);
  }, [tabsPersistent, topDocked]);

  useEffect(() => {
    if (isMobile || isOpen || tabsPersistent || topDocked) return;
    let lastY = window.scrollY;
    let frame: number | null = null;
    const onScroll = () => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        const y = window.scrollY;
        const delta = y - lastY;
        if (Math.abs(delta) < 8) return;
        if (!manualMiniRef.current) setMinimized(delta > 0 && y > 160);
        lastY = y;
      });
    };
    const onPointerMove = (event: PointerEvent) => {
      if (event.clientY > window.innerHeight - 120 && !manualMiniRef.current) setMinimized(false);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('pointermove', onPointerMove);
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [isMobile, isOpen, tabsPersistent, topDocked]);

  // Expose the resting height so the page can pad its bottom and nothing is ever covered.
  useEffect(() => {
    const root = typeof document !== 'undefined' ? document.documentElement : null;
    const el = containerRef.current;
    if (!root || !el || isOpen || minimized) return;
    if (topDocked) {
      // Nothing floats over the page's end any more; keep a quiet margin.
      root.style.setProperty('--island-clearance', '40px');
      return;
    }
    const gap = isMobile ? 10 + 12 : 16 + 16;
    const apply = () => {
      // Layout height: a press scale or a spring in flight must not change how much room the page keeps.
      const height = el.offsetHeight;
      if (height > 0) root.style.setProperty('--island-clearance', `calc(${Math.ceil(height)}px + ${gap}px + env(safe-area-inset-bottom))`);
    };
    apply();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(apply);
    observer.observe(el);
    return () => observer.disconnect();
  }, [isOpen, minimized, isMobile, topDocked]);
  useEffect(
    () => () => {
      document.documentElement.style.removeProperty('--island-clearance');
    },
    []
  );

  // ---------------------------------------------------------------------------------------
  // Search
  // ---------------------------------------------------------------------------------------
  const search = useScopedSearch(
    query,
    mode === 'open-search',
    authToken,
    scopeKey,
    tr('خطا در جست‌وجوی اطلاعات مجاز', 'Failed to search authorized records')
  );

  // The page filter follows the island query, debounced (not per keystroke).
  const lastNotifiedRef = useRef('');
  const notify = useCallback((value: string) => {
    if (value === lastNotifiedRef.current) return;
    lastNotifiedRef.current = value;
    propsRef.current.onSearchQueryChange?.(value);
  }, []);
  useEffect(() => {
    if (mode !== 'open-search' || query === lastNotifiedRef.current) return;
    const timer = window.setTimeout(() => notify(query), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query, mode, notify]);

  const ask = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      setQuery('');
      notify('');
      go({ type: 'open', mode: 'conversation' }, { silentConversation: true });
      propsRef.current.onAsk(trimmed);
    },
    [go, notify]
  );

  // ---------------------------------------------------------------------------------------
  // Catalog: pages, actions, records — all permission-aware.
  // ---------------------------------------------------------------------------------------
  const visiblePages = useMemo(
    () =>
      applyTeamShapeToNavGroups(
        getVisibleNavigationGroupsForContext(roleId, navPermissions, enabledModules, allowedPillars),
        teamShape
      )
        .flatMap((group) => group.items)
        .sort((a, b) => a.order - b.order),
    [roleId, navPermissions, enabledModules, allowedPillars, teamShape]
  );

  const actionOptions = useMemo<IslandOption[]>(() => {
    const createActions = getAuthorizedQuickCreateActions(navPermissions);
    const authorizedKinds = new Set(createActions.map((a) => a.kind));
    const sessionTasks = getSessionQuickTasks(roleId).filter((task) => {
      if (task.runType === 'action') return Boolean(task.actionKind && authorizedKinds.has(task.actionKind));
      if (task.runType === 'nav' && task.navSection) {
        const target = sessionNavTarget(task.navSection);
        return visiblePages.some((item) => item.pillar === target.pillar && (!target.subTarget || item.subTarget === target.subTarget));
      }
      // Scan tasks are covered by the single capture action below.
      return task.runType === 'ai';
    });
    const coveredKinds = new Set(sessionTasks.map((t) => t.actionKind).filter(Boolean));
    const rows: IslandOption[] = sessionTasks.map((task) => ({
      id: `task_${task.id}`,
      group: 'actions',
      title: isEn ? task.labelEn : task.labelFa,
      subtitle: isEn ? task.descEn : task.descFa,
      icon: task.icon,
      onSelect: () => {
        close();
        if (task.runType === 'ai') {
          const prompt = isEn ? task.aiPromptEn ?? task.aiPromptFa ?? '' : task.aiPromptFa ?? '';
          const run = propsRef.current.onRunAiPrompt ?? propsRef.current.onAsk;
          run(prompt);
        } else if (task.runType === 'nav' && task.navSection) {
          const target = sessionNavTarget(task.navSection);
          propsRef.current.onNavigate(target.pillar, target.subTarget);
        } else if (task.runType === 'action' && task.actionKind) {
          propsRef.current.onCreateAction?.(task.actionKind);
        }
      },
    }));
    for (const act of createActions) {
      if (coveredKinds.has(act.kind)) continue;
      rows.push({
        id: `act_${act.id}`,
        group: 'actions',
        title: isEn ? act.labelEn : act.labelFa,
        subtitle: isEn ? act.descEn : act.descFa,
        icon: act.icon,
        onSelect: () => {
          close();
          propsRef.current.onCreateAction?.(act.kind);
        },
      });
    }
    if (onTriggerScanCamera) {
      rows.push({
        id: 'cap_scan',
        group: 'actions',
        title: tr('اسکن فاکتور با دوربین', 'Scan an invoice with the camera'),
        subtitle: tr('عکس فاکتور یا رسید؛ نتیجه برای بازبینی شما می‌آید', 'Photo of an invoice or receipt, sent to your review'),
        icon: CAPTURE_ICONS.camera,
        onSelect: () => {
          close();
          propsRef.current.onTriggerScanCamera?.();
        },
      });
    }
    if (onTriggerUploadFile) {
      rows.push({
        id: 'cap_upload',
        group: 'actions',
        title: tr('بارگذاری تصویر یا PDF', 'Upload an image or PDF'),
        subtitle: tr('چک، فاکتور یا سند رسمی', 'Cheque, invoice or official document'),
        icon: CAPTURE_ICONS.upload,
        onSelect: () => {
          close();
          propsRef.current.onTriggerUploadFile?.();
        },
      });
    }
    rows.push({
      id: 'personal_timer',
      group: 'actions',
      title: tr('زمان‌سنج شخصی', 'Personal timer'),
      subtitle: tr('شروع زمان‌سنج ۲۵ دقیقه‌ای؛ زمان با ساعت واقعی محاسبه می‌شود', 'Start a 25-minute timer based on persisted timestamps'),
      icon: Timer,
      onSelect: () => {
        close();
        requestPersonalTimer(25 * 60);
      },
    });
    if (visiblePages.some((item) => item.pillar === 'work_center')) {
      rows.push({
        id: 'personal_calendar',
        group: 'actions',
        title: tr('تقویم و برنامه شخصی', 'Personal calendar and schedule'),
        subtitle: tr('وظایف و موعدهای متعلق به شما، بدون نمایش اطلاعات دیگران', 'Your assigned tasks and due dates, without other users’ private data'),
        icon: CalendarDays,
        onSelect: () => {
          close();
          const run = propsRef.current.onRunAiPrompt ?? propsRef.current.onAsk;
          run(tr(
            'برنامه شخصی من را بر اساس وظایف و موعدهای مجاز خودم، به ترتیب تاریخ و اولویت خلاصه کن. فقط اطلاعات موجود را گزارش کن؛ اگر ساعت یا رویدادی در داده‌ها نیست، آن را حدس نزن.',
            'Summarize my personal schedule using only tasks and due dates assigned to me and permitted in my workspace. Do not invent times or events missing from the data.'
          ));
        },
      });
    }
    rows.push({
      id: 'activity_preferences',
      group: 'actions',
      title: tr('شخصی‌سازی جزیره هوشمند', 'Personalize activity capsule'),
      subtitle: tr('انتخاب فعالیت‌های قابل نمایش و سنجاق‌کردن موارد مهم', 'Choose visible activity types and pin important ones'),
      icon: SlidersHorizontal,
      onSelect: () => {
        close();
        requestCapsulePreferences();
      },
    });
    return rows;
  }, [navPermissions, roleId, visiblePages, isEn, tr, close, onTriggerScanCamera, onTriggerUploadFile]);

  const hasCreateEntries = canCreate ?? actionOptions.some((o) => o.id.startsWith('act_') || o.id.startsWith('task_'));
  const totalAttention = attentionCount(approvalCount, notificationCount);

  const options = useMemo<IslandOption[]>(() => {
    const q = query.trim();
    const matches = createPersianMatcher(q);
    if (mode === 'create') {
      return q ? actionOptions.filter((o) => matches(o.title) || matches(o.subtitle ?? '')) : actionOptions;
    }
    if (mode !== 'open-search') return [];

    const intent = q && classifyIntent ? classifyIntent(q) : 'search';
    const intentChip =
      intent === 'policy' ? tr('سیاست دسترسی', 'Policy rule') : intent === 'transaction' ? tr('پیش‌نویس هوشمند', 'Smart draft') : undefined;
    const askRow: IslandOption | null = q
      ? {
          id: 'ask',
          group: 'ask',
          title: tr(`از بریس بپرس: «${q}»`, `Ask Beris: “${q}”`),
          subtitle: tr('پاسخ و پیش‌نویس همین‌جا؛ ثبت قطعی با تأیید شما', 'Answer and drafts here; you confirm anything final'),
          chip: intentChip,
          icon: Sparkles,
          onSelect: () => ask(q),
        }
      : null;

    if (!q) {
      const rows: IslandOption[] = recent.map((term) => ({
        id: `recent_${term}`,
        group: 'recent',
        title: term,
        icon: Clock,
        onSelect: () => {
          setQuery(term);
          notify(term);
          setActiveIndex(0);
          inputRef.current?.focus();
        },
      }));
      rows.push(...actionOptions.slice(0, 4));
      if (approvalCount > 0) {
        rows.push({
          id: 'att_approvals',
          group: 'attention',
          title: tr('تأییدهای در انتظار', 'Pending approvals'),
          meta: fmtNum(approvalCount),
          icon: Inbox,
          onSelect: () => {
            close();
            propsRef.current.onNavigate('work_center', 'approvals');
          },
        });
      }
      if (notificationCount > 0 || attentionQueues.length > 0) {
        rows.push({
          id: 'att_notifications',
          group: 'attention',
          title: tr('اعلان‌ها و صف‌های کاری', 'Notifications and work queues'),
          meta: notificationCount > 0 ? fmtNum(notificationCount) : undefined,
          icon: Bell,
          onSelect: () => go({ type: 'open', mode: 'attention' }),
        });
      }
      for (const prompt of getContextualPrompts(activePillar, activeSubTarget).slice(0, 3)) {
        const text = isEn ? prompt.promptEn : prompt.promptFa;
        rows.push({
          id: `prompt_${prompt.id}`,
          group: 'prompts',
          title: isEn ? prompt.labelEn : prompt.labelFa,
          icon: Sparkles,
          onSelect: () => ask(text),
        });
      }
      return rows;
    }

    const results: IslandOption[] = (search.data?.results ?? []).slice(0, 8).map((item) => ({
      id: `rec_${item.id}`,
      group: 'results',
      title: item.title,
      subtitle: `${isEn ? item.categoryLabelEn : item.categoryLabelFa} · ${item.subtitle}`,
      meta: item.meta,
      icon: FileText,
      onSelect: () => {
        setRecent(saveRecentSearch(scopeKey, q));
        notify(q);
        close();
        propsRef.current.onOpenSearchResult?.(item);
      },
    }));
    const pages: IslandOption[] = visiblePages
      .filter(
        (item) =>
          matches(item.labelFa) ||
          matches(item.labelEn) ||
          matches(item.descriptionFa ?? '') ||
          matches(item.descriptionEn ?? '') ||
          matches(item.route)
      )
      .slice(0, 6)
      .map((item) => ({
        id: `page_${item.id}`,
        group: 'pages',
        title: isEn ? item.labelEn : item.labelFa,
        subtitle: (isEn ? item.descriptionEn : item.descriptionFa) ?? undefined,
        shortcut: item.shortcut,
        icon: item.icon,
        onSelect: () => {
          close();
          propsRef.current.onNavigate(item.pillar, item.subTarget);
        },
      }));
    const actions = actionOptions.filter((o) => matches(o.title) || matches(o.subtitle ?? '')).slice(0, 6);
    const askFirst = intent === 'policy' || intent === 'transaction';
    return [
      ...(askFirst && askRow ? [askRow] : []),
      ...results,
      ...pages,
      ...actions,
      ...(!askFirst && askRow ? [askRow] : []),
    ];
  }, [
    query,
    mode,
    actionOptions,
    classifyIntent,
    tr,
    ask,
    recent,
    approvalCount,
    notificationCount,
    attentionQueues.length,
    fmtNum,
    close,
    go,
    notify,
    activePillar,
    activeSubTarget,
    isEn,
    search.data,
    scopeKey,
    visiblePages,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, mode]);

  const safeActive = options.length ? Math.min(activeIndex, options.length - 1) : -1;
  const activeOption = safeActive >= 0 ? options[safeActive] : null;

  // ---------------------------------------------------------------------------------------
  // Keyboard
  // ---------------------------------------------------------------------------------------
  const onInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!isOpen) {
        event.preventDefault();
        go({ type: 'open', mode: 'open-search' });
        return;
      }
      if (!options.length) return;
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((i) => (Math.min(i, options.length - 1) + step + options.length) % options.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (mode === 'conversation') {
        ask(query);
      } else if (activeOption) {
        activeOption.onSelect();
      } else if (mode === 'open-search' && query.trim()) {
        setRecent(saveRecentSearch(scopeKey, query));
        notify(query.trim());
      }
    } else if (event.key === 'Escape' && !isOpen) {
      if (query) setQuery('');
      else inputRef.current?.blur();
    }
  };

  const onContainerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && isOpen) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };

  // ---------------------------------------------------------------------------------------
  // Live activity
  // ---------------------------------------------------------------------------------------
  const live = useMemo(
    () =>
      deriveLiveActivity({
        isRecordingVoice,
        commandBusy,
        liveActivity,
        backgroundTasks,
        isOffline,
        pendingQueueCount,
        isEn,
        fmtNum,
      }),
    [isRecordingVoice, commandBusy, liveActivity, backgroundTasks, isOffline, pendingQueueCount, isEn, fmtNum]
  );
  const takeover = getDockTakeover();

  const announcement = live
    ? live.text
    : capsuleEvent
      ? getCapsuleAnnouncementFa(capsuleEvent.draft ? 'draft' : capsuleEvent.items ? 'answer' : 'alert', capsuleEvent, isEn)
      : '';

  // ---------------------------------------------------------------------------------------
  // Mobile sheet drag
  // ---------------------------------------------------------------------------------------
  const dragY = useMotionValue(0);
  const sheetDrag = useSheetDrag(
    dragY,
    () => containerRef.current?.getBoundingClientRect().height ?? 400,
    close,
    isMobile && isOpen && !reduced
  );

  // ---------------------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------------------
  const transition = motionFor(reduced, 'default');
  const fadeIn = reduced ? reducedFade : { duration: 0.18, ease: [0.22, 1, 0.36, 1] as const };
  const tabsShown = Boolean(mobileTabs) && (isMobile || tabsPersistent);
  const showStrip = Boolean(pageContext) && !isOpen && !minimized && !takeover && !capsuleEvent;
  // With a tab bar in the surface (phones, Simple mode) the inbox sits in the row; otherwise it is its own round button.
  // In the header capsule the inbox is one small button in the row, with its count.
  const inboxInside = isMobile || tabsShown || topDocked;
  const canCollapse = !isMobile && !tabsPersistent && !topDocked;
  const layoutKey = [
    mode,
    minimized,
    takeover?.kind ?? '',
    capsuleEvent?.id ?? '',
    isMobile,
    Boolean(mobileTabs),
    tabsPersistent,
    showStrip ? pageContext?.id : '',
    showStrip ? pageContext?.section ?? '' : '',
  ].join('|');

  const sizeClass = minimized
    ? 'island-size-mini'
    : isOpen
      ? 'island-size-open'
      : isMobile
        ? 'island-size-mobile'
        : 'island-size-idle';

  const tabs: Array<{ mode: IslandOpenMode; label: string; count?: number }> = [
    { mode: 'open-search', label: tr('جست‌وجو', 'Search') },
    ...(hasCreateEntries || actionOptions.length > 0 ? [{ mode: 'create' as const, label: tr('ایجاد', 'Create') }] : []),
    { mode: 'conversation', label: tr('گفتگو با بریس', 'Ask Beris') },
    { mode: 'attention', label: tr('نیازمند توجه', 'Needs attention'), count: totalAttention },
  ];

  const groupLabel: Record<IslandOption['group'], string> = {
    ask: tr('از بریس بپرس', 'Ask Beris'),
    results: tr('نتایج', 'Results'),
    pages: tr('صفحه‌ها', 'Pages'),
    actions: tr('کارها', 'Actions'),
    recent: tr('جست‌وجوهای اخیر', 'Recent searches'),
    attention: tr('نیازمند توجه', 'Needs attention'),
    prompts: tr('از بریس بپرسید', 'Ask Beris'),
  };

  const q = query.trim();
  const searchNotice =
    mode === 'open-search' && q.length >= 2
      ? !authToken
        ? tr('برای جست‌وجوی سوابق، وارد حساب کاربری شوید.', 'Sign in to search records.')
        : search.error
          ? search.error
          : search.loading && !search.data
            ? 'loading'
            : search.data && search.data.total === 0
              ? tr('سابقه‌ای در محدوده دسترسی شما پیدا نشد.', 'No permitted records found.')
              : null
      : null;

  const renderOptionList = (grid: boolean) => {
    let lastGroup: string | null = null;
    return (
      <div
        id={listboxId}
        role="listbox"
        aria-label={mode === 'create' ? tr('کارهای قابل انجام', 'Available actions') : tr('نتایج و کارها', 'Results and actions')}
        className={grid ? 'island-grid' : 'island-list'}
      >
        {options.map((option, index) => {
          const showHeader = !grid && option.group !== lastGroup && option.group !== 'ask';
          lastGroup = option.group;
          const Icon = option.icon;
          const selected = index === safeActive;
          return (
            <div key={option.id} role="presentation" className={grid ? '' : 'contents'}>
              {showHeader && (
                <div role="presentation" className="island-section-label flex items-center justify-between">
                  <span>{groupLabel[option.group]}</span>
                  {option.group === 'recent' && (
                    <button
                      type="button"
                      onClick={() => {
                        clearRecentSearches(scopeKey);
                        setRecent([]);
                      }}
                      className="island-link island-press text-[12px] min-h-[32px] px-2"
                    >
                      {tr('پاک کردن', 'Clear')}
                    </button>
                  )}
                </div>
              )}
              {showHeader && option.group === 'results' && searchNotice && searchNotice !== 'loading' && (
                <div role="presentation" className="px-3 py-2 text-[12px] island-text-muted">{searchNotice}</div>
              )}
              <div
                id={`${listboxId}-${index}`}
                role="option"
                aria-selected={selected}
                data-option-id={option.id}
                onMouseEnter={() => setActiveIndex(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => option.onSelect()}
                className={`island-option island-press ${grid ? 'island-option-tile' : ''} ${selected ? 'is-active' : ''}`}
              >
                <span className="island-option-icon" aria-hidden="true">
                  <Icon className="w-[18px] h-[18px]" strokeWidth={1.75} />
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block text-[13px] font-medium truncate">{option.title}</span>
                  {option.subtitle && <span className="block text-[12px] island-text-muted truncate tabular-nums">{option.subtitle}</span>}
                </span>
                {option.chip && <span className="island-intent-chip">{option.chip}</span>}
                {option.meta && <span className="text-[12px] font-medium island-accent-text tabular-nums shrink-0">{option.meta}</span>}
                {option.shortcut && <kbd className="island-kbd hidden sm:inline">{option.shortcut}</kbd>}
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const panel = isOpen ? (
    <motion.div
      key={`panel-${mode}`}
      layout={reduced ? false : 'position'}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={fadeIn}
      className="island-panel"
    >
      {isMobile && (
        <div
          className="island-grabber-zone"
          onPointerDown={sheetDrag.onPointerDown}
          onPointerMove={sheetDrag.onPointerMove}
          onPointerUp={sheetDrag.onPointerUp}
          onPointerCancel={sheetDrag.onPointerCancel}
          aria-hidden="true"
        >
          <span className="island-grabber" />
        </div>
      )}
      <div className="island-panel-header">
        <div role="tablist" aria-label={tr('بخش‌های نوار بریس', 'Island sections')} className="island-segmented">
          {tabs.map((tab) => (
            <button
              key={tab.mode}
              type="button"
              role="tab"
              aria-selected={mode === tab.mode}
              onClick={() => go({ type: 'open', mode: tab.mode })}
              className={`island-segment island-press ${mode === tab.mode ? 'is-active' : ''}`}
            >
              <span className="truncate">{tab.label}</span>
              {typeof tab.count === 'number' && tab.count > 0 && <span className="island-segment-count tabular-nums">{fmtNum(tab.count)}</span>}
            </button>
          ))}
        </div>
        <button type="button" onClick={close} aria-label={tr('بستن نوار بریس', 'Close island')} className="island-icon-btn island-press shrink-0">
          <X className="w-[18px] h-[18px]" strokeWidth={1.75} />
        </button>
      </div>

      <div className="island-panel-body">
        {mode === 'open-search' && (
          <>
            {searchNotice === 'loading' && (
              <div data-testid="island-search-loading" className="px-3 py-2 flex items-center gap-2 text-[12px] island-text-muted">
                <Loader2 className="w-4 h-4 animate-spin" strokeWidth={1.75} />
                <span>{tr('در حال جست‌وجو در سوابق مجاز…', 'Searching permitted records…')}</span>
              </div>
            )}
            {searchNotice && searchNotice !== 'loading' && !options.some((o) => o.group === 'results') && (
              <div className="px-3 py-2 text-[12px] island-text-muted">{searchNotice}</div>
            )}
            {options.length > 0 ? renderOptionList(false) : null}
          </>
        )}
        {mode === 'create' &&
          (options.length > 0 ? (
            renderOptionList(true)
          ) : (
            <p className="py-6 text-center text-[13px] island-text-muted">
              {tr('کاری با این عبارت پیدا نشد.', 'No matching actions.')}
            </p>
          ))}
        {mode === 'conversation' && capsuleEvent && (
          <IslandEventCard
            event={capsuleEvent}
            grantedPermissions={grantedPermissions}
            onAction={onCapsuleAction}
            onDismiss={onDismissCapsuleEvent}
            isEn={isEn}
          />
        )}
        {mode === 'conversation' && !capsuleEvent && !assistantThread && (
          <p className="py-6 text-center text-[13px] island-text-muted">
            {tr('سؤال یا درخواستت را بنویس؛ پاسخ همین‌جا می‌آید.', 'Type a question or request; the answer appears here.')}
          </p>
        )}
        {mode === 'attention' && (
          <Suspense fallback={<div className="py-6 flex justify-center"><Loader2 className="w-4 h-4 animate-spin island-text-muted" /></div>}>
            <IslandAttention
              isEn={isEn}
              approvalCount={approvalCount}
              onOpenApprovals={() => propsRef.current.onNavigate('work_center', 'approvals')}
              isOffline={isOffline}
              pendingQueueCount={pendingQueueCount}
              queues={attentionQueues}
              notifications={notifications}
              notificationError={notificationError}
              onMarkNotificationRead={onMarkNotificationRead}
              onDone={close}
            />
          </Suspense>
        )}
      </div>
    </motion.div>
  ) : null;

  const placeholder =
    mode === 'conversation'
      ? tr('پیام به بریس…', 'Message Beris…')
      : mode === 'create'
        ? tr('جست‌وجو در کارها…', 'Filter actions…')
        : mode === 'idle' && topDocked
          ? tr('جستجو و فرمان', 'Search and commands')
          : mode === 'idle' && pageContext?.placeholder
            ? pageContext.placeholder
          : tr('جست‌وجو یا از بریس بپرس…', 'Search or ask Beris…');

  const liveGlyph = (kind: string, bars = WAVE_SHORT) => {
    if (kind === 'recording') {
      return (
        <span data-testid="ai-voice-waveform" aria-hidden="true" className="island-wave">
          {Array.from({ length: bars }, (_, i) => (
            <span key={i} style={{ animationDelay: WAVE_DELAYS[(i * 3) % WAVE_DELAYS.length] }} className="island-wave-bar" />
          ))}
        </span>
      );
    }
    if (kind === 'thinking' || kind === 'upload') return <span className="island-loader" aria-hidden="true" />;
    if (takeover?.tone === 'success') return <Check className="w-4 h-4 island-accent-text shrink-0" strokeWidth={2} />;
    if (takeover?.tone === 'error') return <AlertCircle className="w-4 h-4 island-danger-text shrink-0" strokeWidth={1.75} />;
    return <span className="w-1.5 h-1.5 rounded-full island-dot shrink-0" aria-hidden="true" />;
  };

  const voiceButton = onToggleVoice ? (
    <button
      type="button"
      onClick={onToggleVoice}
      aria-label={isRecordingVoice ? tr('توقف ضبط صدا', 'Stop recording') : tr('دستور صوتی', 'Voice command')}
      aria-pressed={isRecordingVoice}
      className={`island-icon-btn island-press ${isRecordingVoice ? 'is-recording' : ''}`}
    >
      {isRecordingVoice ? <Square className="w-3.5 h-3.5 fill-current" /> : <Mic className="w-[18px] h-[18px]" strokeWidth={1.75} />}
    </button>
  ) : null;

  // Always there, with or without a count. Kept mounted (hidden) while open so focus can return to it on close.
  const inboxButton = (
    <button
      type="button"
      hidden={isOpen || minimized}
      onClick={(event) => go({ type: 'open', mode: 'attention' }, { invoker: event.currentTarget })}
      aria-label={tr('اعلان‌ها و موارد نیازمند توجه', 'Notifications and items needing attention')}
      className={inboxInside ? 'island-icon-btn island-press relative' : `island-orb island-press ${solid ? 'island-solid' : ''}`}
    >
      <Inbox className={inboxInside ? 'w-[18px] h-[18px]' : 'w-5 h-5'} strokeWidth={1.75} aria-hidden="true" />
      {totalAttention > 0 && <span className="island-badge tabular-nums">{fmtNum(Math.min(totalAttention, 99))}</span>}
    </button>
  );

  // The figure and the name of the part of the page trade places the way a large title settles into a bar:
  // the old one lifts away, the new one rises into focus.
  const whereMotion = reduced
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: reducedFade }
    : {
        initial: { opacity: 0, y: 8, filter: 'blur(6px)' },
        animate: { opacity: 1, y: 0, filter: 'blur(0px)' },
        exit: { opacity: 0, y: -6, filter: 'blur(4px)', transition: { duration: 0.12, ease: [0.4, 0, 1, 1] as const } },
        transition: { type: 'spring' as const, bounce: 0, duration: 0.34 },
      };
  // This page's own figure and main action, inside the one row.
  const pageStrip = showStrip && pageContext && (
            <motion.div
              key={`ctx-${pageContext.id}`}
              data-testid="island-page-strip"
              className="island-context"
              initial={{ opacity: 0, y: reduced ? 0 : 4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={fadeIn}
            >
              <AnimatePresence mode="wait" initial={false}>
              {pageContext.section ? (
                <motion.button
                  key={`where-${pageContext.section}`}
                  type="button"
                  className="island-context-where island-press"
                  aria-label={tr(`${pageContext.section}، بازگشت به بالای صفحه`, `${pageContext.section}, back to top`)}
                  title={tr('بازگشت به بالای صفحه', 'Back to top')}
                  onClick={() => onBackToTop?.()}
                  {...whereMotion}
                >
                  <ArrowUp className="w-3.5 h-3.5" strokeWidth={2} aria-hidden="true" />
                  <span>{pageContext.section}</span>
                </motion.button>
              ) : pageContext.fact ? (
                <motion.p key="fact" className="island-context-fact" {...whereMotion}>
                  <span className="island-context-label">{pageContext.fact.label}</span>
                  <span
                    className={`island-context-value tabular-nums ${
                      pageContext.fact.tone === 'danger' ? 'is-danger' : pageContext.fact.tone === 'warning' ? 'is-warning' : ''
                    }`}
                  >
                    {pageContext.fact.value}
                  </span>
                </motion.p>
              ) : pageContext.title ? (
                <motion.p key="title" className="island-context-fact" {...whereMotion}>
                  <span className="island-context-value">{pageContext.title}</span>
                </motion.p>
              ) : null}
              </AnimatePresence>
              {pageContext.action && (
                <button
                  type="button"
                  className="island-context-action island-press"
                  aria-keyshortcuts="Alt+N"
                  onClick={() => {
                    const run = pageContext.action!.run;
                    if (run.type === 'scan') onTriggerScanCamera?.();
                    else onCreateAction?.(run.kind);
                  }}
                >
                  <Plus className="w-4 h-4" strokeWidth={2.25} aria-hidden="true" />
                  <span>{pageContext.action.label}</span>
                  {showPageShortcut && (
                    <kbd className="island-kbd island-context-kbd" aria-hidden="true">
                      Alt N
                    </kbd>
                  )}
                </button>
              )}
            </motion.div>
          );

  const row = minimized ? (
    <button
      type="button"
      onClick={() => {
        // Collapsed by hand: come back as it was. Collapsed by scrolling: the person reached for search.
        const byHand = manualMiniRef.current;
        manualMiniRef.current = false;
        setMinimized(false);
        if (!byHand) go({ type: 'open', mode: 'open-search' });
      }}
      aria-label={tr('باز کردن نوار بریس', 'Open the island')}
      className="island-mini island-press"
    >
      {takeover ? liveGlyph(takeover.kind) : <Search className="w-[18px] h-[18px]" strokeWidth={1.75} />}
      {totalAttention > 0 && <span className="island-badge tabular-nums">{fmtNum(Math.min(totalAttention, 99))}</span>}
    </button>
  ) : (
    <div className="island-row-main">
      {takeover ? (
        <div
          data-testid={takeover.kind === 'thinking' ? 'ai-processing-fx' : 'island-live-activity'}
          className="flex-1 min-w-0 flex items-center gap-2.5 ps-3"
        >
          {liveGlyph(takeover.kind, WAVE_LONG)}
          <button
            type="button"
            disabled={!takeover.target}
            onClick={() => takeover.target && go({ type: 'open', mode: takeover.target })}
            className="flex-1 min-w-0 text-start min-h-[44px] flex flex-col justify-center disabled:cursor-default"
          >
            <span className="block text-[13px] font-medium truncate">{takeover.text}</span>
            {typeof takeover.progress === 'number' && (
              <span className="island-progress" aria-hidden="true">
                <span style={{ transform: `scaleX(${takeover.progress})` }} />
              </span>
            )}
          </button>
          {takeover.kind === 'thinking' && onCancelCommand && (
            <button type="button" onClick={onCancelCommand} className="island-text-btn island-press">
              {tr('لغو', 'Cancel')}
            </button>
          )}
          {takeover.undoInvoiceId && onUndoInvoice && (
            <button type="button" onClick={() => onUndoInvoice(takeover.undoInvoiceId!)} className="island-chip island-press min-h-[36px] px-3 text-[12px] font-semibold inline-flex items-center gap-1">
              <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>{tr('برگردان', 'Undo')}</span>
            </button>
          )}
          {takeover.kind === 'message' && onDismissLiveActivity && (
            <button type="button" onClick={onDismissLiveActivity} aria-label={tr('بستن پیام', 'Dismiss message')} className="island-icon-btn island-press">
              <X className="w-4 h-4" strokeWidth={1.75} />
            </button>
          )}
          {takeover.undoInvoiceId && <span aria-hidden="true" className="island-undo-bar" />}
        </div>
      ) : (
        <>
          {isOpen && (
            <Search className="w-[18px] h-[18px] island-text-muted shrink-0 ms-3" strokeWidth={1.75} aria-hidden="true" />
          )}
          {/* Kept mounted (hidden) while open so focus can return to the button that opened the panel. */}
          {
            <div className="island-tools" hidden={isOpen}>
              {!isOpen && voiceButton}
              {(onTriggerScanCamera || onTriggerUploadFile) && (
                <button
                  type="button"
                  onClick={onTriggerScanCamera ?? onTriggerUploadFile}
                  aria-label={tr('گرفتن عکس یا انتخاب تصویر', 'Take a photo or choose an image')}
                  title={tr('ورود سریع تصویر؛ PDF و فایل از چهارخانه', 'Quick image capture; PDFs and files are in the tools grid')}
                  className="island-icon-btn island-press"
                  data-testid="beris-dock-camera"
                >
                  <Camera className="w-[18px] h-[18px]" strokeWidth={1.75} />
                </button>
              )}
              <button
                type="button"
                onClick={(event) => go({ type: 'open', mode: 'conversation' }, { invoker: event.currentTarget })}
                aria-label={tr('تاریخچه گفتگوهای بریس', 'Beris conversation history')}
                title={tr('تاریخچه گفتگوها (Ctrl+J)', 'Conversation history (Ctrl+J)')}
                className="island-icon-btn island-press island-roomy-only island-capsule-hidden"
              >
                <History className="w-[18px] h-[18px]" strokeWidth={1.75} />
              </button>
              {hasCreateEntries && (
                <button
                  type="button"
                  onClick={(event) => go({ type: 'open', mode: 'create' }, { invoker: event.currentTarget })}
                  aria-label={tr('ایجاد سریع', 'Quick create')}
                  title={tr('ابزارها و قابلیت‌های بیشتر (Ctrl+N)', 'More tools and capabilities (Ctrl+N)')}
                  className="island-icon-btn island-press island-capsule-hidden"
                >
                  <LayoutGrid className="w-[18px] h-[18px]" strokeWidth={1.75} />
                </button>
              )}
            </div>
          }
          {topDocked && !isOpen && (
            <span
              className={`island-status-dot ${isOffline ? 'is-offline' : ''}`}
              role="img"
              aria-label={isOffline ? tr('آفلاین', 'Offline') : tr('آنلاین', 'Online')}
              title={isOffline ? tr('آفلاین', 'Offline') : tr('آنلاین', 'Online')}
            />
          )}
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={mode === 'open-search' || mode === 'create'}
            aria-controls={mode === 'open-search' || mode === 'create' ? listboxId : undefined}
            aria-activedescendant={(mode === 'open-search' || mode === 'create') && safeActive >= 0 ? `${listboxId}-${safeActive}` : undefined}
            aria-autocomplete="list"
            aria-label={tr('جست‌وجو یا پرسش از بریس', 'Search or ask Beris')}
            value={query}
            placeholder={placeholder}
            onFocus={() => {
              if (modeRef.current === 'idle' && focusAfterRenderRef.current !== 'restore') go({ type: 'open', mode: 'open-search' });
            }}
            onChange={(event) => {
              setQuery(event.target.value);
              if (modeRef.current === 'idle' || modeRef.current === 'attention') go({ type: 'open', mode: 'open-search' });
            }}
            onKeyDown={onInputKeyDown}
            className="island-input"
          />
          {query && mode !== 'conversation' && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                notify('');
                inputRef.current?.focus();
              }}
              aria-label={tr('پاک کردن عبارت', 'Clear')}
              className="island-icon-btn island-press"
            >
              <X className="w-4 h-4" strokeWidth={1.75} />
            </button>
          )}
        </>
      )}

      {topDocked && !isOpen && !takeover && !query && !(showStrip && pageContext?.section) && (
        <kbd className="island-kbd island-top-kbd" aria-hidden="true">
          Ctrl K
        </kbd>
      )}
      {!takeover && pageStrip}
      {inboxInside && inboxButton}
      {(isOpen || takeover) && voiceButton}
      {!takeover && mode !== 'create' && (
        <button
          type="button"
          disabled={mode === 'conversation' && !q}
          onClick={() => (q ? ask(query) : go({ type: 'open', mode: 'conversation' }))}
          aria-label={tr('ارسال به بریس', 'Send to Beris')}
          title={q ? tr('ارسال به بریس', 'Send to Beris') : tr('گفتگو با بریس (Ctrl+J)', 'Ask Beris (Ctrl+J)')}
          className="island-send island-press"
        >
          <ArrowUp className="w-[18px] h-[18px]" strokeWidth={2.25} />
        </button>
      )}
      {canCollapse && !isOpen && !takeover && (
        <button
          type="button"
          onClick={() => {
            manualMiniRef.current = true;
            setMinimized(true);
          }}
          aria-label={tr('جمع کردن نوار بریس', 'Collapse the island')}
          title={tr('جمع کردن نوار', 'Collapse')}
          className="island-icon-btn island-collapse island-press"
        >
          <ChevronDown className="w-4 h-4" strokeWidth={1.75} />
        </button>
      )}
      {mode === 'conversation' && (
        <span className="sr-only">{tr('برای ارسال Enter را بزنید', 'Press Enter to send')}</span>
      )}
    </div>
  );

  const island = (
    <div
      data-testid="beris-island-anchor"
      data-dock-testid="beris-dock"
      data-dock-placement="bottom"
      data-island-dock={topDocked ? 'top' : 'bottom'}
      className={`island-anchor no-print ${topDocked ? 'island-anchor-top ' : ''}${
        noRail ? 'island-anchor-no-rail' : sidebarCollapsed ? 'island-anchor-rail-collapsed' : 'island-anchor-rail-expanded'
      }`}
    >
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
      {isOpen && isMobile && <div className="island-scrim" aria-hidden="true" onMouseDown={close} />}
      <motion.div className="island-drag-layer" style={{ y: dragY }}>
        <motion.div
          ref={containerRef}
          layout={!reduced}
          layoutDependency={layoutKey}
          transition={transition}
          role={isOpen ? 'dialog' : 'region'}
          aria-modal={isOpen ? true : undefined}
          aria-label={tr('داک هوشمند بریس: نوشتن، صدا، فایل و ابزارها', 'Beris smart dock: text, voice, files and tools')}
          data-testid="beris-island"
          data-dock-testid="beris-dock-surface"
          data-island-mode={mode}
          data-minimized={minimized ? 'true' : 'false'}
          data-live-activity={live?.kind ?? 'none'}
          onKeyDown={onContainerKeyDown}
          style={{ borderRadius: isOpen || tabsShown ? 28 : 25 }}
          className={`island-surface ${solid ? 'island-solid' : ''} ${sizeClass}`}
        >
          {panel}
          {/* Assistant thread: always mounted at the same position so an in-flight request survives closing. */}
          <div className="island-thread-slot" hidden={mode !== 'conversation'}>
            {assistantThread}
          </div>
          {mode === 'conversation' && (
            <p className="island-contract">
              {tr(
                'قرارداد اختیار هوش مصنوعی: فقط پیش‌نویس و تحلیل می‌سازد · ثبت قطعی و پرداخت فقط با تأیید انسانی',
                'AI Authority Contract: drafts and analysis only · ledger posting and payments require human approval'
              )}
            </p>
          )}
          {row}
          {mobileTabs && (
            <div
              className={`island-tabs ${tabsPersistent ? 'island-tabs-persistent' : ''}`}
              hidden={isOpen && (isMobile || tabsPersistent)}
            >
              {mobileTabs}
            </div>
          )}
        </motion.div>
        {!inboxInside && inboxButton}
      </motion.div>
    </div>
  );
  return island;
}

/** Backwards-compatible export while callers migrate from the former island-as-dock name. */
export const BerisIsland = BerisDock;
export type BerisDockProps = BerisIslandProps;

