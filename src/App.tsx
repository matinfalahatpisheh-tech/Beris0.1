import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { isHighValueDocument } from './engine/riskThresholds.ts';
import { useSimpleSection } from './components/simple/useSimpleSection.ts';
import { AnimatePresence, motion, MotionConfig, useReducedMotion } from 'motion/react';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Briefcase,
  Building2,
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Cpu,
  CreditCard,
  FileText,
  HelpCircle,
  Home,
  Inbox,
  Languages,
  Menu,
  Mic,
  Moon,
  Package,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RotateCcw,
  Scale,
  Search,
  Send,
  Settings,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Square,
  Sun,
  User,
  Users,
  Wallet,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { buildLedgerAggregate, computeLiquiditySummary, computePartyBalance } from './engine/accounting.ts';
import { resolveTeamShape } from './engine/experience.ts';
import { isLowStock } from './engine/inventory.ts';
import { todayIsoDate } from './engine/jalali.ts';
import { formatToman } from './engine/money.ts';
import {
  checkApprovalFatigue,
  isWithinShiftWindow,
  parseNaturalPolicyCommand,
  ROLE_WORKSPACES,
  roleIdToUserRole,
  toKnownRoleId,
  userRoleToRoleId,
  type RoleId,
  type UserPolicy,
} from './engine/policies.ts';
import type {
  EnabledModule,
  Party,
  Product,
  SourceTrace,
  UserAccount,
  UserRole,
} from './engine/types.ts';
import { shellFeaturesFor } from './engine/trades.ts';
import { AuthGate, type GateBusiness } from './components/AuthGate.tsx';
import { ServicesView } from './components/catalogue/ServicesView.tsx';
import type { WorkNotification } from './types/workCenter.ts';
import { buildI18nValue, I18nContext } from './i18n/index.tsx';
import {
  type AssistantDraftPreview,
  type CheckPrefill,
  type ExpensePrefill,
  CommandDraftSheet,
  DetailPanel,
  type DetailPanelItem,
  QuickActionModal,
  type QuickModalKind,
} from './components/ModalsAndPanels.tsx';
import type { AgentDraftPreview } from './components/AssistantWorkspaceView.tsx';
import { OsShellLayout, type OsPillarId } from './components/OsShellLayout.tsx';
import { ExperienceDataProvider } from './components/simple/ExperienceData.tsx';
import { SimpleExperience } from './components/simple/SimpleExperience.tsx';
import type { SimpleRun, SimpleTabId } from './components/simple/simpleHubModel.ts';
import { SourceTraceTimelineSheet } from './components/os/GlassPrimitives.tsx';
import type { CapsuleEvent } from './components/os/capsuleTypes.ts';
import { WorkspaceProvider } from './contexts/WorkspaceContext.tsx';
import { TodayPulseView } from './components/TodayPulseView.tsx';
import { loadDarkMode, saveDarkMode } from './lib/darkMode.ts';
import { menuOffersItem } from './navigation/navigationRegistry.ts';
import type {
  ImportBatchHistoryItem,
  ImportCommitResult,
  ImportStageResult,
} from './components/ImportWizardModal.tsx';
import { roleLabelFa } from './engine/auditText';
import { SetupWizard } from './components/setup/SetupWizard.tsx';

const AccountantView = lazy(() =>
  import('./components/AccountantView.tsx').then((m) => ({ default: m.AccountantView }))
);
const ApprovalInboxView = lazy(() =>
  import('./components/ApprovalInboxView.tsx').then((m) => ({ default: m.ApprovalInboxView }))
);
const AnalyticsCenterView = lazy(() =>
  import('./components/AnalyticsCenterView.tsx').then((m) => ({ default: m.AnalyticsCenterView }))
);
const AssistantWorkspaceView = lazy(() =>
  import('./components/AssistantWorkspaceView.tsx').then((m) => ({ default: m.AssistantWorkspaceView }))
);
const ChecksView = lazy(() =>
  import('./components/ChecksView.tsx').then((m) => ({ default: m.ChecksView }))
);
const CommandModulesBrowser = lazy(() =>
  import('./components/CommandModulesBrowser.tsx').then((m) => ({ default: m.CommandModulesBrowser }))
);
const EnterpriseOpsView = lazy(() =>
  import('./components/enterprise/EnterpriseOpsView.tsx').then((m) => ({ default: m.EnterpriseOpsView }))
);
const AiInlineConversationPanel = lazy(() =>
  import('./components/os/AiInlineConversationPanel.tsx').then((m) => ({ default: m.AiInlineConversationPanel }))
);
const MyDeskView = lazy(() =>
  import('./components/MyDeskView.tsx').then((m) => ({ default: m.MyDeskView }))
);
const OperationsStockAndMatchPanel = lazy(() =>
  import('./components/OperationsStockAndMatchPanel.tsx').then((m) => ({ default: m.OperationsStockAndMatchPanel }))
);
const GovernanceIntelligencePanel = lazy(() =>
  import('./components/GovernanceIntelligencePanel.tsx').then((m) => ({ default: m.GovernanceIntelligencePanel }))
);
const HrAndAssetsView = lazy(() =>
  import('./components/HrAndAssetsView.tsx').then((m) => ({ default: m.HrAndAssetsView }))
);
const ImportWizardModal = lazy(() =>
  import('./components/ImportWizardModal.tsx').then((m) => ({ default: m.ImportWizardModal }))
);
const HistoricalDocumentIntakeModal = lazy(() =>
  import('./components/HistoricalDocumentIntakeModal.tsx').then((m) => ({ default: m.HistoricalDocumentIntakeModal }))
);
const WorkbookIntelligenceModal = lazy(() =>
  import('./components/WorkbookIntelligenceModal.tsx').then((m) => ({ default: m.WorkbookIntelligenceModal }))
);
const InvoicesListView = lazy(() =>
  import('./components/InvoicesAndInventoryView.tsx').then((m) => ({ default: m.InvoicesListView }))
);
const PartiesView = lazy(() =>
  import('./components/PartiesView.tsx').then((m) => ({ default: m.PartiesView }))
);
const PhotoReviewView = lazy(() =>
  import('./components/PhotoReviewView.tsx').then((m) => ({ default: m.PhotoReviewView }))
);
const PolicyManagerView = lazy(() =>
  import('./components/PolicyManagerView.tsx').then((m) => ({ default: m.PolicyManagerView }))
);
const PartyFormModal = lazy(() =>
  import('./components/PartyFormModal.tsx').then((m) => ({ default: m.PartyFormModal }))
);
const ProductFormModal = lazy(() =>
  import('./components/ProductFormModal.tsx').then((m) => ({ default: m.ProductFormModal }))
);
const SettingsView = lazy(() =>
  import('./components/SettingsView.tsx').then((m) => ({ default: m.SettingsView }))
);
const SharedAccountantView = lazy(() =>
  import('./components/SharedAccountantView.tsx').then((m) => ({ default: m.SharedAccountantView }))
);
const WarehouseAndMedicalView = lazy(() =>
  import('./components/WarehouseAndMedicalView.tsx').then((m) => ({ default: m.WarehouseAndMedicalView }))
);
const WorkPodBoardView = lazy(() =>
  import('./components/WorkPodBoardView.tsx').then((m) => ({ default: m.WorkPodBoardView }))
);
const WorkCenterView = lazy(() =>
  import('./components/workcenter/WorkCenterView.tsx').then((m) => ({ default: m.WorkCenterView }))
);
const DailyClosingSheet = lazy(() =>
  import('./components/experience/DailyClosingSheet.tsx').then((m) => ({ default: m.DailyClosingSheet }))
);

function ViewFallbackSkeleton() {
  return (
    <div className="space-y-4 py-2" aria-busy="true">
      <div className="h-9 w-52 rounded-2xl bg-black/5 dark:bg-white/5 animate-pulse" />
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {[1, 2, 3].map((i) => (
          <div key={i} className="h-28 rounded-2xl bg-black/5 dark:bg-white/5 animate-pulse" />
        ))}
      </div>
      <div className="h-56 rounded-2xl bg-black/5 dark:bg-white/5 animate-pulse" />
    </div>
  );
}

type HandoffOperation = 'accept' | 'complete' | 'reject' | 'return' | 'cancel' | 'start';

/** Work-center handoff lifecycle: target stage -> server operation endpoint. */
function handoffOperationForStage(nextStage: string): HandoffOperation {
  return nextStage === 'approved'
    ? 'accept'
    : nextStage === 'posted'
      ? 'complete'
      : nextStage === 'disputed'
        ? 'reject'
        : nextStage === 'needs_review'
          ? 'return'
          : nextStage === 'reversed'
            ? 'cancel'
            : 'start';
}

function handoffPayloadForOperation(
  op: HandoffOperation,
  reasons: { reject: string; return: string }
): Record<string, string> {
  return op === 'reject'
    ? { reason: reasons.reject }
    : op === 'return'
      ? { reason: reasons.return }
      : op === 'cancel'
        ? { reason: 'لغو تحویل کار' }
        : {};
}

/**
 * Keeps a lazily loaded overlay mounted after its first opening (so internal state
 * and exit animations survive) without downloading/rendering it before first use.
 */
function useMountAfterFirstOpen(open: boolean): boolean {
  const [everOpened, setEverOpened] = useState(open);
  if (open && !everOpened) setEverOpened(true);
  return open || everOpened;
}

const EMPTY_ENABLED_MODULES: EnabledModule[] = [];
const EMPTY_PERMISSIONS: string[] = [];

function scheduleIdle(callback: () => void): void {
  const w = typeof window !== 'undefined' ? (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }) : undefined;
  if (w?.requestIdleCallback) {
    w.requestIdleCallback(callback, { timeout: 2000 });
  } else {
    setTimeout(callback, 200);
  }
}

import { HttpJsonError, safeReadJson } from './lib/http.ts';
import { watchWorkspace } from './lib/liveWorkspace.ts';
import {
  createIdempotencyKey,
  flushOfflineMutationQueue,
  mutateApiJson,
} from './lib/apiClient.ts';
import { prepareUploadDocumentDataUrl } from './lib/imageUpload.ts';
import {
  clearWorkspaceCache,
  dismissSyncConflict,
  enqueueOfflineMutation,
  getOfflineQueue,
  getSyncConflicts,
  loadWorkspaceCache,
  type OfflineScope,
  saveWorkspaceCache,
  type SyncConflictItem,
} from './lib/offline.ts';
import {
  describeVoiceError,
  pickSupportedAudioMimeType,
  canRecordAudio,
  describeVoiceUnavailable,
} from './lib/voiceInput.ts';
import type {
  AnalyticsSubTab,
  BusinessSubTab,
  FinanceSubTab,
  NavSection,
  WorkspaceSnapshot,
} from './types/workspace.ts';

