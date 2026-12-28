import { type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { AnimatePresence, animate, motion, useMotionValue, useReducedMotion } from 'motion/react';
import { exitFast, materialise, projectMomentum, rubberband, spring } from '../../lib/motion.ts';
import {
  ArrowDownLeft,
  ArrowUpRight,
  BookOpen,
  Camera,
  CheckCircle2,
  Package,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import { jalaliDateLabel } from '../../engine/jalali.ts';
import { formatToman } from '../../engine/money.ts';
import { toPersianDigits } from '../../engine/persian.ts';
import type { SourceTrace } from '../../engine/types.ts';
import { useI18n } from '../../i18n/index.tsx';

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Keeps Tab / Shift+Tab inside `dialog`. Works with React and native keyboard events. */
export function trapTabKey(
  event: { key: string; shiftKey: boolean; preventDefault: () => void },
  dialog: HTMLElement | null
) {
  if (event.key !== 'Tab' || !dialog) return;
  const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => element.getAttribute('aria-hidden') !== 'true'
  );

  if (focusable.length === 0) {
    event.preventDefault();
    dialog.focus();
    return;
  }

  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
    event.preventDefault();
    first.focus();
  }
}

/**
 * Focus trap for modal surfaces: while `active`, Tab cycles inside `containerRef`.
 * Listens on the document so it also pulls focus back in when it has escaped.
 */
export function useFocusTrap(containerRef: { current: HTMLElement | null }, active: boolean) {
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => trapTabKey(event, containerRef.current);
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [active, containerRef]);
}

/**
 * Keeps a sheet's body mounted for `exitMs` after `open` turns false, so exit animations
 * still play, but renders nothing while it has been closed for a while.
 */
export function useMountWhileOpen(open: boolean, exitMs = 400) {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    const timer = window.setTimeout(() => setMounted(false), exitMs);
    return () => window.clearTimeout(timer);
  }, [open, exitMs]);
  return open || mounted;
}

/**
 * Reusable Spatial Glass Card (24px radius, backdrop-blur-xl, single-level hairline border).
 */
export function GlassCard({
  children,
  className = '',
  as: Tag = 'div',
  'aria-label': ariaLabel,
  'data-testid': dataTestId,
}: {
  children: ReactNode;
  className?: string;
  as?: 'div' | 'section' | 'article';
  'aria-label'?: string;
  'data-testid'?: string;
}) {
  return (
    <Tag
      className={`glass-card p-5 ${className}`}
      aria-label={ariaLabel}
      data-testid={dataTestId}
    >
      {children}
    </Tag>
  );
}

/**
 * Responsive Bottom Sheet on mobile / Side Glass Sheet on desktop.
 * Keeps main canvases uncluttered while preserving full depth and auditability.
 */
