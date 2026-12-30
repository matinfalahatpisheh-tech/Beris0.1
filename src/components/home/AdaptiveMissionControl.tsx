import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Clock3,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import type { SourceTrace } from '../../engine/types.ts';
import { jalaliDateLabel } from '../../engine/jalali.ts';
import type {
  BusinessActivityItem,
  CriticalAlertItem,
  HomePriorityItem,
  IntelligenceInsightItem,
} from '../../services/homeAggregation.ts';

type MissionTarget = HomePriorityItem['target'];

interface AdaptiveMissionControlProps {
  priorities: HomePriorityItem[];
  alerts: CriticalAlertItem[];
  insights: IntelligenceInsightItem[];
  activities: BusinessActivityItem[];
  isEn: boolean;
  onOpenTarget: (pillar: MissionTarget['pillar'], subTarget?: string) => void;
  onInspectTrace: (trace: SourceTrace) => void;
}

const severityClass = (severity: HomePriorityItem['severity']) => {
  if (severity === 'critical') return 'mission-severity-critical';
  if (severity === 'high') return 'mission-severity-high';
  if (severity === 'medium') return 'mission-severity-medium';
  return 'mission-severity-low';
};

export function AdaptiveMissionControl({
  priorities,
  alerts,
  insights,
  activities,
  isEn,
  onOpenTarget,
  onInspectTrace,
}: AdaptiveMissionControlProps) {
  const tr = (fa: string, en: string) => (isEn ? en : fa);
  // Expiry has a dedicated FEFO widget and may also appear in personal work.
  // Keep the same operational signal from being repeated in the new overview.
  const topPriorities = priorities.filter((item) => item.kind !== 'expiry').slice(0, 3);
  const topAlerts = alerts.slice(0, 2);
  const leadInsight = insights[0];
  const recentActivities = activities.slice(0, 2);
  const hasSignals = topPriorities.length + topAlerts.length + (leadInsight ? 1 : 0) + recentActivities.length > 0;

  return (
    <section
      data-testid="adaptive-mission-control"
      aria-label={tr('مرکز فرمان امروز', 'Today mission control')}
      className="mission-control space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="mission-control-mark"><Sparkles className="w-4 h-4" /></span>
            <h2 className="text-sm font-bold text-[var(--text-primary)]">
              {tr('مرکز فرمان امروز', 'Today mission control')}
            </h2>
          </div>
          <p className="text-[12px] text-[var(--text-secondary)] mt-1">
            {tr('مهم‌ترین اتفاق‌ها و تصمیم‌های این فضای کاری، بدون شلوغ‌کاری.', 'The most important signals and decisions in this workspace, without the noise.')}
          </p>
        </div>
        <div className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)] tabular-nums">
          <span>{tr('اولویت‌ها', 'Priorities')}: {topPriorities.length}</span>
          <span aria-hidden="true">·</span>
          <span>{tr('هشدارها', 'Alerts')}: {topAlerts.length}</span>
        </div>
      </div>

      {!hasSignals ? (
        <div className="mission-control-empty">
          <CheckCircle2 className="w-5 h-5 text-[var(--status-success)] shrink-0" />
          <div>
            <div className="text-sm font-semibold">{tr('مورد فوری برای نمایش وجود ندارد', 'Nothing urgent to show')}</div>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              {tr('وقتی داده یا رویداد تازه‌ای ثبت شود، اینجا ظاهر می‌شود.', 'New data and activity will appear here when available.')}
            </p>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
          <div className="mission-control-panel xl:col-span-7 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-3">
              <h3 className="text-[13px] font-semibold flex items-center gap-2 text-[var(--text-primary)]">
                <Clock3 className="w-4 h-4 text-[var(--brand-primary)]" />
                {tr('نیازمند توجه', 'Needs attention')}
              </h3>
              <span className="text-[12px] text-[var(--text-secondary)]">{tr('بر اساس اولویت عملیاتی', 'Ranked by operational priority')}</span>
            </div>
            {topPriorities.length === 0 ? (
              <p className="text-xs text-[var(--text-secondary)] py-3">{tr('اولویت بازی وجود ندارد.', 'No open priorities.')}</p>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)]">
                {topPriorities.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onOpenTarget(item.target.pillar, item.target.subTarget)}
                    className="mission-priority-row w-full text-start py-3 px-2 -mx-2 first:pt-1.5 last:pb-1.5 flex items-start gap-3 cursor-pointer"
                    aria-label={tr(`بازکردن: ${item.titleFa}`, `Open: ${item.titleEn}`)}
                  >
                    <span className={`mission-severity-dot ${severityClass(item.severity)}`} aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-semibold text-[var(--text-primary)]">
                        {isEn ? item.titleEn : item.titleFa}
                      </span>
                      <span className="block text-[12px] leading-relaxed text-[var(--text-secondary)] mt-0.5">
                        {isEn ? item.reasonEn : item.reasonFa}
                      </span>
                      <span className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--text-secondary)]">
                        <span>{isEn ? item.ownerLabelEn : item.ownerLabelFa}</span>
                        <span aria-hidden="true">·</span>
                        <span>{isEn ? item.sourceLabelEn : item.sourceLabelFa}</span>
                      </span>
                    </span>
                    <span className="mission-action-link shrink-0 mt-0.5">
                      {isEn ? item.ctaLabelEn : item.ctaLabelFa}
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="mission-control-panel xl:col-span-5 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-3">
              <h3 className="text-[13px] font-semibold flex items-center gap-2 text-[var(--text-primary)]">
                <ShieldAlert className="w-4 h-4 text-[var(--status-danger)]" />
                {tr('هشدارهای مهم', 'Important alerts')}
              </h3>
              {alerts.length > 0 && (
                <span
                  className="text-[12px] font-semibold text-[var(--status-danger)] tabular-nums"
                  aria-label={tr(`${alerts.length} هشدار ثبت‌شده`, `${alerts.length} active alerts`)}
                >
                  {alerts.length}
                </span>
              )}
            </div>
            {alerts.length === 0 ? (
              <p className="text-xs text-[var(--text-secondary)] py-3">{tr('هشدار بحرانی فعالی ثبت نشده است.', 'No active critical alerts.')}</p>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)] flex-1">
                {topAlerts.map((alert) => (
                  <button
                    key={alert.id}
                    type="button"
                    onClick={() => onOpenTarget(alert.target.pillar, alert.target.subTarget)}
                    className="mission-alert-row w-full text-start py-3 px-2 -mx-2 first:pt-1.5 last:pb-1.5 flex items-start justify-between gap-3 cursor-pointer"
                  >
                    <span className="min-w-0 flex-1 space-y-1">
                      <span className="block text-[13px] font-semibold text-[var(--text-primary)]">
                        {isEn ? alert.titleEn : alert.titleFa}
                      </span>
                      <span className="block text-[12px] text-[var(--text-secondary)] leading-relaxed line-clamp-2">
                        {isEn ? alert.reasonEn : alert.reasonFa}
                      </span>
                    </span>
                    <span className="mission-action-link shrink-0 mt-0.5">
                      {tr('بررسی', 'Open')} <ArrowUpRight className="w-3.5 h-3.5" />
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="mission-control-panel xl:col-span-6 flex flex-col">
            <div className="flex items-center gap-2 mb-3">
              <Bot className="w-4 h-4 text-[var(--brand-primary)]" />
              <h3 className="text-[13px] font-semibold">{tr('بینش بریس', 'Beris insight')}</h3>
              {leadInsight && (
                <span className="mission-confidence">
                  {leadInsight.isReliable ? tr('مبتنی بر داده', 'Data-backed') : tr('داده ناکافی', 'Limited data')}
                </span>
              )}
            </div>
            {leadInsight ? (
              <div className="flex-1 flex flex-col justify-between gap-2">
                <div>
                  <p className="text-[13px] font-semibold leading-relaxed text-[var(--text-primary)]">{isEn ? leadInsight.observationEn : leadInsight.observationFa}</p>
                  <p className="text-[12px] leading-relaxed text-[var(--text-secondary)] mt-1">{leadInsight.suggestedActionFa}</p>
                </div>
                <button
                  type="button"
                  onClick={() => onInspectTrace(leadInsight.trace)}
                  className="mission-action-link self-start cursor-pointer"
                >
                  {tr('مشاهده منبع تحلیل', 'Inspect insight source')} <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <p className="text-xs text-[var(--text-secondary)]">{tr('هنوز بینش قابل ارائه‌ای وجود ندارد.', 'No insight available yet.')}</p>
            )}
          </div>

          <div className="mission-control-panel xl:col-span-6 flex flex-col">
            <div className="flex items-center gap-2 mb-3">
              <Activity className="w-4 h-4 text-[var(--text-secondary)]" />
              <h3 className="text-[13px] font-semibold">{tr('تازه‌ترین فعالیت', 'Recent activity')}</h3>
              <span className="text-[12px] text-[var(--text-secondary)] ms-auto">{tr('از گزارش ممیزی', 'From audit log')}</span>
            </div>
            {recentActivities.length === 0 ? (
              <p className="text-xs text-[var(--text-secondary)]">{tr('فعالیتی در محدوده دسترسی شما ثبت نشده است.', 'No permitted activity yet.')}</p>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)]">
                {recentActivities.map((event) => (
                  <div key={event.id} className="py-2.5 first:pt-0.5 last:pb-0.5">
                    <div className="text-[13px] font-semibold truncate text-[var(--text-primary)]">{event.titleFa}</div>
                    <div className="text-[12px] text-[var(--text-secondary)] truncate mt-0.5">{event.summary}</div>
                    <div className="text-[12px] text-[var(--text-secondary)] mt-1 flex flex-wrap gap-1.5 tabular-nums">
                      <span>{event.actorName}</span>
                      <span aria-hidden="true">·</span>
                      <span>{event.actorType === 'ai' ? tr('هوش مصنوعی', 'AI') : event.actorType === 'system' ? tr('سیستم', 'System') : tr('کاربر', 'User')}</span>
                      <span aria-hidden="true">·</span>
                      <time dateTime={event.timestampIso}>{isEn ? event.timestampIso.slice(0, 10) : jalaliDateLabel(event.timestampIso.slice(0, 10))}</time>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
