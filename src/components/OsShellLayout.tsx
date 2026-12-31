import { type ReactNode, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  BookOpen,
  Briefcase,
  Camera,
  Check,
  ChevronDown,
  Clock,
  Command,
  CreditCard,
  FileText,
  GitBranch,
  HelpCircle,
  Inbox,
  Languages,
  Menu,
  Moon,
  Package,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Search,
  Settings,
  ShoppingBag,
  Sparkles,
  Sun,
  User,
  Users,
  Warehouse,
  Wifi,
  WifiOff,
  X,
  Bot,
} from 'lucide-react';
import { useWorkspaceContext } from '../contexts/WorkspaceContext.tsx';
import type { RoleId } from '../engine/osContracts.ts';
import { toPersianDigits } from '../engine/persian.ts';
import { ROLE_WORKSPACES } from '../engine/policies.ts';
import {
  getAuthorizedQuickCreateActions,
  getPermissionsForRole,
  getPillarMeta,
  applyTeamShapeToNavGroups,
  canUserCreateTasks,
  getVisibleNavigationGroupsForContext,
  resolveActiveNavItem,
  type ShellPillarId,
} from '../navigation/navigationRegistry.ts';
import {
  getAccentSwatch,
  getRoleAccent,
  resolveEffectiveAccent,
} from '../lib/workspaceTheme.ts';
import { BerisDock } from './island/BerisDock.tsx';
import { ISLAND_HEADER_SLOT_ID, type IslandAttentionQueue, type IslandNotification } from './island/BerisIsland.tsx';
import { requestIslandOpen } from './island/islandModel.ts';
import { BerisActivityCapsule } from './island/BerisActivityCapsule.tsx';
import { ISLAND_MOBILE_CAPSULE_SLOT_ID } from './island/slotIds.ts';
import type { CommandIntent, GlobalSearchResultItem } from './island/searchTypes.ts';
import { requestNewTask } from './workcenter/newTaskRequest.ts';
import type { QuickCreateActionDef } from '../navigation/navigationRegistry.ts';
import type { CapsuleEvent } from './os/capsuleTypes.ts';
import { UniversalContextInspector } from './os/UniversalContextInspector.tsx';
import { GlassSheet, useMountWhileOpen } from './os/GlassPrimitives.tsx';
import { IdentityAvatar } from './os/IdentityAvatar.tsx';
import { WorkspaceSwitcher } from './os/WorkspaceSwitcher.tsx';
import { PersonalizeSheet } from './PersonalizeSheet.tsx';
import { buildIslandPageContext, type IslandPageContext } from './island/pageContext.ts';
import { useActivePageSection } from './island/pageSection.ts';
import { useExperienceData } from './simple/ExperienceData.tsx';
import { usePrimaryActionVisible } from './simple/primaryVisibility.ts';
import { SimpleTabBar } from './simple/SimpleTabBar.tsx';
import { buildSimpleHub, SIMPLE_TAB_META, simpleTabForLocation, simpleTabPlace, type SimpleTabId } from './simple/simpleHubModel.ts';
import { useSimpleHubInput, visibleSimpleTabs } from './simple/useSimpleHubInput.ts';

export type OsPillarId = ShellPillarId;
export type { CommandIntent };

const ROLE_SELECTOR_GROUPS: Array<{
  id: string;
  labelFa: string;
  labelEn: string;
  roles: RoleId[];
}> = [
  { id: 'leadership', labelFa: 'مدیریت', labelEn: 'Management', roles: ['admin'] },
  { id: 'finance', labelFa: 'مالی و حسابداری', labelEn: 'Finance', roles: ['accountant'] },
  { id: 'commercial', labelFa: 'فروش و مشتریان', labelEn: 'Sales & Customers', roles: ['sales'] },
  { id: 'operations', labelFa: 'عملیات و زنجیره تأمین', labelEn: 'Operations & Supply', roles: ['buyer', 'warehouse'] },
  { id: 'people', labelFa: 'منابع انسانی', labelEn: 'People', roles: ['hr'] },
  { id: 'other', labelFa: 'سایر دسترسی‌ها', labelEn: 'Other Access', roles: ['medical_plugin', 'restricted'] },
];

/**
 * Deterministic lightweight classifier so the Command Pill visually separates
 * table/data search from transactional AI drafts and access policy rules.
 */
export function detectCommandIntent(raw: string): CommandIntent {
  const t = raw.trim();
  if (!t) return 'idle';
  if (/(سقف|شیفت|پورسانت|تارگت|هدف|غیرفعال|خارج از شیفت|محدود|دسترسی|تایید.*را)/.test(t)) {
    return 'policy';
  }
  if (
    /(بفروش|فروش به|بخر|خرید از|پیش.?فاکتور|سفارش|ثبت چک|چک صیادی|تسویه|دریافت از|پرداخت به|هزینه|مرجوع)/.test(
      t
    )
  ) {
    return 'transaction';
  }
  return 'search';
}

interface MobileNavTab {
  id: string;
  label: string;
  icon: typeof Sparkles;
  pillar: OsPillarId;
  subTarget?: string;
  badge?: number;
}

function getMobileTabsForRole(
  role: RoleId,
  approvalBadge: number,
  financeBadge: number,
  isEn: boolean
): MobileNavTab[] {
  const L = (fa: string, en: string) => (isEn ? en : fa);
  if (role === 'warehouse' || role === 'medical_plugin') {
    return [
      { id: 'home', label: L('خانه', 'Home'), icon: Sparkles, pillar: 'home' },
      { id: 'pods', label: L('رسیدها', 'Receipts'), icon: GitBranch, pillar: 'work_center', subTarget: 'pods', badge: approvalBadge },
      { id: 'ocr', label: L('اسکن', 'Scan'), icon: Camera, pillar: 'work_center', subTarget: 'ocr' },
      { id: 'inventory', label: L('انبار', 'Stock'), icon: Package, pillar: 'business_space', subTarget: 'inventory' },
    ];
  }
  if (role === 'sales') {
    return [
      { id: 'home', label: L('خانه', 'Home'), icon: Sparkles, pillar: 'home' },
      { id: 'sales', label: L('فروش', 'Sales'), icon: FileText, pillar: 'business_space', subTarget: 'sales' },
      { id: 'parties', label: L('مشتریان', 'Clients'), icon: Users, pillar: 'business_space', subTarget: 'parties' },
      { id: 'approvals', label: L('مرکز کار', 'Work'), icon: Inbox, pillar: 'work_center', subTarget: 'approvals', badge: approvalBadge },
    ];
  }
  if (role === 'buyer') {
    return [
      { id: 'home', label: L('خانه', 'Home'), icon: Sparkles, pillar: 'home' },
      { id: 'ocr', label: L('اسکن', 'Scan'), icon: Camera, pillar: 'work_center', subTarget: 'ocr' },
      { id: 'purchases', label: L('خرید', 'Buy'), icon: ShoppingBag, pillar: 'business_space', subTarget: 'purchases' },
      { id: 'pods', label: L('مرکز کار', 'Work'), icon: GitBranch, pillar: 'work_center', subTarget: 'pods', badge: approvalBadge },
    ];
  }
  if (role === 'admin') {
    return [
      { id: 'home', label: L('خانه', 'Home'), icon: Sparkles, pillar: 'home' },
      { id: 'approvals', label: L('تأییدها', 'Approvals'), icon: Inbox, pillar: 'work_center', subTarget: 'approvals', badge: approvalBadge },
      { id: 'scan', label: L('اسکن', 'Scan'), icon: Camera, pillar: 'work_center', subTarget: 'ocr' },
      { id: 'sales', label: L('فروش', 'Sales'), icon: FileText, pillar: 'business_space', subTarget: 'sales' },
    ];
  }
  if (role === 'hr') {
    return [
      { id: 'home', label: L('خانه', 'Home'), icon: Sparkles, pillar: 'home' },
      { id: 'staff', label: L('پرسنل', 'Staff'), icon: Users, pillar: 'business_space', subTarget: 'hr_assets' },
      { id: 'tasks', label: L('وظایف', 'Tasks'), icon: GitBranch, pillar: 'work_center', subTarget: 'pods', badge: approvalBadge },
      { id: 'inbox', label: L('درخواست‌ها', 'Requests'), icon: Inbox, pillar: 'work_center', subTarget: 'inbox' },
    ];
  }
  if (role === 'restricted') {
    return [
      { id: 'home', label: L('خانه', 'Home'), icon: Sparkles, pillar: 'home' },
      { id: 'inbox', label: L('درخواست‌ها', 'Requests'), icon: Inbox, pillar: 'work_center', subTarget: 'inbox' },
    ];
  }
  if (role === 'accountant') {
    return [
      { id: 'home', label: L('خانه', 'Home'), icon: Sparkles, pillar: 'home' },
      { id: 'approvals', label: L('تأییدها', 'Approvals'), icon: Inbox, pillar: 'work_center', subTarget: 'approvals', badge: approvalBadge },
      { id: 'checks', label: L('چک‌ها', 'Checks'), icon: CreditCard, pillar: 'business_space', subTarget: 'checks', badge: financeBadge },
      { id: 'accountant', label: L('دفتر کل', 'Ledger'), icon: BookOpen, pillar: 'business_space', subTarget: 'accountant' },
    ];
  }
  return [
    { id: 'home', label: L('خانه', 'Home'), icon: Sparkles, pillar: 'home' },
    { id: 'work_center', label: L('مرکز کار', 'Work'), icon: Inbox, pillar: 'work_center', badge: approvalBadge },
    { id: 'business_space', label: L('کسب‌وکار', 'Business'), icon: Briefcase, pillar: 'business_space', badge: financeBadge },
    { id: 'ai_workforce', label: L('هوشمند', 'AI Team'), icon: Bot, pillar: 'ai_workforce' },
  ];
}

