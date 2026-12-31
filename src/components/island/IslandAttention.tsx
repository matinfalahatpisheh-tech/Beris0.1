import { AlertTriangle, ChevronLeft, ChevronRight, Inbox, WifiOff } from 'lucide-react';
import { toPersianDigits } from '../../engine/persian.ts';
import { PagedItems } from '../os/ListPager.tsx';

export interface IslandNotification {
  id: string;
  title: string;
  body: string;
  isRead: boolean;
  createdAtIso: string;
}

/** A work queue that needs the user (OCR review, due checks, sync conflicts …), built by the app. */
export interface IslandAttentionQueue {
  id: string;
  label: string;
  detail: string;
  tone?: 'default' | 'danger';
  onSelect: () => void;
}

interface IslandAttentionProps {
  isEn: boolean;
  approvalCount: number;
  onOpenApprovals?: () => void;
  isOffline: boolean;
  pendingQueueCount: number;
  queues: IslandAttentionQueue[];
  notifications: IslandNotification[];
  notificationError?: string | null;
  onMarkNotificationRead?: (notificationId?: string) => void;
  onDone: () => void;
}

/**
 * "Needs attention" segment of the island panel: pending approvals, work queues and personal
 * notifications (what the old inbox orb and the top-bar bell opened). Loaded lazily.
 */
export default function IslandAttention({
  isEn,
  approvalCount,
  onOpenApprovals,
  isOffline,
  pendingQueueCount,
  queues,
  notifications,
  notificationError,
  onMarkNotificationRead,
  onDone,
}: IslandAttentionProps) {
  const tr = (fa: string, en: string) => (isEn ? en : fa);
  const fmtNum = (n: number) => (isEn ? String(n) : toPersianDigits(n));
  const Chevron = isEn ? ChevronRight : ChevronLeft;
  const unread = notifications.filter((n) => !n.isRead).length;
  const hasWork = approvalCount > 0 || queues.length > 0 || isOffline || pendingQueueCount > 0;

  return (
    <div data-testid="island-attention" className="space-y-4">
      {hasWork && (
        <section aria-label={tr('کارهای منتظر شما', 'Work waiting for you')} className="space-y-1">
          <h3 className="island-section-label">{tr('منتظر شما', 'Waiting for you')}</h3>
          <div className="island-hairline-list">
            {approvalCount > 0 && onOpenApprovals && (
              <button
                type="button"
                onClick={() => {
                  onDone();
                  onOpenApprovals();
                }}
                className="island-row island-press"
              >
                <Inbox className="island-row-icon" strokeWidth={1.75} />
                <span className="flex-1 min-w-0">
                  <span className="block text-[13px] font-medium truncate">{tr('تأییدهای در انتظار', 'Pending approvals')}</span>
                </span>
                <span className="island-count tabular-nums">{fmtNum(approvalCount)}</span>
                <Chevron className="w-4 h-4 island-text-muted shrink-0" strokeWidth={1.75} />
              </button>
            )}
            {queues.map((queue) => (
              <button
                key={queue.id}
                type="button"
                onClick={() => {
                  onDone();
                  queue.onSelect();
                }}
                className="island-row island-press"
              >
                {queue.tone === 'danger' ? (
                  <AlertTriangle className="island-row-icon island-danger-text" strokeWidth={1.75} />
                ) : (
                  <Inbox className="island-row-icon" strokeWidth={1.75} />
                )}
                <span className="flex-1 min-w-0">
                  <span className={`block text-[13px] font-medium truncate ${queue.tone === 'danger' ? 'island-danger-text' : ''}`}>{queue.label}</span>
                  <span className="block text-[12px] island-text-muted truncate tabular-nums">{queue.detail}</span>
                </span>
                <Chevron className="w-4 h-4 island-text-muted shrink-0" strokeWidth={1.75} />
              </button>
            ))}
            {(isOffline || pendingQueueCount > 0) && (
              <div className="island-row" role="status">
                <WifiOff className="island-row-icon island-warning-text" strokeWidth={1.75} />
                <span className="flex-1 min-w-0 text-[13px]">
                  {pendingQueueCount > 0
                    ? tr(`${fmtNum(pendingQueueCount)} عملیات آفلاین در صف همگام‌سازی`, `${fmtNum(pendingQueueCount)} offline operations queued for sync`)
                    : tr('آفلاین؛ تغییرها پس از اتصال همگام می‌شوند', 'Offline; changes sync when you reconnect')}
                </span>
              </div>
            )}
          </div>
        </section>
      )}

      <section aria-label={tr('اعلان‌های شخصی', 'Your notifications')} className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <h3 className="island-section-label">{tr('اعلان‌ها', 'Notifications')}</h3>
          {unread > 0 && onMarkNotificationRead && (
            <button type="button" onClick={() => onMarkNotificationRead()} className="island-link island-press text-[12px] font-medium min-h-[44px] px-2">
              {tr('خواندن همه', 'Mark all read')}
            </button>
          )}
        </div>
        {notificationError && (
          <p role="alert" className="rounded-[10px] island-danger-inset px-3 py-2 text-[12px]">
            {notificationError}
          </p>
        )}
        {notifications.length === 0 ? (
          <p className="py-4 text-center text-[13px] island-text-muted">
            {tr('اعلان تازه‌ای ندارید.', 'You have no notifications.')}
          </p>
        ) : (
          <div className="island-hairline-list">
            <PagedItems items={notifications} pageSize={5} pagerClassName="px-2">{(notification) => (
              <button
                key={notification.id}
                type="button"
                disabled={notification.isRead || !onMarkNotificationRead}
                onClick={() => onMarkNotificationRead?.(notification.id)}
                aria-label={notification.isRead ? notification.title : tr(`${notification.title} — علامت خوانده‌شده`, `${notification.title} — mark as read`)}
                className="island-row island-press items-start disabled:cursor-default"
              >
                <span
                  aria-hidden="true"
                  className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${notification.isRead ? 'opacity-0' : 'island-accent-bg'}`}
                />
                <span className="flex-1 min-w-0 text-start">
                  <span className="block text-[13px] font-medium">{notification.title}</span>
                  <span className="block text-[12px] island-text-muted leading-relaxed">{notification.body}</span>
                  <span className="block mt-1 text-[12px] island-text-faint tabular-nums">
                    {new Date(notification.createdAtIso).toLocaleString(isEn ? 'en-US' : 'fa-IR')}
                  </span>
                </span>
              </button>
            )}</PagedItems>
          </div>
        )}
      </section>
    </div>
  );
}