export function GlassSheet({
  open,
  title,
  subtitle,
  onClose,
  children,
  footer,
  maxWidthClass = 'max-w-[520px]',
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  maxWidthClass?: string;
}) {
  const { t, dir } = useI18n();
  const reduced = useReducedMotion();
  const dialogRef = useRef<HTMLElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Vertical offset of the bottom sheet, driven 1:1 by the finger and then by a spring.
  const sheetY = useMotionValue(0);
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    startOffset: number;
    samples: Array<{ t: number; y: number }>;
  } | null>(null);
  const isSideLayout = () =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 640px)').matches
      : false;

  useEffect(() => {
    if (!open) return;
    sheetY.stop();
    sheetY.set(0);
  }, [open, sheetY]);

  const handleDragStart = (event: ReactPointerEvent<HTMLElement>) => {
    if (isSideLayout()) return;
    if ((event.target as HTMLElement).closest('button, a, input, select, textarea')) return;
    sheetY.stop(); // never lock input: a running animation is interrupted from its current value
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startOffset: sheetY.get(),
      samples: [{ t: performance.now(), y: event.clientY }],
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handleDragMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const raw = drag.startOffset + (event.clientY - drag.startY);
    const height = dialogRef.current?.offsetHeight || 480;
    // Past the open position the sheet resists: the further you pull, the less it follows.
    sheetY.set(raw < 0 ? -rubberband(-raw, height) : raw);
    const now = performance.now();
    drag.samples.push({ t: now, y: event.clientY });
    while (drag.samples.length > 2 && now - drag.samples[0].t > 120) drag.samples.shift();
  };

  const handleDragEnd = (event: ReactPointerEvent<HTMLElement>, cancelled = false) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);

    const first = drag.samples[0];
    const last = drag.samples[drag.samples.length - 1];
    const seconds = (last.t - first.t) / 1000;
    const velocity = seconds > 0 ? (last.y - first.y) / seconds : 0; // px/s, positive = downward
    const height = dialogRef.current?.offsetHeight || 480;
    const projected = sheetY.get() + projectMomentum(velocity);
    const shouldDismiss = !cancelled && projected > height * 0.35;

    if (shouldDismiss) {
      if (!reduced) animate(sheetY, height + 48, { ...spring.momentum, velocity });
      onCloseRef.current();
    } else if (reduced) {
      sheetY.set(0);
    } else {
      animate(sheetY, 0, { ...spring.momentum, velocity });
    }
  };

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTarget =
      dialogRef.current?.querySelector<HTMLElement>(
        'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
      ) ?? closeButtonRef.current ?? dialogRef.current;
    focusTarget?.focus();

    return () => {
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, [open]);

  const handleDialogKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      onCloseRef.current();
      return;
    }
    trapTabKey(event, dialogRef.current);
  };

  // Enter and exit share one path: opacity + scale 0.98 (side panels also slide from the inline-end edge).
  const surface = materialise(reduced);
  const slideX = !reduced && isSideLayout() ? (dir === 'ltr' ? 40 : -40) : 0;

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-stretch sm:justify-end">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: { duration: 0.18 } }}
            exit={{ opacity: 0, transition: exitFast }}
            onClick={onClose}
            className="scrim-blur fixed inset-0 bg-black/38 backdrop-blur-md"
          />

          <motion.aside
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={title}
            tabIndex={-1}
            onKeyDown={handleDialogKeyDown}
            initial={{ ...surface.initial, x: slideX }}
            animate={{ ...surface.animate, x: 0 }}
            exit={{ ...surface.exit, x: slideX }}
            style={{ y: sheetY, transformOrigin: slideX ? '50% 50%' : '50% 100%' }}
            className={`mac-glass-window relative z-10 w-full ${maxWidthClass} max-h-[90vh] sm:max-h-full sm:h-full frosted-surface border-t sm:border-t-0 sm:border-s border-[var(--border-hairline)] rounded-t-[var(--radius-xl)] sm:rounded-none sm:rounded-s-[var(--radius-xl)] flex flex-col overflow-hidden`}
          >
            {/* Drag zone (touch sheets): grabber + header. 1:1 pointer drag, release hands velocity to the spring. */}
            <div
              data-sheet-drag-zone="true"
              onPointerDown={handleDragStart}
              onPointerMove={handleDragMove}
              onPointerUp={(event) => handleDragEnd(event)}
              onPointerCancel={(event) => handleDragEnd(event, true)}
              className="touch-none sm:touch-auto"
            >
            {/* Mobile grabber */}
            <div className="sm:hidden flex justify-center pt-2.5 pb-1">
              <div className="w-10 h-1.5 rounded-full bg-black/15 dark:bg-white/20" />
            </div>

            <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-base font-bold text-[var(--text-primary)] truncate">{title}</h2>
                {subtitle && (
                  <p className="text-xs text-[var(--text-secondary)] mt-0.5 leading-relaxed">{subtitle}</p>
                )}
              </div>
              <button
                type="button"
                onClick={onClose}
                ref={closeButtonRef}
                aria-label={t('بستن', 'Close')}
                className="w-10 h-10 rounded-full hover:bg-[var(--bg-surface-muted)] flex items-center justify-center shrink-0 cursor-pointer transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            </div>

            <div className="scroll-edge-fade flex-1 overflow-y-auto px-5 py-4 space-y-4">{children}</div>

            {footer && (
              <div className="px-5 py-3.5 border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 pb-safe">
                {footer}
              </div>
            )}
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}

export interface DecisionTwinSummary {
  liquidDeltaRial: number;
  projectedLiquidAfterRial: number;
  inventoryDeltaLabelFa?: string;
  warningFa?: string;
  directionLabelFa: string;
}

/**
 * Inline Decision Twin bar shown right before approving any invoice, handoff, or payment.
 * Explains live liquidity & stock effect in plain Persian without hiding complexity.
 */
export function InlineDecisionTwin({ summary }: { summary: DecisionTwinSummary }) {
  const isPositive = summary.liquidDeltaRial >= 0;
  return (
    <div className="rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] p-3.5 space-y-2">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-[var(--text-primary)]">
          اثر زنده این اقدام پیش از تأیید نهایی
        </span>
        <span className="text-[var(--text-secondary)]">{summary.directionLabelFa}</span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs tabular-nums">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[var(--text-secondary)] flex items-center gap-1">
            {isPositive ? (
              <ArrowDownLeft className="w-3.5 h-3.5 text-[var(--status-success)] shrink-0" />
            ) : (
              <ArrowUpRight className="w-3.5 h-3.5 text-[var(--status-danger)] shrink-0" />
            )}
            <span>تغییر نقدینگی</span>
          </span>
          <span
            className={`font-bold ${
              isPositive ? 'text-[var(--status-success)]' : 'text-[var(--status-danger)]'
            }`}
          >
            {isPositive ? '+' : ''}
            {formatToman(summary.liquidDeltaRial)}
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-[var(--text-secondary)]">نقدینگی پس از ثبت</span>
          <span className="font-bold text-[var(--text-primary)]">
            {formatToman(summary.projectedLiquidAfterRial)}
          </span>
        </div>

        {summary.inventoryDeltaLabelFa && (
          <div className="sm:col-span-2 flex items-center justify-between gap-2 pt-1.5 border-t border-[var(--border-hairline)]">
            <span className="text-[var(--text-secondary)] flex items-center gap-1">
              <Package className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />
              <span>اثر روی موجودی انبار</span>
            </span>
            <span className="font-semibold text-[var(--text-primary)]">{summary.inventoryDeltaLabelFa}</span>
          </div>
        )}
      </div>

      {summary.warningFa && (
        <p className="text-[11px] leading-relaxed text-[var(--status-warning)] font-medium pt-1">
          {summary.warningFa}
        </p>
      )}
    </div>
  );
}

