import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Circle,
  FileSpreadsheet,
  SkipForward,
  Upload,
  X,
} from 'lucide-react';
import { toPersianDigits } from '../../engine/persian.ts';
import { useI18n } from '../../i18n/index.tsx';
import { createIdempotencyKey, fetchApiJson, mutateApiJson } from '../../lib/apiClient.ts';
import { GlassCard } from '../os/GlassPrimitives.tsx';

type StepActionKind =
  | 'settings'
  | 'warehouse'
  | 'policies'
  | 'import'
  | 'photos'
  | 'scratch'
  | 'migration_preview';

interface OnboardingStep {
  id: string;
  titleFa: string;
  titleEn: string;
  descriptionFa: string;
  descriptionEn: string;
  completed: boolean;
  autoDetected: boolean;
  skipped: boolean;
  optional: boolean;
  actionKind: StepActionKind;
  phaseNoteFa?: string;
  phaseNoteEn?: string;
}

interface OnboardingStateDto {
  businessId: string;
  dismissed: boolean;
  activeStepId: string | null;
  completedCount: number;
  totalCount: number;
  progressPct: number;
  isComplete: boolean;
  canEdit: boolean;
  steps: OnboardingStep[];
}

// Session cache: the onboarding endpoint is heavy and views remount on every tab switch.
const ONBOARDING_CACHE_TTL_MS = 60_000;
const onboardingCache = new Map<string, { at: number; data: OnboardingStateDto }>();
const isOnboardingFinished = (d: OnboardingStateDto) => d.dismissed || d.isComplete;

// One state for the guide and for whoever gives it a place on a page.
const onboardingListeners = new Set<() => void>();
function publishOnboarding(token: string, data: OnboardingStateDto) {
  onboardingCache.set(token, { at: Date.now(), data });
  onboardingListeners.forEach((listener) => listener());
}
function subscribeOnboarding(listener: () => void) {
  onboardingListeners.add(listener);
  return () => {
    onboardingListeners.delete(listener);
  };
}

/**
 * Whether the setup guide still has a step to show. A page asks before it sets aside a place for the
 * guide, so a finished or dismissed guide leaves no empty tab behind.
 */
export function useOnboardingGuideOpen(authToken: string | null): boolean {
  const data = useSyncExternalStore(subscribeOnboarding, () => (authToken ? (onboardingCache.get(authToken)?.data ?? null) : null));
  useEffect(() => {
    if (!authToken || onboardingCache.has(authToken)) return;
    const controller = new AbortController();
    fetchApiJson<OnboardingStateDto>({ url: '/api/experience/onboarding', token: authToken, signal: controller.signal })
      .then((loaded) => {
        if (!controller.signal.aborted) publishOnboarding(authToken, loaded);
      })
      .catch(() => {
        /* the guide is optional: offline or not allowed means no guide */
      });
    return () => controller.abort();
  }, [authToken]);
  return Boolean(data && !isOnboardingFinished(data));
}

interface OnboardingGuideCardProps {
  authToken: string | null;
  onTriggerAction: (kind: StepActionKind) => void;
  onOpenQuickScan: () => void;
  onOpenImportExcel: () => void;
  onOpenNewSale: () => void;
}

