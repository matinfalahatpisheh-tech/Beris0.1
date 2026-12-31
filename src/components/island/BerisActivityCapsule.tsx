import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { createPortal } from 'react-dom';
import { toPersianDigits } from '../../engine/persian.ts';
import { AlertCircle, Check, CheckCircle2, ChevronDown, Clock, FileText, Package, RefreshCw, Sparkles, Timer, Users, X } from 'lucide-react';
import type { CapsuleActivityStatus, CapsuleEvent, CapsuleEventKind } from '../os/capsuleTypes.ts';
import { filterPermittedCapsuleActions } from '../os/capsuleTypes.ts';
import { BERIS_CAPSULE_PREFERENCES_EVENT, BERIS_TIMER_REQUEST_EVENT, ISLAND_HEADER_SLOT_ID, ISLAND_MOBILE_CAPSULE_SLOT_ID } from './slotIds.ts';
import { getTimerElapsedSeconds, getTimerRemainingSeconds, selectCapsulePresentation, type CapsuleAudienceContext, type CapsulePresetPreferences, type CapsuleTimerState } from './activityPresentation.ts';
import './activity-capsule.css';

type CapsuleTarget = NonNullable<CapsuleEvent['target']>;
const PERSONAL_TIMER_EVENT_ID = 'beris-personal-timer';
const EMPTY_OFFICE_IDS: readonly string[] = [];
const ACTIVITY_KINDS: Array<{ kind: CapsuleEventKind; fa: string; en: string }> = [
  { kind: 'command', fa: 'فرمان‌ها', en: 'Commands' },
  { kind: 'document', fa: 'اسناد', en: 'Documents' },
  { kind: 'cheque', fa: 'چک‌ها', en: 'Cheques' },
  { kind: 'stock', fa: 'انبار', en: 'Inventory' },
  { kind: 'reminder', fa: 'یادآورها و زمان‌سنج', en: 'Reminders and timers' },
  { kind: 'approval', fa: 'تأییدها', en: 'Approvals' },
  { kind: 'sync', fa: 'همگام‌سازی', en: 'Sync' },
  { kind: 'system', fa: 'وضعیت سیستم', en: 'System status' },
];

function capsulePreferencesKey(businessId: string, userId: string): string {
  return 'beris.activity-prefs.' + encodeURIComponent(businessId) + '.' + encodeURIComponent(userId);
}

function readCapsulePreferences(key: string): CapsulePresetPreferences {
  if (typeof window === 'undefined') return {};
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) ?? '{}') as Partial<CapsulePresetPreferences>;
    const kinds = new Set(ACTIVITY_KINDS.map((item) => item.kind));
    return {
      hiddenKinds: Array.isArray(parsed.hiddenKinds)
        ? parsed.hiddenKinds.filter((kind): kind is CapsuleEventKind => typeof kind === 'string' && kinds.has(kind as CapsuleEventKind))
        : [],
      pinnedEventIds: Array.isArray(parsed.pinnedEventIds)
        ? parsed.pinnedEventIds.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(0, 20)
        : [],
    };
  } catch {
    return {};
  }
}

function timerStorageKey(businessId: string, userId: string): string {
  return 'beris.personal-timer.' + encodeURIComponent(businessId) + '.' + encodeURIComponent(userId);
}

function readTimer(key: string): CapsuleTimerState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<CapsuleTimerState>;
    if (
      typeof value.startedAtIso !== 'string' ||
      !Number.isFinite(Date.parse(value.startedAtIso)) ||
      typeof value.durationSeconds !== 'number' ||
      !Number.isFinite(value.durationSeconds) ||
      value.durationSeconds < 1
    ) return null;
    return {
      startedAtIso: value.startedAtIso,
      durationSeconds: Math.min(8 * 60 * 60, Math.max(60, Math.floor(value.durationSeconds))),
      accumulatedSeconds: Number.isFinite(value.accumulatedSeconds) ? Math.max(0, Math.floor(value.accumulatedSeconds ?? 0)) : 0,
      pausedAtIso: typeof value.pausedAtIso === 'string' ? value.pausedAtIso : null,
    };
  } catch {
    return null;
  }
}

