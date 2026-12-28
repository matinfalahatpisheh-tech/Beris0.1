import { useState } from 'react';
import { ArrowUpLeft, X } from 'lucide-react';
import { toPersianDigits } from '../../engine/persian.ts';
import { useI18n } from '../../i18n/index.tsx';
import { filterPermittedCapsuleActions, type CapsuleEvent } from '../os/capsuleTypes.ts';

interface IslandEventCardProps {
  event: CapsuleEvent;
  grantedPermissions?: ReadonlySet<string> | null;
  onAction?: (event: CapsuleEvent, actionId: string, answerOption?: string) => void;
  onDismiss?: () => void;
  isEn?: boolean;
}

/**
 * Structured assistant output inside the island: a draft (with confirm/cancel gates), a short
 * sourced answer, or an attention alert. Actions are filtered by server-granted permissions;
 * nothing is ever confirmed automatically.
 */
export function IslandEventCard({ event, grantedPermissions = null, onAction, onDismiss, isEn = false }: IslandEventCardProps) {
  const tr = (fa: string, en: string) => (isEn ? en : fa);
  const fmtNum = (n: number) => (isEn ? String(n) : toPersianDigits(n));
  const { formatMoney } = useI18n();
  const [sourceOpen, setSourceOpen] = useState(false);
  const actions = filterPermittedCapsuleActions(event.actions, grantedPermissions);
  const state = event.draft ? 'draft' : event.items ? 'answer' : 'alert';

  return (
    <div data-testid={`capsule-card-${state}`} className="island-card space-y-3">
      {event.draft ? (
        <>
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-0.5 min-w-0">
              <div className="flex items-center gap-2 text-[12px] island-text-muted tabular-nums">
                <span className="island-accent-text font-medium">{tr('پیش‌نویس', 'Draft')}</span>
                {typeof event.confidence === 'number' && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {tr(
                        `اطمینان ${fmtNum(Math.round(event.confidence * 100))}٪`,
                        `${Math.round(event.confidence * 100)}% confident`
                      )}
                    </span>
                  </>
                )}
              </div>
              <div className="text-[15px] font-semibold truncate">{event.title}</div>
            </div>
            {onDismiss && (
              <button type="button" onClick={onDismiss} aria-label={tr('بستن پیش‌نویس', 'Dismiss draft')} className="island-icon-btn island-press shrink-0">
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            )}
          </div>
          <div className="island-hairline-list">
            {event.draft.fields.slice(0, 3).map((field) => (
              <div key={field.label} className="py-1.5 flex items-center justify-between gap-3 text-[13px]">
                <span className="island-text-muted">{field.label}</span>
                <span className="font-medium tabular-nums truncate">{field.value}</span>
              </div>
            ))}
          </div>
          {event.draft.total && (
            <div className="pt-1 flex items-baseline justify-between gap-2">
              <button
                type="button"
                onClick={() => setSourceOpen((v) => !v)}
                aria-expanded={sourceOpen}
                className="island-link island-press text-[12px] font-medium"
              >
                {tr('منبع', 'Source')}
              </button>
              <div className="text-[20px] font-semibold tabular-nums">{formatMoney(event.draft.total.amountRial)}</div>
            </div>
          )}
          {sourceOpen && event.draft.total && (
            <div className="text-[12px] island-text-muted rounded-[10px] island-inset px-3 py-2 tabular-nums">
              {event.sourceLabel || event.draft.total.sourceId}
            </div>
          )}
          {event.question && (
            <div className="rounded-[14px] island-question p-2.5 space-y-2">
              <p className="text-[13px] leading-relaxed">{event.question.text}</p>
              <div className="flex flex-wrap gap-1.5">
                {event.question.options.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => onAction?.(event, 'clarify', opt)}
                    className="island-chip island-press min-h-[44px] px-3 text-[13px] font-medium"
                  >
                    {opt}
                  </button>
                ))}
              </div>
            </div>
          )}
          {actions.length > 0 && (
            <div className="flex items-center gap-2 pt-1">
              {actions.map((act) => (
                <button
                  key={act.id}
                  type="button"
                  onClick={() => onAction?.(event, act.id)}
                  className={`flex-1 min-h-[44px] px-4 rounded-full text-[13px] font-semibold island-press ${
                    act.intent === 'primary' ? 'island-primary-btn' : 'island-secondary-btn'
                  }`}
                >
                  {act.label}
                </button>
              ))}
            </div>
          )}
        </>
      ) : event.items ? (
        <>
          <div className="flex items-start justify-between gap-2">
            <div className="text-[15px] font-semibold">{event.title}</div>
            {onDismiss && (
              <button type="button" onClick={onDismiss} aria-label={tr('بستن پاسخ', 'Dismiss answer')} className="island-icon-btn island-press shrink-0">
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            )}
          </div>
          <div className="island-hairline-list">
            {event.items.slice(0, 3).map((item) => (
              <div key={item.label} className="py-1.5 flex items-center justify-between gap-3 text-[13px]">
                <span className="island-text-muted truncate">{item.label}</span>
                <span className="font-semibold tabular-nums shrink-0">{item.value}</span>
              </div>
            ))}
          </div>
          {actions[0] && (
            <button
              type="button"
              onClick={() => onAction?.(event, actions[0].id)}
              className="w-full min-h-[44px] rounded-full island-secondary-btn island-press text-[13px] font-medium inline-flex items-center justify-center gap-1.5"
            >
              <span>{actions[0].label}</span>
              <ArrowUpLeft className="w-4 h-4" strokeWidth={1.75} />
            </button>
          )}
        </>
      ) : (
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="island-alert-dot shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <div className="text-[13px] font-semibold truncate">{event.title}</div>
              {event.subtitle && <div className="text-[12px] island-text-muted truncate tabular-nums">{event.subtitle}</div>}
            </div>
          </div>
          {actions[0] && (
            <button
              type="button"
              onClick={() => onAction?.(event, actions[0].id)}
              className="min-h-[44px] px-3.5 rounded-full island-warning-btn island-press text-[13px] font-semibold shrink-0"
            >
              {actions[0].label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