export function OnboardingGuideCard({
  authToken,
  onTriggerAction,
  onOpenQuickScan,
  onOpenImportExcel,
  onOpenNewSale,
}: OnboardingGuideCardProps) {
  const { lang, t } = useI18n();
  const isEn = lang === 'en';
  const fmtNum = (n: number) => (isEn ? String(n) : toPersianDigits(n));
  const ArrowIcon = isEn ? ArrowRight : ArrowLeft;

  const [state, setState] = useState<OnboardingStateDto | null>(() =>
    authToken ? (onboardingCache.get(authToken)?.data ?? null) : null
  );
  const [busyStep, setBusyStep] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!authToken) return;
      const cached = onboardingCache.get(authToken);
      // Dismissed/complete guides are never refetched in this session; others reuse a fresh cache entry.
      if (cached && (isOnboardingFinished(cached.data) || Date.now() - cached.at < ONBOARDING_CACHE_TTL_MS)) {
        setState(cached.data);
        return;
      }
      try {
        const data = await fetchApiJson<OnboardingStateDto>({
          url: '/api/experience/onboarding',
          token: authToken,
          signal,
        });
        if (signal?.aborted) return;
        publishOnboarding(authToken, data);
        setState(data);
      } catch {
        // Quietly hide optional onboarding guide if unauthorized or offline
      }
    },
    [authToken]
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const updateState = async (
    key: string,
    payload: {
      markCompleted?: string;
      markSkipped?: string;
      dismissed?: boolean;
    }
  ) => {
    if (!authToken || !state?.canEdit) return;
    setBusyStep(key);
    try {
      const next = await mutateApiJson<OnboardingStateDto>({
        url: '/api/experience/onboarding',
        method: 'PUT',
        token: authToken,
        idempotencyKey: createIdempotencyKey(),
        body: payload,
      });
      publishOnboarding(authToken, next);
      setState(next);
    } catch {
      // Keep UI responsive
    } finally {
      setBusyStep(null);
    }
  };

  if (!state || state.dismissed || state.isComplete) return null;

  return (
    <GlassCard as="section" className="girih-subtle-bg space-y-4" aria-label={t('راه‌اندازی هوشمند', 'Guided Onboarding')}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-base font-bold text-[var(--text-primary)]">
            {t('راه‌اندازی قدم‌به‌قدم کسب‌وکار', 'Guided Business Setup')}
          </h2>
          <p className="text-xs text-[var(--text-secondary)]">
            {t(
              'هدف طراحی: آماده‌سازی اولیه در حدود ۱۰ دقیقه. هر مرحله را می‌توانید ذخیره یا رد کنید.',
              'Design goal: ~10 minute initial setup. You can skip or resume any step.'
            )}
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <span className="text-xs font-bold tabular-nums text-[var(--brand-primary)]">
            {fmtNum(state.progressPct)}٪ ({fmtNum(state.completedCount)}/{fmtNum(state.totalCount)})
          </span>
          {state.canEdit && (
            <button
              type="button"
              onClick={() => void updateState('dismiss', { dismissed: true })}
              aria-label={t('بستن راهنمای راه‌اندازی', 'Dismiss setup guide')}
              className="w-8 h-8 rounded-full hover:bg-[var(--bg-surface-muted)] flex items-center justify-center text-[var(--text-secondary)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Progress Bar */}
      <div className="h-1.5 w-full rounded-full bg-[var(--bg-surface-muted)] overflow-hidden">
        <div
          className="h-full rounded-full bg-[var(--brand-primary)] transition-[width] duration-300"
          style={{ width: `${Math.min(100, Math.max(4, state.progressPct))}%` }}
        />
      </div>

      {/* Step Checklist */}
      <div className="divide-y divide-[var(--border-hairline)] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)]/60 overflow-hidden">
        {state.steps.map((step) => {
          const done = step.completed;
          return (
            <div key={step.id} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-start gap-2.5 min-w-0">
                {done ? (
                  <CheckCircle2 className="w-4 h-4 text-[var(--status-success)] shrink-0 mt-0.5" />
                ) : (
                  <Circle className="w-4 h-4 text-[var(--text-secondary)] shrink-0 mt-0.5" />
                )}
                <div className="min-w-0">
                  <div className={`text-xs font-semibold ${done ? 'text-[var(--text-secondary)] line-through' : 'text-[var(--text-primary)]'}`}>
                    {isEn ? step.titleEn : step.titleFa}
                    {step.skipped && !done && (
                      <span className="ms-2 text-[12px] font-normal text-[var(--text-secondary)]">
                        ({t('رد شده', 'Skipped')})
                      </span>
                    )}
                  </div>
                  <div className="text-[12px] text-[var(--text-secondary)] mt-0.5 leading-relaxed">
                    {isEn ? step.descriptionEn : step.descriptionFa}
                  </div>
                  {step.phaseNoteFa && (
                    <div className="text-[12px] text-[var(--brand-primary)] mt-1">
                      {isEn ? step.phaseNoteEn : step.phaseNoteFa}
                    </div>
                  )}
                </div>
              </div>

              {!done && (
                <div className="flex items-center gap-1.5 shrink-0">
                  {step.actionKind === 'import' ? (
                    <>
                      <button
                        type="button"
                        onClick={onOpenQuickScan}
                        className="min-h-[32px] px-2.5 rounded-lg bg-[var(--brand-primary-soft)] text-[var(--brand-primary)] text-[12px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Upload className="w-3 h-3" />
                        <span>{t('اسکن', 'Scan')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={onOpenImportExcel}
                        className="min-h-[32px] px-2.5 rounded-lg bg-[var(--bg-surface-muted)] text-[var(--text-primary)] text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer"
                      >
                        <FileSpreadsheet className="w-3 h-3" />
                        <span>{t('اکسل', 'Excel')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={onOpenNewSale}
                        className="min-h-[32px] px-2.5 rounded-lg bg-[var(--bg-surface-muted)] text-[var(--text-primary)] text-[12px] font-medium cursor-pointer"
                      >
                        {t('شروع از صفر', 'Scratch')}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onTriggerAction(step.actionKind)}
                      className="min-h-[32px] px-3 rounded-lg bg-[var(--brand-primary-soft)] text-[var(--brand-primary)] text-[12px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <span>{t('تکمیل', 'Set up')}</span>
                      <ArrowIcon className="w-3 h-3" />
                    </button>
                  )}

                  {state.canEdit && (
                    <button
                      type="button"
                      disabled={busyStep === step.id}
                      onClick={() => void updateState(step.id, { markSkipped: step.id })}
                      aria-label={t(`رد کردن ${step.titleFa}`, `Skip ${step.titleEn}`)}
                      className="min-h-[32px] px-2 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)] text-[12px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    >
                      <SkipForward className="w-3 h-3" />
                      <span className="hidden sm:inline">{t('بعداً', 'Skip')}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </GlassCard>
  );
}