interface OsShellLayoutProps {
  activePillar: OsPillarId;
  activeSubTarget?: string;
  /** Which list the catalogue page is showing, when the page knows; the island names its action after it. */
  catalogueShows?: 'goods' | 'services';
  onSelectPillar: (pillar: OsPillarId, subTarget?: string) => void;
  businessName: string;
  businesses: Array<{ id: string; name: string; tradeSegment: string }>;
  activeBusinessId: string;
  onSwitchBusiness: (businessId: string) => void;
  userName: string;
  activeRoleId: RoleId;
  onSwitchRole: (role: RoleId) => void;
  /** Optional explicit override; otherwise reads from WorkspaceContext.demoUnlocked. */
  allowRoleSwitch?: boolean;
  shiftLabelFa: string;
  isInShift: boolean;
  isOffline: boolean;
  pendingQueueCount: number;
  workflowBadgeCount: number;
  approvalBadgeCount?: number;
  financeBadgeCount: number;
  notificationCount?: number;
  /** Called when the island's "needs attention" segment opens (the app refreshes notifications). */
  onOpenNotifications?: () => void;
  onCloseNotifications?: () => void;
  notifications?: IslandNotification[];
  notificationError?: string | null;
  onMarkNotificationRead?: (notificationId?: string) => void;
  attentionQueues?: IslandAttentionQueue[];
  onOpenAiConversation?: () => void;
  onCloseAiConversation?: () => void;
  /** The inline assistant conversation, shown inside the island panel. */
  assistantThread?: ReactNode;
  /** Opens the create form for a permitted quick-create kind (island "+" / Ctrl+N). */
  onCreateAction?: (kind: QuickCreateActionDef['kind']) => void;
  /** Role session tasks that run through the command engine. */
  onRunQuickAiPrompt?: (prompt: string) => void;
  /** Backward-compatible alias for older callers; now opens the unified conversation. */
  onOpenContextualAi?: () => void;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  language?: 'fa' | 'en';
  onToggleLanguage?: () => void;
  commandInput: string;
  onCommandInputChange: (val: string) => void;
  onSubmitCommand: (text: string) => void;
  searchQuery?: string;
  onSearchQueryChange?: (val: string) => void;
  commandBusy: boolean;
  isRecordingVoice: boolean;
  onToggleVoice: () => void;
  onTriggerScanCamera: () => void;
  onTriggerUploadFile?: () => void;
  /** @deprecated The command palette is part of the island now (Ctrl+K); kept for older callers. */
  onOpenCommandPalette?: () => void;
  /** @deprecated Quick create is part of the island now (Ctrl+N, see onCreateAction); kept for older callers. */
  onOpenQuickAdd?: () => void;
  /** @deprecated No longer shown: the top-bar create button moved into the island. */
  primaryActionLabel?: string;
  canGoBack?: boolean;
  onGoBack?: () => void;
  authToken?: string | null;
  onOpenSearchResult?: (item: GlobalSearchResultItem) => void;
  liveActivity?: { message: string; undoInvoiceId?: string } | null;
  capsuleEvent?: CapsuleEvent | null;
  backgroundTasks?: CapsuleEvent[];
  grantedPermissions?: ReadonlySet<string> | null;
  onCapsuleAction?: (event: CapsuleEvent, actionId: string, answerOption?: string) => void;
  onDismissCapsuleEvent?: () => void;
  onCancelCommand?: () => void;
  inlineConversationOpen?: boolean;
  onUndoInvoice?: (invoiceId: string) => void;
  onDismissLiveActivity?: () => void;
  isLtr?: boolean;
  children: ReactNode;
  /** Simple mode: the section the person is in, whether its own screen is showing, and how to change it. */
  simpleTab?: SimpleTabId;
  simpleHubOpen?: boolean;
  /** `place` is the first destination this person may open in that section. */
  onSelectSimpleTab?: (tab: SimpleTabId, place: { pillar: OsPillarId; subTarget?: string }) => void;
}

