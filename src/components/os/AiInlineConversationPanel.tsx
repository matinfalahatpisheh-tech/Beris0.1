import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock3,
  FileText,
  History,
  Loader2,
  Plus,
  Sparkles,
  X,
} from 'lucide-react';
import type { AgentDraftPreview } from '../AssistantWorkspaceView.tsx';
import { ReplyEvidence } from '../assistant/ReplyEvidence.tsx';
import { scrollThreadToLatest } from '../assistant/threadScroll.ts';
import {
  type AgentFigureCaution,
  type AgentReplyPart,
  readFigureCaution,
  readReplyParts,
} from '../../engine/assistantReply.ts';
import { assistantToolLabels } from '../../lib/assistantToolLabels.ts';
import { roundHalfUp } from '../../engine/money.ts';
import { useI18n } from '../../i18n/index.tsx';
import { safeReadJson } from '../../lib/http.ts';
import type { NavSection } from '../../types/workspace.ts';
import type { OsPillarId } from '../OsShellLayout.tsx';

interface AssistantStatus {
  mode: 'online' | 'local';
  model: string;
  attemptedModel?: string;
  fallbackUsed: boolean;
  reason?: string;
}

interface InlineSuggestion {
  label: string;
  targetSection: NavSection;
  targetSubTab?: string;
}

interface InlineMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  providerName?: string;
  toolsUsed?: string[];
  suggestedActions?: InlineSuggestion[];
  preparedDraft?: AgentDraftPreview;
  /** Table, bars and source documents the server's tools built for this answer. */
  evidence?: AgentReplyPart[];
  /** Figures in the model's wording that the recorded data does not hold. */
  figureCaution?: AgentFigureCaution | null;
  processingMs?: number;
}

interface ConversationSummary {
  id: string;
  title: string;
  createdAtIso: string;
  updatedAtIso: string;
  messageCount: number;
  lastMessage: string;
}

interface PersistedConversation {
  id: string;
  title: string;
  messages: Array<{
    id: string;
    role: 'user' | 'assistant';
    content: string;
    providerName?: string;
    suggestedActions?: InlineSuggestion[];
    responseMetadata?: Record<string, unknown>;
    createdAtIso: string;
  }>;
}

interface AiInlineConversationPanelProps {
  open: boolean;
  queuedQuestion: { id: string; text: string } | null;
  onQuestionConsumed: (id: string) => void;
  token: string;
  businessId: string;
  aiProviderMode: 'beris' | 'local';
  lang: 'fa' | 'en';
  activeWorkspace: string;
  activeSubTab?: string;
  onAiStatusChange: (status: AssistantStatus) => void;
  onAssistantBusyChange: (busy: boolean) => void;
  onSaveDraftFromAgent: (draft: AgentDraftPreview, confirmNow: boolean) => Promise<void>;
  onNavigate: (section: NavSection, subTab?: string) => void;
  onNavigateHub: (pillar: OsPillarId, subTarget?: string) => void;
  onTriggerScan: () => void;
  onOpenHistoricalDocuments?: () => void;
  onRefreshWorkspace: () => Promise<void>;
  onOpenFullAssistant: () => void;
  onClose: () => void;
  /** Render inside the bottom island panel (no own position, material or grabber). */
  embedded?: boolean;
}

/**
 * Integer-Rial line total for display. AI drafts may carry fractional quantities
 * (up to 3 decimals), so the product is rounded half-up with the engine helper.
 */
function lineTotalRial(qty: number, unitPriceRial: number): number {
  const scaledQty = Math.round(Number(qty) * 1000);
  const unit = Math.round(Number(unitPriceRial));
  const numerator = scaledQty * unit;
  if (!Number.isSafeInteger(numerator)) return 0;
  return roundHalfUp(numerator, 1000);
}

function mapConversationMessages(conversation: PersistedConversation): InlineMessage[] {
  return conversation.messages.map((message) => {
    const metadata = message.responseMetadata ?? {};
    return {
      id: message.id,
      role: message.role,
      text: message.content,
      providerName: message.providerName,
      suggestedActions: message.suggestedActions ?? [],
      toolsUsed: Array.isArray(metadata.toolsUsed)
        ? metadata.toolsUsed.filter((item): item is string => typeof item === 'string').slice(0, 20)
        : [],
      preparedDraft:
        metadata.preparedDraft && typeof metadata.preparedDraft === 'object'
          ? metadata.preparedDraft as AgentDraftPreview
          : undefined,
      evidence: readReplyParts(metadata.evidence),
      figureCaution: readFigureCaution(metadata.figureCaution),
      processingMs: typeof metadata.processingMs === 'number' ? metadata.processingMs : undefined,
    };
  });
}