function formatTimer(seconds: number, isEn: boolean): string {
  const safe = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safe / 60);
  const remainder = safe % 60;
  const value = String(minutes).padStart(2, '0') + ':' + String(remainder).padStart(2, '0');
  return isEn ? value : value.replace(/\d/g, (digit) => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);
}

interface BerisActivityCapsuleProps {
  businessId: string;
  userId: string;
  workspaceId?: string | null;
  warehouseId?: string | null;
  officeIds?: readonly string[];
  isEn?: boolean;
  idleLabel?: string;
  capsuleEvent?: CapsuleEvent | null;
  backgroundTasks?: CapsuleEvent[];
  grantedPermissions?: ReadonlySet<string> | null;
  commandBusy?: boolean;
  isRecordingVoice?: boolean;
  onCancelCommand?: () => void;
  isOffline?: boolean;
  pendingQueueCount?: number;
  liveActivity?: { message: string; undoInvoiceId?: string } | null;
  onAction?: (event: CapsuleEvent, actionId: string, answerOption?: string) => void;
  onDismiss?: () => void;
  onOpenTarget?: (target: CapsuleTarget) => void;
  onUndoInvoice?: (invoiceId: string) => void;
}

function labelForKind(kind: CapsuleEvent['kind'], isEn: boolean): string {
  const labels: Record<CapsuleEvent['kind'], [string, string]> = {
    command: ['در حال انجام فرمان', 'Working on command'],
    document: ['در حال پردازش سند', 'Processing document'],
    cheque: ['وضعیت چک', 'Cheque status'],
    stock: ['وضعیت انبار', 'Stock status'],
    reminder: ['یادآور شخصی', 'Personal reminder'],
    approval: ['نیازمند بررسی', 'Needs review'],
    sync: ['همگام‌سازی', 'Sync'],
    system: ['وضعیت بریس', 'Beris status'],
  };
  return labels[kind][isEn ? 1 : 0];
}

function statusLabel(event: CapsuleEvent, isEn: boolean): string {
  if (event.status === 'failed') return isEn ? 'Needs attention' : 'نیازمند رسیدگی';
  if (event.status === 'paused') return isEn ? 'Paused' : 'متوقف‌شده';
  if (event.status === 'completed') return isEn ? 'Completed' : 'تکمیل شد';
  if (event.status === 'dismissed') return isEn ? 'Dismissed' : 'بسته‌شده';
  if (event.draft) return isEn ? 'Draft ready for review' : 'پیش‌نویس آمادهٔ بررسی';
  if (typeof event.progress === 'number') return isEn ? 'In progress' : 'در حال انجام';
  if (event.priority === 'attention') return isEn ? 'Needs your attention' : 'نیازمند توجه شما';
  return isEn ? 'Active' : 'در جریان';
}

function iconForKind(kind: CapsuleEvent['kind']) {
  switch (kind) {
    case 'document': return FileText;
    case 'stock': return Package;
    case 'approval': return CheckCircle2;
    case 'reminder': return Timer;
    case 'cheque': return Clock;
    case 'sync': return RefreshCw;
    case 'system': return Sparkles;
    case 'command': return Users;
  }
}

function useCapsulePortalTarget(): HTMLElement | null {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const update = () => {
      const mobile = typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 767px)').matches;
      const slotId = mobile ? ISLAND_MOBILE_CAPSULE_SLOT_ID : ISLAND_HEADER_SLOT_ID;
      setTarget(document.getElementById(slotId));
    };
    update();
    window.addEventListener('resize', update, { passive: true });
    return () => window.removeEventListener('resize', update);
  }, []);
  return target;
}