export function OsShellLayout({
  activePillar,
  activeSubTarget,
  catalogueShows,
  onSelectPillar,
  businessName,
  businesses,
  activeBusinessId,
  onSwitchBusiness,
  userName,
  activeRoleId,
  onSwitchRole,
  allowRoleSwitch,
  shiftLabelFa,
  isInShift,
  isOffline,
  pendingQueueCount,
  workflowBadgeCount,
  approvalBadgeCount,
  financeBadgeCount,
  notificationCount = 0,
  onOpenNotifications,
  onCloseNotifications,
  notifications,
  notificationError,
  onMarkNotificationRead,
  attentionQueues,
  onOpenAiConversation,
  onCloseAiConversation,
  assistantThread,
  onCreateAction,
  onRunQuickAiPrompt,
  onOpenContextualAi,
  darkMode,
  onToggleDarkMode,
  language = 'fa',
  onToggleLanguage,
  commandInput,
  onCommandInputChange,
  onSubmitCommand,
  onSearchQueryChange,
  commandBusy,
  isRecordingVoice,
  onToggleVoice,
  onTriggerScanCamera,
  onTriggerUploadFile,
  canGoBack = false,
  onGoBack,
  authToken = null,
  onOpenSearchResult,
  liveActivity = null,
  capsuleEvent = null,
  backgroundTasks,
  grantedPermissions = null,
  onCapsuleAction,
  onDismissCapsuleEvent,
  onCancelCommand,
  inlineConversationOpen = false,
  onUndoInvoice,
  onDismissLiveActivity,
  isLtr = false,
  children,
  simpleTab = 'today',
  simpleHubOpen = false,
  onSelectSimpleTab,
}: OsShellLayoutProps) {
  const ctx = useWorkspaceContext();
  const hasProvider = Boolean(ctx.activeOrganization);

  // Fallback local UI state when OsShellLayout is rendered standalone outside WorkspaceProvider (e.g. unit tests)
  const [localCollapsed, setLocalCollapsed] = useState(false);
  const railCollapsed = hasProvider ? ctx.uiPrefs.sidebarCollapsed : localCollapsed;
  // One group of pages is open at a time: the one on screen. A person can open another with its arrow,
  // and that choice lasts until they move to a different section, so the menu always fits the window.
  const [groupOpenChoice, setGroupOpenChoice] = useState<{ pillar: string; open: Record<string, boolean> }>({
    pillar: activePillar,
    open: {},
  });
  const groupChoices = groupOpenChoice.pillar === activePillar ? groupOpenChoice.open : {};
  const isGroupOpen = (groupId: string, isActive: boolean) => groupChoices[groupId] ?? isActive;
  const toggleRail = () => {
    if (hasProvider) {
      ctx.toggleSidebarCollapsed();
    } else {
      setLocalCollapsed((v) => !v);
    }
  };
  const toggleGroup = (groupId: string, isActive: boolean) => {
    setGroupOpenChoice({
      pillar: activePillar,
      open: { ...groupChoices, [groupId]: !isGroupOpen(groupId, isActive) },
    });
  };

  // Security rule: never allow client-side role switching to escalate real non-demo accounts
  const isSolo = ctx.teamShape === 'solo';
  const canSwitchRole = !isSolo && (allowRoleSwitch ?? (hasProvider ? ctx.canSwitchDemoRole : true));

  const [bizMenuOpen, setBizMenuOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [mobileProfileOpen, setMobileProfileOpen] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  // Sheet bodies render only while open (plus the exit-animation window).
  const renderMobileDrawer = useMountWhileOpen(mobileDrawerOpen);
  const renderMobileProfile = useMountWhileOpen(mobileProfileOpen);
  const [personalizeOpen, setPersonalizeOpen] = useState(false);
  const [selectedSearchResult, setSelectedSearchResult] = useState<GlobalSearchResultItem | null>(null);
  const [localUiMode, setLocalUiMode] = useState<'simple' | 'pro'>('pro');

  // One source for the mode: the workspace context (own choice, else business default, else team shape).
  const activeUiMode: 'simple' | 'pro' = hasProvider ? ctx.uiMode : localUiMode;
  const teamShape = ctx.teamShape;
  // The Simple shell (no sidebar, sections in the island) needs the app to own the section state.
  const isSimpleShell = hasProvider && activeUiMode === 'simple' && Boolean(onSelectSimpleTab);
  // A business that keeps no goods has only services in its catalogue.
  const servicesOnlyCatalogue = ctx.enabledModules.includes('without_goods') && ctx.enabledModules.includes('services');
  const handleToggleUiMode = () => {
    const next: 'simple' | 'pro' = activeUiMode === 'simple' ? 'pro' : 'simple';
    // Entering Simple lands on the section that matches where the person already is.
    if (next === 'simple') selectSimpleTab(simpleTabForLocation(activePillar, activeSubTarget) ?? 'today');
    if (hasProvider) {
      ctx.setUiMode(next);
    } else {
      setLocalUiMode(next);
    }
  };

  const identityKey = (hasProvider && ctx.activeUser?.id) || userName;
  const activeRoleSwatch = useMemo(
    () => getAccentSwatch(getRoleAccent(activeRoleId), darkMode),
    [activeRoleId, darkMode]
  );

  const effectiveAccent = useMemo(
    () =>
      resolveEffectiveAccent(
        hasProvider ? ctx.uiPrefs.accentTheme : 'role',
        activePillar,
        activeRoleId,
        identityKey
      ),
    [hasProvider, ctx.uiPrefs.accentTheme, activePillar, activeRoleId, identityKey]
  );

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-accent', effectiveAccent);
      document.documentElement.setAttribute('data-workspace', activePillar);
      document.documentElement.setAttribute('data-role', activeRoleId);
    }
  }, [effectiveAccent, activePillar, activeRoleId]);

  // Display lenses for CSS (density, layout). They never gate a permission.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.setAttribute('data-ui-mode', activeUiMode);
    document.documentElement.setAttribute('data-team-shape', teamShape);
  }, [activeUiMode, teamShape]);

  const isEn = language === 'en' || isLtr;
  const tr = (fa: string, en: string) => (isEn ? en : fa);
  const fmtNum = (val: number) => (isEn ? String(val) : toPersianDigits(val));

  const effectiveWorkBadge = approvalBadgeCount ?? workflowBadgeCount;
  const mobileTabs = useMemo(
    () => getMobileTabsForRole(activeRoleId, effectiveWorkBadge, financeBadgeCount, isEn),
    [activeRoleId, effectiveWorkBadge, financeBadgeCount, isEn]
  );

  // Single Source of Truth navigation groups filtered by server-derived permissions,
  // active Workspace scope, enabled modules, and user personalization
  const navGroups = useMemo(() => {
    const allowedPillars = hasProvider ? ctx.activeWorkspaceDef?.allowedPillars : undefined;
    const permitted = applyTeamShapeToNavGroups(
      getVisibleNavigationGroupsForContext(
        activeRoleId,
        hasProvider ? ctx.permissions : getPermissionsForRole(activeRoleId),
        ctx.enabledModules,
        allowedPillars
      ),
      ctx.teamShape
    );
    if (!hasProvider) return permitted;
    const hidden = new Set(
      ctx.uiPrefs.hiddenNavGroups.filter((id) => id !== 'home' && id !== 'system_admin')
    );
    const orderMap = new Map(ctx.uiPrefs.navGroupOrder.map((id, idx) => [id, idx]));
    const personalized = permitted
      .filter((g) => !hidden.has(g.id))
      .sort((a, b) => {
        const ai = orderMap.has(a.id) ? orderMap.get(a.id)! : 100 + a.order;
        const bi = orderMap.has(b.id) ? orderMap.get(b.id)! : 100 + b.order;
        return ai - bi;
      });

    // Simple mode is a focused workspace lens, not a permission change:
    // keep only Home, Work Center, the active section, and this role's default workspace.
    if (activeUiMode !== 'simple') return personalized;
    const simpleGroupIds = new Set<string>([
      'home',
      'work_center',
      activePillar,
      ctx.activeWorkspaceDef?.defaultPillar ?? '',
    ]);
    return personalized.filter((group) => simpleGroupIds.has(group.id));
  }, [
    activeRoleId,
    activePillar,
    activeUiMode,
    ctx.enabledModules,
    ctx.permissions,
    ctx.teamShape,
    ctx.activeWorkspaceDef?.allowedPillars,
    ctx.activeWorkspaceDef?.defaultPillar,
    hasProvider,
    ctx.uiPrefs.hiddenNavGroups,
    ctx.uiPrefs.navGroupOrder,
  ]);

  // On mobile, the drawer mirrors only the role's essential tabs and verifies each route
  // against the same effective, permission-scoped navigation registry as desktop.
  const visibleMobileTabs = useMemo(
    () =>
      mobileTabs.filter((tab) => {
        if (tab.pillar === 'home') return true;
        const subTarget = tab.subTarget === 'ocr' ? 'review' : tab.subTarget;
        return navGroups.some(
          (group) =>
            group.id === tab.pillar &&
            group.items.some((item) => !subTarget || item.subTarget === subTarget)
        );
      }),
    [mobileTabs, navGroups]
  );

  const hubInput = useSimpleHubInput();
  const simpleTabs = useMemo(() => (isSimpleShell ? visibleSimpleTabs(hubInput) : []), [isSimpleShell, hubInput]);
  const selectSimpleTab = (tab: SimpleTabId) => onSelectSimpleTab?.(tab, simpleTabPlace(tab, hubInput));
  // A section that this person can no longer see (role or permission changed) falls back to Today.
  const simpleTabGone = isSimpleShell && !simpleTabs.includes(simpleTab);
  useEffect(() => {
    if (simpleTabGone) onSelectSimpleTab?.('today', { pillar: 'home' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [simpleTabGone]);
  const experience = useExperienceData();
  const primaryActionVisible = usePrimaryActionVisible();

  // Same permission source the sidebar uses; drives the island's pages and actions.
  const navPermissions = useMemo(
    () => (hasProvider ? ctx.permissions : getPermissionsForRole(activeRoleId)),
    [hasProvider, ctx.permissions, activeRoleId]
  );

  // Gate Quick Create strictly by real authorized permissions (never show blindly for restricted users)
  // «تسک جدید» needs the work centre in this person's menu and the right to create a task there.
  const canOpenNewTask =
    !isSimpleShell &&
    navGroups.some((group) => group.items.some((item) => item.pillar === 'work_center' && item.subTarget === 'inbox')) &&
    canUserCreateTasks(activeRoleId, hasProvider ? ctx.authContext : null);
  const canCreateAny = useMemo(() => {
    if (!hasProvider) return activeRoleId !== 'restricted';
    return getAuthorizedQuickCreateActions(ctx.permissions).length > 0;
  }, [hasProvider, ctx.permissions, activeRoleId]);

  // Normalize legacy 'ocr' alias to 'review' for active sub-route resolution
  const normalizedSubTarget = activeSubTarget === 'ocr' ? 'review' : activeSubTarget;
  const activeNavItem = useMemo(
    () => resolveActiveNavItem(activePillar, normalizedSubTarget),
    [activePillar, normalizedSubTarget]
  );
  const activePillarMeta = getPillarMeta(activePillar);

  const badgeForPillar = (id: OsPillarId) => {
    if (id === 'work_center') return effectiveWorkBadge;
    if (id === 'business_space') return financeBadgeCount;
    return 0;
  };

  const badgeForKey = (key?: 'approvals' | 'finance' | 'ocr' | 'conflicts') => {
    if (key === 'approvals') return effectiveWorkBadge;
    if (key === 'finance') return financeBadgeCount;
    if (key === 'ocr') return workflowBadgeCount;
    return 0;
  };

  // What the island says about this page: its figure and main action. On a Simple section screen the
  // page already shows both, so the island only offers the action once it has scrolled out of view.
  // Once the person scrolls, the island names the part of the page they are reading.
  const pageKey = `${activePillar}/${activeSubTarget ?? ''}`;
  const pageSection = useActivePageSection(pageKey, !isSimpleShell);
  const pageContext = useMemo<IslandPageContext | null>(() => {
    if (isSimpleShell && simpleHubOpen) {
      if (primaryActionVisible) return null;
      const hub = buildSimpleHub(simpleTab, hubInput);
      const run = hub.primary?.run;
      if (!hub.primary || !run || run.type === 'open') return null;
      return { id: `simple/${simpleTab}`, title: hub.title, action: { label: hub.primary.label, run } };
    }
    const base = buildIslandPageContext({
      pillar: activePillar,
      subTarget: activeSubTarget,
      kpis: experience.kpis,
      openCheques: navPermissions.has('view_finance')
        ? experience.checks.filter((check) => check.status === 'in_flow' || check.status === 'deposited').length
        : null,
      permissions: navPermissions,
      isEn,
      catalogueHolds: catalogueShows ?? (servicesOnlyCatalogue ? 'services' : 'goods'),
    });
    if (!pageSection || isSimpleShell) return base;
    return base ? { ...base, section: pageSection } : { id: pageKey, section: pageSection };
  }, [isSimpleShell, simpleHubOpen, primaryActionVisible, simpleTab, hubInput, activePillar, activeSubTarget, experience, navPermissions, isEn, servicesOnlyCatalogue, catalogueShows, pageSection, pageKey]);

  const handleNavClick = (pillar: OsPillarId, subTarget?: string) => {
    // Map registry 'review' back to legacy App.tsx subTarget alias 'ocr' when in work_center
    const mappedSub =
      pillar === 'work_center' && subTarget === 'review' ? 'ocr' : subTarget;
    if (mappedSub !== undefined) {
      onSelectPillar(pillar, mappedSub);
    } else {
      onSelectPillar(pillar);
    }
    setMobileDrawerOpen(false);
  };

  const openCapsuleTarget = (target: NonNullable<CapsuleEvent['target']>) => {
    handleNavClick(target.pillar as ShellPillarId, target.subTarget);
    if (!target.recordId) return;
    const category = target.category ?? 'activities';
    const categoryLabels: Record<GlobalSearchResultItem['category'], [string, string]> = {
      customers: ['مشتری', 'Customer'],
      suppliers: ['تأمین‌کننده', 'Supplier'],
      products: ['کالا', 'Product'],
      invoices: ['فاکتور', 'Invoice'],
      orders: ['سفارش', 'Order'],
      documents: ['سند', 'Document'],
      tasks: ['وظیفه', 'Task'],
      payments: ['پرداخت', 'Payment'],
      checks: ['چک', 'Cheque'],
      employees: ['همکار', 'Employee'],
      activities: ['فعالیت', 'Activity'],
    };
    const [categoryLabelFa, categoryLabelEn] = categoryLabels[category];
    const item: GlobalSearchResultItem = {
      id: target.recordId,
      recordId: target.recordId,
      category,
      categoryLabelFa,
      categoryLabelEn,
      title: target.title ?? 'کار مرتبط',
      subtitle: target.subtitle ?? '',
      pillar: target.pillar as ShellPillarId,
      subTarget: target.subTarget,
    };
    if (onOpenSearchResult) onOpenSearchResult(item);
    else setSelectedSearchResult(item);
  };

  const pageTitle = activeNavItem
    ? isEn
      ? activeNavItem.labelEn
      : activeNavItem.labelFa
    : activePillarMeta
      ? isEn
        ? activePillarMeta.labelEn
        : activePillarMeta.labelFa
      : tr('بریس', 'Beris');

  const pillarTitle = activePillarMeta
    ? isEn
      ? activePillarMeta.labelEn
      : activePillarMeta.labelFa
    : '';

  return (
    <div
      data-accent={effectiveAccent}
      data-workspace={activePillar}
      data-role={activeRoleId}
      data-ui-mode={activeUiMode}
      data-rail={isSimpleShell ? 'none' : railCollapsed ? 'collapsed' : 'open'}
      data-menu-lists-page={navGroups.some((g) => g.pillar === activePillar && g.items.length > 1)}
      className="min-h-screen spatial-backdrop text-[var(--text-primary)] flex"
    >
      {/* Desktop Collapsible Minimal Vision Sidebar Rail */}
      <aside
        aria-label={tr('ناوبری اصلی', 'Main navigation')}
        inert={isSimpleShell}
        className={`no-print hidden md:flex flex-col justify-between shrink-0 sticky top-0 z-30 h-screen sidebar-rail transition-[width,opacity] duration-200 ${
          isSimpleShell ? 'w-0 opacity-0 sidebar-rail-away' : railCollapsed ? 'w-[74px]' : 'w-[248px]'
        }`}
      >
        <div
          className="px-2.5 py-3.5 flex flex-col justify-between h-full gap-3 overflow-hidden"
          style={{ minWidth: railCollapsed ? 74 : 248 }}
        >
          {/* Top: Brand, Collapse Toggle & Business Switcher */}
          <div className="space-y-3 min-h-0 flex-1 flex flex-col">
            <div className="relative shrink-0">
              <div className={`flex items-center gap-1.5 ${railCollapsed ? 'flex-col' : 'justify-between'}`}>
                <button
                  type="button"
                  onClick={() => businesses.length > 1 && setBizMenuOpen((v) => !v)}
                  className={`${railCollapsed ? 'justify-center' : 'flex-1 min-w-0'} flex items-center gap-2.5 text-start p-1.5 rounded-2xl hover:bg-[var(--bg-surface-muted)]/60 transition-colors cursor-pointer`}
                >
                  <div className="w-8 h-8 rounded-xl bg-[var(--brand-primary)] text-white flex items-center justify-center font-bold text-sm shrink-0 shadow-sm">
                    {isLtr ? 'B' : 'ب'}
                  </div>
                  {!railCollapsed && (
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-bold leading-tight truncate tracking-tight">
                        {isLtr ? 'Beris' : 'بریس'}
                      </div>
                      <div className="text-[12px] text-[var(--text-secondary)] truncate">{businessName}</div>
                    </div>
                  )}
                </button>

                <button
                  type="button"
                  onClick={toggleRail}
                  title={
                    railCollapsed
                      ? tr('باز کردن منو', 'Expand sidebar')
                      : tr('جمع کردن منو', 'Collapse sidebar')
                  }
                  aria-label={
                    railCollapsed
                      ? tr('باز کردن منو', 'Expand sidebar')
                      : tr('جمع کردن منو', 'Collapse sidebar')
                  }
                  aria-expanded={!railCollapsed}
                  className="w-7 h-7 rounded-lg hover:bg-[var(--bg-surface-muted)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                >
                  {isEn ? (
                    railCollapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />
                  ) : railCollapsed ? (
                    <PanelRightOpen className="w-4 h-4" />
                  ) : (
                    <PanelRightClose className="w-4 h-4" />
                  )}
                </button>
              </div>

              {bizMenuOpen && !railCollapsed && businesses.length > 1 && (
                <div className="absolute inset-x-0 top-14 z-50 glass-card p-1.5 space-y-1 shadow-xl">
                  {businesses.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => {
                        setBizMenuOpen(false);
                        onSwitchBusiness(b.id);
                      }}
                      className={`w-full text-start px-3 py-2 rounded-xl text-xs flex items-center justify-between gap-2 cursor-pointer ${
                        b.id === activeBusinessId
                          ? 'bg-[var(--brand-primary-soft)] text-[var(--brand-primary)] font-semibold'
                          : 'hover:bg-[var(--bg-surface-muted)]'
                      }`}
                    >
                      <span className="truncate">{b.name}</span>
                      {b.id === activeBusinessId && <Check className="w-3.5 h-3.5 shrink-0" />}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* BERIS 3.0 Authorized Responsibility Workspace Switcher */}
            {hasProvider && !isSolo && (
              <WorkspaceSwitcher
                collapsed={railCollapsed}
                darkMode={darkMode}
                isEn={isEn}
                onSelectWorkspace={handleNavClick}
              />
            )}

            {/* Grouped Navigation from Single Registry */}
            <nav
              className="flex-1 overflow-y-auto space-y-1 pe-0.5"
              aria-label={tr('بخش‌های اصلی سیستم', 'Core system hubs')}
            >
              {navGroups.map((group) => {
                const GroupIcon = group.icon;
                const isGroupActive = activePillar === group.pillar;
                const groupBadge = badgeForPillar(group.pillar);
                const groupLabel = isEn ? group.labelEn : group.labelFa;
                const hasMultipleItems = group.items.length > 1;
                const isExpanded = isGroupOpen(group.id, isGroupActive);

                return (
                  <div key={group.id} className="space-y-0.5">
                    {/* Group Header / Root Pillar Button */}
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        title={railCollapsed ? groupLabel : undefined}
                        aria-current={isGroupActive && !hasMultipleItems ? 'page' : undefined}
                        onClick={() => {
                          if (!hasMultipleItems) {
                            handleNavClick(group.items[0].pillar, group.items[0].subTarget);
                          } else {
                            handleNavClick(group.pillar);
                          }
                        }}
                        className={`flex-1 min-w-0 min-h-[40px] ${
                          railCollapsed ? 'px-0 justify-center' : 'px-3 justify-between'
                        } rounded-xl flex items-center gap-2 text-[13.5px] transition-colors cursor-pointer whitespace-nowrap ${
                          isGroupActive
                            ? 'bg-[var(--brand-primary-soft)] text-[var(--brand-primary)] font-semibold'
                            : 'hover:bg-[var(--bg-surface-muted)]/70 text-[var(--text-primary)] font-medium'
                        }`}
                      >
                        <span
                          className={`flex items-center gap-2.5 min-w-0 ${
                            isGroupActive ? 'text-[var(--brand-primary)]' : 'text-[var(--text-secondary)]'
                          }`}
                        >
                          <GroupIcon className="w-4 h-4 shrink-0" />
                          {!railCollapsed && <span className="truncate">{groupLabel}</span>}
                        </span>
                        {!railCollapsed && groupBadge > 0 && (
                          <span
                            className={`text-[12px] font-semibold tabular-nums shrink-0 ${
                              isGroupActive ? 'text-[var(--brand-primary)]' : 'text-[var(--text-secondary)]'
                            }`}
                          >
                            {fmtNum(groupBadge)}
                          </span>
                        )}
                      </button>

                      {!railCollapsed && hasMultipleItems && (
                        <button
                          type="button"
                          onClick={() => toggleGroup(group.id, isGroupActive)}
                          aria-expanded={isExpanded}
                          aria-label={
                            isExpanded
                              ? tr(`جمع کردن گروه ${groupLabel}`, `Collapse ${groupLabel}`)
                              : tr(`باز کردن گروه ${groupLabel}`, `Expand ${groupLabel}`)
                          }
                          className="w-7 h-7 rounded-lg hover:bg-[var(--bg-surface-muted)] flex items-center justify-center shrink-0 cursor-pointer text-[var(--text-secondary)]"
                        >
                          <ChevronDown
                            className={`w-3.5 h-3.5 transition-transform duration-150 ${
                              isExpanded ? 'rotate-0' : isEn ? '-rotate-90' : 'rotate-90'
                            }`}
                          />
                        </button>
                      )}
                    </div>

                    {/* Sub-pages (single-level only — zero deep nesting) */}
                    {!railCollapsed && hasMultipleItems && isExpanded && (
                      <div className="ps-4 space-y-0.5 pt-0.5 pb-1">
                        {group.items.map((item) => {
                          const ItemIcon = item.icon;
                          const itemActive =
                            activeNavItem?.id === item.id ||
                            (activePillar === item.pillar && normalizedSubTarget === item.subTarget);
                          const itemBadge = badgeForKey(item.badgeKey);
                          const itemLabel = isEn ? item.labelEn : item.labelFa;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              aria-current={itemActive ? 'page' : undefined}
                              onClick={() => handleNavClick(item.pillar, item.subTarget)}
                              className={`w-full min-h-[34px] px-2.5 rounded-lg flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer whitespace-nowrap ${
                                itemActive
                                  ? 'bg-[var(--brand-primary-soft)] text-[var(--brand-primary)] font-semibold'
                                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]/60 hover:text-[var(--text-primary)]'
                              }`}
                            >
                              <span className="flex items-center gap-2 min-w-0">
                                <ItemIcon className="w-3.5 h-3.5 shrink-0" />
                                <span className="truncate">{itemLabel}</span>
                              </span>
                              {itemBadge > 0 && (
                                <span className="text-[12px] font-bold tabular-nums text-[var(--brand-gold)] shrink-0">
                                  {fmtNum(itemBadge)}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </nav>
          </div>

          {/* Bottom: User + Demo-Only Role Preview + Theme & Personalize */}
          <div className="space-y-2.5 pt-3 border-t border-[var(--border-hairline)] shrink-0">
            {!railCollapsed && canSwitchRole && (
              <label className="block space-y-1">
                <span className="sr-only">{tr('پیش‌نمایش نقش (دمو)', 'Demo Role Preview')}</span>
                <select
                  aria-label={tr('تغییر میز کار نقش', 'Switch active role workspace')}
                  title={tr('پیش‌نمایش نقش (دمو)', 'Demo Role Preview')}
                  value={activeRoleId}
                  onChange={(e) => onSwitchRole(e.target.value as RoleId)}
                  className="w-full min-h-[38px] px-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[12px] font-medium cursor-pointer focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary)]/20"
                >
                  {ROLE_SELECTOR_GROUPS.map((group) => (
                    <optgroup key={group.id} label={isEn ? group.labelEn : group.labelFa}>
                      {group.roles.map((rid) => (
                        <option key={rid} value={rid}>
                          {ROLE_WORKSPACES[rid].titleFa}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
            )}

            <div
              className={`px-1 flex items-center ${
                railCollapsed ? 'flex-col gap-1.5' : 'justify-between gap-2'
              } text-xs`}
            >
              <div className={`flex items-center gap-2 min-w-0 ${railCollapsed ? 'justify-center' : ''}`}>
                <IdentityAvatar
                  name={userName}
                  userId={hasProvider ? ctx.activeUser?.id : userName}
                  roleId={activeRoleId}
                  colorBy={hasProvider && ctx.uiPrefs.accentTheme === 'role' ? 'role' : 'person'}
                  size="sm"
                  darkMode={darkMode}
                />
                {!railCollapsed && (
                  <div className="min-w-0">
                    <div className="font-semibold truncate">{userName}</div>
                    <div
                      className="text-[12px] truncate font-medium"
                      // Light accents are fills; as text they need the darker ink step to read at 4.5:1.
                      style={{ color: darkMode ? activeRoleSwatch : `color-mix(in srgb, ${activeRoleSwatch} 74%, #000)` }}
                    >
                      {ROLE_WORKSPACES[activeRoleId]?.titleFa ?? shiftLabelFa}
                    </div>
                  </div>
                )}
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => setPersonalizeOpen(true)}
                  title={tr('شخصی‌سازی رنگ و بخش‌ها', 'Personalize colors & sections')}
                  aria-label={tr('شخصی‌سازی رنگ و بخش‌ها', 'Personalize colors & sections')}
                  className="w-8 h-8 rounded-full hover:bg-[var(--bg-surface-muted)] text-[var(--brand-primary)] flex items-center justify-center cursor-pointer transition-colors"
                >
                  <Palette className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={onToggleDarkMode}
                  aria-label={darkMode ? tr('حالت روشن', 'Light mode') : tr('حالت تیره', 'Dark mode')}
                  className="w-8 h-8 rounded-full hover:bg-[var(--bg-surface-muted)] flex items-center justify-center cursor-pointer"
                >
                  {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                </button>
              </div>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top activity island: independent of navigation, role tools and the bottom assistant dock. */}
        <header className="no-print sticky top-0 z-40 relative px-3 sm:px-5 lg:px-7 xl:px-8 pt-[3.35rem] pb-2 header-frosted header-island-wrap">
          <div id={ISLAND_HEADER_SLOT_ID} className="beris-live-island-slot hidden md:flex" />
          <div id={ISLAND_MOBILE_CAPSULE_SLOT_ID} className="beris-live-island-slot md:hidden" />
          <div className="w-full max-w-[1920px] mx-auto space-y-1.5">
            <div className="flex items-center gap-2 2xl:grid 2xl:grid-cols-[minmax(0,1fr)_minmax(440px,620px)_minmax(0,1fr)] 2xl:items-center 2xl:gap-3 min-w-0">
              {/* RIGHT (RTL start): Streamlined Action & Mode Controls */}
              <div className="flex items-center gap-1.5 shrink-0 2xl:justify-self-start">
                {/* Mobile Navigation Drawer Trigger */}
                <button
                  type="button"
                  onClick={() => setMobileDrawerOpen(true)}
                  aria-label={tr('باز کردن منوی ناوبری', 'Open navigation menu')}
                  className={`${isSimpleShell ? 'hidden' : 'md:hidden'} w-9 h-9 rounded-full glass-pill hover:bg-[var(--bg-surface-muted)] flex items-center justify-center shrink-0 cursor-pointer text-[var(--text-primary)]`}
                >
                  <Menu className="w-4 h-4" />
                </button>

                {/* Simple mode: one way back, to the section's own screen, named after it. */}
                {isSimpleShell && !simpleHubOpen && (
                  <button
                    type="button"
                    onClick={() => selectSimpleTab(simpleTab)}
                    className="h-11 ps-2.5 pe-4 rounded-full glass-pill hover:bg-[var(--bg-surface-muted)] flex items-center justify-center gap-1 shrink-0 cursor-pointer text-[13px] font-semibold text-[var(--brand-primary)]"
                  >
                    {isEn ? <ArrowLeft className="w-4 h-4" aria-hidden="true" /> : <ArrowRight className="w-4 h-4" aria-hidden="true" />}
                    <span>{isEn ? SIMPLE_TAB_META[simpleTab].label.en : SIMPLE_TAB_META[simpleTab].label.fa}</span>
                    <span className="sr-only">{tr('برگشت به این بخش', 'Back to this section')}</span>
                  </button>
                )}

                {/* Back Button (mobile + desktop) */}
                {!isSimpleShell && canGoBack && onGoBack && (
                  <button
                    type="button"
                    onClick={onGoBack}
                    aria-label={tr('برگشت', 'Back')}
                    className="h-9 px-2.5 xl:px-3 rounded-full glass-pill hover:bg-[var(--bg-surface-muted)] flex items-center justify-center gap-1.5 shrink-0 cursor-pointer text-xs font-medium text-[var(--text-primary)] transition-colors"
                  >
                    {isEn ? <ArrowLeft className="w-3.5 h-3.5" /> : <ArrowRight className="w-3.5 h-3.5" />}
                    <span className="hidden xl:inline">{tr('برگشت', 'Back')}</span>
                  </button>
                )}

                {/* New task: the work centre opens with its new-task sheet. */}
                {canOpenNewTask && (
                  <button
                    type="button"
                    onClick={() => {
                      requestNewTask();
                      handleNavClick('work_center', 'inbox');
                    }}
                    aria-label={tr('تسک جدید', 'New task')}
                    className="hidden md:inline-flex h-10 ps-3 pe-4 rounded-full items-center gap-1.5 shrink-0 cursor-pointer text-[13px] font-semibold whitespace-nowrap header-new-task"
                  >
                    <Plus className="w-4 h-4" strokeWidth={2.25} aria-hidden="true" />
                    <span className="hidden lg:inline">{tr('تسک جدید', 'New task')}</span>
                  </button>
                )}

                {/* Refined iOS-style Segmented Simple / Pro Toggle */}
                <button
                  type="button"
                  onClick={handleToggleUiMode}
                  aria-label={
                    activeUiMode === 'simple'
                      ? tr('تغییر به نمای حرفه‌ای', 'Switch to Pro view')
                      : tr('تغییر به نمای ساده', 'Switch to Simple view')
                  }
                  title={
                    activeUiMode === 'simple'
                      ? tr('حالت ساده فعال است — کلیک برای حرفه‌ای', 'Simple mode active — click for Pro')
                      : tr('حالت حرفه‌ای فعال است — کلیک برای ساده', 'Pro mode active — click for Simple')
                  }
                  className="hidden md:inline-flex h-10 p-1 rounded-full glass-pill items-center gap-0.5 text-[12px] font-medium shrink-0 cursor-pointer transition-colors"
                >
                  <span
                    className={`px-3 py-1.5 rounded-full transition-colors ${
                      activeUiMode === 'simple'
                        ? 'bg-[var(--text-primary)] text-[var(--bg-surface-solid)] shadow-xs'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    {tr('ساده', 'Simple')}
                  </span>
                  <span
                    className={`px-3 py-1.5 rounded-full transition-colors ${
                      activeUiMode === 'pro'
                        ? 'bg-[var(--text-primary)] text-[var(--bg-surface-solid)] shadow-xs'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    {tr('حرفه‌ای', 'Pro')}
                  </span>
                </button>
              </div>

              {/* CENTER: the island's slot. On a desk the island renders into it (one capsule: status, search,
                  this page's figure and action). Phones and Simple mode keep the island at the bottom. */}
              <div className="flex-1 min-w-0 flex justify-center">
                <div aria-hidden="true" className="hidden 2xl:block w-full max-w-[600px] min-w-0" />
              </div>

              {/* LEFT (RTL end): Quiet Utility Controls Pill + Notifications */}
              <div className="flex items-center gap-1.5 shrink-0 2xl:justify-self-end">
                <div className="hidden md:flex items-center gap-0.5 glass-pill rounded-full h-10 px-1">
                  {/* Commands and quick create (the island's create panel) */}
                  <button
                    type="button"
                    onClick={() => requestIslandOpen('create')}
                    aria-label={tr('فرمان‌ها و ایجاد سریع', 'Commands and quick create')}
                    aria-keyshortcuts="Control+N"
                    title={tr('فرمان‌ها و ایجاد سریع (Ctrl+N)', 'Commands and quick create (Ctrl+N)')}
                    className="w-8 h-8 rounded-full hover:bg-[var(--bg-surface-muted)] flex items-center justify-center shrink-0 cursor-pointer text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                  >
                    <Command className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
                  </button>

                  {/* Language Switch (FA/EN) */}
                  {onToggleLanguage && (
                    <button
                      type="button"
                      onClick={onToggleLanguage}
                      aria-label={tr('تغییر زبان رابط کاربری', 'Toggle interface language')}
                      title={isEn ? 'فارسی' : 'English'}
                      className="h-8 px-2 rounded-full hover:bg-[var(--bg-surface-muted)] flex items-center gap-1 shrink-0 cursor-pointer text-[12px] font-bold text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                    >
                      <Languages className="w-3.5 h-3.5" />
                      <span className="hidden xl:inline">{isEn ? 'FA' : 'EN'}</span>
                    </button>
                  )}

                  {/* Help & Shortcuts Popover */}
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setHelpOpen((v) => !v)}
                      aria-label={tr('راهنما و کلیدهای میانبر', 'Help & keyboard shortcuts')}
                      title={tr('راهنما و کلیدهای میانبر', 'Help & keyboard shortcuts')}
                      className="w-8 h-8 rounded-full hover:bg-[var(--bg-surface-muted)] flex items-center justify-center shrink-0 cursor-pointer text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                    >
                      <HelpCircle className="w-4 h-4" />
                    </button>
                    {helpOpen && (
                      <div className="absolute end-0 mt-2.5 w-72 rounded-2xl frosted-surface border border-[var(--border-hairline)] shadow-2xl p-4 text-xs space-y-2.5 z-50">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-[var(--text-primary)]">
                            {tr('کلیدهای میانبر', 'Keyboard Shortcuts')}
                          </span>
                          <button
                            type="button"
                            onClick={() => setHelpOpen(false)}
                            aria-label={tr('بستن راهنما', 'Close help')}
                            className="text-[var(--text-secondary)] cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div className="space-y-1.5 text-[var(--text-secondary)] tabular-nums">
                          <div className="flex justify-between">
                            <span>{tr('جست‌وجو و فرمان', 'Search and commands')}</span>
                            <kbd className="font-semibold text-[var(--text-primary)] px-1.5 py-0.5 rounded bg-[var(--bg-surface-muted)]">/ · Ctrl + K</kbd>
                          </div>
                          <div className="flex justify-between">
                            <span>{tr('گفتگو با بریس', 'Ask Beris')}</span>
                            <kbd className="font-semibold text-[var(--text-primary)] px-1.5 py-0.5 rounded bg-[var(--bg-surface-muted)]">Ctrl + J</kbd>
                          </div>
                          <div className="flex justify-between">
                            <span>{tr('ایجاد سریع', 'Quick Create')}</span>
                            <kbd className="font-semibold text-[var(--text-primary)] px-1.5 py-0.5 rounded bg-[var(--bg-surface-muted)]">Ctrl + N</kbd>
                          </div>
                          <div className="flex justify-between">
                            <span>{tr('بستن پنل‌ها', 'Close overlays')}</span>
                            <kbd className="font-semibold text-[var(--text-primary)] px-1.5 py-0.5 rounded bg-[var(--bg-surface-muted)]">Esc</kbd>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Mobile Profile & Context Sheet Trigger */}
                <button
                  type="button"
                  onClick={() => setMobileProfileOpen(true)}
                  aria-label={tr('پروفایل، نقش و تنظیمات سریع', 'Profile, role & quick settings')}
                  className={`${isSimpleShell ? '' : 'md:hidden'} w-10 h-10 rounded-full glass-pill hover:bg-[var(--bg-surface-muted)] flex items-center justify-center shrink-0 cursor-pointer text-[var(--text-primary)]`}
                >
                  <User className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Quiet desktop context bar: active breadcrumb + warehouse selector + AI Authority Contract */}
            <div
              hidden={isSimpleShell && simpleHubOpen && ctx.activeWarehouseId === 'all'}
              className="hidden md:flex items-center justify-between gap-4 px-2 text-[12px] text-[var(--text-secondary)]"
            >
              <div className="flex items-center gap-2 min-w-0 truncate">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)] truncate">
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: activeRoleSwatch }}
                  />
                  <span className="truncate">
                    {pillarTitle && pillarTitle !== pageTitle ? `${pillarTitle} / ${pageTitle}` : pageTitle}
                  </span>
                </span>
                {!isSolo && shiftLabelFa && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1.5 shrink-0 tabular-nums">
                      <span
                        aria-hidden="true"
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${isInShift ? 'bg-[var(--status-success)]' : 'bg-[var(--status-warning)]'}`}
                      />
                      {shiftLabelFa}
                    </span>
                  </>
                )}
                {isOffline && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1 shrink-0 text-[var(--status-warning)]">
                      <WifiOff className="w-3 h-3" aria-hidden="true" />
                      {tr('آفلاین', 'Offline')}
                    </span>
                  </>
                )}
                {hasProvider && ctx.warehouses.length > 1 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <label className="inline-flex items-center gap-1 shrink-0">
                      <Warehouse className="w-3 h-3" />
                      <select
                        aria-label={tr('انتخاب انبار فعال', 'Select active warehouse')}
                        value={ctx.activeWarehouseId}
                        onChange={(e) => ctx.setActiveWarehouseId(e.target.value)}
                        className="bg-transparent text-[12px] text-[var(--text-primary)] focus:outline-none cursor-pointer"
                      >
                        <option value="all">{tr('همه انبارها', 'All warehouses')}</option>
                        {ctx.warehouses.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  </>
                )}
              </div>
            </div>

          </div>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-full h-6 header-soft-fade"
          />
        </header>

        {/* Scrollable Fluid Workspace Content (adapts cleanly from 1280px up to ultrawide 21:9) */}
        {/* Bottom padding follows the island's measured resting height (--island-clearance), so nothing is covered. */}
        <main className="relative z-0 flex-1 px-3.5 sm:px-6 lg:px-8 xl:px-10 2xl:px-12 pt-3 sm:pt-4 max-w-[1920px] w-full mx-auto min-w-0 pb-[var(--island-clearance,8rem)]">
          {children}
        </main>

        {/* The assistant dock owns deliberate input; the activity capsule is a separate status surface in the header. */}
        <BerisActivityCapsule
          businessId={activeBusinessId}
          userId={hasProvider ? (ctx.activeUser?.id ?? userName) : userName}
          idleLabel={isEn
            ? ({
                admin: 'Director desk',
                accountant: 'Accountant desk',
                buyer: 'Purchasing desk',
                warehouse: 'Warehouse desk',
                sales: 'Sales desk',
                hr: 'People operations desk',
                medical_plugin: 'Clinic workspace',
                restricted: 'Limited workspace',
              } as const)[activeRoleId]
            : (ROLE_WORKSPACES[activeRoleId]?.titleFa ?? 'میز کار بریس')}
          workspaceId={hasProvider ? ctx.activeWorkspaceId : null}
          warehouseId={hasProvider ? ctx.activeWarehouseId : null}
          isEn={isEn}
          capsuleEvent={capsuleEvent}
          backgroundTasks={backgroundTasks}
          grantedPermissions={grantedPermissions}
          commandBusy={commandBusy}
          isRecordingVoice={isRecordingVoice}
          onCancelCommand={onCancelCommand}
          isOffline={isOffline}
          pendingQueueCount={pendingQueueCount}
          liveActivity={liveActivity}
          onAction={onCapsuleAction}
          onDismiss={onDismissCapsuleEvent}
          onOpenTarget={openCapsuleTarget}
          onUndoInvoice={onUndoInvoice}
        />
        <BerisDock
          isEn={isEn}
          sidebarCollapsed={railCollapsed}
          noRail={isSimpleShell}
          tabsPersistent={isSimpleShell}
          pageContext={pageContext}
          onBackToTop={() => window.scrollTo({ top: 0, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })}
          showPageShortcut={!isSimpleShell}
          roleId={activeRoleId}
          navPermissions={navPermissions}
          enabledModules={ctx.enabledModules}
          allowedPillars={hasProvider ? ctx.activeWorkspaceDef?.allowedPillars : undefined}
          teamShape={ctx.teamShape}
          activePillar={activePillar}
          activeSubTarget={activeSubTarget}
          authToken={authToken}
          businessId={activeBusinessId}
          userId={hasProvider ? ctx.activeUser?.id : userName}
          onSearchQueryChange={onSearchQueryChange}
          onOpenSearchResult={(item) => setSelectedSearchResult(item)}
          onNavigate={handleNavClick}
          onCreateAction={onCreateAction}
          onRunAiPrompt={onRunQuickAiPrompt}
          canCreate={canCreateAny}
          onAsk={onSubmitCommand}
          classifyIntent={detectCommandIntent}
          assistantThread={assistantThread}
          conversationOpen={inlineConversationOpen}
          onOpenConversation={onOpenAiConversation ?? onOpenContextualAi}
          onCloseConversation={onCloseAiConversation}
          commandBusy={commandBusy}
          onCancelCommand={onCancelCommand}
          isRecordingVoice={isRecordingVoice}
          onToggleVoice={onToggleVoice}
          onTriggerScanCamera={onTriggerScanCamera}
          onTriggerUploadFile={onTriggerUploadFile ?? onTriggerScanCamera}
          liveActivity={liveActivity}
          onUndoInvoice={onUndoInvoice}
          onDismissLiveActivity={onDismissLiveActivity}
          capsuleEvent={capsuleEvent}
          backgroundTasks={backgroundTasks}
          grantedPermissions={grantedPermissions}
          onCapsuleAction={onCapsuleAction}
          onDismissCapsuleEvent={onDismissCapsuleEvent}
          isOffline={isOffline}
          pendingQueueCount={pendingQueueCount}
          approvalCount={effectiveWorkBadge}
          notificationCount={notificationCount}
          notifications={notifications}
          notificationError={notificationError}
          onMarkNotificationRead={onMarkNotificationRead}
          attentionQueues={attentionQueues}
          onAttentionOpenChange={(open) => (open ? onOpenNotifications?.() : onCloseNotifications?.())}
          mobileTabs={
            isSimpleShell ? (
              <SimpleTabBar tabs={simpleTabs} active={simpleTab} isEn={isEn} onSelect={selectSimpleTab} />
            ) : (
            /* Role-adaptive mobile tab bar: part of the island surface on phones. */
            <nav
              aria-label={tr('ناوبری پایین موبایل', 'Mobile bottom navigation')}
              className="md:hidden h-[56px] grid grid-cols-4 items-center gap-1"
            >
              {visibleMobileTabs.map((tab) => {
                const Icon = tab.icon;
                const active = tab.subTarget
                  ? activePillar === tab.pillar && activeSubTarget === tab.subTarget
                  : activePillar === tab.pillar;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => handleNavClick(tab.pillar, tab.subTarget)}
                    className={`island-press min-h-[48px] rounded-[20px] flex flex-col items-center justify-center gap-0.5 text-[12px] font-medium relative cursor-pointer ${
                      active
                        ? 'bg-[var(--island-fill-active)] text-[var(--island-fg)] font-semibold'
                        : 'text-[var(--island-fg-muted)]'
                    }`}
                  >
                    <Icon className="w-[18px] h-[18px]" strokeWidth={1.75} />
                    <span className="truncate max-w-full px-1">{tab.label}</span>
                    {(tab.badge ?? 0) > 0 && !active && (
                      <span className="absolute top-1 end-3 text-[12px] font-semibold text-[var(--island-gold)] tabular-nums">
                        {fmtNum(tab.badge!)}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
            )
          }
        />
      </div>

      {/* Mobile Field Drawer: only the role's essential, permission-checked destinations. */}
      {renderMobileDrawer && (
      <GlassSheet
        open={mobileDrawerOpen}
        title={isLtr ? 'Quick actions' : 'عملیات سریع'}
        subtitle={businessName}
        onClose={() => setMobileDrawerOpen(false)}
        maxWidthClass="max-w-[360px]"
      >
        <nav className="space-y-3" aria-label={tr('منوی عملیات سریع', 'Quick operations menu')}>
          <p className="px-1 text-[12px] leading-relaxed text-[var(--text-secondary)]">
            {tr('فقط مسیرهای اصلی و مجاز نقش شما در موبایل نمایش داده می‌شود.', 'Only essential, permitted destinations for your role are shown on mobile.')}
          </p>
          <div className="grid grid-cols-1 gap-2">
            {visibleMobileTabs.map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => handleNavClick(tab.pillar, tab.subTarget)}
                  className="w-full min-h-[56px] px-3.5 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)] flex items-center justify-between gap-3 text-start cursor-pointer"
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <span className="w-9 h-9 rounded-xl bg-[var(--bg-surface-muted)] flex items-center justify-center shrink-0">
                      <Icon className="w-4 h-4" />
                    </span>
                    <span className="text-sm font-semibold truncate">{tab.label}</span>
                  </span>
                  {(tab.badge ?? 0) > 0 && (
                    <span className="text-xs font-bold tabular-nums text-[var(--brand-gold)]">{fmtNum(tab.badge!)}</span>
                  )}
                </button>
              );
            })}
          </div>
        </nav>
      </GlassSheet>
      )}

      {/* Mobile Profile, Business & Role Context Sheet */}
      {renderMobileProfile && (
      <GlassSheet
        open={mobileProfileOpen}
        title={userName}
        subtitle={isSolo ? businessName : `${businessName} · ${shiftLabelFa}`}
        onClose={() => setMobileProfileOpen(false)}
        maxWidthClass="max-w-[420px]"
      >
        <div className="space-y-4">
          {/* Simple / Pro: the same switch as the header, reachable on a phone. */}
          <div
            role="group"
            aria-label={tr('حالت نمایش', 'Display mode')}
            className="grid grid-cols-2 gap-1 p-1 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
          >
            {(['simple', 'pro'] as const).map((modeOption) => (
              <button
                key={modeOption}
                type="button"
                aria-pressed={activeUiMode === modeOption}
                onClick={() => {
                  if (activeUiMode !== modeOption) handleToggleUiMode();
                }}
                className={`min-h-[44px] rounded-xl text-[13px] font-semibold cursor-pointer transition-colors ${
                  activeUiMode === modeOption
                    ? 'bg-[var(--bg-surface-solid)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                {modeOption === 'simple' ? tr('نمای ساده', 'Simple view') : tr('نمای حرفه‌ای', 'Pro view')}
              </button>
            ))}
          </div>

          <div className="md:hidden rounded-2xl border border-[var(--brand-primary)]/20 bg-[var(--brand-primary-soft)]/55 p-3.5">
            <div className="text-xs font-bold text-[var(--brand-primary)]">
              {tr('محیط میدانی موبایل', 'Mobile field workspace')}
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-[var(--text-secondary)]">
              {tr('در موبایل، بریس روی عملیات اصلی نقش شما تمرکز می‌کند. امکانات حرفه‌ای و مدیریتی از نسخه دسکتاپ در دسترس‌اند.', 'On mobile, Beris focuses on your role’s essential actions. Full professional and management tools remain available on desktop.')}
            </p>
          </div>
          {/* The workspace switcher lives in the sidebar, which Simple mode does not have. */}
          {isSimpleShell && !isSolo && (
            <WorkspaceSwitcher darkMode={darkMode} isEn={isEn} onSelectWorkspace={handleNavClick} />
          )}

          {/* Connection status */}
          <div className="flex items-center justify-between text-xs p-3 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]">
            <span className="text-[var(--text-secondary)]">{tr('وضعیت اتصال', 'Connection')}</span>
            <span className="inline-flex items-center gap-1.5 font-semibold">
              {isOffline ? (
                <>
                  <WifiOff className="w-3.5 h-3.5 text-[var(--status-warning)]" />
                  <span>
                    {tr('آفلاین', 'Offline')}
                    {pendingQueueCount > 0 ? ` (${fmtNum(pendingQueueCount)} ${tr('در صف', 'queued')})` : ''}
                  </span>
                </>
              ) : (
                <>
                  <Wifi className="w-3.5 h-3.5 text-[var(--status-success)]" />
                  <span>{tr('آنلاین و همگام', 'Online & Synced')}</span>
                </>
              )}
            </span>
          </div>

          {/* Role Switcher (only enabled when allowed by demoUnlocked guard) */}
          {canSwitchRole && (
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-[var(--text-secondary)]">
                {tr('میز کار نقش فعال', 'Active Role Workspace')}
              </div>
              <div className="space-y-3">
                {ROLE_SELECTOR_GROUPS.map((group) => (
                  <section key={group.id} className="space-y-1.5">
                    <h3 className="px-1 text-[12px] font-semibold text-[var(--text-secondary)]">
                      {isEn ? group.labelEn : group.labelFa}
                    </h3>
                    <div className="grid grid-cols-1 gap-1.5">
                      {group.roles.map((rid) => {
                        const selected = rid === activeRoleId;
                        return (
                          <button
                            key={rid}
                            type="button"
                            onClick={() => {
                              setMobileProfileOpen(false);
                              onSwitchRole(rid);
                            }}
                            className={`min-h-[44px] px-3.5 rounded-2xl text-xs font-medium flex items-center justify-between border cursor-pointer ${
                              selected
                                ? 'bg-[var(--brand-primary-soft)] border-[var(--brand-primary)]/40 text-[var(--brand-primary)] font-semibold'
                                : 'bg-[var(--bg-canvas)] border-[var(--border-hairline)] text-[var(--text-primary)]'
                            }`}
                          >
                            <span>{ROLE_WORKSPACES[rid].titleFa}</span>
                            {selected && <Check className="w-4 h-4 shrink-0" />}
                          </button>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            </div>
          )}

          {/* Business Switcher */}
          {businesses.length > 1 && (
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-[var(--text-secondary)]">
                {tr('کسب‌وکار فعال', 'Active Business')}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {businesses.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => {
                      setMobileProfileOpen(false);
                      onSwitchBusiness(b.id);
                    }}
                    className={`min-h-[38px] px-3 rounded-full text-xs border cursor-pointer ${
                      b.id === activeBusinessId
                        ? 'bg-[var(--brand-primary)] text-white border-[var(--brand-primary)] font-semibold'
                        : 'bg-[var(--bg-canvas)] border-[var(--border-hairline)] text-[var(--text-secondary)]'
                    }`}
                  >
                    {b.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Theme, Language & Full Directory */}
          <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[var(--border-hairline)]">
            <button
              type="button"
              onClick={onToggleDarkMode}
              className="min-h-[44px] rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              <span>{darkMode ? tr('حالت روشن', 'Light Mode') : tr('حالت تیره', 'Dark Mode')}</span>
            </button>
            {onToggleLanguage && (
              <button
                type="button"
                onClick={() => {
                  setMobileProfileOpen(false);
                  onToggleLanguage();
                }}
                className="min-h-[44px] rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Languages className="w-4 h-4" />
                <span>{language === 'fa' ? 'English' : 'فارسی'}</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              setMobileProfileOpen(false);
              setPersonalizeOpen(true);
            }}
            className="w-full min-h-[44px] rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Palette className="w-4 h-4 text-[var(--brand-primary)]" />
            <span>{tr('شخصی‌سازی رنگ محیط و بخش‌های منو', 'Personalize colors & sections')}</span>
          </button>

          {navPermissions.has('view_settings') && (
          <button
            type="button"
            onClick={() => {
              setMobileProfileOpen(false);
              onSelectPillar('system_admin', 'settings');
            }}
            className="w-full min-h-[44px] rounded-2xl bg-[var(--brand-primary-soft)] text-[var(--brand-primary)] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Settings className="w-4 h-4" />
            <span>{tr('مدیریت سیستم، افزونه‌ها و تنظیمات', 'System Admin, Extensions & Settings')}</span>
          </button>
          )}
        </div>
      </GlassSheet>
      )}

      {/* Appearance & Navigation Personalization Sheet */}
      <PersonalizeSheet
        open={personalizeOpen}
        onClose={() => setPersonalizeOpen(false)}
        darkMode={darkMode}
        isEn={isEn}
      />

      <UniversalContextInspector
        item={selectedSearchResult}
        isEn={isEn}
        onClose={() => setSelectedSearchResult(null)}
        onOpenRecord={(item) => {
          setSelectedSearchResult(null);
          if (onOpenSearchResult) onOpenSearchResult(item);
          else handleNavClick(item.pillar, item.subTarget);
        }}
        onAskAboutRecord={(item) => {
          const prompt = [
            'فقط تحلیل و توضیح انجام بده؛ هیچ تغییری در اطلاعات ثبت نکن.',
            'بر اساس اطلاعات مجاز موجود، این رکورد را بررسی کن و هر داده ناموجود را صریح اعلام کن.',
            `نوع رکورد: ${item.categoryLabelFa}`,
            `عنوان: ${item.title}`,
            `شناسه رکورد: ${item.recordId}`,
            `توضیح: ${item.subtitle}`,
            `اطلاعات تکمیلی: ${item.meta ?? 'در نتیجه جست‌وجو موجود نیست'}`,
          ].join('\n');
          setSelectedSearchResult(null);
          onSubmitCommand(prompt);
        }}
      />
    </div>
  );
}
