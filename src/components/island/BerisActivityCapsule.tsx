import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, Check, CheckCircle2, ChevronDown, Clock, FileText, Package, RefreshCw, Sparkles, Timer, Users, X } from 'lucide-react';
import type { CapsuleEvent } from '../os/capsuleTypes.ts';
import { filterPermittedCapsuleActions } from '../os/capsuleTypes.ts';
import { ISLAND_HEADER_SLOT_ID, ISLAND_MOBILE_CAPSULE_SLOT_ID } from './slotIds.ts';
import { selectCapsulePresentation, type CapsuleAudienceContext } from './activityPresentation.ts';
import './activity-capsule.css';

type CapsuleTarget = NonNullable<CapsuleEvent['target']>;

interface BerisActivityCapsuleProps {
  businessId: string;
  userId: string;
  workspaceId?: string | null;
  warehouseId?: string | null;
  officeIds?: readonly string[];
  isEn?: boolean;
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
  officeIds = [],
  isEn = false,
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
  const portalTarget = useCapsulePortalTarget();
  const context = useMemo<CapsuleAudienceContext>(() => ({
    businessId,
    userId,
    workspaceId,
    officeIds,
    warehouseIds: warehouseId && warehouseId !== 'all' ? [warehouseId] : [],
  }), [businessId, userId, workspaceId, officeIds, warehouseId]);
  const events = useMemo(
    () => (capsuleEvent ? [capsuleEvent, ...backgroundTasks] : backgroundTasks),
    [capsuleEvent, backgroundTasks]
  );
  const presentation = useMemo(() => selectCapsulePresentation(events, context), [events, context]);
  const event = presentation.primary;
  const actions = useMemo(
    () => event ? filterPermittedCapsuleActions(event.actions, grantedPermissions).slice(0, 1) : [],
    [event, grantedPermissions]
  );

  useEffect(() => setExpanded(false), [event?.id]);

  const fallbackTitle = (isRecordingVoice ? (isEn ? 'Listening for your command' : 'در حال شنیدن فرمان صوتی') : '')
    || liveActivity?.message?.trim()
    || (commandBusy ? (isEn ? 'Beris is working on your request' : 'بریس در حال بررسی درخواست') : '')
    || (pendingQueueCount > 0
      ? (isEn ? String(pendingQueueCount) + ' items waiting to sync' : String(pendingQueueCount) + ' مورد در صف همگام‌سازی')
      : isOffline ? (isEn ? 'Offline' : 'آفلاین') : '');

  if (!portalTarget || (!event && !fallbackTitle)) return null;

  const isPrivate = event?.privacy === 'private';
  const title = event ? (isPrivate ? labelForKind(event.kind, isEn) : event.title) : fallbackTitle;
  const subtitle = event && !isPrivate ? event.subtitle : undefined;
  const Icon = event ? iconForKind(event.kind) : isRecordingVoice ? Timer : commandBusy ? Sparkles : isOffline ? RefreshCw : Clock;
  const status = event ? statusLabel(event, isEn) : isRecordingVoice
    ? (isEn ? 'Listening' : 'در حال شنیدن')
    : commandBusy ? (isEn ? 'Working' : 'در حال انجام')
    : pendingQueueCount > 0
      ? (isEn ? 'Waiting to sync' : 'در انتظار همگام‌سازی')
      : (isEn ? 'Offline' : 'آفلاین');
  const progress = event && typeof event.progress === 'number'
    ? Math.min(1, Math.max(0, event.progress))
    : null;
  const remaining = presentation.remainingCount;
  const canOpenTarget = Boolean(event?.target && onOpenTarget);
  const additionalEvents = presentation.visibleEvents.slice(1, 3);
  const progressLabel = progress === null ? '' : String(Math.round(progress * 100));

  const content = (
    <div className="beris-capsule-slot" dir={isEn ? 'ltr' : 'rtl'}>
      <section
        className={'beris-activity-capsule' + (expanded ? ' is-expanded' : '')}
        data-testid="beris-activity-capsule"
        data-activity-kind={event?.kind ?? (commandBusy ? 'command' : 'system')}
        data-private={isPrivate ? 'true' : 'false'}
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
              <span className="beris-activity-capsule-progress" aria-label={progressLabel + '%'}>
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
        {expanded && (
          <div id="beris-activity-capsule-details" className="beris-activity-capsule-details">
            {subtitle && <p className="beris-activity-capsule-subtitle">{subtitle}</p>}
            {event && progress !== null && (
              <div className="beris-activity-capsule-progress-copy">
                {isEn ? progressLabel + '% complete' : 'پیشرفت ' + progressLabel + '٪'}
              </div>
            )}
            {liveActivity?.undoInvoiceId && onUndoInvoice ? (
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
              const itemTitle = item.privacy === 'private' ? labelForKind(item.kind, isEn) : item.title;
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
            {event && capsuleEvent?.id === event.id && onDismiss && (
              <button type="button" className="beris-activity-capsule-dismiss" onClick={onDismiss}>
                <X size={14} />
                {isEn ? 'Dismiss' : 'بستن'}
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  );
  return createPortal(content, portalTarget);
}