/** A status-only capsule. Text, voice, files and tools belong to the separate assistant dock. */
export function BerisActivityCapsule({
  businessId,
  userId,
  workspaceId = null,
  warehouseId = null,
  officeIds = EMPTY_OFFICE_IDS,
  isEn = false,
  idleLabel,
  capsuleEvent = null,
  backgroundTasks = [],
  grantedPermissions = null,
  commandBusy = false,
  isRecordingVoice = false,
  onCancelCommand,
  isOffline = false,
  pendingQueueCount = 0,
  liveActivity = null,
  onAction,
  onDismiss,
  onOpenTarget,
  onUndoInvoice,
}: BerisActivityCapsuleProps) {
  const [expanded, setExpanded] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const portalTarget = useCapsulePortalTarget();
  const reducedMotion = useReducedMotion();
  const preferencesKey = useMemo(() => capsulePreferencesKey(businessId, userId), [businessId, userId]);
  const [preferencesEntry, setPreferencesEntry] = useState<{ key: string; value: CapsulePresetPreferences }>(() => ({
    key: preferencesKey,
    value: readCapsulePreferences(preferencesKey),
  }));
  const preferences = preferencesEntry.key === preferencesKey
    ? preferencesEntry.value
    : readCapsulePreferences(preferencesKey);
  const setPreferences = (next: CapsulePresetPreferences | ((current: CapsulePresetPreferences) => CapsulePresetPreferences)) => {
    setPreferencesEntry((current) => {
      const base = current.key === preferencesKey ? current.value : readCapsulePreferences(preferencesKey);
      return {
        key: preferencesKey,
        value: typeof next === 'function' ? next(base) : next,
      };
    });
  };

  useEffect(() => {
    if (preferencesEntry.key !== preferencesKey) {
      setPreferencesEntry({ key: preferencesKey, value: readCapsulePreferences(preferencesKey) });
    }
  }, [preferencesKey, preferencesEntry.key]);

  useEffect(() => {
    if (preferencesEntry.key !== preferencesKey) return;
    try { window.localStorage.setItem(preferencesKey, JSON.stringify(preferencesEntry.value)); } catch { /* private storage */ }
  }, [preferencesKey, preferencesEntry]);

  useEffect(() => {
    const open = () => {
      setPreferencesOpen(true);
      setExpanded(true);
    };
    window.addEventListener(BERIS_CAPSULE_PREFERENCES_EVENT, open);
    return () => window.removeEventListener(BERIS_CAPSULE_PREFERENCES_EVENT, open);
  }, []);
  const storageKey = useMemo(() => timerStorageKey(businessId, userId), [businessId, userId]);
  const [timerEntry, setTimerEntry] = useState<{ key: string; value: CapsuleTimerState | null }>(() => ({
    key: storageKey,
    value: readTimer(storageKey),
  }));
  const timer = timerEntry.key === storageKey ? timerEntry.value : readTimer(storageKey);
  const setTimer = (next: CapsuleTimerState | null | ((current: CapsuleTimerState | null) => CapsuleTimerState | null)) => {
    setTimerEntry((current) => {
      const base = current.key === storageKey ? current.value : readTimer(storageKey);
      return {
        key: storageKey,
        value: typeof next === 'function' ? next(base) : next,
      };
    });
  };
  const [clockNow, setClockNow] = useState(() => Date.now());

  useEffect(() => {
    if (timerEntry.key !== storageKey) {
      setTimerEntry({ key: storageKey, value: readTimer(storageKey) });
    }
  }, [storageKey, timerEntry.key]);

  useEffect(() => {
    const startTimer = (rawEvent: Event) => {
      const detail = (rawEvent as CustomEvent<{ durationSeconds?: number }>).detail;
      const durationSeconds = Math.min(8 * 60 * 60, Math.max(60, Math.floor(detail?.durationSeconds ?? 25 * 60)));
      setTimer((current) => {
        if (current && !current.pausedAtIso) return current;
        return {
          startedAtIso: new Date().toISOString(),
          durationSeconds,
          accumulatedSeconds: 0,
          pausedAtIso: null,
        };
      });
    };
    window.addEventListener(BERIS_TIMER_REQUEST_EVENT, startTimer);
    return () => window.removeEventListener(BERIS_TIMER_REQUEST_EVENT, startTimer);
  }, [storageKey]);

  useEffect(() => {
    if (timerEntry.key !== storageKey) return;
    if (!timerEntry.value) {
      try { window.localStorage.removeItem(storageKey); } catch { /* private browsing can block storage */ }
      return;
    }
    try { window.localStorage.setItem(storageKey, JSON.stringify(timerEntry.value)); } catch { /* private browsing can block storage */ }
  }, [storageKey, timerEntry]);

  useEffect(() => {
    if (!timer || timer.pausedAtIso) return;
    const interval = window.setInterval(() => setClockNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [timer?.startedAtIso, timer?.pausedAtIso]);
  const context = useMemo<CapsuleAudienceContext>(() => ({
    businessId,
    userId,
    workspaceId,
    officeIds,
    warehouseIds: warehouseId && warehouseId !== 'all' ? [warehouseId] : [],
  }), [businessId, userId, workspaceId, officeIds, warehouseId]);
  const nowIso = new Date(clockNow).toISOString();
  const timerElapsed = timer ? getTimerElapsedSeconds(timer, nowIso) : 0;
  const timerRemaining = timer ? getTimerRemainingSeconds(timer, nowIso) : 0;

  useEffect(() => {
    if (timer && !timer.pausedAtIso && timerRemaining <= 0) setTimer(null);
  }, [timer, timerRemaining]);

  const timerEvent = useMemo<CapsuleEvent | null>(() => {
    if (!timer || timerRemaining <= 0) return null;
    return {
      id: PERSONAL_TIMER_EVENT_ID,
      kind: 'reminder',
      priority: 'background',
      title: isEn ? 'Personal timer' : 'زمان‌سنج شخصی',
      subtitle: formatTimer(timerRemaining, isEn),
      progress: Math.min(1, Math.max(0, timerElapsed / timer.durationSeconds)),
      status: timer.pausedAtIso ? 'paused' : 'active',
      startedAtIso: timer.startedAtIso,
      updatedAtIso: timer.startedAtIso,
      audience: { businessIds: [businessId], userIds: [userId] },
      privacy: 'summary',
      actions: [],
    };
  }, [timer, timerElapsed, timerRemaining, isEn, businessId, userId]);

  const events = useMemo(
    () => [...(capsuleEvent ? [capsuleEvent] : []), ...backgroundTasks, ...(timerEvent ? [timerEvent] : [])],
    [capsuleEvent, backgroundTasks, timerEvent]
  );
  const presentation = useMemo(() => selectCapsulePresentation(events, context, preferences), [events, context, preferences]);
  const event = presentation.primary;
  const actions = useMemo(
    () => event ? filterPermittedCapsuleActions(event.actions, grantedPermissions).slice(0, 1) : [],
    [event, grantedPermissions]
  );

  useEffect(() => { if (!preferencesOpen) setExpanded(false); }, [event?.id, preferencesOpen]);

  const activityFallbackTitle = (isRecordingVoice ? (isEn ? 'Listening for your command' : 'در حال شنیدن فرمان صوتی') : '')
    || (commandBusy ? (isEn ? 'Beris is working on your request' : 'بریس در حال بررسی درخواست') : '')
    || (pendingQueueCount > 0
      ? (isEn ? String(pendingQueueCount) + ' items waiting to sync' : 'در صف همگام‌سازی ' + toPersianDigits(pendingQueueCount))
      : liveActivity?.undoInvoiceId
        ? (isEn ? 'Last saved invoice' : 'آخرین فاکتور ثبت‌شده')
        : '');
  // The Island is a permanent part of the shell. When nothing is running it returns
  // to a quiet role-aware resting state instead of disappearing.
  const fallbackTitle = activityFallbackTitle || idleLabel || (isEn ? 'Beris' : 'بریس');
  const isIdle = !event && !isRecordingVoice && !commandBusy && pendingQueueCount <= 0
    && !liveActivity?.undoInvoiceId && !isOffline && !preferencesOpen;
  const hasRenderableActivity = true;
  if (!portalTarget) return null;

  const hasBusinessAudience = Boolean(event?.audience?.businessIds?.includes(businessId));
  const isPrivate = Boolean(event && (event.privacy !== 'summary' || !hasBusinessAudience));
  const title = preferencesOpen && !event ? (isEn ? 'Activity display settings' : 'تنظیم نمایش فعالیت‌ها') : event ? (isPrivate ? labelForKind(event.kind, isEn) : event.title) : fallbackTitle;
  const subtitle = event && !isPrivate && event.id !== PERSONAL_TIMER_EVENT_ID ? event.subtitle : undefined;
  const Icon = event ? iconForKind(event.kind) : preferencesOpen ? Sparkles : liveActivity?.undoInvoiceId ? CheckCircle2 : isRecordingVoice ? Timer : commandBusy ? Sparkles : isOffline ? RefreshCw : Sparkles;
  const status = preferencesOpen && !event
    ? (isEn ? 'Personal presentation preferences' : 'تنظیمات شخصی همین کاربر')
    : event?.id === PERSONAL_TIMER_EVENT_ID
      ? (timer?.pausedAtIso ? (isEn ? 'Paused' : 'متوقف') : formatTimer(timerRemaining, isEn))
      : event
        ? statusLabel(event, isEn)
        : isRecordingVoice
          ? (isEn ? 'Listening' : 'در حال شنیدن')
          : commandBusy
            ? (isEn ? 'Working' : 'در حال انجام')
            : liveActivity?.undoInvoiceId
              ? (isEn ? 'Saved · undo available' : 'ثبت شد · امکان برگردان')
              : pendingQueueCount > 0
                ? (isEn ? 'Waiting to sync' : 'در انتظار همگام‌سازی')
                : isOffline
                  ? (isEn ? 'Offline' : 'آفلاین')
                  : (isEn ? 'Ready' : 'آماده‌به‌کار');
  const progress = event && typeof event.progress === 'number'
    ? Math.min(1, Math.max(0, event.progress))
    : null;
  const remaining = presentation.remainingCount;
  const canOpenTarget = Boolean(event?.target && onOpenTarget);
  const additionalEvents = presentation.visibleEvents.slice(1, 3);
  const secondaryEvent = additionalEvents[0] ?? null;
  const secondaryPrivate = Boolean(
    secondaryEvent &&
      (secondaryEvent.privacy !== 'summary' || !secondaryEvent.audience?.businessIds?.includes(businessId))
  );
  const secondaryTitle = secondaryEvent
    ? secondaryPrivate ? labelForKind(secondaryEvent.kind, isEn) : secondaryEvent.title
    : '';
  const SecondaryIcon = secondaryEvent ? iconForKind(secondaryEvent.kind) : null;
  const presentationMode = expanded ? 'expanded' : secondaryEvent ? 'split' : 'compact';
  const isTimerActivity = event?.id === PERSONAL_TIMER_EVENT_ID;

  const pauseTimer = () => {
    if (!timer) return;
    setTimer({ ...timer, pausedAtIso: new Date().toISOString() });
  };
  const resumeTimer = () => {
    if (!timer) return;
    setTimer({
      ...timer,
      startedAtIso: new Date().toISOString(),
      accumulatedSeconds: timerElapsed,
      pausedAtIso: null,
    });
  };
  const finishTimer = () => setTimer(null);
  const toggleActivityKind = (kind: CapsuleEventKind) => {
    setPreferences((current) => {
      const hidden = new Set(current.hiddenKinds ?? []);
      if (hidden.has(kind)) hidden.delete(kind);
      else hidden.add(kind);
      return { ...current, hiddenKinds: [...hidden] };
    });
  };
  const togglePinnedActivity = () => {
    if (!event) return;
    setPreferences((current) => {
      const pinned = current.pinnedEventIds ?? [];
      return {
        ...current,
        pinnedEventIds: pinned.includes(event.id)
          ? pinned.filter((id) => id !== event.id)
          : [...pinned, event.id].slice(-20),
      };
    });
  };
  const resetActivityPreferences = () => setPreferences({ hiddenKinds: [], pinnedEventIds: [] });
  const progressValue = progress === null ? '' : String(Math.round(progress * 100));
  const progressLabel = !progressValue ? '' : isEn ? progressValue : toPersianDigits(progressValue);
  const progressAriaLabel = progress === null ? '' : isEn ? progressLabel + '%' : progressLabel + '٪';

  const content = (
    <div
      className="beris-capsule-slot"
      dir={isEn ? 'ltr' : 'rtl'}
      data-has-activity={event || isRecordingVoice || commandBusy || pendingQueueCount > 0 || liveActivity?.undoInvoiceId ? 'true' : 'false'}
      data-idle={isIdle ? 'true' : 'false'}
      data-presentation={presentationMode}
    >
      <AnimatePresence initial={false}>
      {hasRenderableActivity && (
      <motion.section
        key="beris-live-activity"
        layout="size"
        initial={{ opacity: 0, y: -7, scale: 0.94 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: -5, scale: 0.97 }}
        transition={reducedMotion
          ? { duration: 0.12 }
          : { type: 'spring', stiffness: 430, damping: 36, mass: 0.72 }}
        className={'beris-activity-capsule' + (expanded ? ' is-expanded' : '')}
        data-testid="beris-activity-capsule"
        data-presentation={presentationMode}
        data-activity-kind={event?.kind ?? (commandBusy ? 'command' : 'system')}
        data-idle={isIdle ? 'true' : 'false'}
        data-private={isPrivate ? 'true' : 'false'}
        aria-label={isEn ? 'Beris live activity' : 'فعالیت زنده بریس'}
      >
        <div className="beris-activity-capsule-row">
          <span className="beris-activity-capsule-icon" aria-hidden="true">
            <Icon size={17} strokeWidth={1.8} />
          </span>
          <button
            type="button"
            className="beris-activity-capsule-main"
            onClick={() => {
              if (canOpenTarget && event?.target) onOpenTarget?.(event.target);
              else setExpanded((value) => !value);
            }}
            aria-label={canOpenTarget ? (isEn ? 'Open ' + title : 'رفتن به ' + title) : title + '. ' + status}
          >
            <span className="beris-activity-capsule-copy">
              <span className="beris-activity-capsule-title">{title}</span>
              <span className="beris-activity-capsule-status">{status}</span>
            </span>
            {progress !== null && (
              <span className="beris-activity-capsule-progress" aria-label={progressAriaLabel}>
                <span style={{ transform: 'scaleX(' + progress + ')' }} />
              </span>
            )}
            {remaining > 0 && (
              <span className="beris-activity-capsule-count" aria-label={isEn ? String(remaining) + ' more activities' : String(remaining) + ' فعالیت دیگر'}>
                +{remaining}
              </span>
            )}
          </button>
          <button
            type="button"
            className="beris-activity-capsule-expand"
            aria-expanded={expanded}
            aria-controls="beris-activity-capsule-details"
            aria-label={expanded ? (isEn ? 'Collapse activity details' : 'بستن جزئیات فعالیت') : (isEn ? 'Expand activity details' : 'نمایش جزئیات فعالیت')}
            onClick={() => setExpanded((value) => !value)}
          >
            <ChevronDown className="beris-activity-capsule-chevron" size={15} aria-hidden="true" />
          </button>
          {event?.status === 'completed' && (
            <span className="beris-activity-capsule-state is-complete" aria-label={isEn ? 'Completed' : 'تکمیل شد'}>
              <Check size={14} />
            </span>
          )}
          {event?.status === 'failed' && (
            <span className="beris-activity-capsule-state is-failed" aria-label={isEn ? 'Failed' : 'ناموفق'}>
              <AlertCircle size={14} />
            </span>
          )}
        </div>
        <motion.div
          id="beris-activity-capsule-details"
          className="beris-activity-capsule-details"
          aria-hidden={!expanded}
          data-expanded={expanded ? 'true' : 'false'}
          animate={{ height: expanded ? 'auto' : 0, opacity: expanded ? 1 : 0 }}
          transition={reducedMotion
            ? { duration: 0.1 }
            : { height: { type: 'spring', stiffness: 400, damping: 36 }, opacity: { duration: 0.16 } }}
          style={{ overflow: 'hidden', pointerEvents: expanded ? 'auto' : 'none' }}
          inert={!expanded}
        >
          <div className="beris-activity-capsule-details-inner">
            {subtitle && <p className="beris-activity-capsule-subtitle">{subtitle}</p>}
            {event && progress !== null && (
              <div className="beris-activity-capsule-progress-copy">
                {isEn ? progressLabel + '% complete' : 'پیشرفت ' + progressLabel + '٪'}
              </div>
            )}
            {isTimerActivity && timer ? (
              <>
                <button
                  type="button"
                  className="beris-activity-capsule-action is-primary"
                  onClick={timer.pausedAtIso ? resumeTimer : pauseTimer}
                >
                  {timer.pausedAtIso ? (isEn ? 'Resume timer' : 'ادامه زمان‌سنج') : (isEn ? 'Pause timer' : 'مکث زمان‌سنج')}
                </button>
                <button type="button" className="beris-activity-capsule-dismiss" onClick={finishTimer}>
                  <X size={14} />
                  {isEn ? 'End timer' : 'پایان زمان‌سنج'}
                </button>
              </>
            ) : liveActivity?.undoInvoiceId && onUndoInvoice ? (
              <button type="button" className="beris-activity-capsule-action is-primary" onClick={() => onUndoInvoice(liveActivity.undoInvoiceId!)}>
                {isEn ? 'Undo last invoice' : 'برگرداندن فاکتور'}
              </button>
            ) : commandBusy && onCancelCommand ? (
              <button type="button" className="beris-activity-capsule-action is-primary" onClick={onCancelCommand}>
                {isEn ? 'Cancel request' : 'لغو درخواست'}
              </button>
            ) : event && actions[0] ? (
              <button
                type="button"
                className={'beris-activity-capsule-action' + (actions[0].intent === 'primary' ? ' is-primary' : '')}
                onClick={() => onAction?.(event, actions[0].id)}
              >
                {actions[0].label}
              </button>
            ) : null}
            {additionalEvents.map((item) => {
              const itemTitle = item.privacy !== 'summary' || !item.audience?.businessIds?.includes(businessId) ? labelForKind(item.kind, isEn) : item.title;
              return (
                <button
                  type="button"
                  key={item.id}
                  className="beris-activity-capsule-secondary"
                  disabled={!item.target || !onOpenTarget}
                  onClick={() => item.target && onOpenTarget?.(item.target)}
                >
                  <span>{itemTitle}</span>
                  <span>{statusLabel(item, isEn)}</span>
                </button>
              );
            })}

            <button
              type="button"
              className="beris-activity-capsule-preferences-trigger"
              aria-expanded={preferencesOpen}
              onClick={() => {
                setPreferencesOpen((value) => !value);
                setExpanded(true);
              }}
            >
              {preferencesOpen ? (isEn ? 'Close display settings' : 'بستن تنظیمات نمایش') : (isEn ? 'Personalize activities' : 'شخصی‌سازی فعالیت‌ها')}
            </button>
            {preferencesOpen && (
              <div className="beris-activity-capsule-preferences" role="group" aria-label={isEn ? 'Activity display preferences' : 'تنظیم نمایش فعالیت‌ها'}>
                <p className="beris-activity-capsule-subtitle">
                  {isEn ? 'Choose which activity types appear in your capsule. This changes display only, not permissions.' : 'تعیین کن چه نوع فعالیت‌هایی در کپسول دیده شوند. این تنظیم فقط نمایش را تغییر می‌دهد و مجوز دسترسی ایجاد نمی‌کند.'}
                </p>
                <div className="beris-activity-capsule-kind-grid">
                  {ACTIVITY_KINDS.map((item) => {
                    const visible = !(preferences.hiddenKinds ?? []).includes(item.kind);
                    return (
                      <button
                        type="button"
                        key={item.kind}
                        aria-pressed={visible}
                        className="beris-activity-capsule-kind-toggle"
                        onClick={() => toggleActivityKind(item.kind)}
                      >
                        <span>{isEn ? item.en : item.fa}</span>
                        <span>{visible ? (isEn ? 'Shown' : 'نمایش') : (isEn ? 'Hidden' : 'پنهان')}</span>
                      </button>
                    );
                  })}
                </div>
                {event && (
                  <button
                    type="button"
                    className="beris-activity-capsule-action"
                    aria-pressed={(preferences.pinnedEventIds ?? []).includes(event.id)}
                    onClick={togglePinnedActivity}
                  >
                    {((preferences.pinnedEventIds ?? []).includes(event.id))
                      ? (isEn ? 'Unpin this activity' : 'برداشتن سنجاق این فعالیت')
                      : (isEn ? 'Pin this activity' : 'سنجاق‌کردن این فعالیت')}
                  </button>
                )}
                <button type="button" className="beris-activity-capsule-dismiss" onClick={resetActivityPreferences}>
                  {isEn ? 'Reset display preferences' : 'بازنشانی تنظیمات نمایش'}
                </button>
              </div>
            )}
            {event && capsuleEvent?.id === event.id && onDismiss && (
              <button type="button" className="beris-activity-capsule-dismiss" onClick={onDismiss}>
                <X size={14} />
                {isEn ? 'Dismiss' : 'بستن'}
              </button>
            )}
          </div>
        </motion.div>
      </motion.section>
      )}
      {!expanded && secondaryEvent && SecondaryIcon && (
        <motion.button
          type="button"
          layout
          initial={{ opacity: 0, scale: 0.82, x: isEn ? -8 : 8 }}
          animate={{ opacity: 1, scale: 1, x: 0 }}
          exit={{ opacity: 0, scale: 0.82, x: isEn ? -8 : 8 }}
          transition={reducedMotion
            ? { duration: 0.1 }
            : { type: 'spring', stiffness: 460, damping: 34, mass: 0.68 }}
          className="beris-activity-capsule-split"
          data-testid="beris-activity-capsule-split"
          aria-label={isEn ? 'Other activity: ' + secondaryTitle : 'فعالیت هم‌زمان: ' + secondaryTitle}
          title={secondaryTitle}
          onClick={() => setExpanded(true)}
        >
          <SecondaryIcon size={17} strokeWidth={1.85} aria-hidden="true" />
          {remaining > 1 && (
            <span className="beris-activity-capsule-split-count">
              +{isEn ? remaining - 1 : toPersianDigits(remaining - 1)}
            </span>
          )}
        </motion.button>
      )}
      </AnimatePresence>
    </div>
  );
  // A business/user change is a privacy boundary: changing the portal key unmounts the old
  // activity subtree immediately, instead of retaining its content for an exit animation.
  return createPortal(content, portalTarget, `${businessId}:${userId}`);
}