export default function App() {
  // In-memory session token (never persisted to localStorage per security guidelines)
  const [token, setToken] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<UserAccount | null>(null);
  const [workspace, setWorkspace] = useState<WorkspaceSnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  // The sign-in or registration screen: before the first session, and when switching to another business.
  const [authGate, setAuthGate] = useState<{ businesses: GateBusiness[]; selectedId?: string } | null>(null);
  // Set right after a business is registered: its first-run setup shows before the app does.
  const [setupBusinessId, setSetupBusinessId] = useState<string | null>(null);
  const [loginError, setLoginError] = useState<string | null>(null);

  // Unified 5-Destination Navigation + Contextual Sub-Tabs
  const [section, setSection] = useState<NavSection>('home');
  const [businessSubTab, setBusinessSubTab] = useState<BusinessSubTab>('sales');
  const [workflowTab, setWorkflowTab] = useState<'inbox' | 'my_desk' | 'approvals' | 'pods' | 'ocr' | 'sales' | 'purchases' | 'inventory' | 'parties' | 'assistant'>('approvals');
  const [enterpriseTab, setEnterpriseTab] = useState<'procurement' | 'treasury'>('procurement');
  const [commandTab, setCommandTab] = useState<'analytics' | 'policies' | 'enterprise' | 'modules' | 'settings'>('settings');

  const [pendingPolicyPrompt, setPendingPolicyPrompt] = useState<string>('');
  const [financeSubTab, setFinanceSubTab] = useState<FinanceSubTab>('checks');
  const [analyticsSubTab, setAnalyticsSubTab] = useState<AnalyticsSubTab>('overview');
  // Simple mode: the section the person is in, and whether its own screen (not a full view) is showing.
  // The screen is tied to the place it was opened at, so any navigation shows what is underneath.
  const {
    tab: simpleTab,
    hubOpen: simpleHubOpen,
    openTab: openSimpleTab,
    closeHub: closeSimpleHub,
  } = useSimpleSection([section, workflowTab, businessSubTab, financeSubTab, analyticsSubTab, commandTab].join('|'));
  const [navHistory, setNavHistory] = useState<
    Array<{
      section: NavSection;
      workflowTab: typeof workflowTab;
      businessSubTab: BusinessSubTab;
      financeSubTab: FinanceSubTab;
      analyticsSubTab: AnalyticsSubTab;
      commandTab: typeof commandTab;
    }>
  >([]);
  const [detailItem, setDetailItem] = useState<DetailPanelItem>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [commandInput, setCommandInput] = useState('');
  const [notifOpen, setNotifOpen] = useState(false);
  const [workNotifications, setWorkNotifications] = useState<WorkNotification[]>([]);
  const [notificationError, setNotificationError] = useState<string | null>(null);
  const [inlineAiOpen, setInlineAiOpen] = useState(false);
  const [pendingInlineQuestion, setPendingInlineQuestion] = useState<{ id: string; text: string } | null>(null);
  const inlineAssistantScopeRef = useRef(`${workspace?.business.id ?? ''}:${currentUser?.id ?? ''}`);
  useEffect(() => {
    if (!workspace || !currentUser) return;
    const nextScope = `${workspace.business.id}:${currentUser.id}`;
    if (inlineAssistantScopeRef.current !== nextScope) {
      inlineAssistantScopeRef.current = nextScope;
      setPendingInlineQuestion(null);
      setInlineAiOpen(false);
    }
  }, [workspace?.business.id, currentUser?.id]);
  const [dailyClosingOpen, setDailyClosingOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(loadDarkMode);
  const toggleDarkMode = () => {
    saveDarkMode(!darkMode);
    setDarkMode(!darkMode);
  };
  const [activeRoleView, setActiveRoleView] = useState<RoleId | null>(null);
  const [fatigueConfirm, setFatigueConfirm] = useState<{
    messageFa: string;
    onProceed: () => Promise<void>;
    /** Runs when the person goes back to look again, so the form that asked can stay open. */
    onCancel?: () => void;
  } | null>(null);

  // Offline-first & Conflict State (scoped per active business + user)
  const offlineScope = useMemo<OfflineScope | undefined>(
    () => (currentUser ? { businessId: currentUser.businessId, userId: currentUser.id } : undefined),
    [currentUser]
  );
  const [browserOnline, setBrowserOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [simulateOffline, setSimulateOffline] = useState(false);
  const [pendingQueueCount, setPendingQueueCount] = useState(() => getOfflineQueue().length);
  const [syncConflicts, setSyncConflicts] = useState<SyncConflictItem[]>(() => getSyncConflicts());
  const [conflictModalOpen, setConflictModalOpen] = useState(false);
  const isOffline = !browserOnline || simulateOffline;

  useEffect(() => {
    setPendingQueueCount(getOfflineQueue(offlineScope).length);
    setSyncConflicts(getSyncConflicts(offlineScope));
  }, [offlineScope]);

  // AI & Modals
  const [aiProviderMode, setAiProviderMode] = useState<'beris' | 'local'>('beris');
  const [aiStatus, setAiStatus] = useState<{
    mode: 'online' | 'local';
    model: string;
    attemptedModel?: string;
    fallbackUsed: boolean;
    reason?: string;
  }>({ mode: 'local', model: '', fallbackUsed: false });
  const [assistantBusy, setAssistantBusy] = useState(false);
  const [draftSheetOpen, setDraftSheetOpen] = useState(false);
  const [draftPreview, setDraftPreview] = useState<AssistantDraftPreview | null>(null);
  const [clarifyingQ, setClarifyingQ] = useState<string | null>(null);
  const [queryMsg, setQueryMsg] = useState<string | null>(null);
  const [quickModal, setQuickModal] = useState<QuickModalKind>(null);
  const [initialModalPartyId, setInitialModalPartyId] = useState<string | undefined>(undefined);
  const [checkPrefill, setCheckPrefill] = useState<CheckPrefill | null>(null);
  const [expensePrefill, setExpensePrefill] = useState<ExpensePrefill | null>(null);
  const [importWizardOpen, setImportWizardOpen] = useState(false);
  const [historicalDocumentOpen, setHistoricalDocumentOpen] = useState(false);
  const [workbookIntelligenceOpen, setWorkbookIntelligenceOpen] = useState(false);
  const [productModalState, setProductModalState] = useState<{ open: boolean; product: Product | null }>({
    open: false,
    product: null,
  });
  const [partyModalState, setPartyModalState] = useState<{ open: boolean; party: Party | null }>({
    open: false,
    party: null,
  });
  const [selectedProductIdForCatalog, setSelectedProductIdForCatalog] = useState<string | null>(null);
  const [selectedPartyIdForParties, setSelectedPartyIdForParties] = useState<string | null>(null);
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [shareToken, setShareToken] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('share');
  });

  // Undo Toast & Structured Live Capsule Event
  const [toast, setToast] = useState<{
    message: string;
    undoInvoiceId?: string;
  } | null>(null);
  const [capsuleEvent, setCapsuleEvent] = useState<CapsuleEvent | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const docUploadInputRef = useRef<HTMLInputElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recentRiskyApprovalsRef = useRef<number[]>([]);
  // Mirror of the ref for rendering: children (ApprovalInboxView) must see updates.
  const [recentRiskyApprovals, setRecentRiskyApprovals] = useState<number[]>([]);

  const activeLang = workspace?.business.settings.language ?? 'fa';
  const activeCurrency = workspace?.business.settings.currencyDisplay ?? 'toman';
  const i18n = useMemo(() => buildI18nValue(activeLang, activeCurrency), [activeLang, activeCurrency]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  useEffect(() => {
    document.documentElement.lang = i18n.lang;
    document.documentElement.dir = i18n.dir;
  }, [i18n.lang, i18n.dir]);

  // Ctrl+K, Ctrl+N, "/", Ctrl+J, Alt+A and Esc are handled by the bottom island (BerisIsland).

  useEffect(() => {
    const onOnline = () => setBrowserOnline(true);
    const onOffline = () => setBrowserOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const toastTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, []);

  const showToast = useCallback((message: string, undoInvoiceId?: string) => {
    setToast({ message, undoInvoiceId });
    const timer = setTimeout(() => {
      toastTimersRef.current.delete(timer);
      setToast((prev) => (prev?.message === message ? null : prev));
    }, 6000);
    toastTimersRef.current.add(timer);
  }, []);

  // Authenticated session mirrored in a ref so async callbacks always see the live
  // session (token + user) rather than a stale closure.
  const sessionRef = useRef<{ token: string; user: UserAccount } | null>(null);

  // Workspace refresh sequencing: only the most recently issued request may apply
  // its snapshot; refreshes requested while one is in flight are coalesced into a
  // single follow-up request (so a mutation's effect is never missed).
  const workspaceSyncRef = useRef<{
    seq: number;
    token: string | null;
    inFlight: Promise<WorkspaceSnapshot> | null;
    queued: { token: string; promise: Promise<WorkspaceSnapshot> } | null;
  }>({ seq: 0, token: null, inFlight: null, queued: null });

  // Cache writes run off the critical path (idle time); last write wins.
  const pendingCacheWriteRef = useRef<{ scope: OfflineScope; snapshot: WorkspaceSnapshot } | null>(null);
  const cacheWriteScheduledRef = useRef(false);
  const scheduleWorkspaceCacheWrite = useCallback((scope: OfflineScope, snapshot: WorkspaceSnapshot) => {
    pendingCacheWriteRef.current = { scope, snapshot };
    if (cacheWriteScheduledRef.current) return;
    cacheWriteScheduledRef.current = true;
    scheduleIdle(() => {
      cacheWriteScheduledRef.current = false;
      const pending = pendingCacheWriteRef.current;
      pendingCacheWriteRef.current = null;
      const session = sessionRef.current;
      // Drop writes for a session that ended/switched in the meantime.
      if (!pending || !session || session.user.id !== pending.scope.userId) return;
      saveWorkspaceCache(pending.scope, pending.snapshot);
    });
  }, []);

  const applySession = useCallback((nextToken: string, nextUser: UserAccount) => {
    const previous = sessionRef.current?.user;
    if (previous && (previous.id !== nextUser.id || previous.businessId !== nextUser.businessId)) {
      // User switch: never leave the previous user's snapshot on the device.
      clearWorkspaceCache({ businessId: previous.businessId, userId: previous.id });
      pendingCacheWriteRef.current = null;
    }
    sessionRef.current = { token: nextToken, user: nextUser };
    setToken(nextToken);
    setCurrentUser(nextUser);
  }, []);

  const fetchWorkspace = useCallback(
    (authToken: string): Promise<WorkspaceSnapshot> => {
      const sync = workspaceSyncRef.current;
      const start = (): Promise<WorkspaceSnapshot> => {
        // Requests for a token that is no longer the live session never take a
        // sequence number, so they can neither apply nor supersede live requests.
        const requestId = sessionRef.current?.token === authToken ? ++sync.seq : -1;
        const request = (async () => {
          const res = await fetch('/api/workspace', {
            headers: { Authorization: `Bearer ${authToken}` },
          });
          const snap = await safeReadJson<WorkspaceSnapshot>(res, 'خطا در بارگذاری اطلاعات کسب‌وکار');
          // Apply only the latest response for the live session token.
          if (requestId === sync.seq && sessionRef.current?.token === authToken) {
            setWorkspace(snap);
            const user = sessionRef.current.user;
            scheduleWorkspaceCacheWrite({ businessId: snap.business.id, userId: user.id }, snap);
          }
          return snap;
        })();
        sync.token = authToken;
        sync.inFlight = request;
        const clear = () => {
          if (sync.inFlight === request) sync.inFlight = null;
        };
        request.then(clear, clear);
        return request;
      };

      if (sync.queued?.token === authToken) {
        // A follow-up refresh is already scheduled after the in-flight one.
        return sync.queued.promise;
      }
      if (sync.inFlight && sync.token === authToken) {
        const queued = {
          token: authToken,
          promise: sync.inFlight
            .catch(() => undefined)
            .then(() => {
              if (sync.queued === queued) sync.queued = null;
              return start();
            }),
        };
        sync.queued = queued;
        return queued.promise;
      }
      return start();
    },
    [scheduleWorkspaceCacheWrite]
  );

  const fetchUserNotifications = useCallback(async (authToken: string): Promise<WorkNotification[]> => {
    const res = await fetch('/api/work-center/notifications', {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    const payload = await safeReadJson<{ notifications: WorkNotification[] }>(
      res,
      'خطا در دریافت اعلان‌های شخصی'
    );
    return Array.isArray(payload.notifications) ? payload.notifications : [];
  }, []);

  const refreshUserNotifications = useCallback(async () => {
    if (!token) {
      setWorkNotifications([]);
      setNotificationError(null);
      return [];
    }
    const next = await fetchUserNotifications(token);
    setWorkNotifications(next);
    setNotificationError(null);
    return next;
  }, [token, fetchUserNotifications]);

  const markUserNotificationRead = useCallback(async (notificationId?: string) => {
    if (!token) return;
    const idempotencyKey = createIdempotencyKey();
    const url = notificationId
      ? `/api/work-center/notifications/${encodeURIComponent(notificationId)}/read`
      : '/api/work-center/notifications/read-all';
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({ idempotencyKey }),
      });
      await safeReadJson<{ ok: boolean }>(res, 'خطا در به‌روزرسانی وضعیت اعلان');
      await refreshUserNotifications();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'خطا در به‌روزرسانی اعلان';
      setNotificationError(message);
      showToast(message);
    }
  }, [token, refreshUserNotifications, showToast]);

  useEffect(() => {
    if (!token) {
      setWorkNotifications([]);
      setNotificationError(null);
      return;
    }
    let active = true;
    void fetchUserNotifications(token)
      .then((next) => {
        if (!active) return;
        setWorkNotifications(next);
        setNotificationError(null);
      })
      .catch((err) => {
        if (!active) return;
        setNotificationError(err instanceof Error ? err.message : 'خطا در دریافت اعلان‌ها');
      });
    return () => {
      active = false;
    };
  }, [token, currentUser?.id, fetchUserNotifications]);

  // Live data: while the app is open it follows the business. What a colleague records (or this
  // person, in another window) arrives within a few seconds, with no refresh button and no reload.
  const shownChangeMarkRef = useRef<string | null>(null);
  shownChangeMarkRef.current = workspace?.changeMark ?? null;
  useEffect(() => {
    if (!token) return;
    return watchWorkspace({
      readMark: async () => {
        const res = await fetch('/api/workspace/pulse', { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok) return null;
        const body = (await res.json()) as { mark?: unknown };
        return typeof body.mark === 'string' ? body.mark : null;
      },
      shownMark: () => shownChangeMarkRef.current,
      refresh: async () => {
        await fetchWorkspace(token);
        // The bell follows too; a failure here leaves the last list on screen.
        await fetchUserNotifications(token).then(setWorkNotifications, () => undefined);
      },
    });
  }, [token, fetchWorkspace, fetchUserNotifications]);

  useEffect(() => {
    if (!notifOpen || !token) return;
    let active = true;
    void fetchUserNotifications(token)
      .then((next) => {
        if (!active) return;
        setWorkNotifications(next);
        setNotificationError(null);
      })
      .catch((err) => {
        if (!active) return;
        setNotificationError(err instanceof Error ? err.message : 'خطا در دریافت اعلان‌ها');
      });
    return () => {
      active = false;
    };
  }, [notifOpen, token, currentUser?.id, fetchUserNotifications]);

  const openAuthGate = useCallback(
    async (selectedId?: string) => {
      const inSession = sessionRef.current !== null;
      if (!inSession) setLoading(true);
      setLoginError(null);
      try {
        const res = await fetch('/api/auth/businesses');
        const data = await safeReadJson<{ businesses: GateBusiness[] }>(res, 'خطا در اتصال به سرور');
        setAuthGate({ businesses: data.businesses, selectedId });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'خطا در اتصال';
        // With a business already open, a failed switch leaves it as it is.
        if (inSession) showToast(message);
        else setLoginError(message);
      } finally {
        if (!inSession) setLoading(false);
      }
    },
    [showToast]
  );

  /** Another role of a test-fixture business; the server refuses this for every real one. */
  const enterDemoSession = useCallback(
    async (businessId: string, role: UserRole) => {
      setLoading(true);
      setLoginError(null);
      try {
        const res = await fetch('/api/auth/demo-enter', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ businessId, role }),
        });
        const data = await safeReadJson<{ token: string; user: UserAccount }>(res, 'ورود ناموفق');
        applySession(data.token, data.user);
        await fetchWorkspace(data.token);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'خطا در اتصال';
        // The offline cache may only back the CURRENT authenticated session. Never
        // show another business/user's cached snapshot while token/user still
        // belong to the previous session (mutations would go to the wrong tenant).
        const session = sessionRef.current;
        if (session) {
          setWorkspace((current) => {
            if (current && current.business.id === session.user.businessId) return current;
            return loadWorkspaceCache<WorkspaceSnapshot>({
              businessId: session.user.businessId,
              userId: session.user.id,
            });
          });
          setLoginError(message);
          showToast(message);
        } else {
          setLoginError(message);
        }
      } finally {
        setLoading(false);
      }
    },
    [applySession, fetchWorkspace, showToast]
  );

  useEffect(() => {
    if (shareToken) return;
    // A colleague opens their own business with ?business=<id>.
    void openAuthGate(new URLSearchParams(window.location.search).get('business') ?? undefined);
  }, [openAuthGate, shareToken]);

  useEffect(() => {
    if (!token) return;
    fetch(`/api/ai/status?providerMode=${aiProviderMode}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.aiStatus) setAiStatus(d.aiStatus);
      })
      .catch(() => {});
  }, [token, aiProviderMode]);

  // Flush queued offline mutations automatically when online with conflict capture (409)
  useEffect(() => {
    if (isOffline || !token) return;
    if (getOfflineQueue(offlineScope).length === 0) return;

    (async () => {
      try {
        const syncedCount = await flushOfflineMutationQueue({
          token,
          scope: offlineScope,
          onSyncedItem: (_item, remaining) => setPendingQueueCount(remaining),
          onConflictItem: (conflicts, remaining) => {
            setSyncConflicts(conflicts);
            setPendingQueueCount(remaining);
            setConflictModalOpen(true);
          },
        });
        await fetchWorkspace(token);
        if (syncedCount > 0) {
          showToast(i18n.t('تغییرات آفلاین همگام‌سازی شد ✓', 'Offline changes synced ✓'));
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : i18n.t('خطا در همگام‌سازی تغییرات آفلاین', 'Failed to sync offline changes'));
      }
    })();
  }, [isOffline, token, offlineScope, fetchWorkspace, showToast, i18n]);

  const navigateTo = useCallback(
    (next: NavSection, subTab?: string) => {
      let nextWorkflowTab = workflowTab;
      let nextBusinessSubTab = businessSubTab;
      let nextFinanceSubTab = financeSubTab;
      let nextAnalyticsSubTab = analyticsSubTab;
      let nextCommandTab = commandTab;

      if (next === 'business') {
        if (subTab === 'review' || subTab === 'ocr') {
          nextBusinessSubTab = 'review';
          nextWorkflowTab = 'ocr';
        } else if (subTab === 'inbox') {
          nextWorkflowTab = 'inbox';
        } else if (subTab === 'my_desk') {
          nextWorkflowTab = 'my_desk';
        } else if (subTab === 'approvals') {
          nextWorkflowTab = 'approvals';
        } else if (subTab === 'pods') {
          nextWorkflowTab = 'pods';
        } else if (subTab) {
          nextBusinessSubTab = subTab as BusinessSubTab;
          nextWorkflowTab = subTab as 'sales' | 'purchases' | 'inventory' | 'parties';
        } else {
          nextWorkflowTab = 'approvals';
        }
      } else if (next === 'assistant') {
        nextWorkflowTab = 'assistant';
      } else if (next === 'finance' && subTab) {
        nextFinanceSubTab = subTab as FinanceSubTab;
      } else if (next === 'analytics') {
        nextCommandTab = 'analytics';
        if (subTab) nextAnalyticsSubTab = subTab as AnalyticsSubTab;
      } else if (next === 'settings') {
        nextCommandTab =
          subTab === 'policies' || subTab === 'enterprise' || subTab === 'modules'
            ? subTab
            : subTab === 'treasury'
              ? 'enterprise'
              : 'settings';
        setEnterpriseTab(subTab === 'treasury' ? 'treasury' : 'procurement');
      }

      const routeChanged =
        next !== section ||
        nextWorkflowTab !== workflowTab ||
        nextBusinessSubTab !== businessSubTab ||
        nextFinanceSubTab !== financeSubTab ||
        nextAnalyticsSubTab !== analyticsSubTab ||
        nextCommandTab !== commandTab;

      if (routeChanged) {
        setNavHistory((h) => [
          ...h.slice(-19),
          {
            section,
            workflowTab,
            businessSubTab,
            financeSubTab,
            analyticsSubTab,
            commandTab,
          },
        ]);
      }

      setSection(next);
      setWorkflowTab(nextWorkflowTab);
      setBusinessSubTab(nextBusinessSubTab);
      setFinanceSubTab(nextFinanceSubTab);
      setAnalyticsSubTab(nextAnalyticsSubTab);
      setCommandTab(nextCommandTab);
    },
    [section, workflowTab, businessSubTab, financeSubTab, analyticsSubTab, commandTab]
  );

  const goBack = useCallback(() => {
    if (navHistory.length === 0) {
      if (section !== 'home') {
        setSection('home');
      }
      return;
    }
    const prev = navHistory[navHistory.length - 1];
    setNavHistory((h) => h.slice(0, -1));
    setSection(prev.section);
    setWorkflowTab(prev.workflowTab);
    setBusinessSubTab(prev.businessSubTab);
    setFinanceSubTab(prev.financeSubTab);
    setAnalyticsSubTab(prev.analyticsSubTab);
    setCommandTab(prev.commandTab);
  }, [navHistory, section]);

  // Safe API helper with offline queue fallback + optimistic version + Idempotency-Key support
  const apiMutate = async (
    url: string,
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    body: unknown,
    offlineLabel: string,
    expectedVersion?: number,
    /** For a request that must stay one document however many times it is sent, such as a draft the assistant prepared. */
    sameRequestKey?: string
  ) => {
    const idempotencyKey = sameRequestKey || createIdempotencyKey();
    if (isOffline) {
      const nextQueue = enqueueOfflineMutation(
        {
          idempotencyKey,
          url,
          method,
          body,
          expectedVersion,
          description: offlineLabel,
        },
        offlineScope
      );
      setPendingQueueCount(nextQueue.length);
      showToast(i18n.t('آفلاین، ذخیره شد و بعداً ارسال می‌شود', 'Saved offline — will sync automatically'));
      return null;
    }
    const data = await mutateApiJson<{ invoice?: { id?: string }; [key: string]: unknown }>({
      url,
      method,
      token,
      body,
      expectedVersion,
      idempotencyKey,
    });
    if (token) {
      await fetchWorkspace(token);
    }
    return data;
  };

  const draftSavingRef = useRef(false);
  const runWithFatigueGuard = async (isHighRisk: boolean, onProceed: () => Promise<void>, onCancel?: () => void) => {
    const check = checkApprovalFatigue({
      recentTimestampsMs: recentRiskyApprovalsRef.current,
      isHighRisk,
    });
    if (check.triggered && check.reasonFa) {
      setFatigueConfirm({
        messageFa: check.reasonFa,
        onProceed: async () => {
          recentRiskyApprovalsRef.current = [...recentRiskyApprovalsRef.current.slice(-10), Date.now()];
          setRecentRiskyApprovals(recentRiskyApprovalsRef.current);
          await onProceed();
        },
        onCancel,
      });
      return;
    }
    if (isHighRisk) {
      recentRiskyApprovalsRef.current = [...recentRiskyApprovalsRef.current.slice(-10), Date.now()];
      setRecentRiskyApprovals(recentRiskyApprovalsRef.current);
    }
    await onProceed();
  };

  const handleApplyUserPolicy = async (userId: string, patch: Partial<UserPolicy>, summaryFa: string) => {
    try {
      await apiMutate(`/api/os/policies/${userId}`, 'PUT', patch, 'اعمال سیاست دسترسی');
      showToast(`${summaryFa} ✓`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'خطا در به‌روزرسانی سیاست دسترسی');
    }
  };

  const handleCreatePod = async (payload: {
    nameFa: string;
    memberUserIds: string[];
    allowedKinds: Array<'purchase_invoice' | 'warehouse_receipt' | 'check_notice' | 'price_alert' | 'task'>;
    autoDraftForTargetRole: boolean;
  }) => {
    await apiMutate('/api/os/pods', 'POST', payload, 'ساخت غرفه همکاری');
    showToast(`غرفه «${payload.nameFa}» ایجاد شد ✓`);
  };

  const handleConfirmDraft = async (invoiceId: string) => {
    const targetInv = workspace?.invoices.find((i) => i.id === invoiceId);
    const isHighRisk = Boolean(targetInv && isHighValueDocument(targetInv.grandTotalRial));
    await runWithFatigueGuard(isHighRisk, async () => {
      try {
        await apiMutate(`/api/invoices/${invoiceId}/confirm`, 'POST', {}, 'تأیید پیش‌نویس فاکتور');
        setDetailItem(null);
        showToast(i18n.t('سند با موفقیت ثبت قطعی شد ✓', 'Document confirmed & posted ✓'), invoiceId);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'خطا در تأیید');
      }
    });
  };

  const handleConvertToInvoice = async (invoiceId: string) => {
    try {
      const res = await apiMutate(`/api/invoices/${invoiceId}/convert`, 'POST', {}, 'تبدیل به فاکتور قطعی');
      showToast(i18n.t('پیش‌فاکتور به فاکتور قطعی تبدیل شد ✓', 'Converted to confirmed invoice ✓'), res?.invoice?.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'خطا در تبدیل');
    }
  };

  const handleDiscardDraft = async (invoiceId: string) => {
    try {
      await apiMutate(`/api/invoices/${invoiceId}`, 'DELETE', undefined, 'لغو پیش‌نویس');
      showToast(i18n.t('پیش‌نویس لغو شد.', 'Draft discarded.'));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'خطا');
    }
  };

  const handleReverseInvoice = async (invoiceId: string) => {
    try {
      await apiMutate(`/api/invoices/${invoiceId}/reverse`, 'POST', { reason: 'برگردان کاربر' }, 'برگردان سند');
      setDetailItem(null);
      showToast(i18n.t('سند معکوس در دفتر روزنامه ثبت و فاکتور برگردان شد.', 'Invoice reversed with compensating journal entry.'));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'خطا در برگردان');
    }
  };

  const applyCommandPayload = async (
    rawText: string,
    data: {
      aiStatus?: typeof aiStatus;
      parsed?: {
        action?: string;
        clarifyingQuestion?: string;
        partyId?: string;
        expenseAmountRial?: number;
        expenseTitle?: string;
        paymentMode?: string;
        providerName?: string;
      };
      draftPreview?: Omit<AssistantDraftPreview, 'providerName'> | null;
    }
  ) => {
    if (!workspace) return;
    if (data.aiStatus) {
      setAiStatus(data.aiStatus);
    }

    const parsed = data.parsed as
      | {
          action?: string;
          clarifyingQuestion?: string;
          partyId?: string;
          expenseAmountRial?: number;
          expenseTitle?: string;
          paymentMode?: string;
          providerName?: string;
          reply?: string;
          suggestedActions?: Array<{ label: string; targetSection: string }>;
        }
      | undefined;

    if (!parsed || parsed.action === 'clarify') {
      setClarifyingQ(parsed?.clarifyingQuestion || 'لطفاً جزئیات بیشتری بنویسید.');
      setDraftSheetOpen(true);
    } else if (parsed.action === 'business_answer' && parsed.reply) {
      setQueryMsg(parsed.reply);
      setDraftSheetOpen(true);
    } else if (parsed.action === 'query_customer' && parsed.partyId) {
      const party = workspace.parties.find((p) => p.id === parsed.partyId);
      const target = party
        ? computePartyBalance(
            party,
            workspace.invoices,
            workspace.checks,
            workspace.journalEntries,
            todayIsoDate(),
            ledgerAggregate ?? undefined
          )
        : undefined;
      setQueryMsg(
        target
          ? `تراز حساب «${target.partyName}»: ${formatToman(Math.abs(target.netReceivableRial))} (${
              target.netReceivableRial >= 0 ? 'بدهکار به شما' : 'طلبکار از شما'
            })`
          : 'اطلاعات حساب یافت نشد.'
      );
      setDraftSheetOpen(true);
    } else if (parsed.action === 'create_expense_draft' && parsed.expenseAmountRial) {
      // What was read from the command is only a suggestion: the person checks it in the form and posts it.
      setExpensePrefill({
        title: parsed.expenseTitle || rawText,
        amountRial: parsed.expenseAmountRial,
        paymentSource: parsed.paymentMode === 'bank' ? 'bank' : 'cash',
      });
      setQuickModal('expense');
    } else if (data.draftPreview) {
      setDraftPreview({
        ...data.draftPreview,
        providerName: parsed.providerName ?? '',
      });
      setDraftSheetOpen(true);
    } else {
      setClarifyingQ(parsed.clarifyingQuestion || 'لطفاً نام مشتری، کالا و تعداد را دقیق‌تر بنویسید.');
      setDraftSheetOpen(true);
    }
  };

  const handleRunCommand = async (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed || !token || !workspace) return;
    setAssistantBusy(true);
    setDraftPreview(null);
    setClarifyingQ(null);
    setQueryMsg(null);

    try {
      const res = await fetch('/api/ai/command', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ text: trimmed, providerMode: aiProviderMode }),
      });
      const data = await safeReadJson<Parameters<typeof applyCommandPayload>[1]>(res, 'خطا در تحلیل دستور');
      await applyCommandPayload(trimmed, data);
      setCommandInput('');
    } catch (err) {
      if (err instanceof HttpJsonError && err.payload && typeof err.payload === 'object' && 'aiStatus' in err.payload) {
        setAiStatus((err.payload as { aiStatus: typeof aiStatus }).aiStatus);
      }
      showToast(err instanceof Error ? err.message : 'خطا در اجرای دستور');
    } finally {
      setAssistantBusy(false);
    }
  };

  const handlePhotoUploadDirect = async (imageDataUrl: string, title: string) => {
    if (!token) return;
    if (isOffline) {
      const nextQueue = enqueueOfflineMutation(
        {
          url: '/api/ai/ocr-invoice',
          method: 'POST',
          body: { imageDataUrl, title, providerMode: aiProviderMode },
          description: `اسکن عکس فاکتور: ${title || 'فاکتور'}`,
        },
        offlineScope
      );
      setPendingQueueCount(nextQueue.length);
      showToast(
        i18n.t(
          'آفلاین هستید؛ عکس فاکتور در صف ذخیره شد و پس از اتصال خودکار ارسال می‌شود.',
          'Offline — invoice photo queued for automatic upload.'
        )
      );
      return;
    }

    try {
      const res = await fetch('/api/ai/ocr-invoice', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ imageDataUrl, title, providerMode: aiProviderMode }),
      });
      const data = await safeReadJson<{ aiStatus?: typeof aiStatus }>(res, 'خطا در استخراج تصویر');
      if (data.aiStatus) {
        setAiStatus(data.aiStatus);
      }
      await fetchWorkspace(token);
      navigateTo('business', 'review');
      setCapsuleEvent({
        id: `ocr_${Date.now()}`,
        kind: 'document',
        priority: 'normal',
        title: i18n.t('سند اسکن‌شده آماده بررسی است', 'Scanned document ready for review'),
        items: [
          { label: i18n.t('عنوان', 'Document'), value: title || i18n.t('فاکتور اسکن‌شده', 'Scanned invoice') },
          { label: i18n.t('وضعیت', 'Status'), value: i18n.t('صف بازبینی OCR', 'OCR review queue') },
        ],
        actions: [{ id: 'open_review', label: i18n.t('بازبینی و تأیید', 'Open review'), intent: 'primary' }],
      });
      showToast(i18n.t('تصویر فاکتور به صف بررسی اضافه شد.', 'Invoice photo added to review queue.'));
    } catch (err) {
      if (err instanceof HttpJsonError && err.payload && typeof err.payload === 'object' && 'aiStatus' in err.payload) {
        setAiStatus((err.payload as { aiStatus: typeof aiStatus }).aiStatus);
      }
      throw err;
    }
  };

  const handleScanCheckPhoto = async (imageDataUrl: string) => {
    if (!token) return;
    if (isOffline) {
      showToast(
        i18n.t(
          'آفلاین هستید؛ اسکن خودکار چک نیازمند اینترنت است. می‌توانید مشخصات چک را دستی ثبت کنید.',
          'Offline — check scanning requires internet; you can enter check details manually.'
        )
      );
      return;
    }
    try {
      const res = await fetch('/api/ai/ocr-check', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ imageDataUrl, providerMode: aiProviderMode }),
      });
      const data = await safeReadJson<{ extracted: CheckPrefill & { partyId?: string }; aiStatus?: typeof aiStatus }>(
        res,
        'خطا در خواندن تصویر چک'
      );
      if (data.aiStatus) {
        setAiStatus(data.aiStatus);
      }
      setCheckPrefill(data.extracted);
      setInitialModalPartyId(data.extracted.partyId || undefined);
      setQuickModal('check');
      showToast(i18n.t('اطلاعات چک استخراج شد — لطفاً بررسی و تأیید کنید.', 'Check extracted — please verify.'));
    } catch (err) {
      if (err instanceof HttpJsonError && err.payload && typeof err.payload === 'object' && 'aiStatus' in err.payload) {
        setAiStatus((err.payload as { aiStatus: typeof aiStatus }).aiStatus);
      }
      showToast(err instanceof Error ? err.message : 'خطا در خواندن تصویر چک');
    }
  };

  const handleSaveDraftFromAgent = async (draft: AgentDraftPreview, confirmNow: boolean) => {
    const res = await apiMutate(
      '/api/invoices',
      'POST',
      {
        type: draft.invoiceType,
        docKind: draft.docKind,
        partyId: draft.partyId,
        issueDateIso: draft.issueDateIso,
        dueDateIso: draft.dueDateIso,
        lines: draft.lines,
        notes: draft.notes,
        // Quotes, proformas and orders always remain drafts; final confirmation is invoice-only.
        confirmNow: draft.docKind === 'invoice' ? confirmNow : false,
      },
      'ثبت سند از دستیار هوشمند',
      undefined,
      draft.draftId ? `assistant-draft:${draft.draftId}` : undefined
    );
    if (res?.replayed === true) {
      showToast(
        i18n.t(
          'این پیش‌نویس قبلاً در بریس ذخیره شده است و دوباره ساخته نشد. آن را در فهرست فاکتورها باز کنید.',
          'This draft was already saved in Beris and was not created again. Open it from the invoice list.'
        )
      );
      return;
    }
    showToast(
      confirmNow && draft.docKind === 'invoice'
        ? i18n.t('سند با موفقیت ثبت قطعی شد ✓', 'Invoice confirmed ✓')
        : i18n.t('پیش‌نویس ذخیره شد ✓', 'Draft saved ✓'),
      confirmNow && draft.docKind === 'invoice' ? res?.invoice?.id : undefined
    );
  };

  const handleVoiceMic = async () => {
    if (isRecordingVoice) {
      mediaRecorderRef.current?.stop();
      setIsRecordingVoice(false);
      return;
    }

    if (isOffline || !token) {
      showToast(i18n.t('فرمان صوتی به سرور بریس نیاز دارد؛ دستور را تایپ کنید.', 'Voice needs the Beris server; please type.'));
      return;
    }
    if (aiProviderMode === 'local' || !canRecordAudio()) {
      showToast(describeVoiceUnavailable(aiProviderMode === 'local', i18n.lang));
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      const mime = pickSupportedAudioMimeType();
      const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      const resolvedMime = mime || recorder.mimeType || 'audio/webm';
      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = async () => {
        mediaStreamRef.current?.getTracks().forEach((tr) => tr.stop());
        mediaStreamRef.current = null;
        mediaRecorderRef.current = null;
        const blob = new Blob(chunks, { type: resolvedMime });
        if (blob.size < 200) {
          showToast(i18n.t('صدایی ضبط نشد؛ لطفاً هنگام صحبت کمی بیشتر صبر کنید.', 'No audio captured; please speak slightly longer.'));
          return;
        }

        setAssistantBusy(true);
        setDraftPreview(null);
        setClarifyingQ(null);
        setQueryMsg(null);
        try {
          const audioDataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(new Error('خواندن فایل صوتی ناموفق بود.'));
            reader.readAsDataURL(blob);
          });
          const res = await fetch('/api/ai/transcribe-command', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ audioDataUrl, providerMode: aiProviderMode, lang: i18n.lang, transcribeOnly: true }),
          });
          const data = await safeReadJson<{
            transcript?: string;
            aiStatus?: typeof aiStatus;
          }>(res, 'تبدیل صدا انجام نشد');
          if (data.aiStatus) {
            setAiStatus(data.aiStatus);
          }
          if (!data.transcript?.trim()) {
            throw new Error(i18n.t('متن قابل تشخیصی از صدا دریافت نشد.', 'No speech transcript was detected.'));
          }
          setCommandInput('');
          handleDynamicCommandSubmit(data.transcript);
        } catch (err) {
          if (err instanceof HttpJsonError && err.payload && typeof err.payload === 'object' && 'aiStatus' in err.payload) {
            setAiStatus((err.payload as { aiStatus: typeof aiStatus }).aiStatus);
          }
          showToast(err instanceof Error ? err.message : 'خطا در تبدیل صوت');
        } finally {
          setAssistantBusy(false);
        }
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecordingVoice(true);
      showToast(i18n.t('در حال ضبط صدا… برای ارسال دوباره دکمه میکروفون را بزنید.', 'Recording… tap mic again to send.'));
    } catch (err) {
      mediaStreamRef.current?.getTracks().forEach((tr) => tr.stop());
      mediaStreamRef.current = null;
      showToast(describeVoiceError(err, i18n.lang));
    }
  };

  // ---- Derived values (memoised; hooks must stay above the early returns) ----
  // Typing in the command/search box re-renders App; none of the work below may
  // depend on that, so each value is keyed only on the snapshot arrays it reads.
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const prefersReducedMotion = useReducedMotion();
  const wsJournalEntries = workspace?.journalEntries;
  const wsInvoices = workspace?.invoices;
  const wsChecks = workspace?.checks;
  const wsReviewQueue = workspace?.reviewQueue;
  const wsWorkPods = workspace?.workPods;

  const ledgerAggregate = useMemo(
    () => (wsJournalEntries ? buildLedgerAggregate(wsJournalEntries) : null),
    [wsJournalEntries]
  );

  const currentLiquidRial = useMemo(
    () =>
      wsJournalEntries && wsInvoices && wsChecks && ledgerAggregate
        ? computeLiquiditySummary(wsJournalEntries, wsInvoices, wsChecks, todayIsoDate(), ledgerAggregate)
            .totalLiquidRial
        : 0,
    [wsJournalEntries, wsInvoices, wsChecks, ledgerAggregate]
  );

  const workQueueCounts = useMemo(() => {
    let pendingReviews = 0;
    for (const r of wsReviewQueue ?? []) if (r.status === 'pending') pendingReviews++;
    let dueSoonChecks = 0;
    let bouncedChecks = 0;
    for (const c of wsChecks ?? []) {
      if (c.status === 'in_flow' || c.status === 'deposited') dueSoonChecks++;
      else if (c.status === 'bounced') bouncedChecks++;
    }
    let draftInvoices = 0;
    for (const i of wsInvoices ?? []) if (i.status === 'draft') draftInvoices++;
    let openApprovalHandoffs = 0;
    for (const pod of wsWorkPods ?? []) {
      for (const item of pod.items) {
        if (
          item.stage === 'needs_review' ||
          item.stage === 'handed_off' ||
          item.stage === 'approved' ||
          item.stage === 'disputed'
        ) {
          openApprovalHandoffs++;
        }
      }
    }
    return { pendingReviews, dueSoonChecks, bouncedChecks, draftInvoices, openApprovalHandoffs };
  }, [wsReviewQueue, wsChecks, wsInvoices, wsWorkPods]);

  const unreadNotificationCount = useMemo(
    () => workNotifications.filter((notification) => !notification.isRead).length,
    [workNotifications]
  );

  // Stable provider inputs: WorkspaceProvider memoises its context value on these,
  // so fresh object literals here would re-render every context consumer.
  const activeUserId = currentUser?.id;
  const activeUserName = currentUser?.name;
  const activeUserRole = currentUser?.role;
  const activeUserValue = useMemo(
    () =>
      activeUserId && activeUserRole
        ? { id: activeUserId, name: activeUserName ?? '', role: activeUserRole }
        : null,
    [activeUserId, activeUserName, activeUserRole]
  );
  const orgId = workspace?.business.id;
  const orgName = workspace?.business.name;
  const orgTradeSegment = workspace?.business.tradeSegment;
  const orgDemoUnlocked = workspace?.business.demoUnlocked;
  const activeOrganizationValue = useMemo(
    () =>
      orgId
        ? { id: orgId, name: orgName ?? '', tradeSegment: orgTradeSegment, demoUnlocked: orgDemoUnlocked }
        : null,
    [orgId, orgName, orgTradeSegment, orgDemoUnlocked]
  );
  const enabledModules = workspace?.business.settings.enabledModules ?? EMPTY_ENABLED_MODULES;
  const tradeWithoutGoods = workspace?.business.settings.trade?.withoutGoods === true;
  // What the menus are filtered by: the modules, plus a mark when the business keeps no goods.
  const shellFeatures = useMemo(
    () => shellFeaturesFor({ enabledModules, trade: tradeWithoutGoods ? { id: '', withoutGoods: true } : undefined }),
    [enabledModules, tradeWithoutGoods]
  );
  const grantedPermissionList = workspace?.authContext?.permissions ?? EMPTY_PERMISSIONS;
  const grantedPermissions = useMemo(() => new Set<string>(grantedPermissionList), [grantedPermissionList]);

  // The catalogue holds goods and, for a business that sells work, services. The stock screens only
  // ever see the goods; services have their own plain list.
  const servicesOn = enabledModules.includes('services');
  const goodsOn = !tradeWithoutGoods;
  const [catalogueTab, setCatalogueTab] = useState<'goods' | 'services'>('goods');
  const [serviceAddRequest, setServiceAddRequest] = useState(0);
  const workspaceProducts = workspace?.products;
  const serviceItems = useMemo(
    () => (workspaceProducts ?? []).filter((item) => item.kind === 'service'),
    [workspaceProducts]
  );
  const goodsWorkspace = useMemo(
    () =>
      workspace && serviceItems.length > 0
        ? { ...workspace, products: workspace.products.filter((item) => item.kind !== 'service') }
        : workspace,
    [workspace, serviceItems]
  );
  const showServices = servicesOn && (!goodsOn || catalogueTab === 'services');
  const canEditCatalogue =
    grantedPermissions.has('inventory.movement.create') || grantedPermissions.has('procurement.purchase_order.create');

  // Lazy overlays: mounted on first open only. These keep internal state between
  // openings (chat history, staged import batch, selected document) and/or play a
  // GlassSheet exit animation, so they stay mounted once opened.
  const inlineAiMounted = useMountAfterFirstOpen(inlineAiOpen);
  const importWizardMounted = useMountAfterFirstOpen(importWizardOpen);
  const historicalDocumentMounted = useMountAfterFirstOpen(historicalDocumentOpen);
  const workbookIntelligenceMounted = useMountAfterFirstOpen(workbookIntelligenceOpen);
  const dailyClosingMounted = useMountAfterFirstOpen(dailyClosingOpen);

  // External Read-Only Accountant Share Link view
  if (shareToken) {
    return (
      <I18nContext.Provider value={i18n}>
        <Suspense fallback={<ViewFallbackSkeleton />}>
          <SharedAccountantView
            shareToken={shareToken}
            onExitToApp={() => {
              window.history.replaceState({}, '', window.location.pathname);
              setShareToken(null);
            }}
          />
        </Suspense>
      </I18nContext.Provider>
    );
  }

  if (!authGate && setupBusinessId && token && workspace?.business.id === setupBusinessId) {
    const leaveSetup = () => setSetupBusinessId(null);
    return (
      <I18nContext.Provider value={i18n}>
        <SetupWizard
          token={token}
          businessName={workspace.business.name}
          existingWarehouses={workspace.warehouses ?? []}
          onSkip={leaveSetup}
          onDone={async () => {
            await fetchWorkspace(token).catch(() => undefined);
            leaveSetup();
            showToast(i18n.t('ساختار کسب‌وکار ثبت شد ✓', 'Business structure saved ✓'));
          }}
        />
      </I18nContext.Provider>
    );
  }

  if (authGate) {
    return (
      <I18nContext.Provider value={i18n}>
        <AuthGate
          key={authGate.selectedId ?? ''}
          businesses={authGate.businesses}
          selectedId={authGate.selectedId}
          onBack={
            workspace && token
              ? {
                  label: `${i18n.t('بازگشت به', 'Back to')} ${workspace.business.name}`,
                  run: () => setAuthGate(null),
                }
              : undefined
          }
          onDemoEnter={async (businessId) => {
            const res = await fetch('/api/auth/demo-enter', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ businessId, role: 'owner' }),
            });
            const data = await safeReadJson<{ token: string; user: UserAccount }>(res, 'ورود آزمایشی ناموفق');
            return { ...data, setupRequired: businessId === 'biz_new' };
          }}
          onSignedIn={async (nextToken, nextUser, info) => {
            applySession(nextToken, nextUser);
            if (info?.registered || info?.setupRequired) setSetupBusinessId(nextUser.businessId);
            // From here on the session belongs to this business, so another one's data must not stay on screen.
            setWorkspace((current) => (current?.business.id === nextUser.businessId ? current : null));
            try {
              await fetchWorkspace(nextToken);
            } catch (err) {
              const cached = loadWorkspaceCache<WorkspaceSnapshot>({
                businessId: nextUser.businessId,
                userId: nextUser.id,
              });
              if (!cached) throw err;
              setWorkspace(cached);
              showToast(err instanceof Error ? err.message : 'خطا در اتصال');
            }
            setAuthGate(null);
          }}
        />
      </I18nContext.Provider>
    );
  }

  // Session could not be established (and no cache belongs to a live session):
  // show the error with a retry instead of an endless loading skeleton.
  if (!loading && loginError && (!workspace || !currentUser || !token)) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--bg-canvas)]">
        <div role="alert" className="soft-card w-full max-w-md p-6 space-y-4 text-center">
          <AlertTriangle className="w-8 h-8 mx-auto text-[var(--status-danger)]" />
          <h1 className="text-lg font-bold">{i18n.t('ورود به کسب‌وکار انجام نشد', 'Could not open the business')}</h1>
          <p className="text-sm text-[var(--text-secondary)]">{loginError}</p>
          <button
            type="button"
            onClick={() => void openAuthGate(currentUser?.businessId)}
            className="w-full min-h-[44px] rounded-full bg-[var(--brand-primary)] text-white text-sm font-semibold cursor-pointer"
          >
            {i18n.t('تلاش دوباره', 'Try again')}
          </button>
        </div>
      </div>
    );
  }

  if (loading || !workspace || !currentUser || !token) {
    return (
      <div className="min-h-screen p-6 max-w-6xl mx-auto space-y-4">
        <div className="h-12 w-64 rounded-2xl bg-black/5 dark:bg-white/5 animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-32 rounded-2xl bg-black/5 dark:bg-white/5 animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const pendingReviewsCount = workQueueCounts.pendingReviews;
  const dueSoonChecksCount = workQueueCounts.dueSoonChecks;

  const isLtr = i18n.dir === 'ltr';

  // A role this app has no desk for (a level from the organisation chart, one a newer server added)
  // is shown as the most limited role, so no screen is ever left with nothing to draw.
  const effectiveRoleId: RoleId = toKnownRoleId(
    activeRoleView ?? workspace.activeUserPolicy?.role ?? userRoleToRoleId(currentUser.role)
  );
  // Same team-shape lens as the menu: one person has nobody to hand work to. Display only.
  const isSolo = resolveTeamShape(workspace.users.length) === 'solo';
  const hrOrAssetsEnabled =
    enabledModules.includes('hr_payroll') ||
    enabledModules.includes('fixed_assets') ||
    effectiveRoleId === 'hr' ||
    menuOffersItem('biz_hr_assets', effectiveRoleId, workspace.authContext, shellFeatures);

  const activePolicyForShift =
    workspace.activeUserPolicy ?? workspace.userPolicies?.find((p) => p.role === effectiveRoleId);
  const isInShift = activePolicyForShift ? isWithinShiftWindow(activePolicyForShift.shift) : true;
  const shiftLabelFa = activePolicyForShift
    ? `${activePolicyForShift.shift.startTime} تا ${activePolicyForShift.shift.endTime} · ${isInShift ? 'در شیفت' : 'خارج از شیفت'}`
    : 'شیفت آزاد';

  const approvalBadgeCount =
    workQueueCounts.draftInvoices +
    pendingReviewsCount +
    workQueueCounts.openApprovalHandoffs +
    workQueueCounts.bouncedChecks;

  const activePillar: OsPillarId =
    section === 'home'
      ? 'home'
      : section === 'assistant'
        ? 'ai_workforce'
        : section === 'analytics'
          ? 'intelligence'
          : section === 'settings'
            ? 'system_admin'
            : section === 'finance'
              ? 'business_space'
              : workflowTab === 'inbox' || workflowTab === 'my_desk' || workflowTab === 'approvals' || workflowTab === 'pods' || workflowTab === 'ocr'
                ? 'work_center'
                : 'business_space';

  const activeSubTarget =
    activePillar === 'work_center'
      ? workflowTab
      : activePillar === 'business_space'
        ? section === 'finance'
          ? financeSubTab
          : workflowTab
        : activePillar === 'system_admin'
          ? commandTab
          : activePillar === 'intelligence'
            ? analyticsSubTab
            : undefined;

  const handleSelectPillar = (pillar: OsPillarId, subTarget?: string) => {
    // Going somewhere by name opens that screen itself, also in Simple mode.
    closeSimpleHub();
    if (pillar === 'home') {
      navigateTo('home');
    } else if (pillar === 'work_center') {
      const target =
        subTarget === 'inbox' || subTarget === 'my_desk' || subTarget === 'pods' || subTarget === 'ocr' || subTarget === 'approvals'
          ? subTarget
          : workflowTab === 'inbox' || workflowTab === 'my_desk' || workflowTab === 'pods' || workflowTab === 'ocr' || workflowTab === 'approvals'
            ? workflowTab
            : 'inbox';
      navigateTo('business', target === 'ocr' ? 'review' : target);
    } else if (pillar === 'business_space') {
      const target = subTarget ?? (section === 'finance' ? financeSubTab : workflowTab);
      if (
        target === 'checks' ||
        target === 'receivables' ||
        target === 'accountant' ||
        target === 'hr_assets'
      ) {
        navigateTo('finance', target);
      } else if (
        target === 'sales' ||
        target === 'purchases' ||
        target === 'inventory' ||
        target === 'parties'
      ) {
        navigateTo('business', target);
      } else {
        navigateTo('business', 'sales');
      }
    } else if (pillar === 'intelligence') {
      navigateTo('analytics', subTarget ?? analyticsSubTab);
    } else if (pillar === 'ai_workforce') {
      navigateTo('assistant');
    } else {
      const target =
        subTarget === 'policies' || subTarget === 'enterprise' || subTarget === 'modules' || subTarget === 'settings'
          ? subTarget
          : commandTab === 'policies' || commandTab === 'enterprise' || commandTab === 'modules' || commandTab === 'settings'
            ? commandTab
            : 'settings';
      navigateTo('settings', target);
    }
  };

  const handleCreateAction = (kind: 'sale' | 'purchase' | 'check' | 'settlement' | 'expense' | 'party' | 'product') => {
    if (kind === 'party') {
      setPartyModalState({ open: true, party: null });
    } else if (kind === 'product') {
      // Where the list on screen is services (or the business keeps no goods), a new item is a service.
      const onServices = section === 'business' && workflowTab === 'inventory' && catalogueTab === 'services';
      if (servicesOn && (!goodsOn || onServices)) {
        setCatalogueTab('services');
        navigateTo('business', 'inventory');
        setServiceAddRequest((count) => count + 1);
      } else {
        setProductModalState({ open: true, product: null });
      }
    } else {
      if (kind === 'check') setCheckPrefill(null);
      if (kind === 'settlement') setInitialModalPartyId(undefined);
      setQuickModal(kind);
    }
  };

  const handleSelectSimpleTab = (tab: SimpleTabId, place: { pillar: OsPillarId; subTarget?: string }) => {
    handleSelectPillar(place.pillar, place.subTarget);
    openSimpleTab(tab);
  };

  const handleSimpleRun = (run: SimpleRun) => {
    if (run.type === 'create') handleCreateAction(run.kind);
    else if (run.type === 'scan') fileInputRef.current?.click();
    else handleSelectPillar(run.pillar, run.pillar === 'work_center' && run.subTarget === 'review' ? 'ocr' : run.subTarget);
  };

  const handleToggleEnabledModule = async (mod: EnabledModule) => {
    const next = enabledModules.includes(mod)
      ? enabledModules.filter((m) => m !== mod)
      : [...enabledModules, mod];
    await apiMutate('/api/settings', 'POST', { enabledModules: next }, 'تغییر پروفایل افزونه‌ها');
    showToast(
      next.includes(mod)
        ? 'افزونه فعال شد ✓'
        : 'افزونه غیرفعال شد و هسته سبک‌تر گردید'
    );
  };

  const handleSwitchWorkspaceRole = async (nextRole: RoleId) => {
    // Security guard: client-side role switching is strictly limited to demo-unlocked sandboxes
    if (!workspace.business.demoUnlocked) {
      showToast('تغییر نقش فقط در محیط دمو مجاز است و از سطح دسترسی سرور کنترل می‌شود.');
      return;
    }
    if (toKnownRoleId(nextRole) !== nextRole) return;
    setActiveRoleView(nextRole);
    if (nextRole === 'hr') {
      navigateTo('finance', 'hr_assets');
    } else if (nextRole === 'medical_plugin') {
      navigateTo('business', 'inventory');
    } else {
      const backendRole = roleIdToUserRole(nextRole);
      if (backendRole !== currentUser.role) {
        await enterDemoSession(workspace.business.id, backendRole);
      }
      navigateTo('home');
    }
    showToast(`میز کار فعال: ${ROLE_WORKSPACES[nextRole].titleFa}`);
  };

  const handleDynamicCommandSubmit = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const expanded = trimmed
      .replace(/شیفت صبح/g, 'شیفت 8 تا 14')
      .replace(/شیفت عصر/g, 'شیفت 14 تا 20')
      .replace(/شیفت کامل/g, 'شیفت 8 تا 17');
    const policyMatch = parseNaturalPolicyCommand(
      expanded,
      workspace.userPolicies ?? [],
      workspace.warehouses
    );
    if (policyMatch) {
      setPendingPolicyPrompt(trimmed);
      setCommandInput('');
      setCapsuleEvent({
        id: `policy_${Date.now()}`,
        kind: 'system',
        priority: 'normal',
        title: i18n.t('پیش‌نویس سیاست دسترسی آماده است', 'Access policy draft ready'),
        draft: {
          ref: 'policy-draft',
          docKind: 'policy',
          fields: [
            { label: i18n.t('دستور', 'Command'), value: trimmed },
            { label: i18n.t('وضعیت', 'Status'), value: i18n.t('نیازمند تأیید انسانی', 'Human approval required') },
          ],
        },
        actions: [
          { id: 'open_policy', label: i18n.t('بررسی و تأیید سیاست', 'Review policy'), intent: 'primary' },
          { id: 'dismiss', label: i18n.t('بستن', 'Dismiss'), intent: 'secondary' },
        ],
      });
      return;
    }
    setCapsuleEvent(null);
    setCommandInput('');
    setPendingInlineQuestion({
      id: `dock_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      text: trimmed,
    });
    setInlineAiOpen(true);
  };

  // Shared handoff transition for My Desk, Approvals and Work Pods (only the
  // human-readable reasons and toast differ per surface).
  const transitionHandoff = async (
    itemId: string,
    nextStage: string,
    reasons: { reject: string; return: string },
    toastMessage: string
  ) => {
    const op = handoffOperationForStage(nextStage);
    await apiMutate(
      `/api/work-center/handoffs/${itemId}/${op}`,
      'POST',
      handoffPayloadForOperation(op, reasons),
      'اجرای دستور تحویل کار'
    );
    showToast(toastMessage);
  };

  // Shared by Business > Parties and Finance > Receivables (identical props).
  const renderPartiesView = (reminderToast: string) => (
    <PartiesView
      parties={workspace.parties}
      invoices={workspace.invoices}
      checks={workspace.checks}
      journalEntries={workspace.journalEntries}
      messages={workspace.messages}
      paymentPromises={workspace.paymentPromises}
      products={workspace.products}
      productSuppliers={workspace.productSuppliers}
      partyActivities={workspace.partyActivities}
      initialSelectedPartyId={selectedPartyIdForParties}
      onClearInitialParty={() => setSelectedPartyIdForParties(null)}
      searchQuery={deferredSearchQuery}
      onInspectTrace={(trace) => setDetailItem({ kind: 'trace', trace })}
      onOpenNewParty={() => setPartyModalState({ open: true, party: null })}
      onEditParty={(party) => setPartyModalState({ open: true, party })}
      onOpenProductDetail={(productId) => {
        setSelectedProductIdForCatalog(productId);
        navigateTo('business', 'inventory');
      }}
      onOpenSettlement={(pid) => {
        setInitialModalPartyId(pid);
        setQuickModal('settlement');
      }}
      onSendMessage={async (partyId, channel, tone, body) => {
        await apiMutate('/api/messages', 'POST', { partyId, channel, tone, body }, 'ارسال یادآوری');
        showToast(reminderToast);
      }}
      onMergeDuplicate={async (primaryId, duplicateId) => {
        await apiMutate('/api/parties/merge', 'POST', { primaryPartyId: primaryId, duplicatePartyId: duplicateId }, 'ادغام طرف‌حساب تکراری');
        showToast(i18n.t('پرونده‌های تکراری ادغام شدند ✓', 'Duplicate party merged ✓'));
      }}
      onCreatePromise={async (payload) => {
        await apiMutate('/api/checks/promises', 'POST', payload, 'ثبت قول پرداخت');
        showToast(i18n.t('قول پرداخت ثبت شد ✓', 'Payment promise recorded ✓'));
      }}
      onUpdatePromiseStatus={async (id, status) => {
        await apiMutate(`/api/checks/promises/${id}/status`, 'POST', { status }, 'تغییر وضعیت قول پرداخت');
        showToast(i18n.t('وضعیت قول پرداخت به‌روز شد ✓', 'Promise updated ✓'));
      }}
      onLogActivity={async (partyId, payload) => {
        await apiMutate(`/api/parties/${partyId}/activities`, 'POST', payload, 'ثبت تعامل پرونده');
        showToast(i18n.t('تعامل در پرونده طرف‌حساب ثبت شد ✓', 'Activity logged ✓'));
      }}
    />
  );

  return (
    <I18nContext.Provider value={i18n}>
      <MotionConfig reducedMotion="user">
        <WorkspaceProvider
          activeUser={activeUserValue!}
          activeRoleId={effectiveRoleId}
          canSwitchDemoRole={Boolean(workspace.business.demoUnlocked)}
          activeOrganization={activeOrganizationValue!}
          warehouses={workspace.warehouses}
          enabledModules={shellFeatures}
          authContext={workspace.authContext}
          userCount={workspace.users.length}
          businessUiMode={workspace.business.settings.uiMode}
        >
        <ExperienceDataProvider workspace={workspace} roleId={effectiveRoleId}>
        <OsShellLayout
          activePillar={activePillar}
          activeSubTarget={activeSubTarget}
          catalogueShows={showServices ? 'services' : 'goods'}
          onSelectPillar={handleSelectPillar}
          businessName={workspace.business.name}
          businesses={workspace.businesses}
          activeBusinessId={workspace.business.id}
          onSwitchBusiness={(bizId) => void openAuthGate(bizId)}
          userName={currentUser.name}
          activeRoleId={effectiveRoleId}
          onSwitchRole={handleSwitchWorkspaceRole}
          allowRoleSwitch={Boolean(workspace.business.demoUnlocked)}
          shiftLabelFa={shiftLabelFa}
          isInShift={isInShift}
          isOffline={isOffline}
          pendingQueueCount={pendingQueueCount}
          workflowBadgeCount={pendingReviewsCount}
          approvalBadgeCount={approvalBadgeCount}
          financeBadgeCount={dueSoonChecksCount}
          notificationCount={unreadNotificationCount + syncConflicts.length}
          onOpenNotifications={() => setNotifOpen(true)}
          onCloseNotifications={() => setNotifOpen(false)}
          notifications={workNotifications}
          notificationError={notificationError}
          onMarkNotificationRead={(id) => void markUserNotificationRead(id)}
          attentionQueues={[
            ...(pendingReviewsCount > 0
              ? [{
                  id: 'ocr_queue',
                  label: i18n.t('صف بررسی عکس فاکتور', 'Photo OCR Queue'),
                  detail: `${i18n.formatNum(pendingReviewsCount)} ${i18n.t('مورد منتظر تأیید شماست', 'pending review')}`,
                  onSelect: () => navigateTo('business', 'review'),
                }]
              : []),
            ...(dueSoonChecksCount > 0
              ? [{
                  id: 'checks_due',
                  label: i18n.t('چک‌های صیادی', 'Sayad Checks'),
                  detail: `${i18n.formatNum(dueSoonChecksCount)} ${i18n.t('چک در جریان و خوابانده', 'active checks in flow')}`,
                  onSelect: () => navigateTo('finance', 'checks'),
                }]
              : []),
            ...(syncConflicts.length > 0
              ? [{
                  id: 'sync_conflicts',
                  label: i18n.t('تضاد همگام‌سازی آفلاین', 'Offline Sync Conflicts'),
                  detail: `${i18n.formatNum(syncConflicts.length)} ${i18n.t('مورد نیازمند تصمیم', 'conflicts to resolve')}`,
                  tone: 'danger' as const,
                  onSelect: () => setConflictModalOpen(true),
                }]
              : []),
          ]}
          onOpenAiConversation={() => setInlineAiOpen(true)}
          onCloseAiConversation={() => setInlineAiOpen(false)}
          assistantThread={
            inlineAiMounted ? (
              <Suspense fallback={null}>
                <AiInlineConversationPanel
                  embedded
                  open={inlineAiOpen}
                  queuedQuestion={pendingInlineQuestion}
                  onQuestionConsumed={(id) =>
                    setPendingInlineQuestion((current) => current?.id === id ? null : current)
                  }
                  token={token ?? ''}
                  businessId={`${workspace.business.id}:${currentUser.id}`}
                  aiProviderMode={aiProviderMode}
                  lang={i18n.lang}
                  activeWorkspace={activePillar}
                  activeSubTab={activeSubTarget}
                  onAiStatusChange={setAiStatus}
                  onAssistantBusyChange={setAssistantBusy}
                  onSaveDraftFromAgent={handleSaveDraftFromAgent}
                  onNavigate={navigateTo}
                  onNavigateHub={handleSelectPillar}
                  onTriggerScan={() => fileInputRef.current?.click()}
                  onOpenHistoricalDocuments={
                    currentUser?.role === 'owner' || currentUser?.role === 'accountant'
                      ? () => setHistoricalDocumentOpen(true)
                      : undefined
                  }
                  onRefreshWorkspace={async () => {
                    if (token) await fetchWorkspace(token);
                  }}
                  onOpenFullAssistant={() => {
                    setInlineAiOpen(false);
                    navigateTo('assistant');
                  }}
                  onClose={() => setInlineAiOpen(false)}
                />
              </Suspense>
            ) : null
          }
          onCreateAction={handleCreateAction}
          simpleTab={simpleTab}
          simpleHubOpen={simpleHubOpen}
          onSelectSimpleTab={handleSelectSimpleTab}
          onRunQuickAiPrompt={(prompt) => void handleRunCommand(prompt)}
          darkMode={darkMode}
          onToggleDarkMode={toggleDarkMode}
          language={i18n.lang}
          onToggleLanguage={() => {
            if (currentUser.role === 'owner' || currentUser.role === 'accountant') {
              void apiMutate('/api/settings', 'POST', { language: i18n.lang === 'fa' ? 'en' : 'fa' }, 'تغییر زبان').catch(
                (err) => showToast(err instanceof Error ? err.message : 'خطا در تغییر زبان')
              );
            }
          }}
          commandInput={commandInput}
          onCommandInputChange={setCommandInput}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          onSubmitCommand={handleDynamicCommandSubmit}
          commandBusy={assistantBusy}
          isRecordingVoice={isRecordingVoice}
          onToggleVoice={handleVoiceMic}
          onTriggerScanCamera={() => fileInputRef.current?.click()}
          onTriggerUploadFile={() => docUploadInputRef.current?.click()}
          canGoBack={navHistory.length > 0 || activePillar !== 'home'}
          onGoBack={goBack}
          authToken={token}
          onOpenSearchResult={(item) => {
            setSearchQuery(item.title.split('·')[0]?.trim() || item.title);
            handleSelectPillar(item.pillar, item.subTarget);
          }}
          liveActivity={toast}
          capsuleEvent={capsuleEvent}
          grantedPermissions={grantedPermissions}
          onCapsuleAction={(event, actionId) => {
            setCapsuleEvent(null);
            if (actionId === 'open_review') {
              navigateTo('business', 'review');
            } else if (actionId === 'open_policy') {
              setCommandTab('policies');
              setSection('settings');
            } else if (actionId === 'open_approvals') {
              handleSelectPillar('work_center', 'approvals');
            } else if (actionId === 'dismiss') {
              setCapsuleEvent(null);
            } else if (event.kind === 'document' && actionId === 'view') {
              navigateTo('business', 'review');
            }
          }}
          onDismissCapsuleEvent={() => setCapsuleEvent(null)}
          inlineConversationOpen={inlineAiOpen}
          onUndoInvoice={(invoiceId) => void handleReverseInvoice(invoiceId)}
          onDismissLiveActivity={() => setToast(null)}
          isLtr={isLtr}
        >
          {/* Shared Hidden Camera File Input for instant OCR capture from any screen */}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,.heic,.heif"
            capture="environment"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              try {
                const dataUrl = await prepareUploadDocumentDataUrl(file, { maxDimension: 1600, quality: 0.85 });
                await handlePhotoUploadDirect(dataUrl, file.name.replace(/\.[^.]+$/, ''));
              } catch (err) {
                showToast(err instanceof Error ? err.message : 'خطا در خواندن تصویر');
              } finally {
                e.target.value = '';
              }
            }}
          />

          {/* Shared Hidden Document Upload Input (Images & PDF) triggered from Bottom AI Dock */}
          <input
            ref={docUploadInputRef}
            type="file"
            accept="image/*,.heic,.heif,application/pdf"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              try {
                const dataUrl = await prepareUploadDocumentDataUrl(file, { maxDimension: 1600, quality: 0.85 });
                await handlePhotoUploadDirect(dataUrl, file.name.replace(/\.[^.]+$/, ''));
              } catch (err) {
                showToast(err instanceof Error ? err.message : 'خطا در خواندن فایل سند');
              } finally {
                e.target.value = '';
              }
            }}
          />

          <SimpleExperience tab={simpleTab} hubOpen={simpleHubOpen} onRun={handleSimpleRun}>
          <Suspense fallback={<ViewFallbackSkeleton />}>
            <AnimatePresence mode="wait">
              <motion.div
                key={`${activePillar}-${workflowTab}-${commandTab}-${financeSubTab}`}
                initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, transition: { duration: 0 } }
                    : { opacity: 0, y: -6, transition: { duration: 0.12, ease: 'easeIn' } }
                }
                transition={{ duration: prefersReducedMotion ? 0 : 0.2, ease: 'easeOut' }}
              >
                {/* 1. HUB: HOME (Today Pulse) */}
                {activePillar === 'home' && (
                  <TodayPulseView
                    fullView
                    workspace={workspace}
                    currentUserId={currentUser.id}
                    userName={currentUser.name}
                    activeRoleId={effectiveRoleId}
                    onOpenPillar={(pillar, subTarget) => {
                      if (pillar === 'workflow') {
                        if (subTarget === 'assistant') navigateTo('assistant');
                        else if (subTarget === 'ocr') navigateTo('business', 'review');
                        else if (subTarget === 'pods') navigateTo('business', 'pods');
                        else if (subTarget === 'approvals') navigateTo('business', 'approvals');
                        else navigateTo('business', subTarget ?? 'sales');
                      } else if (pillar === 'finance_people') {
                        navigateTo('finance', subTarget ?? 'checks');
                      } else {
                        if (subTarget === 'policies' || subTarget === 'modules' || subTarget === 'settings') {
                          navigateTo('settings', subTarget);
                        } else {
                          navigateTo('analytics', subTarget ?? 'overview');
                        }
                      }
                    }}
                    onOpenQuickScan={() => fileInputRef.current?.click()}
                    onOpenNewSale={() => setQuickModal('sale')}
                    onOpenAdvisor={() => navigateTo('assistant')}
                    onConfirmDraft={handleConfirmDraft}
                    onDiscardDraft={handleDiscardDraft}
                    onReverseInvoice={handleReverseInvoice}
                    onInspectTrace={(trace) => setDetailItem({ kind: 'trace', trace })}
                    onSelectInvoice={(invoice) => setDetailItem({ kind: 'invoice', invoice })}
                    onCreatePodHandoff={async (podId, payload) => {
                      await apiMutate(`/api/os/pods/${podId}/handoffs`, 'POST', payload, 'واگذاری تسک در غرفه همکاری');
                      showToast(i18n.t('تسک به همکار واگذار شد ✓', 'Task assigned ✓'));
                    }}
                    onOpenOnboardingImport={(mode) => {
                      if (mode === 'photos') fileInputRef.current?.click();
                      else if (mode === 'excel') setImportWizardOpen(true);
                      else setQuickModal('sale');
                    }}
                    onQuickAction={(kind) => {
                      if (kind === 'scan') fileInputRef.current?.click();
                      else if (kind === 'task') navigateTo('business', 'pods');
                      else if (kind === 'product') handleCreateAction('product');
                      else setQuickModal(kind);
                    }}
                    onOpenPersonalWorkspace={() => navigateTo('business', 'my_desk')}
                    onOpenDailyClosing={() => setDailyClosingOpen(true)}
                    authToken={token}
                  />
                )}

                {/* 2. HUB: WORK CENTER (My Desk, Unified Approvals, Work Pods, OCR) */}
                {activePillar === 'work_center' && (
                  <div className="space-y-5">
                    <div className="page-tabs flex sm:inline-flex items-center gap-1 p-1.5 rounded-2xl glass-pill overflow-x-auto max-w-full">
                      {[
                        { id: 'inbox' as const, label: isSolo ? i18n.t('کارهای من', 'My work') : i18n.t('صندوق یکپارچه', 'Unified Inbox'), icon: Inbox },
                        { id: 'my_desk' as const, label: i18n.t('میز کار من', 'My Desk'), icon: User },
                        {
                          id: 'approvals' as const,
                          label: `${isSolo ? i18n.t('منتظر تأیید شما', 'Waiting for you') : i18n.t('صف تأییدها', 'Approvals')}${approvalBadgeCount > 0 ? ` (${i18n.formatNum(approvalBadgeCount)})` : ''}`,
                          icon: ShieldCheck,
                        },
                        { id: 'pods' as const, label: i18n.t('غرفه‌های همکاری', 'Work Pods'), icon: Users },
                        {
                          id: 'ocr' as const,
                          label: `${i18n.t('مرکز اسناد و OCR', 'Documents & OCR')}${pendingReviewsCount > 0 ? ` (${i18n.formatNum(pendingReviewsCount)})` : ''}`,
                          icon: Camera,
                        },
                      ].filter((tab) => !isSolo || (tab.id !== 'my_desk' && tab.id !== 'pods')).map((tab) => {
                        const Icon = tab.icon;
                        const active = workflowTab === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => {
                              setWorkflowTab(tab.id);
                              setSection('business');
                              if (tab.id === 'ocr') setBusinessSubTab('review');
                            }}
                            className={`min-h-[38px] px-3.5 rounded-xl text-xs font-medium flex items-center gap-1.5 transition-all whitespace-nowrap cursor-pointer ${
                              active
                                ? 'bg-[var(--brand-primary)] text-white shadow-sm'
                                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            <Icon className="w-3.5 h-3.5 shrink-0" />
                            <span>{tab.label}</span>
                          </button>
                        );
                      })}
                    </div>

                    {workflowTab === 'inbox' && (
                      <WorkCenterView
                        authToken={token}
                        changeMark={workspace.changeMark}
                        onNavigateToModule={(target) => {
                          if (target === 'hr_assets') navigateTo('finance', 'hr_assets');
                          else if (target === 'ocr') navigateTo('business', 'review');
                          else navigateTo('business', target);
                        }}
                        onRefreshWorkspace={async () => {
                          if (token) await fetchWorkspace(token);
                        }}
                        onToast={(msg) => showToast(msg)}
                      />
                    )}

                    {workflowTab === 'my_desk' && (
                      <MyDeskView
                        workspace={workspace}
                        currentUserId={currentUser.id}
                        currentUserName={currentUser.name}
                        activeRoleId={effectiveRoleId}
                        onOpenDailyClosing={() => setDailyClosingOpen(true)}
                        onTransitionHandoff={(itemId, nextStage) =>
                          transitionHandoff(
                            itemId,
                            nextStage,
                            { reject: 'اعلام مغایرت از میز کار', return: 'برگشت برای بازبینی مجدد' },
                            i18n.t('وضعیت ارجاع به‌روز شد ✓', 'Handoff updated ✓')
                          )
                        }
                        onTransitionTask={async (taskId, nextStatus, reason) => {
                          await apiMutate(
                            `/api/work-center/tasks/${taskId}/status`,
                            'PATCH',
                            { nextStatus, reason },
                            'تغییر وضعیت وظیفه'
                          );
                          showToast(i18n.t('وضعیت وظیفه به‌روز شد ✓', 'Task status updated ✓'));
                        }}
                        onOpenApprovals={() => navigateTo('business', 'approvals')}
                        onOpenPods={() => navigateTo('business', 'pods')}
                        onOpenOcrReview={() => navigateTo('business', 'review')}
                        onOpenQuickScan={() => fileInputRef.current?.click()}
                        onOpenNewSale={() => setQuickModal('sale')}
                        onInspectTrace={(trace) => setDetailItem({ kind: 'trace', trace })}
                        onOpenHome={() => navigateTo('home')}
                        onQuickAction={(kind) => {
                          if (kind === 'scan') fileInputRef.current?.click();
                          else if (kind === 'task') navigateTo('business', 'pods');
                          else if (kind === 'product') handleCreateAction('product');
                          else setQuickModal(kind);
                        }}
                        onNavigatePillar={(pillar, subTarget) => {
                          if (pillar === 'workflow') {
                            navigateTo('business', subTarget === 'ocr' ? 'review' : subTarget);
                          } else if (pillar === 'finance_people') {
                            navigateTo('finance', subTarget);
                          } else {
                            navigateTo(subTarget === 'policies' || subTarget === 'settings' || subTarget === 'modules' ? 'settings' : 'analytics', subTarget);
                          }
                        }}
                      />
                    )}

                    {workflowTab === 'approvals' && (
                      <ApprovalInboxView
                        workspace={workspace}
                        activeRoleId={effectiveRoleId}
                        recentApprovalTimestampsMs={recentRiskyApprovals}
                        onConfirmDraft={handleConfirmDraft}
                        onDiscardDraft={handleDiscardDraft}
                        onTransitionHandoff={(itemId, nextStage) =>
                          transitionHandoff(
                            itemId,
                            nextStage,
                            { reject: 'رد شده در صندوق تأییدها', return: 'برگشت برای اصلاح' },
                            i18n.t('وضعیت ارجاع به‌روز شد ✓', 'Handoff updated ✓')
                          )
                        }
                        onOpenOcrReview={() => navigateTo('business', 'review')}
                        onOpenPods={() => navigateTo('business', 'pods')}
                        onOpenChecks={() => navigateTo('finance', 'checks')}
                        onInspectTrace={(trace) => setDetailItem({ kind: 'trace', trace })}
                      />
                    )}

                    {workflowTab === 'pods' && (
                      <WorkPodBoardView
                        workspace={workspace}
                        activeRoleId={effectiveRoleId}
                        onUploadPhoto={handlePhotoUploadDirect}
                        onVerifyOcrFields={async (reviewId, fieldKeys) => {
                          await apiMutate(`/api/os/review-queue/${reviewId}/verify-fields`, 'POST', { fieldKeys }, 'تأیید دستی فیلد OCR');
                          showToast('مقدار استخراج‌شده تأیید شد ✓');
                        }}
                        onHandoffOcrToPod={async (reviewId, podId, targetWarehouseUserId) => {
                          await apiMutate(
                            `/api/os/review-queue/${reviewId}/handoff-to-pod`,
                            'POST',
                            { podId, targetWarehouseUserId },
                            'ارجاع فاکتور OCR به غرفه همکاری'
                          );
                          showToast('فاکتور اسکن‌شده به‌عنوان پیش‌نویس تحویل انبار شد ✓');
                        }}
                        onCreatePod={handleCreatePod}
                        onCreateHandoff={async (podId, payload) => {
                          await apiMutate(`/api/os/pods/${podId}/handoffs`, 'POST', payload, 'ثبت ارجاع غرفه همکاری');
                          showToast('ارجاع جدید در غرفه ثبت شد ✓');
                        }}
                        onTransitionHandoff={(itemId, nextStage) =>
                          transitionHandoff(
                            itemId,
                            nextStage,
                            { reject: 'اعلام مغایرت در برد همکاری', return: 'برگشت برای بررسی مجدد' },
                            'وضعیت ارجاع به‌روز شد ✓'
                          )
                        }
                        onAddPodNote={async (podId, noteFa) => {
                          await apiMutate(`/api/os/pods/${podId}/notes`, 'POST', { noteFa }, 'سنجاق یادداشت غرفه');
                          showToast('یادداشت در غرفه سنجاق شد ✓');
                        }}
                        onOpenDetailedOcr={() => {
                          setWorkflowTab('ocr');
                          setBusinessSubTab('review');
                          setSection('business');
                        }}
                        onInspectTrace={(trace) => setDetailItem({ kind: 'trace', trace })}
                      />
                    )}

                    {workflowTab === 'ocr' && (
                      <PhotoReviewView
                        items={workspace.reviewQueue}
                        parties={workspace.parties}
                        products={workspace.products}
                        workPods={workspace.workPods}
                        users={workspace.users}
                        onUploadPhoto={handlePhotoUploadDirect}
                        onVerifyFields={async (id, fieldKeys) => {
                          await apiMutate(`/api/os/review-queue/${id}/verify-fields`, 'POST', { fieldKeys }, 'تأیید دستی فیلد OCR');
                        }}
                        onHandoffToPod={async (reviewId, podId, targetWarehouseUserId) => {
                          await apiMutate(
                            `/api/os/review-queue/${reviewId}/handoff-to-pod`,
                            'POST',
                            { podId, targetWarehouseUserId },
                            'ارجاع فاکتور OCR به غرفه همکاری'
                          );
                          showToast(i18n.t('فاکتور اسکن‌شده به غرفه همکاری ارجاع شد ✓', 'Scanned invoice handed off to pod ✓'));
                        }}
                        onResolveItem={async (id, decision, edited) => {
                          const runResolve = async () => {
                            await apiMutate(
                              `/api/review-queue/${id}/resolve`,
                              'POST',
                              { decision, ...edited },
                              'تأیید فاکتور تصویر'
                            );
                            const resolvedItem = workspace.reviewQueue.find((item) => item.id === id);
                            showToast(
                              decision === 'approve'
                                ? resolvedItem?.invoiceType === 'purchase'
                                  ? i18n.t('پیش‌نویس فاکتور خرید ساخته شد؛ موجودی تغییر نکرد.', 'Purchase invoice draft created; stock was not changed.')
                                  : i18n.t('فاکتور از روی عکس ثبت قطعی شد ✓', 'Scanned invoice posted ✓')
                                : i18n.t('آیتم رد شد.', 'Item rejected.')
                            );
                          };
                          if (decision === 'approve') {
                            await runWithFatigueGuard(true, runResolve);
                          } else {
                            await runResolve();
                          }
                        }}
                        onInspectTrace={(trace) => setDetailItem({ kind: 'trace', trace })}
                      />
                    )}
                  </div>
                )}

                {/* 3. HUB: BUSINESS SPACE (Sales, Purchases, Inventory, Parties, Checks, Receivables, Ledger, HR & Assets) */}
                {activePillar === 'business_space' && (
                  <div className="space-y-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="page-tabs flex sm:inline-flex items-center gap-1 p-1.5 rounded-2xl glass-pill overflow-x-auto max-w-full">
                        {[
                          { id: 'sales', label: i18n.t('فروش', 'Sales'), icon: FileText, targetSection: 'business' as const },
                          { id: 'purchases', label: i18n.t('خرید', 'Purchases'), icon: ShoppingBag, targetSection: 'business' as const },
                          { id: 'inventory', label: i18n.t('انبار و بچ', 'Inventory'), icon: Package, targetSection: 'business' as const },
                          { id: 'parties', label: i18n.t('طرف‌حساب‌ها', 'Parties'), icon: Briefcase, targetSection: 'business' as const },
                          { id: 'checks', label: i18n.t('چک‌ها', 'Checks'), icon: CreditCard, targetSection: 'finance' as const },
                          { id: 'receivables', label: i18n.t('دریافتنی و تسویه', 'Receivables'), icon: Users, targetSection: 'finance' as const },
                          { id: 'accountant', label: i18n.t('دفتر کل', 'Ledger'), icon: BookOpen, targetSection: 'finance' as const },
                          ...(hrOrAssetsEnabled
                            ? [{ id: 'hr_assets', label: i18n.t('پرسنل و دارایی‌ها', 'HR & Assets'), icon: Building2, targetSection: 'finance' as const }]
                            : []),
                        ].map((tab) => {
                          const Icon = tab.icon;
                          const active =
                            tab.targetSection === 'business'
                              ? section === 'business' && workflowTab === tab.id
                              : section === 'finance' && financeSubTab === tab.id;
                          return (
                            <button
                              key={tab.id}
                              type="button"
                              onClick={() => {
                                if (tab.targetSection === 'business') {
                                  navigateTo('business', tab.id);
                                } else {
                                  navigateTo('finance', tab.id);
                                }
                              }}
                              className={`min-h-[38px] px-3.5 rounded-xl text-xs font-medium flex items-center gap-1.5 transition-all whitespace-nowrap cursor-pointer ${
                                active
                                  ? 'bg-[var(--brand-primary)] text-white shadow-sm'
                                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              <Icon className="w-3.5 h-3.5 shrink-0" />
                              <span>{tab.label}</span>
                            </button>
                          );
                        })}
                      </div>

                    </div>

                    {section === 'business' && (workflowTab === 'sales' || workflowTab === 'purchases') && (
                      <div className="space-y-4">
                        <InvoicesListView
                          details={
                            <OperationsStockAndMatchPanel
                              mode={workflowTab}
                              workspace={workspace}
                              onOpenApprovals={() => navigateTo('business', 'approvals')}
                              onOpenInventory={() => navigateTo('business', 'inventory')}
                            />
                          }
                          detailsHint={
                            workflowTab === 'sales'
                              ? i18n.t('آمادگی فروش بر اساس موجودی', 'Sales readiness by stock')
                              : i18n.t('زنجیرهٔ خرید و هشدارهای تطبیق سه‌جانبه', 'Purchase chain and three-way match warnings')
                          }
                          mode={workflowTab}
                          workspace={workspace}
                          searchQuery={deferredSearchQuery}
                          onCreateInvoice={() => setQuickModal(workflowTab === 'sales' ? 'sale' : 'purchase')}
                          onCreateReturn={() => setQuickModal(workflowTab === 'sales' ? 'sale_return' : 'purchase_return')}
                          onCreateExpense={() => setQuickModal('expense')}
                          onConfirmDraft={handleConfirmDraft}
                          onConvertToInvoice={handleConvertToInvoice}
                          onReverseInvoice={handleReverseInvoice}
                          onSelectInvoice={(invoice) => setDetailItem({ kind: 'invoice', invoice })}
                          onInspectTrace={(trace) => setDetailItem({ kind: 'trace', trace })}
                        />
                      </div>
                    )}

                    {section === 'business' && workflowTab === 'inventory' && (
                      <div className="space-y-4">
                        {servicesOn && goodsOn && (
                          <div
                            role="tablist"
                            aria-label={i18n.t('کاتالوگ', 'Catalogue')}
                            className="inline-flex rounded-full bg-[var(--bg-surface-muted)] p-1 text-sm"
                          >
                            {([['goods', i18n.t('کالاها', 'Goods')], ['services', i18n.t('خدمات', 'Services')]] as const).map(([id, label]) => (
                              <button
                                key={id}
                                type="button"
                                role="tab"
                                aria-selected={catalogueTab === id}
                                onClick={() => setCatalogueTab(id)}
                                className={`min-h-[44px] md:min-h-[34px] px-4 rounded-full cursor-pointer transition-colors ${
                                  catalogueTab === id
                                    ? 'bg-[var(--bg-surface-solid)] text-[var(--text-primary)] font-semibold shadow-sm'
                                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                                }`}
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                        )}
                        {showServices ? (
                          <ServicesView
                            services={serviceItems}
                            canEdit={canEditCatalogue}
                            searchQuery={deferredSearchQuery}
                            addRequest={serviceAddRequest}
                            onAddRequestHandled={() => setServiceAddRequest(0)}
                            onCreate={async (payload) => {
                              await apiMutate('/api/products', 'POST', payload, 'تعریف خدمت جدید');
                              showToast(i18n.t('خدمت اضافه شد ✓', 'Service added ✓'));
                            }}
                            onUpdate={async (item, payload) => {
                              await apiMutate(`/api/products/${item.id}`, 'PUT', payload, 'ویرایش خدمت', item.version);
                              showToast(i18n.t('خدمت به‌روز شد ✓', 'Service updated ✓'));
                            }}
                          />
                        ) : (
                          <>
                        <WarehouseAndMedicalView
                        details={
                          <OperationsStockAndMatchPanel
                            mode="inventory"
                            workspace={goodsWorkspace ?? workspace}
                            onOpenApprovals={() => navigateTo('business', 'approvals')}
                          />
                        }
                        workspace={goodsWorkspace ?? workspace}
                        token={token}
                        activeRoleId={effectiveRoleId}
                        searchQuery={deferredSearchQuery}
                        initialSelectedProductId={selectedProductIdForCatalog}
                        onClearInitialProduct={() => setSelectedProductIdForCatalog(null)}
                        onOrderRestock={() => setQuickModal('purchase')}
                        onAddProduct={() => setProductModalState({ open: true, product: null })}
                        onEditProduct={(product) => setProductModalState({ open: true, product })}
                        onSaveSupplierLink={async (productId, payload) => {
                          await apiMutate(`/api/products/${productId}/suppliers`, 'POST', payload, 'ثبت تأمین‌کننده کالا');
                          showToast(i18n.t('تأمین‌کننده به کالا متصل شد ✓', 'Supplier linked to product ✓'));
                        }}
                        onDeleteSupplierLink={async (productId, linkId) => {
                          await apiMutate(`/api/products/${productId}/suppliers/${linkId}`, 'DELETE', undefined, 'حذف اتصال تأمین‌کننده');
                          showToast(i18n.t('ارتباط تأمین‌کننده حذف شد.', 'Supplier link removed.'));
                        }}
                        onOpenSupplierDossier={(supplierId) => {
                          setSelectedPartyIdForParties(supplierId);
                          navigateTo('business', 'parties');
                        }}
                        onAdjustStock={async (productId, mode, qty, reason) => {
                          await apiMutate(
                            `/api/products/${productId}/adjust`,
                            'POST',
                            { mode, qty, reason },
                            'اصلاح موجودی انبار'
                          );
                          showToast(i18n.t('موجودی انبار به‌روز شد ✓', 'Stock updated ✓'));
                        }}
                        onGenerateLowStockDraft={async () => {
                          const lowItems = workspace.products.filter(isLowStock);
                          const supplier =
                            workspace.parties.find((p) => p.type === 'supplier') ?? workspace.parties[0];
                          if (!supplier || lowItems.length === 0) {
                            showToast('تأمین‌کننده یا کالای کم‌موجودی یافت نشد.');
                            return;
                          }
                          await apiMutate(
                            '/api/invoices',
                            'POST',
                            {
                              type: 'purchase',
                              docKind: 'order',
                              partyId: supplier.id,
                              issueDateIso: todayIsoDate(),
                              dueDateIso: todayIsoDate(),
                              lines: lowItems.map((p) => ({
                                productId: p.id,
                                description: p.name,
                                qty: Math.max(1, (p.reorderPoint ?? p.minStockThreshold) * 2 - p.stockQty),
                                unit: p.unit,
                                unitPriceRial: p.costPriceRial,
                              })),
                              notes: 'سفارش خرید خودکار بر اساس نقطه سفارش انبار',
                              confirmNow: false,
                            },
                            'ساخت پیش‌نویس سفارش خرید'
                          );
                          navigateTo('business', 'purchases');
                          showToast(i18n.t('سفارش خرید آماده و منتظر تأیید شماست ✓', 'Purchase order draft created ✓'));
                        }}
                        onRefreshWorkspace={async () => {
                          await fetchWorkspace(token);
                        }}
                      />
                          </>
                        )}
                      </div>
                    )}

                    {section === 'business' && workflowTab === 'parties' && (
                      renderPartiesView(i18n.t('پیام یادآوری با موفقیت ثبت شد ✓', 'Reminder logged ✓'))
                    )}

                    {section === 'finance' && (
                      <>

                    {financeSubTab === 'checks' && (
                      <ChecksView
                        checks={workspace.checks}
                        parties={workspace.parties}
                        searchQuery={deferredSearchQuery}
                        onSelectCheck={(check) => setDetailItem({ kind: 'check', check })}
                        onChangeStatus={async (checkId, nextStatus, endorsedToPartyId) => {
                          const existing = workspace.checks.find((c) => c.id === checkId);
                          await apiMutate(
                            `/api/checks/${checkId}/status`,
                            'POST',
                            { nextStatus, endorsedToPartyId },
                            'تغییر وضعیت چک',
                            existing?.version
                          );
                          setDetailItem(null);
                          showToast(i18n.t('وضعیت چک و سند حسابداری آن به‌روز شد ✓', 'Check status & journal updated ✓'));
                        }}
                        onSendReminder={async (partyId, channel, tone, body) => {
                          await apiMutate('/api/messages', 'POST', { partyId, channel, tone, body }, 'ثبت یادآوری');
                          showToast('یادآوری سررسید آماده و در پرونده ثبت شد ✓');
                        }}
                        onOpenNewCheck={() => {
                          setCheckPrefill(null);
                          setQuickModal('check');
                        }}
                        onScanCheckPhoto={handleScanCheckPhoto}
                      />
                    )}

                    {financeSubTab === 'receivables' && (
                      renderPartiesView('پیام یادآوری با موفقیت ثبت شد ✓')
                    )}

                    {financeSubTab === 'accountant' && (
                      <AccountantView
                        workspace={workspace}
                        token={token}
                        onUpdatePeriodLock={async (lockedUntilIso) => {
                          await apiMutate('/api/settings', 'POST', { lockedUntilIso }, 'تغییر قفل دوره مالی');
                          showToast(lockedUntilIso ? 'دوره مالی قفل شد ✓' : 'قفل دوره باز شد ✓');
                        }}
                        onCreateManualJournal={async (payload) => {
                          await apiMutate('/api/journal/manual', 'POST', payload, 'ثبت سند دستی حسابداری');
                          showToast(i18n.t('سند دستی تراز با موفقیت ثبت شد ✓', 'Balanced manual journal posted ✓'));
                        }}
                      />
                    )}

                    {financeSubTab === 'hr_assets' && hrOrAssetsEnabled && (
                      <HrAndAssetsView
                        workspace={workspace}
                        token={token}
                        onRefreshWorkspace={async () => {
                          await fetchWorkspace(token);
                        }}
                        onToast={(msg) => showToast(msg)}
                        onCreatePayrollRun={async (periodJalali, adjustmentsByEmployee) => {
                          await apiMutate(
                            '/api/hr/payroll-runs',
                            'POST',
                            { periodJalali, adjustmentsByEmployee },
                            'ایجاد لیست حقوق'
                          );
                          showToast(i18n.t('لیست حقوق ماه محاسبه و ذخیره شد ✓', 'Payroll run created ✓'));
                        }}
                        onTransitionPayrollRun={async (runId, nextStatus) => {
                          await apiMutate(`/api/hr/payroll-runs/${runId}/transition`, 'POST', { nextStatus }, 'تغییر وضعیت لیست حقوق');
                          showToast(
                            nextStatus === 'posted'
                              ? i18n.t('پرداخت گروهی و سند حسابداری حقوق ثبت شد ✓', 'Payroll posted to ledger ✓')
                              : i18n.t('وضعیت لیست حقوق به‌روز شد ✓', 'Payroll status updated ✓')
                          );
                        }}
                      />
                    )}
                      </>
                    )}
                  </div>
                )}

                {/* 4. HUB: INTELLIGENCE (Analytics, Time-Machine Replay, Anomaly Radar, VAT Dry-Run) */}
                {activePillar === 'intelligence' && (
                  <div className="space-y-5">
                    <AnalyticsCenterView
                      detailSections={[
                        {
                          id: 'replay',
                          label: 'بازپخش زمانی',
                          content: () => <GovernanceIntelligencePanel mode="intelligence" part="replay" workspace={workspace} />,
                        },
                        {
                          id: 'radar',
                          label: 'رادار انحراف',
                          content: () => <GovernanceIntelligencePanel mode="intelligence" part="radar" workspace={workspace} />,
                        },
                        {
                          id: 'tax',
                          label: 'برآورد مالیات',
                          content: () => <GovernanceIntelligencePanel mode="intelligence" part="tax" workspace={workspace} />,
                        },
                      ]}
                      workspace={workspace}
                      token={token}
                      activeSubTab={analyticsSubTab}
                      onChangeSubTab={setAnalyticsSubTab}
                      onInspectTrace={(trace) => setDetailItem({ kind: 'trace', trace })}
                      onRefreshWorkspace={async () => {
                        await fetchWorkspace(token);
                      }}
                      onDownloadBackup={() => {
                        fetch('/api/backup/export', { headers: { Authorization: `Bearer ${token}` } })
                          .then((r) => r.blob())
                          .then((blob) => {
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement('a');
                            a.href = url;
                            a.download = `backup-${workspace.business.id}.json`;
                            a.click();
                            URL.revokeObjectURL(url);
                          });
                      }}
                    />
                  </div>
                )}

                {/* 5. HUB: AI WORKFORCE (Authority Telemetry, Trust-Ledger Handshake & Assistant Workspace) */}
                {activePillar === 'ai_workforce' && (
                  <div className="space-y-5">
                    <AssistantWorkspaceView
                      details={
                        <Suspense fallback={null}>
                          <GovernanceIntelligencePanel mode="ai_workforce" workspace={workspace} />
                        </Suspense>
                      }
                      workspace={workspace}
                      currentRole={currentUser.role}
                      token={token}
                      aiProviderMode={aiProviderMode}
                      aiStatus={aiStatus}
                      activeWorkspace={activePillar}
                      activeSubTab={activeSubTarget}
                    onRefreshWorkspace={async () => {
                      await fetchWorkspace(token);
                    }}
                    onNavigate={navigateTo}
                    onAiStatusChange={setAiStatus}
                    onSaveDraftFromAgent={handleSaveDraftFromAgent}
                  />
                  </div>
                )}

                {/* 6. HUB: SYSTEM ADMIN (Access Policies, Modules & Extensions, Settings) */}
                {activePillar === 'system_admin' && (
                  <div className="space-y-5">
                    <div className="page-tabs flex sm:inline-flex items-center gap-1 p-1.5 rounded-2xl glass-pill overflow-x-auto max-w-full">
                      {[
                        { id: 'policies' as const, label: i18n.t('سیاست‌های دسترسی', 'Access Policies'), icon: User },
                        { id: 'enterprise' as const, label: i18n.t('تدارکات و کنترل سازمانی', 'Enterprise & Procurement'), icon: Scale },
                        { id: 'modules' as const, label: i18n.t('ماژول‌ها و افزونه‌ها', 'Modules & Extensions'), icon: Cpu },
                        { id: 'settings' as const, label: i18n.t('تنظیمات', 'Settings'), icon: Settings },
                      ].map((tab) => {
                        const Icon = tab.icon;
                        const active = commandTab === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => {
                              setCommandTab(tab.id);
                              setSection('settings');
                            }}
                            className={`min-h-[38px] px-3.5 rounded-xl text-xs font-medium flex items-center gap-1.5 transition-all whitespace-nowrap cursor-pointer ${
                              active
                                ? 'bg-[var(--brand-primary)] text-white shadow-sm'
                                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            <Icon className="w-3.5 h-3.5 shrink-0" />
                            <span>{tab.label}</span>
                          </button>
                        );
                      })}
                    </div>

                    {commandTab === 'policies' && (
                      <PolicyManagerView
                        policies={workspace.userPolicies ?? []}
                        warehouses={workspace.warehouses}
                        initialPrompt={pendingPolicyPrompt}
                        onClearInitialPrompt={() => setPendingPolicyPrompt('')}
                        onSavePolicy={async (userId, patch) => {
                          await apiMutate(`/api/os/policies/${userId}`, 'PUT', patch, 'ذخیره سیاست دسترسی');
                          showToast('سیاست دسترسی و شیفت کاربر ذخیره شد ✓');
                        }}
                        signInUrl={`${window.location.origin}/?business=${workspace.business.id}`}
                        // Not apiMutate: its offline queue would keep the password in browser storage.
                        onCreateUser={async (body) => {
                          await mutateApiJson({ url: '/api/os/users', method: 'POST', token, body });
                          await fetchWorkspace(token);
                          showToast('همکار جدید اضافه شد ✓');
                        }}
                        onResetPassword={async (userId, password) => {
                          await mutateApiJson({ url: `/api/os/users/${userId}/reset-password`, method: 'POST', token, body: { password } });
                          showToast('رمز موقت تازه ثبت شد ✓');
                        }}
                      />
                    )}

                    {commandTab === 'enterprise' && (
                      <EnterpriseOpsView
                        key={enterpriseTab}
                        initialTab={enterpriseTab}
                        // Orders, receipts, dispatch and warehouse returns are for goods; services go straight on an invoice.
                        workspace={goodsWorkspace ?? workspace}
                        authToken={token}
                        isOffline={isOffline}
                        pendingQueueCount={pendingQueueCount}
                        onQueueOfflineMutation={(mutation) => {
                          const nextQueue = enqueueOfflineMutation(mutation, offlineScope);
                          setPendingQueueCount(nextQueue.length);
                          const message = i18n.t(
                            'رسید کالا به صف امن آفلاین اضافه شد؛ تا همگام‌سازی، موجودی تغییر نمی‌کند.',
                            'Goods receipt saved to the secure offline queue; stock will not change until sync.'
                          );
                          showToast(message);
                          return nextQueue.length;
                        }}
                        onRefreshWorkspace={async () => {
                          if (token) await fetchWorkspace(token);
                        }}
                        onToast={showToast}
                      />
                    )}

                    {commandTab === 'modules' && (
                      <CommandModulesBrowser
                        enabledModules={enabledModules}
                        onToggleModule={handleToggleEnabledModule}
                        onNavigateModule={(target) => {
                          if (target.pillar === 'today') {
                            navigateTo('home');
                          } else if (target.pillar === 'workflow') {
                            if (target.tab === 'assistant') navigateTo('assistant');
                            else navigateTo('business', target.tab === 'ocr' ? 'review' : target.tab);
                          } else if (target.pillar === 'finance_people') {
                            navigateTo('finance', target.tab);
                          } else {
                            if (target.tab === 'analytics') {
                              navigateTo('analytics', target.analyticsSub ?? 'overview');
                            } else {
                              navigateTo('settings', target.tab);
                            }
                          }
                        }}
                      />
                    )}

                    {commandTab === 'settings' && (
                      <SettingsView
                        workspace={workspace}
                        currentRole={currentUser.role}
                        aiProviderMode={aiProviderMode}
                        authToken={token}
                        darkMode={darkMode}
                        simulateOffline={simulateOffline}
                        onToggleDarkMode={toggleDarkMode}
                        onChangeAiProvider={setAiProviderMode}
                        onToggleSimulateOffline={() => setSimulateOffline((s) => !s)}
                        onUpdateSettings={async (patch) => {
                          await apiMutate('/api/settings', 'POST', patch, 'به‌روزرسانی تنظیمات');
                          showToast(i18n.t('تنظیمات ذخیره شد ✓', 'Settings saved ✓'));
                        }}
                        onSwitchRoleDemo={async (role) => {
                          await enterDemoSession(workspace.business.id, role);
                          showToast(`نقش کاربری به ${roleLabelFa(role)} تغییر یافت`);
                        }}
                        onClaimOwnerPassword={async (newPassword) => {
                          await apiMutate('/api/auth/set-owner-password', 'POST', { newPassword }, 'تنظیم رمز');
                        }}
                        onCreateBusiness={async (payload) => {
                          try {
                            const res = await fetch('/api/auth/register-business', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify(payload),
                            });
                            const d = await safeReadJson<{ token: string; user: UserAccount }>(res, 'خطا در ایجاد کسب‌وکار');
                            applySession(d.token, d.user);
                            await fetchWorkspace(d.token);
                            navigateTo('home');
                            showToast('کسب‌وکار جدید آماده است ✓');
                          } catch (err) {
                            showToast(err instanceof Error ? err.message : 'خطا در ایجاد کسب‌وکار');
                          }
                        }}
                        onImportCsvRows={async (kind, rows) => {
                          if (isOffline) {
                            throw new Error('برای ورود گروهی داده باید اتصال آنلاین فعال باشد تا پیش‌نمایش و ثبت قطعی هر دو انجام شوند.');
                          }
                          const staged = await apiMutate(
                            '/api/onboarding/import/prepare',
                            'POST',
                            { kind, rows, sourceName: 'onboarding-import-ui', sourceFormat: 'normalized-json' },
                            'آماده‌سازی ورود گروهی فایل'
                          ) as { batchId?: string; totalRows?: number; readyRows?: number; duplicateRows?: number; invalidRows?: number } | null;
                          if (!staged?.batchId) {
                            throw new Error('مرحله آماده‌سازی ورود داده انجام نشد؛ اتصال آنلاین و مجوز حساب را بررسی کنید.');
                          }
                          const committed = await apiMutate(
                            `/api/onboarding/import/${encodeURIComponent(staged.batchId)}/commit`,
                            'POST',
                            {},
                            'ثبت قطعی بسته ورود داده'
                          ) as { importedCount?: number; duplicatesSkipped?: number; invalidSkipped?: number; reviewRequiredCount?: number } | null;
                          if (!committed) {
                            throw new Error('بسته در مرحله آماده‌سازی ذخیره شد، اما ثبت قطعی انجام نشد. همان بسته را از تاریخچه ورود داده ادامه دهید.');
                          }
                          const count = Number(committed.importedCount ?? 0);
                          const review = Number(committed.reviewRequiredCount ?? 0);
                          showToast(
                            `${count.toLocaleString('fa-IR')} ردیف ثبت شد؛ ${Number(committed.duplicatesSkipped ?? 0).toLocaleString('fa-IR')} تکراری رد شد${review > 0 ? `؛ ${review.toLocaleString('fa-IR')} کالا نیازمند بررسی موجودی/بهای اولیه است` : ''} ✓`
                          );
                        }}
                        onOpenImportWizard={() => setImportWizardOpen(true)}
                        onSaveUserPolicy={async (userId, patch) => {
                          await apiMutate(`/api/os/policies/${userId}`, 'PUT', patch, 'ذخیره سیاست دسترسی');
                          showToast(i18n.t('سیاست دسترسی و شیفت کاربر ذخیره شد ✓', 'User policy saved ✓'));
                        }}
                        onOpenPolicies={() => {
                          setCommandTab('policies');
                          setSection('settings');
                        }}
                        onOpenExtensions={() => {
                          setCommandTab('modules');
                          setSection('settings');
                        }}
                      />
                    )}
                  </div>
                )}
              </motion.div>
            </AnimatePresence>
          </Suspense>
          </SimpleExperience>
        </OsShellLayout>
        </ExperienceDataProvider>

                {/* ONE-TAP VERTICAL SOURCE-TRACE TIMELINE SHEET */}
        <SourceTraceTimelineSheet
          trace={detailItem?.kind === 'trace' ? detailItem.trace : null}
          onClose={() => setDetailItem(null)}
        />

        {/* DETAIL PANEL (Checks & Invoices only; traces use SourceTraceTimelineSheet) */}
        <DetailPanel
          item={detailItem?.kind === 'trace' ? null : detailItem}
          parties={workspace.parties}
          checks={workspace.checks}
          onClose={() => setDetailItem(null)}
          onChangeCheckStatus={async (checkId, nextStatus, endorsedToPartyId) => {
            const existing = workspace.checks.find((c) => c.id === checkId);
            await apiMutate(
              `/api/checks/${checkId}/status`,
              'POST',
              { nextStatus, endorsedToPartyId },
              'تغییر وضعیت چک',
              existing?.version
            );
            setDetailItem(null);
            showToast('وضعیت چک به‌روز شد ✓');
          }}
          onSendReminder={async (partyId, channel, tone, body) => {
            await apiMutate('/api/messages', 'POST', { partyId, channel, tone, body }, 'ثبت یادآوری');
            showToast('یادآوری ثبت شد ✓');
          }}
          onConfirmDraft={handleConfirmDraft}
          onReverseInvoice={handleReverseInvoice}
        />

          {/* Sync Conflict Resolution Modal */}
          {conflictModalOpen && syncConflicts.length > 0 && (
            <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
              <div className="soft-card w-full max-w-lg p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-[var(--status-danger)] font-bold text-sm">
                    <AlertTriangle className="w-5 h-5" />
                    <span>{i18n.t('تضاد همگام‌سازی آفلاین (Sync Conflict)', 'Offline Sync Conflict Detected')}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setConflictModalOpen(false)}
                    className="text-xs text-[var(--text-secondary)] cursor-pointer"
                  >
                    {i18n.t('بستن', 'Close')}
                  </button>
                </div>
                <div className="space-y-3 max-h-80 overflow-y-auto">
                  {syncConflicts.map((c) => (
                    <div
                      key={c.mutation.id}
                      className="p-3.5 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] space-y-2 text-xs"
                    >
                      <div className="font-bold">{c.mutation.description}</div>
                      <div className="text-[var(--status-danger)]">{c.errorMessage}</div>
                      {c.kind !== 'failed' && (
                        <div className="text-[var(--text-secondary)]">
                          {i18n.t('نسخه جدید سرور:', 'Latest server version:')} v{c.serverVersion ?? '?'}
                        </div>
                      )}
                      <div className="flex flex-wrap gap-2 pt-1">
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await apiMutate(
                                c.mutation.url,
                                c.mutation.method,
                                c.mutation.body,
                                c.mutation.description,
                                c.serverVersion
                              );
                              const next = dismissSyncConflict(c.mutation.id, offlineScope);
                              setSyncConflicts(next);
                              showToast(i18n.t('تغییر با نسخه جدید ادغام شد ✓', 'Merged with latest server state ✓'));
                            } catch (err) {
                              showToast(err instanceof Error ? err.message : 'خطا');
                            }
                          }}
                          className="px-3 py-1.5 rounded-xl bg-[var(--brand-primary)] text-white font-medium cursor-pointer"
                        >
                          {c.kind === 'failed'
                            ? i18n.t('ارسال دوباره', 'Retry')
                            : i18n.t('اعمال روی آخرین نسخه سرور', 'Apply on Latest Server Version')}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const next = dismissSyncConflict(c.mutation.id, offlineScope);
                            setSyncConflicts(next);
                          }}
                          className="px-3 py-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] cursor-pointer"
                        >
                          {i18n.t('صرف‌نظر (حفظ نسخه سرور)', 'Discard Local Change')}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* AI Command Draft Bottom Sheet */}
          <CommandDraftSheet
            open={draftSheetOpen}
            draft={draftPreview}
            clarifyingQuestion={clarifyingQ}
            queryMessage={queryMsg}
            onClose={() => setDraftSheetOpen(false)}
            onInspectTrace={(trace: SourceTrace) => setDetailItem({ kind: 'trace', trace })}
            onConfirm={async (draft, asDraftOnly) => {
              const total = draft.computed.grandTotalRial;
              const save = async () => {
                if (draftSavingRef.current) return;
                draftSavingRef.current = true;
                try {
                  const res = await apiMutate(
                    '/api/invoices',
                    'POST',
                    {
                      type: draft.type,
                      partyId: draft.partyId,
                      issueDateIso: draft.issueDateIso,
                      dueDateIso: draft.dueDateIso,
                      lines: draft.computed.lines.map((l) => ({
                        productId: l.productId,
                        description: l.description,
                        qty: l.qty,
                        unit: l.unit,
                        unitPriceRial: l.unitPriceRial,
                      })),
                      paidCashRial: draft.paymentMode === 'cash' ? total : 0,
                      paidBankRial: draft.paymentMode === 'bank' ? total : 0,
                      confirmNow: !asDraftOnly,
                    },
                    'ثبت پیش‌نویس دستیار'
                  );
                  setDraftSheetOpen(false);
                  showToast(
                    asDraftOnly ? 'به‌عنوان پیش‌نویس ذخیره شد ✓' : 'فاکتور با موفقیت ثبت قطعی شد ✓',
                    !asDraftOnly ? res?.invoice?.id : undefined
                  );
                } catch (err) {
                  showToast(err instanceof Error ? err.message : 'سند ثبت نشد. دوباره تلاش کنید.');
                } finally {
                  draftSavingRef.current = false;
                }
              };
              // Posting from here counts toward the same pause as confirming a draft from its list.
              await runWithFatigueGuard(!asDraftOnly && isHighValueDocument(total), save);
            }}
          />

          {/* Moment 7: Daily Closing Brief Sheet */}
          <Suspense fallback={null}>
            {dailyClosingMounted && (
            <DailyClosingSheet
              open={dailyClosingOpen}
              onClose={() => setDailyClosingOpen(false)}
              authToken={token}
              onNavigate={(pillar, subTarget) => {
                if (pillar === 'workflow') navigateTo('business', subTarget ?? 'sales');
                else if (pillar === 'finance_people') navigateTo('finance', subTarget ?? 'checks');
                else navigateTo('settings', subTarget ?? 'settings');
              }}
              onRefreshWorkspace={async () => {
                if (token) await fetchWorkspace(token);
              }}
              onToast={(msg) => showToast(msg)}
            />
            )}
          </Suspense>

          {/* Quick Action Modals */}
          <QuickActionModal
            modalType={quickModal}
            parties={workspace.parties}
            products={workspace.products}
            initialPartyId={initialModalPartyId}
            prefillCheck={checkPrefill}
            prefillExpense={expensePrefill}
            currentLiquidRial={currentLiquidRial}
            onClose={() => {
              setQuickModal(null);
              setCheckPrefill(null);
              setExpensePrefill(null);
              setInitialModalPartyId(undefined);
            }}
            onRestartOnboarding={() => {
              navigateTo('home');
              setImportWizardOpen(true);
            }}
            onSubmitInvoice={(payload, info) =>
              // Posting from this form counts toward the same pause as confirming drafts. The form waits for the
              // answer: `false` means the person went back to look again and nothing was saved.
              new Promise<void | false>((resolve, reject) => {
                const save = async () => {
                  try {
                    const res = await apiMutate('/api/invoices', 'POST', payload, 'ثبت فاکتور');
                    // Queued offline: the queue has already said so. Otherwise say what really happened.
                    if (res) {
                      const saved = res.invoice as { id?: string; status?: string } | undefined;
                      showToast(
                        saved?.status === 'draft'
                          ? i18n.t('پیش‌نویس ذخیره شد و منتظر تأیید است ✓', 'Draft saved, waiting for approval ✓')
                          : i18n.t('فاکتور ثبت قطعی شد ✓', 'Invoice posted ✓'),
                        saved?.id
                      );
                    }
                    resolve();
                  } catch (err) {
                    reject(err);
                  }
                };
                const posts = payload.confirmNow === true && isHighValueDocument(info?.grandTotalRial ?? 0);
                void runWithFatigueGuard(posts, save, () => resolve(false));
              })
            }
            onSubmitCheck={async (payload) => {
              await apiMutate('/api/checks', 'POST', payload, 'ثبت چک');
              showToast('چک صیادی ثبت شد ✓');
            }}
            onSubmitExpense={async (payload) => {
              await apiMutate('/api/expenses', 'POST', payload, 'ثبت هزینه');
              showToast('هزینه ثبت شد ✓');
            }}
            onSubmitParty={async (payload) => {
              await apiMutate('/api/parties', 'POST', payload, 'ثبت طرف‌حساب');
              showToast('طرف‌حساب جدید اضافه شد ✓');
            }}
            onSubmitSettlement={async (payload) => {
              await apiMutate('/api/settlements', 'POST', payload, 'ثبت دریافت یا پرداخت وجه');
              showToast('سند تسویه حساب با موفقیت ثبت شد ✓');
            }}
            onSubmitProduct={async (payload) => {
              await apiMutate('/api/products', 'POST', payload, 'تعریف کالای جدید');
              showToast('کالای جدید به انبار اضافه شد ✓');
            }}
          />

          {/* Approval Fatigue Guardrail Confirmation Modal */}
          {fatigueConfirm && (
            <div className="fixed inset-0 z-[60] bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
              <div className="soft-card w-full max-w-md p-5 space-y-4 border border-[var(--status-warning)]/40">
                <div className="flex items-center gap-2 text-[var(--status-warning)] font-bold text-sm">
                  <AlertTriangle className="w-5 h-5 shrink-0" />
                  <span>هشدار تأیید سریع — توقف کوتاه برای کنترل</span>
                </div>
                <p className="text-xs text-[var(--text-primary)] leading-relaxed">{fatigueConfirm.messageFa}</p>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const cancel = fatigueConfirm.onCancel;
                      setFatigueConfirm(null);
                      cancel?.();
                    }}
                    className="min-h-[38px] px-4 rounded-full bg-[var(--bg-surface-muted)] text-xs font-medium cursor-pointer"
                  >
                    انصراف و بررسی دوباره
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const fn = fatigueConfirm.onProceed;
                      setFatigueConfirm(null);
                      await fn();
                    }}
                    className="min-h-[38px] px-4 rounded-full bg-[var(--brand-primary)] text-white text-xs font-semibold cursor-pointer"
                  >
                    بررسی کردم، تأیید و ثبت
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Full Product Catalog Modal (Create / Edit) */}
          <Suspense fallback={null}>
            {productModalState.open && (
            <ProductFormModal
              open={productModalState.open}
              product={productModalState.product}
              allProducts={workspace.products}
              onClose={() => setProductModalState({ open: false, product: null })}
              onSave={async (payload, existing) => {
                if (existing) {
                  await apiMutate(
                    `/api/products/${existing.id}`,
                    'PUT',
                    payload,
                    'ویرایش اطلاعات کالا',
                    existing.version
                  );
                  showToast(i18n.t('اطلاعات کالا در کاتالوگ به‌روز شد ✓', 'Product catalog updated ✓'));
                } else {
                  await apiMutate('/api/products', 'POST', payload, 'تعریف کالای جدید');
                  showToast(i18n.t('کالای جدید به کاتالوگ و انبار اضافه شد ✓', 'New product added ✓'));
                }
              }}
            />
            )}
          </Suspense>

          {/* Full Customer / Supplier Dossier Modal (Create / Edit) */}
          <Suspense fallback={null}>
            {partyModalState.open && (
            <PartyFormModal
              open={partyModalState.open}
              party={partyModalState.party}
              users={workspace.users}
              onClose={() => setPartyModalState({ open: false, party: null })}
              onSave={async (payload, existing) => {
                if (existing) {
                  await apiMutate(
                    `/api/parties/${existing.id}`,
                    'PUT',
                    payload,
                    'ویرایش پرونده طرف‌حساب',
                    existing.version
                  );
                  showToast(i18n.t('پرونده طرف‌حساب به‌روز شد ✓', 'Party dossier updated ✓'));
                } else {
                  await apiMutate('/api/parties', 'POST', payload, 'ثبت پرونده طرف‌حساب');
                  showToast(i18n.t('پرونده طرف‌حساب جدید اضافه شد ✓', 'New party added ✓'));
                }
              }}
            />
            )}
          </Suspense>

          {/* Smart CSV / Excel Import Wizard */}
          <Suspense fallback={null}>
            {importWizardMounted && (
            <ImportWizardModal
              open={importWizardOpen}
              existingParties={workspace.parties}
              existingProducts={workspace.products}
              onClose={() => setImportWizardOpen(false)}
              onOpenHistoricalDocument={
                currentUser?.role === 'owner' || currentUser?.role === 'accountant'
                  ? () => {
                      setImportWizardOpen(false);
                      setHistoricalDocumentOpen(true);
                    }
                  : undefined
              }
              onOpenWorkbookIntelligence={
                currentUser?.role === 'owner' || currentUser?.role === 'accountant'
                  ? () => {
                      setImportWizardOpen(false);
                      setWorkbookIntelligenceOpen(true);
                    }
                  : undefined
              }
              onImportRows={async (kind, rows, sourceName) => {
                if (isOffline) {
                  throw new Error('برای اعتبارسنجی نهایی و ثبت قطعی ورود فایل باید آنلاین باشید.');
                }
                const staged = await apiMutate(
                  '/api/onboarding/import/prepare',
                  'POST',
                  {
                    kind,
                    rows,
                    sourceName,
                    sourceFormat: sourceName.split('.').pop()?.toLowerCase() || 'csv',
                  },
                  'آماده‌سازی بسته ورود فایل'
                ) as ImportStageResult | null;
                if (!staged?.batchId) {
                  throw new Error('بسته ورود داده در سرور ساخته نشد.');
                }
                return staged;
              }}
              onCommitImport={async (batchId) => {
                if (isOffline) {
                  throw new Error('برای ثبت قطعی بسته ورود باید آنلاین باشید.');
                }
                const committed = await apiMutate(
                  `/api/onboarding/import/${encodeURIComponent(batchId)}/commit`,
                  'POST',
                  {},
                  'ثبت قطعی بسته ورود فایل'
                ) as ImportCommitResult | null;
                if (!committed) throw new Error('پاسخی برای ثبت قطعی بسته دریافت نشد.');
                const review = committed.reviewRequiredCount ?? 0;
                showToast(
                  `${i18n.formatNum(committed.importedCount)} ردیف ثبت شد؛ ${i18n.formatNum(committed.duplicatesSkipped)} تکراری و ${i18n.formatNum(committed.invalidSkipped)} نامعتبر رد شد${review ? `؛ ${i18n.formatNum(review)} کالا نیازمند بررسی موجودی/بهای اولیه است` : ''} ✓`
                );
                return committed;
              }}
              onListBatches={async () => {
                if (isOffline || !token) throw new Error('برای مشاهده تاریخچه ورود داده باید آنلاین و وارد حساب باشید.');
                const response = await fetch('/api/onboarding/import/batches', {
                  headers: { Authorization: `Bearer ${token}` },
                });
                const data = await response.json().catch(() => ({}));
                if (!response.ok) throw new Error(data.error || 'دریافت تاریخچه ورود ناموفق بود.');
                return (Array.isArray(data.batches) ? data.batches : []) as ImportBatchHistoryItem[];
              }}
              onGetBatch={async (batchId) => {
                if (isOffline || !token) throw new Error('برای بازیابی بسته ورود باید آنلاین و وارد حساب باشید.');
                const response = await fetch(`/api/onboarding/import/batches/${encodeURIComponent(batchId)}`, {
                  headers: { Authorization: `Bearer ${token}` },
                });
                const data = await response.json().catch(() => ({}));
                if (!response.ok) throw new Error(data.error || 'بازیابی بسته ورود ناموفق بود.');
                return data as ImportStageResult;
              }}
            />
            )}
          </Suspense>

          <Suspense fallback={null}>
            {historicalDocumentMounted && (
            <HistoricalDocumentIntakeModal
              open={historicalDocumentOpen}
              token={token}
              isOffline={isOffline}
              onClose={() => setHistoricalDocumentOpen(false)}
              onSuccess={async (message, options) => {
                showToast(message);
                // Staging-only steps change no workspace data, so they skip the snapshot refetch.
                if (!options?.skipWorkspaceRefresh) {
                  await fetchWorkspace(token ?? '');
                }
              }}
              onError={(message) => showToast(message)}
              onQueueInvoiceReview={handlePhotoUploadDirect}
            />
            )}
          </Suspense>
          <Suspense fallback={null}>
            {workbookIntelligenceMounted && (
            <WorkbookIntelligenceModal
              open={workbookIntelligenceOpen}
              token={token}
              isOffline={isOffline}
              onClose={() => setWorkbookIntelligenceOpen(false)}
            />
            )}
          </Suspense>

          {/* Live workspace notifications & undo actions flow through the bottom Dynamic Island. */}
        </WorkspaceProvider>
      </MotionConfig>
    </I18nContext.Provider>
  );
}