/**
 * One-Tap SourceTrace Vertical Timeline Sheet.
 * Visualizes the full auditable chain: OCR/Source -> Human Review -> Manager Approval -> Ledger Entry.
 */
export function SourceTraceTimelineSheet({
  trace,
  onClose,
}: {
  trace: SourceTrace | null;
  onClose: () => void;
}) {
  const steps = trace
    ? [
        {
          id: 'capture',
          icon: Camera,
          title: 'ثبت یا استخراج منشأ',
          desc: trace.formula,
          meta: trace.lineRef ? `مرجع: ${trace.lineRef}` : trace.documentIds[0] ? `شناسه: ${trace.documentIds[0]}` : 'ثبت سیستمی',
          done: true,
        },
        {
          id: 'review',
          icon: UserCheck,
          title: 'بازبینی و کنترل انسانی',
          desc: trace.actorName
            ? `بررسی و تطبیق توسط ${trace.actorName}`
            : 'در مسیر بررسی انسانی (هیچ خروجی AI بدون بازبینی ثبت نمی‌شود)',
          meta: trace.timestampIso ? jalaliDateLabel(trace.timestampIso.slice(0, 10)) : 'ثبت در گزارش ممیزی',
          done: Boolean(trace.actorName || trace.details.length > 0),
        },
        {
          id: 'approval',
          icon: ShieldCheck,
          title: 'تأیید مدیر و کنترل سیاست دسترسی',
          desc: 'تطبیق با نقش کاربری، ساعت شیفت تهران و سقف ریالی مجاز',
          meta: trace.documentIds.length > 0 ? `${toPersianDigits(trace.documentIds.length)} سند پشتیبان` : 'آماده ممیزی',
          done: trace.documentIds.length > 0,
        },
        {
          id: 'posted',
          icon: BookOpen,
          title: 'ثبت قطعی در دفتر کل و ردپای حسابرسی',
          desc:
            trace.details.length > 0
              ? trace.details.slice(0, 2).join(' · ')
              : 'سند حسابداری دوطرفه و لاگ ممیزی بدون امکان ویرایش پنهانی',
          meta: 'تراز قطعی ریالی',
          done: true,
        },
      ]
    : [];

  return (
    <GlassSheet
      open={Boolean(trace)}
      title="زنجیره اثبات منشأ و حسابرسی"
      subtitle={trace?.label}
      onClose={onClose}
    >
      {trace && (
        <div className="space-y-5">
          <div className="space-y-0">
            {steps.map((step, index) => {
              const Icon = step.icon;
              const isLast = index === steps.length - 1;
              return (
                <div key={step.id} className="flex items-stretch gap-3.5">
                  <div className="flex flex-col items-center shrink-0">
                    <div
                      className={`w-9 h-9 rounded-full flex items-center justify-center border ${
                        step.done
                          ? 'bg-[var(--brand-primary-soft)] border-[var(--brand-primary)]/30 text-[var(--brand-primary)]'
                          : 'bg-[var(--bg-surface-muted)] border-[var(--border-hairline)] text-[var(--text-secondary)]'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    {!isLast && <div className="w-px flex-1 bg-[var(--border-hairline)] my-1 min-h-[26px]" />}
                  </div>

                  <div className={`min-w-0 flex-1 ${isLast ? '' : 'pb-5'}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-[var(--text-primary)]">{step.title}</span>
                      {step.done && <CheckCircle2 className="w-3.5 h-3.5 text-[var(--status-success)] shrink-0" />}
                    </div>
                    <p className="text-xs text-[var(--text-secondary)] mt-1 leading-relaxed">{step.desc}</p>
                    <div className="text-[11px] text-[var(--text-secondary)]/85 mt-1 tabular-nums">{step.meta}</div>
                  </div>
                </div>
              );
            })}
          </div>

          {trace.details.length > 0 && (
            <div className="pt-3 border-t border-[var(--border-hairline)] space-y-2">
              <div className="text-xs font-semibold text-[var(--text-secondary)]">جزئیات عددی و اسناد پشتیبان</div>
              {trace.details.map((line, i) => (
                <div key={i} className="text-xs p-3 rounded-2xl bg-[var(--bg-canvas)] text-[var(--text-primary)] tabular-nums">
                  {line}
                </div>
              ))}
            </div>
          )}

          {trace.documentIds.length > 0 && (
            <div className="text-xs text-[var(--text-secondary)] tabular-nums">
              شناسه‌های سند: {trace.documentIds.join(' · ')}
            </div>
          )}
        </div>
      )}
    </GlassSheet>
  );
}