export function AiInlineConversationPanel({
  open,
  queuedQuestion,
  onQuestionConsumed,
  token,
  businessId,
  aiProviderMode,
  lang,
  activeWorkspace,
  activeSubTab,
  onAiStatusChange,
  onAssistantBusyChange,
  onSaveDraftFromAgent,
  onNavigate,
  onNavigateHub,
  onTriggerScan,
  onOpenHistoricalDocuments,
  onRefreshWorkspace,
  onOpenFullAssistant,
  onClose,
  embedded = false,
}: AiInlineConversationPanelProps) {
  const { t, formatMoney, formatDate, formatNum } = useI18n();
  const isEn = lang === 'en';
  const [messages, setMessages] = useState<InlineMessage[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [conversationTitle, setConversationTitle] = useState('');
  const [loadingConversation, setLoadingConversation] = useState(false);
  const [busy, setBusy] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [historyItems, setHistoryItems] = useState<ConversationSummary[]>([]);
  const [historyQuery, setHistoryQuery] = useState('');
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savingDraftId, setSavingDraftId] = useState<string | null>(null);
  const handledQuestionRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const busyRef = useRef(false);
  const loadedScopeRef = useRef<string | null>(null);
  const conversationHydratingRef = useRef(true);

  /** A source document is opened where its list is; the panel steps aside, as it does for a suggested screen. */
  const openSourceList = useCallback((section: string, subTab?: string) => {
    onNavigate(section as NavSection, subTab);
    onClose();
  }, [onNavigate, onClose]);

  const welcomeMessage = useCallback((): InlineMessage => ({
    id: 'beris-inline-welcome',
    role: 'assistant',
    text: t(
      'سلام. درخواستت را همین‌جا بنویس؛ پاسخ، نتیجهٔ بررسی و پیش‌نویس‌ها در همین گفتگو نمایش داده می‌شوند. برای ثبت قطعی سند، تأیید انسانی لازم است.',
      'Hello. Ask here and I will show the answer, analysis and any prepared draft in this thread. Human approval is required before final posting.'
    ),
  }), [t]);

  // One controller per business/user scope: aborted on unmount and when the scope changes,
  // so a late response can never be appended to another thread.
  const scopeControllerRef = useRef<AbortController | null>(null);
  const historyOpenRef = useRef(false);
  const onAssistantBusyChangeRef = useRef(onAssistantBusyChange);
  useEffect(() => {
    historyOpenRef.current = historyOpen;
    onAssistantBusyChangeRef.current = onAssistantBusyChange;
  });
  const getScopeSignal = useCallback((): AbortSignal => {
    if (!scopeControllerRef.current || scopeControllerRef.current.signal.aborted) {
      scopeControllerRef.current = new AbortController();
    }
    return scopeControllerRef.current.signal;
  }, []);
  useEffect(() => () => {
    scopeControllerRef.current?.abort();
    scopeControllerRef.current = null;
    if (busyRef.current) {
      busyRef.current = false;
      setBusy(false);
      onAssistantBusyChangeRef.current(false);
    }
  }, [businessId, token]);

  const loadHistory = useCallback(async () => {
    if (!token) return;
    const signal = getScopeSignal();
    setLoadingHistory(true);
    try {
      const response = await fetch('/api/ai/advisor/conversations?limit=30', {
        headers: { Authorization: 'Bearer ' + token },
        signal,
      });
      const data = await safeReadJson<{ conversations: ConversationSummary[] }>(
        response,
        t('تاریخچه گفتگو بارگذاری نشد.', 'Conversation history could not be loaded.')
      );
      if (signal.aborted) return;
      setHistoryItems(data.conversations ?? []);
    } catch (err) {
      if (signal.aborted || (err as { name?: string })?.name === 'AbortError') return;
      setError(err instanceof Error ? err.message : t('خطا در بارگذاری تاریخچه.', 'Could not load history.'));
    } finally {
      if (!signal.aborted) setLoadingHistory(false);
    }
  }, [token, t, getScopeSignal]);

  const loadHistoryRef = useRef(loadHistory);
  useEffect(() => {
    loadHistoryRef.current = loadHistory;
  });
  // History is fetched only while its panel is open.
  useEffect(() => {
    if (open && historyOpen) void loadHistoryRef.current();
  }, [open, historyOpen, businessId, token]);

  const sendQuestion = useCallback(async (rawQuestion: string) => {
    const question = rawQuestion.trim();
    if (!question || !token || busyRef.current) return;

    const signal = getScopeSignal();
    busyRef.current = true;
    setBusy(true);
    onAssistantBusyChange(true);
    setError(null);
    setHistoryOpen(false);
    setExpanded(false);
    setMessages((current) => current.concat([{
      id: 'user_' + Date.now(),
      role: 'user',
      text: question,
    }]));

    const requestId = 'beris_inline_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);
    try {
      const response = await fetch('/api/ai/advisor', {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + token,
        },
        body: JSON.stringify({
          question,
          conversationId,
          requestId,
          uiContext: {
            activeWorkspace: activeWorkspace.slice(0, 60),
            activeSubTab: activeSubTab?.slice(0, 60),
          },
          providerMode: aiProviderMode,
          lang,
        }),
      });
      const data = await safeReadJson<{
        conversationId: string;
        answer: {
          providerName: string;
          reply: string;
          suggestedActions?: InlineSuggestion[];
        };
        aiStatus?: AssistantStatus;
        toolsUsed?: string[];
        preparedDraft?: AgentDraftPreview;
        evidence?: unknown;
        figureCaution?: unknown;
        memorySaved?: unknown;
        processingMs?: number;
      }>(response, t('پاسخ دستیار دریافت نشد.', 'The assistant response could not be loaded.'));

      if (signal.aborted) return;
      setConversationId(data.conversationId);
      // Keep the header calm and generic; the user's question already appears in the thread.
      if (data.aiStatus) onAiStatusChange(data.aiStatus);
      setMessages((current) => current.concat([{
        id: 'assistant_' + Date.now(),
        role: 'assistant',
        text: data.answer.reply,
        providerName: data.answer.providerName,
        suggestedActions: data.answer.suggestedActions ?? [],
        toolsUsed: data.toolsUsed ?? [],
        preparedDraft: data.preparedDraft,
        evidence: readReplyParts(data.evidence),
        figureCaution: readFigureCaution(data.figureCaution),
        processingMs: data.processingMs,
      }]));
      if (data.memorySaved) await onRefreshWorkspace();
      if (historyOpenRef.current) void loadHistory();
    } catch (err) {
      if (signal.aborted || (err as { name?: string })?.name === 'AbortError') return;
      const message = err instanceof Error ? err.message : t('ارتباط با دستیار ناموفق بود.', 'Could not contact the assistant.');
      setError(message);
      setMessages((current) => current.concat([{
        id: 'assistant_error_' + Date.now(),
        role: 'assistant',
        text: message,
      }]));
    } finally {
      // An aborted request belongs to a scope that was already torn down (busy was reset there).
      if (!signal.aborted) {
        busyRef.current = false;
        setBusy(false);
        onAssistantBusyChange(false);
      }
    }
  }, [
    token,
    conversationId,
    activeWorkspace,
    activeSubTab,
    aiProviderMode,
    lang,
    onAiStatusChange,
    onAssistantBusyChange,
    onRefreshWorkspace,
    loadHistory,
    getScopeSignal,
    t,
  ]);

  const openConversation = useCallback(async (id: string) => {
    if (!token || busyRef.current) return;
    const signal = getScopeSignal();
    setLoadingConversation(true);
    setError(null);
    try {
      const response = await fetch('/api/ai/advisor/conversations/' + encodeURIComponent(id), {
        headers: { Authorization: 'Bearer ' + token },
        signal,
      });
      const data = await safeReadJson<{ conversation: PersistedConversation }>(
        response,
        t('بازیابی گفتگو ناموفق بود.', 'Could not open this conversation.')
      );
      if (signal.aborted) return;
      setConversationId(data.conversation.id);
      setConversationTitle(data.conversation.title);
      setMessages(mapConversationMessages(data.conversation));
      setHistoryOpen(false);
    } catch (err) {
      if (signal.aborted || (err as { name?: string })?.name === 'AbortError') return;
      setError(err instanceof Error ? err.message : t('بازیابی گفتگو ناموفق بود.', 'Could not open this conversation.'));
    } finally {
      if (!signal.aborted) setLoadingConversation(false);
    }
  }, [token, t, getScopeSignal]);

  const startNewConversation = useCallback(async () => {
    if (!token || busyRef.current) return;
    const signal = getScopeSignal();
    setLoadingConversation(true);
    setError(null);
    try {
      const response = await fetch('/api/ai/advisor/conversation', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token },
        signal,
      });
      const data = await safeReadJson<{ conversationId: string }>(
        response,
        t('ساخت گفتگوی تازه ناموفق بود.', 'Could not start a new conversation.')
      );
      if (signal.aborted) return;
      setConversationId(data.conversationId);
      setConversationTitle('');
      setMessages([welcomeMessage()]);
      setHistoryOpen(false);
    } catch (err) {
      if (signal.aborted || (err as { name?: string })?.name === 'AbortError') return;
      setError(err instanceof Error ? err.message : t('ساخت گفتگوی تازه ناموفق بود.', 'Could not start a new conversation.'));
    } finally {
      if (!signal.aborted) setLoadingConversation(false);
    }
  }, [token, t, welcomeMessage, getScopeSignal]);

  // Load the latest persistent conversation whenever the small surface is opened.
  useEffect(() => {
    if (!open || !token) return;
    if (loadedScopeRef.current === businessId) return;
    let active = true;
    const controller = new AbortController();
    conversationHydratingRef.current = true;
    setLoadingConversation(true);
    setError(null);
    fetch('/api/ai/advisor/conversation/latest', {
      headers: { Authorization: 'Bearer ' + token },
      signal: controller.signal,
    })
      .then((response) => safeReadJson<{ conversation: PersistedConversation | null }>(
        response,
        t('بازیابی گفتگوی قبلی ناموفق بود.', 'Could not load the previous conversation.')
      ))
      .then(({ conversation }) => {
        if (!active) return;
        loadedScopeRef.current = businessId;
        if (conversation?.messages?.length) {
          setConversationId(conversation.id);
          setConversationTitle(conversation.title);
          setMessages(mapConversationMessages(conversation));
        } else {
          setConversationId(conversation?.id ?? null);
          setConversationTitle('');
          setMessages([welcomeMessage()]);
        }
      })
      .catch((err) => {
        if (!active || (err instanceof DOMException && err.name === 'AbortError')) return;
        setError(err instanceof Error ? err.message : t('بازیابی گفتگو ناموفق بود.', 'Could not load the previous conversation.'));
        setMessages([welcomeMessage()]);
      })
      .finally(() => {
        if (active) {
          conversationHydratingRef.current = false;
          setLoadingConversation(false);
        }
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [open, token, businessId, welcomeMessage, t]);

  // Open the user request from the dock only after the latest thread is ready.
  useEffect(() => {
    if (!open || !queuedQuestion || conversationHydratingRef.current || loadingConversation || busy || !token) return;
    if (handledQuestionRef.current === queuedQuestion.id) return;
    handledQuestionRef.current = queuedQuestion.id;
    onQuestionConsumed(queuedQuestion.id);
    void sendQuestion(queuedQuestion.text);
  }, [open, queuedQuestion, loadingConversation, busy, token, onQuestionConsumed, sendQuestion]);

  useEffect(() => {
    if (!open) return;
    scrollThreadToLatest(scrollRef.current);
  }, [messages, busy, open, historyOpen, expanded]);

  const visibleMessages = expanded || historyOpen ? messages : messages.slice(-2);
  const lastUserMessage = [...messages].reverse().find((item) => item.role === 'user') ?? null;
  const lastAssistantMessage = [...messages].reverse().find((item) => item.role === 'assistant') ?? null;
  const isCompactSiri = !expanded && !historyOpen;

  const filteredHistory = historyItems.filter((item) => {
    const query = historyQuery.trim().toLocaleLowerCase();
    return !query || (item.title + ' ' + item.lastMessage).toLocaleLowerCase().includes(query);
  });

  const quickActions: Array<{
    label: string;
    prompt?: string;
    hub?: OsPillarId;
    subTarget?: string;
    scan?: boolean;
    historical?: boolean;
    settings?: string;
  }> = activeWorkspace === 'business_space' && activeSubTab === 'purchases'
    ? [
        { label: t('عکس فوری فاکتور خرید', 'Capture supplier invoice'), scan: true },
        { label: t('ساخت پیش‌نویس خرید', 'Prepare purchase draft'), prompt: t('برای خریدی که توضیح می‌دهم پیش‌نویس سند خرید بساز؛ فروشنده، کالا، تعداد و قیمت را از داده‌های معتبر تطبیق بده و هر مورد مبهم را سؤال کن.', 'Prepare a purchase draft from the details I provide. Match supplier, products, quantities and prices against verified records, and ask about anything unclear.') },
      ]
    : activeWorkspace === 'business_space' && activeSubTab === 'inventory'
      ? [
          { label: t('ثبت رسید کالا (GRN)', 'Post goods receipt (GRN)'), settings: 'enterprise' },
          { label: t('میز تحویل بین تیمی', 'Warehouse handoff desk'), hub: 'work_center', subTarget: 'pods' },
          { label: t('تحلیل کمبود و انقضا', 'Stock and expiry review'), prompt: t('موجودی زیر نقطه سفارش، بچ‌های نزدیک انقضا و اقلام دارای مغایرت را بر اساس داده قطعی انبار مرتب کن.', 'Review low-stock items, batches near expiry and stock discrepancies using verified inventory data.') },
        ]
      : activeWorkspace === 'business_space' && activeSubTab === 'sales'
        ? [
            { label: t('پیش‌فاکتور فروش', 'Prepare sales proforma'), prompt: t('برای مشتری و اقلامی که در ادامه می‌گویم پیش‌فاکتور فروش آماده کن؛ قبل از ساخت پیش‌نویس، نام مشتری و قیمت هر قلم را با اطلاعات بریس تطبیق بده.', 'Prepare a sales proforma for the customer and items I describe. Verify the customer and each item price against Beris before preparing the draft.') },
            { label: t('پیگیری مطالبات', 'Follow up receivables'), prompt: t('مشتریان بدهکار و مطالبات سررسیدگذشته را با اولویت پیگیری مرتب کن.', 'Prioritize overdue customer balances and receivables for follow-up.') },
          ]
        : activeWorkspace === 'business_space' && activeSubTab === 'accountant'
          ? [
              ...(onOpenHistoricalDocuments
                ? [{ label: t('بارگذاری دفاتر و اسناد برای تحلیل', 'Upload ledgers and documents'), historical: true }]
                : []),
              { label: t('بررسی مغایرت‌های مالی', 'Review financial discrepancies'), prompt: t('مغایرت‌های مالی، اسناد تکراری و موارد نیازمند تطبیق را با شواهد و مسیر سند گزارش کن؛ هیچ عددی را حدس نزن.', 'Review financial discrepancies, duplicate documents and reconciliation issues with evidence and source trace. Never guess any figures.') },
            ]
          : activeWorkspace === 'business_space' && activeSubTab === 'review'
            ? [
                { label: t('ارجاع سند خرید به انبار', 'Handoff purchase document to warehouse'), hub: 'work_center', subTarget: 'pods' },
                { label: t('بازبینی OCR و اسناد استخراج‌شده', 'Review OCR documents'), hub: 'work_center', subTarget: 'approvals' },
              ]
            : activeWorkspace === 'work_center' && activeSubTab === 'ocr'
              ? [
                { label: t('بازبینی اسناد استخراج‌شده', 'Review extracted documents'), hub: 'work_center', subTarget: 'approvals' },
                { label: t('ارجاع به انبار', 'Handoff to warehouse'), hub: 'work_center', subTarget: 'pods' },
              ]
            : [
                { label: t('خلاصه وضعیت امروز', 'Today’s business summary'), prompt: t('خلاصه وضعیت امروز کسب‌وکار، کارهای معوق و مهم‌ترین ریسک‌ها را با داده قطعی ارائه کن.', 'Summarize today’s business status, overdue work and key risks using verified data.') },
              ];

  const handleSaveDraft = async (message: InlineMessage, confirmNow: boolean) => {
    if (!message.preparedDraft || savingDraftId) return;
    setSavingDraftId(message.id);
    setError(null);
    try {
      await onSaveDraftFromAgent(message.preparedDraft, confirmNow);
      setMessages((current) => current.map((item) =>
        item.id === message.id ? { ...item, preparedDraft: undefined } : item
      ));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ذخیره پیش‌نویس ناموفق بود.', 'Could not save the draft.'));
    } finally {
      setSavingDraftId(null);
    }
  };

  if (!open) return null;

  return (
    <section
      data-testid="ai-inline-conversation"
      data-busy={busy ? 'true' : 'false'}
      data-mode={isCompactSiri ? 'siri' : historyOpen ? 'history' : 'chat'}
      role="region"
      aria-label={t('گفتگوی هوشمند بریس', 'Beris AI conversation')}
      className={
        embedded
          ? 'relative w-full text-[#f8fafc]'
          : 'ai-inline-panel fixed inset-x-3 z-[34] mx-auto w-auto rounded-[28px] border overflow-hidden ' +
            (expanded || historyOpen
              ? 'ai-inline-panel-expanded bottom-[calc(4.75rem+4.75rem+env(safe-area-inset-bottom))] md:bottom-[5.75rem] max-w-[780px]'
              : 'ai-inline-panel-compact bottom-[calc(4.75rem+4.75rem+env(safe-area-inset-bottom))] md:bottom-[5.75rem] max-w-[580px]')
      }
    >
      {!embedded && (
        <div aria-hidden="true" className="flex justify-center pt-2 pb-1">
          <span className="ai-sheet-grabber" />
        </div>
      )}
      <header className={'flex items-center justify-between gap-2 px-4 pb-2 border-b border-white/[0.07]' + (embedded ? ' pt-1' : '')}>
        <div className="flex items-center gap-2 min-w-0">
          <div className="min-w-0">
            <div className="text-[12px] font-semibold text-white/90">{t('دستیار بریس', 'Beris Assistant')}</div>
            <div className={'text-[12px] truncate ' + (busy ? 'ai-text-shimmer font-medium' : 'text-white/50')}>
              {busy
                ? t('در حال بررسی درخواست شما', 'Working on your request')
                : conversationTitle || t('پاسخ‌ها در همین گفتگو نمایش داده می‌شوند', 'Answers appear in this thread')}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              setHistoryOpen((current) => !current);
              setExpanded(true);
            }}
            aria-label={t('تاریخچه گفتگوها', 'Conversation history')}
            title={t('تاریخچه گفتگوها', 'Conversation history')}
            className={'w-7 h-7 rounded-full flex items-center justify-center cursor-pointer transition-colors ' + (historyOpen ? 'bg-white/18 text-white' : 'text-white/55 hover:text-white hover:bg-white/10')}
          >
            <History className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setHistoryOpen(false);
              setExpanded((current) => !current);
            }}
            aria-label={expanded ? t('جمع کردن گفتگو', 'Collapse conversation') : t('نمایش گفتگوی کامل', 'Expand conversation')}
            title={expanded ? t('جمع کردن گفتگو', 'Collapse conversation') : t('نمایش گفتگوی کامل', 'Expand conversation')}
            aria-expanded={expanded || historyOpen}
            className="w-7 h-7 rounded-full text-white/55 hover:text-white hover:bg-white/10 flex items-center justify-center cursor-pointer transition-colors"
          >
            {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => void startNewConversation()}
            aria-label={t('گفتگوی جدید', 'New conversation')}
            title={t('گفتگوی جدید', 'New conversation')}
            disabled={busy || loadingConversation}
            className="w-7 h-7 rounded-full text-white/55 hover:text-white hover:bg-white/10 flex items-center justify-center cursor-pointer transition-colors disabled:opacity-35"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onOpenFullAssistant}
            aria-label={t('باز کردن محیط کامل دستیار', 'Open full assistant workspace')}
            title={t('محیط کامل', 'Full view')}
            className="h-7 px-2 rounded-full text-white/55 hover:text-white hover:bg-white/10 items-center gap-1 text-[12px] font-medium cursor-pointer flex transition-colors"
          >
            <span className="hidden sm:inline">{t('محیط کامل', 'Full view')}</span>
            <ArrowUpLeft className="w-3 h-3" />
          </button>
          {/* Inside the island the panel's own close control is the island's. */}
          {!embedded && (
            <button
              type="button"
              onClick={onClose}
              aria-label={t('بستن گفتگو', 'Close conversation')}
              title={t('بستن گفتگو', 'Close conversation')}
              className="w-7 h-7 rounded-full text-white/55 hover:text-white hover:bg-white/10 flex items-center justify-center cursor-pointer transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </header>

      {historyOpen ? (
        <div className="ai-inline-history p-3.5 space-y-2.5" data-testid="ai-conversation-history">
          <input
            type="search"
            value={historyQuery}
            onChange={(event) => setHistoryQuery(event.target.value)}
            aria-label={t('جستجو در تاریخچه گفتگو', 'Search conversation history')}
            placeholder={t('جستجو در گفتگوهای قبلی…', 'Search previous conversations…')}
            className="w-full min-h-[38px] px-3.5 rounded-xl bg-white/[0.07] border border-white/10 text-xs text-white placeholder:text-white/45 outline-none focus:border-white/25"
          />
          {loadingHistory ? (
            <div className="py-6 flex items-center justify-center gap-2 text-xs text-white/60">
              <Loader2 className="w-4 h-4 animate-spin" />
              {t('در حال بارگذاری تاریخچه…', 'Loading history…')}
            </div>
          ) : filteredHistory.length === 0 ? (
            <p className="py-6 text-center text-xs text-white/55">{t('گفتگوی قبلی پیدا نشد.', 'No previous conversations found.')}</p>
          ) : (
            <div className="max-h-[min(42vh,340px)] overflow-y-auto space-y-1.5">
              {filteredHistory.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={loadingConversation || busy}
                  onClick={() => void openConversation(item.id)}
                  className={'w-full rounded-xl px-3.5 py-2.5 text-start border transition-colors cursor-pointer ' + (item.id === conversationId ? 'bg-white/12 border-white/20' : 'bg-white/[0.04] border-white/[0.06] hover:bg-white/[0.08]')}
                >
                  <span className="block text-xs font-semibold text-white/95 truncate">{item.title || t('گفتگوی بدون عنوان', 'Untitled conversation')}</span>
                  <span className="block mt-1 text-[12px] text-white/55 line-clamp-2">{item.lastMessage}</span>
                  <span className="mt-1.5 flex items-center justify-between gap-2 text-[12px] text-white/45">
                    <span>{formatDate(item.updatedAtIso)}</span>
                    <span>{isEn ? formatNum(item.messageCount) + ' messages' : formatNum(item.messageCount) + ' پیام'}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : isCompactSiri ? (
        /* Siri-style clean floating answer surface — click text area to expand into full chatbot mode */
        <div
          ref={scrollRef}
          onClick={(event) => {
            const target = event.target as HTMLElement | null;
            if (target?.closest('button, a, input, [data-testid="ai-prepared-draft"]')) return;
            setExpanded(true);
          }}
          className="ai-inline-thread overflow-y-auto max-h-[min(34dvh,270px)] px-5 py-4 space-y-2.5 cursor-pointer group"
          title={t('برای مشاهده گفتگوی کامل کلیک کنید', 'Click to expand full conversation')}
        >
          {loadingConversation ? (
            <div className="py-5 flex items-center justify-center gap-2 text-xs text-white/60">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              {t('در حال بازیابی گفتگوی قبلی…', 'Restoring your last conversation…')}
            </div>
          ) : (
            <>
              {lastUserMessage && (
                <p data-thread-message className="text-[12px] text-white/55 leading-relaxed whitespace-pre-wrap break-words">
                  {lastUserMessage.text}
                </p>
              )}
              {busy ? (
                <div className="flex items-center gap-2.5 py-1">
                  <span className="ai-dynamic-island-dot" />
                  <span className="text-[13px] font-medium ai-text-shimmer">
                    {t('در حال بررسی داده‌های مجاز و آماده‌سازی پاسخ…', 'Checking permitted data and preparing a response…')}
                  </span>
                </div>
              ) : lastAssistantMessage ? (
                <div className="space-y-2.5">
                  <div className="text-[14px] leading-[1.75] text-white/95 whitespace-pre-wrap break-words">
                    {lastAssistantMessage.text}
                  </div>
                  <ReplyEvidence
                    tone="island"
                    parts={lastAssistantMessage.evidence}
                    caution={lastAssistantMessage.figureCaution}
                    onOpen={openSourceList}
                  />
                  {(lastAssistantMessage.providerName || (lastAssistantMessage.toolsUsed && lastAssistantMessage.toolsUsed.length > 0)) && (
                    <div className="flex items-center flex-wrap gap-2 text-[12px] text-white/50">
                      {lastAssistantMessage.providerName && <span>{lastAssistantMessage.providerName}</span>}
                      {typeof lastAssistantMessage.processingMs === 'number' && (
                        <span className="inline-flex items-center gap-1 tabular-nums">
                          <Clock3 className="w-3 h-3" />
                          {(Math.round(lastAssistantMessage.processingMs / 100) / 10).toFixed(1)}s
                        </span>
                      )}
                      {assistantToolLabels(lastAssistantMessage.toolsUsed, lang).slice(0, 4).map((label) => (
                        <span key={label} className="px-2 py-0.5 rounded-full bg-white/[0.08] text-white/70 text-[12px]">{label}</span>
                      ))}
                    </div>
                  )}
                  {lastAssistantMessage.suggestedActions && lastAssistantMessage.suggestedActions.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-0.5">
                      {lastAssistantMessage.suggestedActions.map((action, index) => (
                        <button
                          key={lastAssistantMessage.id + '_action_' + index}
                          type="button"
                          onClick={() => {
                            onNavigate(action.targetSection, action.targetSubTab);
                            onClose();
                          }}
                          className="min-h-[30px] px-3 rounded-full bg-white/12 hover:bg-white/20 text-white text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
                        >
                          {action.label}
                          <ArrowUpLeft className="w-3 h-3" />
                        </button>
                      ))}
                    </div>
                  )}
                  {lastAssistantMessage.preparedDraft && (
                    <div className="mt-2 rounded-2xl border border-white/12 bg-white/[0.06] p-3 space-y-2.5" data-testid="ai-prepared-draft">
                      <div className="flex items-center gap-2 text-xs font-semibold text-white">
                        <FileText className="w-4 h-4 text-white/80" />
                        {lastAssistantMessage.preparedDraft.docKind === 'quote'
                          ? t('پیش‌نویس پیش‌فاکتور', 'Proforma draft')
                          : lastAssistantMessage.preparedDraft.docKind === 'order'
                            ? t('پیش‌نویس سفارش', 'Order draft')
                            : t('پیش‌نویس فاکتور', 'Invoice draft')}
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[12px] text-white/85">
                        <span className="truncate">{lastAssistantMessage.preparedDraft.partyName}</span>
                        <span className="font-bold tabular-nums">{formatMoney(lastAssistantMessage.preparedDraft.grandTotalRial)}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <button
                          type="button"
                          disabled={savingDraftId === lastAssistantMessage.id}
                          onClick={() => void handleSaveDraft(lastAssistantMessage, false)}
                          className="min-h-[32px] px-3.5 rounded-full bg-white text-[#0d0f14] text-[12px] font-semibold cursor-pointer disabled:opacity-50"
                        >
                          {savingDraftId === lastAssistantMessage.id ? t('در حال ذخیره…', 'Saving…') : t('ذخیره پیش‌نویس', 'Save draft')}
                        </button>
                        {lastAssistantMessage.preparedDraft.docKind === 'invoice' && (
                          <button
                            type="button"
                            disabled={savingDraftId === lastAssistantMessage.id}
                            onClick={() => void handleSaveDraft(lastAssistantMessage, true)}
                            className="min-h-[32px] px-3 rounded-full bg-white/12 hover:bg-white/20 text-white text-[12px] font-semibold cursor-pointer disabled:opacity-50"
                          >
                            <CheckCircle2 className="w-3 h-3 inline-block me-1" />
                            {t('تأیید و ثبت فاکتور', 'Confirm invoice')}
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              ) : null}
              <div className="pt-1 flex items-center justify-between text-[12px] text-white/40 group-hover:text-white/65 transition-colors">
                <span>{t('برای مشاهده همه پیام‌ها یا تاریخچه کلیک کنید', 'Tap to open full chat & history')}</span>
                <ChevronUp className="w-3 h-3" />
              </div>
            </>
          )}
        </div>
      ) : (
        /* Expanded monochrome Chatbot thread mode */
        <>
          {messages.length <= 1 && quickActions.length > 0 && (
            <div className="px-4 pt-3 flex flex-wrap gap-1.5" data-testid="ai-context-actions">
              {quickActions.map((action) => (
                <button
                  key={action.label}
                  type="button"
                  disabled={busy || loadingConversation}
                  onClick={() => {
                    if (action.prompt) void sendQuestion(action.prompt);
                    else if (action.scan) onTriggerScan();
                    else if (action.historical) onOpenHistoricalDocuments?.();
                    else if (action.hub) onNavigateHub(action.hub, action.subTarget);
                    else if (action.settings) onNavigate('settings', action.settings);
                  }}
                  className="min-h-[30px] px-2.5 rounded-full bg-white/[0.06] border border-white/10 hover:bg-white/12 text-[12px] text-white/85 font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 transition-colors"
                >
                  {action.historical || action.scan ? <FileText className="w-3 h-3 text-white/70" /> : <Sparkles className="w-3 h-3 text-white/70" />}
                  {action.label}
                </button>
              ))}
            </div>
          )}
          <div
            ref={scrollRef}
            className="ai-inline-thread overflow-y-auto px-4 py-3.5 space-y-3 max-h-[min(58dvh,560px)]"
          >
          {loadingConversation ? (
            <div className="py-8 flex items-center justify-center gap-2 text-xs text-white/60">
              <Loader2 className="w-4 h-4 animate-spin" />
              {t('در حال بازیابی گفتگوی قبلی…', 'Restoring your last conversation…')}
            </div>
          ) : visibleMessages.map((message) => (
            <article key={message.id} data-thread-message className={'flex ' + (message.role === 'user' ? 'justify-start' : 'justify-end')}>
              <div className={'max-w-[88%] min-w-0 px-3.5 py-2.5 ' + (message.role === 'user' ? 'ai-bubble-user' : 'ai-bubble-assistant')}>
                <div className="text-[12.5px] leading-relaxed whitespace-pre-wrap break-words">{message.text}</div>
                {message.role === 'assistant' && (
                  <ReplyEvidence tone="island" parts={message.evidence} caution={message.figureCaution} onOpen={openSourceList} />
                )}
                {message.role === 'assistant' && message.providerName && (
                  <div className="mt-2 flex items-center flex-wrap gap-2 text-[12px] text-white/50">
                    <span>{message.providerName}</span>
                    {typeof message.processingMs === 'number' && (
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        <Clock3 className="w-3 h-3" />
                        {(Math.round(message.processingMs / 100) / 10).toFixed(1)}s
                      </span>
                    )}
                  </div>
                )}
                {message.toolsUsed && message.toolsUsed.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {assistantToolLabels(message.toolsUsed, lang).slice(0, 4).map((label) => (
                      <span key={label} className="px-2 py-0.5 rounded-full bg-white/[0.08] text-[12px] text-white/70">{label}</span>
                    ))}
                  </div>
                )}
                {message.suggestedActions && message.suggestedActions.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {message.suggestedActions.map((action, index) => (
                      <button
                        key={message.id + '_action_' + index}
                        type="button"
                        onClick={() => {
                          onNavigate(action.targetSection, action.targetSubTab);
                          onClose();
                        }}
                        className="min-h-[30px] px-2.5 rounded-full bg-white/12 hover:bg-white/20 text-white text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
                      >
                        {action.label}
                        <ArrowUpLeft className="w-3 h-3" />
                      </button>
                    ))}
                  </div>
                )}
                {message.preparedDraft && (
                  <div className="mt-3 rounded-xl border border-white/12 bg-white/[0.06] p-3 space-y-2.5" data-testid="ai-prepared-draft">
                    <div className="flex items-center gap-2 text-xs font-semibold text-white">
                      <FileText className="w-4 h-4 text-white/80" />
                      {message.preparedDraft.docKind === 'quote'
                        ? t('پیش‌نویس پیش‌فاکتور', 'Proforma draft')
                        : message.preparedDraft.docKind === 'order'
                          ? t('پیش‌نویس سفارش', 'Order draft')
                          : t('پیش‌نویس فاکتور', 'Invoice draft')}
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[12px] text-white/90">
                      <span className="truncate">{message.preparedDraft.partyName}</span>
                      <span className="font-bold tabular-nums">{formatMoney(message.preparedDraft.grandTotalRial)}</span>
                    </div>
                    <div className="space-y-1">
                      {message.preparedDraft.lines.slice(0, 4).map((line, index) => (
                        <div key={message.id + '_line_' + index} className="flex justify-between gap-2 text-[12px] text-white/55">
                          <span className="truncate">{line.description} × {formatNum(line.qty)}</span>
                          <span className="shrink-0 tabular-nums">{formatMoney(lineTotalRial(line.qty, line.unitPriceRial))}</span>
                        </div>
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <button
                        type="button"
                        disabled={savingDraftId === message.id}
                        onClick={() => void handleSaveDraft(message, false)}
                        className="min-h-[32px] px-3.5 rounded-full bg-white text-[#0d0f14] text-[12px] font-semibold cursor-pointer disabled:opacity-50"
                      >
                        {savingDraftId === message.id ? t('در حال ذخیره…', 'Saving…') : t('ذخیره پیش‌نویس', 'Save draft')}
                      </button>
                      {message.preparedDraft.docKind === 'invoice' && (
                        <button
                          type="button"
                          disabled={savingDraftId === message.id}
                          onClick={() => void handleSaveDraft(message, true)}
                          className="min-h-[32px] px-3 rounded-full bg-white/12 hover:bg-white/20 text-white text-[12px] font-semibold cursor-pointer disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-3 h-3 inline-block me-1" />
                          {t('تأیید و ثبت فاکتور', 'Confirm invoice')}
                        </button>
                      )}
                    </div>
                    <p className="text-[12px] leading-relaxed text-white/45">
                      {t('مبالغ محاسباتی از موتور قطعی بریس می‌آیند؛ پیش‌فاکتور و سفارش بدون ثبت قطعی نگه داشته می‌شوند.', 'Totals come from Beris deterministic calculations. Quotes and orders remain drafts.')}
                    </p>
                  </div>
                )}
              </div>
            </article>
          ))}
          {busy && (
            <div className="flex justify-end">
              <div className="inline-flex items-center gap-2 rounded-full ai-bubble-assistant px-3.5 py-2 text-[12px] font-medium">
                <span className="ai-dynamic-island-dot" />
                <span className="ai-text-shimmer">
                  {t('در حال بررسی داده‌های مجاز و آماده‌سازی پاسخ…', 'Checking permitted data and preparing a response…')}
                </span>
              </div>
            </div>
          )}
          </div>
        </>
      )}

      {error && (
        <div role="alert" className="mx-3.5 mb-3 rounded-xl bg-rose-500/15 border border-rose-400/25 px-3 py-2 text-[12px] text-rose-200">{error}</div>
      )}

    </section>
  );
}
