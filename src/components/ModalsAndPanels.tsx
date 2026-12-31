import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ConflictHttpError } from '../lib/apiClient.ts';
import { exitFast, materialise } from '../lib/motion.ts';
import { AlertCircle, CheckCircle2, CreditCard, Info, Plus, Trash2, X } from 'lucide-react';
import { computeInvoiceTotals, computePartyBalance, invoiceOpenBalanceRial, simulateInvoiceImpact, validateSayadId } from '../engine/accounting.ts';
import { invoiceConfirmPermissions } from '../engine/authorization.ts';
import { addDaysIso, jalaliDateLabel, todayIsoDate } from '../engine/jalali.ts';
import { formatToman, rialToToman, tomanToRial } from '../engine/money.ts';
import { toPersianDigits } from '../engine/persian.ts';
import type {
  CheckRecord,
  CheckStatus,
  ComputedInvoice,
  InvoiceRecord,
  InvoiceType,
  Party,
  Product,
  SourceTrace,
} from '../engine/types.ts';
import { useWorkspaceContext } from '../contexts/WorkspaceContext.tsx';
import { SourceTraceButton } from './SourceTraceButton.tsx';
import { chequeClearedQuestion } from './chequeWords.ts';
import { useAsyncAction } from './enterprise/useAsyncAction.ts';
import { ConfirmAction } from './os/ConfirmAction.tsx';
import { PagedItems } from './os/ListPager.tsx';

export type DetailPanelItem =
  | { kind: 'trace'; trace: SourceTrace }
  | { kind: 'check'; check: CheckRecord }
  | { kind: 'invoice'; invoice: InvoiceRecord }
  | null;

interface DetailPanelProps {
  item: DetailPanelItem;
  parties: Party[];
  checks: CheckRecord[];
  onClose: () => void;
  onChangeCheckStatus: (checkId: string, nextStatus: CheckStatus, endorsedToPartyId?: string) => Promise<void>;
  onSendReminder: (partyId: string, channel: 'sms' | 'bale' | 'eitaa', tone: 'ملایم' | 'رسمی' | 'قاطع', body: string) => Promise<void>;
  onConfirmDraft: (invoiceId: string) => Promise<void>;
  onReverseInvoice: (invoiceId: string) => Promise<void>;
}

export function DetailPanel({
  item,
  parties,
  checks,
  onClose,
  onChangeCheckStatus,
  onSendReminder,
  onConfirmDraft,
  onReverseInvoice,
}: DetailPanelProps) {
  const [endorsePartyId, setEndorsePartyId] = useState(parties.find((p) => p.type === 'supplier')?.id ?? parties[0]?.id ?? '');
  const { run: runOnce, isBusy: isRunning } = useAsyncAction();
  const [chequeError, setChequeError] = useState<{ checkId: string; message: string } | null>(null);
  const chequeBusy = isRunning('cheque');
  const changeCheque = async (checkId: string, nextStatus: CheckStatus, endorsedToPartyId?: string) => {
    setChequeError(null);
    try {
      await runOnce('cheque', () => onChangeCheckStatus(checkId, nextStatus, endorsedToPartyId));
    } catch (err) {
      setChequeError({ checkId, message: err instanceof Error ? err.message : 'تغییر وضعیت چک انجام نشد.' });
    }
  };
  const today = todayIsoDate();
  const reduced = useReducedMotion();
  const surface = materialise(reduced);
  // The panel sits on the left edge: it slides in from there and leaves the same way.
  const edgeX = reduced ? 0 : -48;

  return (
    <AnimatePresence>
      {item && (
        <>
          {/* Backdrop: the panel floats over the page at every width, and a click outside closes it. */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: exitFast }}
            onClick={onClose}
            className="scrim-blur fixed inset-0 bg-black/35 backdrop-blur-xs z-40"
          />

          {/* Left-edge panel. It is drawn after the whole page, so it must stay fixed: in the page's flow it
              would land below the last screenful and opening a document would look like nothing happened. */}
          <motion.aside
            initial={{ ...surface.initial, x: edgeX }}
            animate={{ ...surface.animate, x: 0 }}
            exit={{ ...surface.exit, x: edgeX }}
            aria-label="جزئیات انتخاب‌شده"
            className="mac-glass-window fixed top-0 left-0 bottom-0 w-full max-w-[360px] z-50 frosted-surface border-r border-[var(--border-hairline)] p-5 overflow-y-auto"
          >
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-[var(--border-hairline)]">
              <div className="font-semibold text-sm flex items-center gap-2">
                <Info className="w-4 h-4 text-[var(--brand-primary)]" />
                <span>
                  {item.kind === 'trace'
                    ? 'منبع و فرمول عدد'
                    : item.kind === 'check'
                      ? 'پرونده چک'
                      : 'جزئیات فاکتور'}
                </span>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="بستن پنل جزئیات"
                className="w-9 h-9 rounded-full hover:bg-[var(--bg-surface-muted)] flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {item.kind === 'trace' && (
              <div className="space-y-4">
                <div className="text-base font-bold">{item.trace.label}</div>
                <div className="p-3.5 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] space-y-1.5">
                  <div className="text-xs text-[var(--text-secondary)]">فرمول قطعی محاسبه:</div>
                  <div className="text-sm font-medium leading-relaxed">{item.trace.formula}</div>
                </div>
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-[var(--text-secondary)]">جزئیات و اسناد پشتیبان:</div>
                  {item.trace.details.map((d, i) => (
                    <div key={i} className="text-sm p-2.5 rounded-xl bg-[var(--bg-canvas)]/70 tabular-nums">
                      {d}
                    </div>
                  ))}
                  {(item.trace.actorName || item.trace.timestampIso || item.trace.lineRef) && (
                    <div className="p-2.5 rounded-xl bg-[var(--brand-primary-soft)]/50 text-xs text-[var(--text-secondary)] space-y-1 tabular-nums">
                      {item.trace.actorName && <div>ثبت‌کننده / بررسی‌کننده: {item.trace.actorName}</div>}
                      {item.trace.timestampIso && <div>زمان ثبت: {jalaliDateLabel(item.trace.timestampIso.slice(0, 10))}</div>}
                      {item.trace.lineRef && <div>مرجع ردیف / صفحه: {item.trace.lineRef}</div>}
                    </div>
                  )}
                  {item.trace.documentIds.length > 0 && (
                    <div className="text-xs text-[var(--text-secondary)] pt-2">
                      شناسه اسناد: {item.trace.documentIds.join('، ')}
                    </div>
                  )}
                </div>
              </div>
            )}

            {item.kind === 'check' && (() => {
              const c = item.check;
              const checkParty = parties.find((p) => p.id === c.partyId);
              const pSummary = checkParty ? computePartyBalance(checkParty, [], checks, [], today) : undefined;
              return (
                <div className="space-y-4">
                  <div>
                    <div className="text-lg font-bold">{c.partyName}</div>
                    <div className="text-2xl font-bold text-[var(--brand-primary)] mt-1 tabular-nums">
                      {formatToman(c.amountRial)}
                    </div>
                    <div className="text-xs text-[var(--text-secondary)] mt-1 tabular-nums">
                      سریال {toPersianDigits(c.serialNumber)} · {c.bankName} · سررسید {jalaliDateLabel(c.dueDateIso)}
                    </div>
                  </div>

                  {/* Customer Risk Ring */}
                  {pSummary && (
                    <div className="p-3.5 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] flex items-center gap-3">
                      <div className="relative w-12 h-12 shrink-0 flex items-center justify-center">
                        <svg className="w-12 h-12 -rotate-90" viewBox="0 0 36 36">
                          <circle cx="18" cy="18" r="15" fill="none" stroke="currentColor" strokeWidth="3" className="text-black/10 dark:text-white/10" />
                          <circle
                            cx="18"
                            cy="18"
                            r="15"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="3"
                            strokeDasharray={`${pSummary.riskScore}, 100`}
                            className={
                              pSummary.riskLevel === 'بالا'
                                ? 'text-[var(--status-danger)]'
                                : pSummary.riskLevel === 'متوسط'
                                  ? 'text-[var(--status-warning)]'
                                  : 'text-[var(--status-success)]'
                            }
                          />
                        </svg>
                        <span className="absolute text-xs font-bold tabular-nums">{toPersianDigits(pSummary.riskScore)}</span>
                      </div>
                      <div className="text-xs">
                        <div className="font-semibold">امتیاز ریسک مشتری: {pSummary.riskLevel}</div>
                        <div className="text-[var(--text-secondary)] mt-0.5 tabular-nums">
                          چک برگشتی: {toPersianDigits(pSummary.bouncedChecksCount)} · تأخیر: {toPersianDigits(pSummary.maxOverdueDays)} روز
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="p-3 rounded-xl bg-[var(--bg-canvas)] text-xs space-y-1 tabular-nums">
                    <div>شناسه صیاد (۱۶ رقم): {toPersianDigits(c.sayadId)}</div>
                    <div>وضعیت فعلی: {c.status}</div>
                    {c.endorsedToPartyName && <div>واگذار شده به: {c.endorsedToPartyName}</div>}
                  </div>

                  {/* Status Flow Actions */}
                  {(c.status === 'in_flow' || c.status === 'deposited' || c.status === 'bounced') && (
                    <div className="space-y-2 pt-2">
                      <div className="text-xs font-semibold text-[var(--text-secondary)]">تغییر وضعیت در چرخه چک:</div>
                      {c.status === 'in_flow' && (
                        <button
                          type="button"
                          disabled={chequeBusy}
                          onClick={() => void changeCheque(c.id, 'deposited')}
                          className="w-full disabled:opacity-50 min-h-[40px] rounded-full bg-[var(--bg-surface-muted)] text-xs font-medium cursor-pointer"
                        >
                          خواباندن چک به بانک
                        </button>
                      )}
                      <ConfirmAction
                        key={`cleared:${c.id}`}
                        disabled={chequeBusy}
                        question={chequeClearedQuestion(c)}
                        confirmLabel="بله، وصول شد"
                        onConfirm={() => onChangeCheckStatus(c.id, 'cleared')}
                        className="w-full min-h-[42px] rounded-full bg-[var(--brand-primary)] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                      >
                        تأیید وصول شدن چک ✓
                      </ConfirmAction>
                      {c.status !== 'bounced' && (
                        <button
                          type="button"
                          disabled={chequeBusy}
                          onClick={() => void changeCheque(c.id, 'bounced')}
                          className="w-full disabled:opacity-50 min-h-[40px] rounded-full border border-[var(--status-danger)] text-[var(--status-danger)] text-xs font-medium cursor-pointer"
                        >
                          ثبت برگشت خوردن چک
                        </button>
                      )}
                      {c.status === 'in_flow' && c.direction === 'receivable' && parties.length > 1 && (
                        <div className="p-3 rounded-xl bg-[var(--bg-canvas)] space-y-2">
                          <label className="text-xs font-medium">واگذاری (ظهرنویسی) به:</label>
                          <select
                            value={endorsePartyId}
                            onChange={(e) => setEndorsePartyId(e.target.value)}
                            className="w-full px-2.5 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-xs"
                          >
                            {parties.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={chequeBusy}
                            onClick={() => void changeCheque(c.id, 'endorsed', endorsePartyId)}
                            className="w-full disabled:opacity-50 min-h-[38px] rounded-full bg-[var(--brand-gold)] text-white text-xs font-medium cursor-pointer"
                          >
                            ثبت واگذاری چک
                          </button>
                        </div>
                      )}
                      {chequeError?.checkId === c.id && (
                        <p role="alert" className="text-xs text-[var(--status-danger)]">
                          {chequeError.message}
                        </p>
                      )}
                    </div>
                  )}

                  {c.direction === 'receivable' && (
                    <button
                      type="button"
                      onClick={() =>
                        onSendReminder(
                          c.partyId,
                          'sms',
                          'رسمی',
                          `با سلام، یادآوری سررسید چک شماره ${c.serialNumber} به مبلغ ${formatToman(
                            c.amountRial
                          )} در تاریخ ${jalaliDateLabel(c.dueDateIso)}.`
                        )
                      }
                      className="w-full min-h-[40px] rounded-full bg-[var(--brand-gold-soft)] text-[var(--brand-gold)] text-xs font-medium cursor-pointer"
                    >
                      ارسال یادآوری سررسید (پیامک)
                    </button>
                  )}
                </div>
              );
            })()}

            {item.kind === 'invoice' && (
              <div className="space-y-4">
                <div>
                  <div className="text-xs text-[var(--text-secondary)]">{item.invoice.number}</div>
                  <div className="text-lg font-bold mt-0.5">{item.invoice.partyName}</div>
                  <div className="text-xs text-[var(--text-secondary)] mt-1 tabular-nums">
                    صدور: {jalaliDateLabel(item.invoice.issueDateIso)} · سررسید: {jalaliDateLabel(item.invoice.dueDateIso)}
                  </div>
                </div>

                <div className="space-y-2">
                  <PagedItems items={item.invoice.lines} pageSize={6} resetKey={item.invoice.id}>{(l, idx) => (
                    <div key={idx} className="p-2.5 rounded-xl bg-[var(--bg-canvas)] text-xs flex items-center justify-between tabular-nums">
                      <div>
                        <div className="font-medium">{l.description}</div>
                        <div className="text-[var(--text-secondary)]">
                          {toPersianDigits(l.qty)} {l.unit} × {formatToman(l.unitPriceRial)}
                        </div>
                      </div>
                      <div className="font-semibold">{formatToman(l.netRial)}</div>
                    </div>
                  )}</PagedItems>
                </div>

                <div className="p-3.5 rounded-2xl bg-[var(--bg-canvas)] space-y-1 text-sm tabular-nums">
                  <div className="flex justify-between">
                    <span className="text-[var(--text-secondary)]">جمع کل:</span>
                    <span className="font-bold text-[var(--brand-primary)]">{formatToman(item.invoice.grandTotalRial)}</span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-[var(--text-secondary)]">پرداخت‌شده:</span>
                    <span>{formatToman(item.invoice.paidTotalRial)}</span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-[var(--text-secondary)]">مانده نسیه:</span>
                    <span>{formatToman(invoiceOpenBalanceRial(item.invoice))}</span>
                  </div>
                </div>

                {item.invoice.status === 'draft' && (item.invoice.docKind ?? 'invoice') === 'invoice' && (
                  <button
                    type="button"
                    onClick={() => onConfirmDraft(item.invoice.id)}
                    className="w-full min-h-[42px] rounded-full bg-[var(--brand-primary)] text-white text-xs font-semibold cursor-pointer"
                  >
                    تأیید و ثبت قطعی
                  </button>
                )}
                {item.invoice.status === 'confirmed' && (
                  <button
                    type="button"
                    onClick={() => onReverseInvoice(item.invoice.id)}
                    className="w-full min-h-[40px] rounded-full border border-[var(--status-danger)] text-[var(--status-danger)] text-xs font-medium cursor-pointer"
                  >
                    برگردان سند (ثبت سند معکوس)
                  </button>
                )}
              </div>
            )}
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}

export interface AssistantDraftPreview {
  type: InvoiceType;
  partyId: string;
  partyName: string;
  issueDateIso: string;
  dueDateIso: string;
  paymentMode: 'cash' | 'bank' | 'credit' | 'check';
  computed: ComputedInvoice;
  providerName: string;
}

export function CommandDraftSheet({
  open,
  draft,
  clarifyingQuestion,
  queryMessage,
  onClose,
  onConfirm,
  onInspectTrace,
}: {
  open: boolean;
  draft: AssistantDraftPreview | null;
  clarifyingQuestion: string | null;
  queryMessage: string | null;
  onClose: () => void;
  onConfirm: (draft: AssistantDraftPreview, asDraftOnly: boolean) => Promise<void>;
  onInspectTrace: (trace: SourceTrace) => void;
}) {
  const [busy, setBusy] = useState(false);
  const reduced = useReducedMotion();
  const surface = materialise(reduced);

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: exitFast }}
            onClick={onClose}
            className="scrim-blur fixed inset-0 bg-black/40 backdrop-blur-xs z-50"
          />
          <motion.div
            {...surface}
            style={{ transformOrigin: '50% 100%' }}
            className="mac-glass-window fixed bottom-0 left-0 right-0 sm:max-w-xl sm:mx-auto sm:bottom-6 sm:rounded-3xl rounded-t-3xl frosted-surface border border-[var(--border-hairline)] p-5 z-50"
          >
            <div className="w-10 h-1.5 bg-black/15 dark:bg-white/20 rounded-full mx-auto mb-4 sm:hidden" />

            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-[var(--brand-gold-soft)] text-[var(--brand-gold)]">
                  پیش‌نویس دستیار
                </span>
                {draft && <span className="text-xs text-[var(--text-secondary)]">{draft.providerName}</span>}
              </div>
              <button type="button" onClick={onClose} className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            {clarifyingQuestion && (
              <div className="space-y-3 py-2">
                <div className="text-base font-semibold">{clarifyingQuestion}</div>
                <p className="text-xs text-[var(--text-secondary)]">
                  دستیار برای حفظ دقت حسابداری، در موارد مبهم حدس نمی‌زند. دستور را کامل‌تر در نوار پایین بنویسید.
                </p>
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[42px] px-5 rounded-full bg-[var(--brand-primary)] text-white text-sm font-medium cursor-pointer"
                >
                  متوجه شدم
                </button>
              </div>
            )}

            {queryMessage && (
              <div className="space-y-3 py-2">
                <div className="text-base font-bold text-[var(--brand-primary)]">{queryMessage}</div>
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[42px] px-5 rounded-full bg-[var(--brand-primary)] text-white text-sm font-medium cursor-pointer"
                >
                  بستن
                </button>
              </div>
            )}

            {draft && (
              <div className="space-y-4">
                <div>
                  <div className="text-lg font-bold">
                    {draft.type === 'sale' ? 'پیش‌نویس فاکتور فروش' : 'پیش‌نویس فاکتور خرید'} — {draft.partyName}
                  </div>
                  <div className="text-xs text-[var(--text-secondary)] mt-0.5 tabular-nums">
                    صدور: {jalaliDateLabel(draft.issueDateIso)} · سررسید: {jalaliDateLabel(draft.dueDateIso)}
                  </div>
                </div>

                <div className="space-y-2 max-h-48 overflow-y-auto">
                  {draft.computed.lines.map((l, idx) => (
                    <div key={idx} className="p-3 rounded-xl bg-[var(--bg-canvas)] flex justify-between items-center text-sm tabular-nums">
                      <div>
                        <div className="font-medium">{l.description}</div>
                        <div className="text-xs text-[var(--text-secondary)]">
                          {toPersianDigits(l.qty)} {l.unit} × {formatToman(l.unitPriceRial)}
                        </div>
                      </div>
                      <div className="font-semibold">{formatToman(l.netRial)}</div>
                    </div>
                  ))}
                </div>

                <div className="p-3.5 rounded-2xl bg-[var(--bg-canvas)] flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium">جمع کل (موتور قطعی):</span>
                    <SourceTraceButton trace={draft.computed.trace} onInspect={onInspectTrace} />
                  </div>
                  <span className="text-lg font-bold text-[var(--brand-primary)] tabular-nums">
                    {formatToman(draft.computed.grandTotalRial)}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await onConfirm(draft, false);
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="flex-1 min-h-[44px] rounded-full bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-sm font-semibold cursor-pointer"
                  >
                    {busy ? 'در حال ثبت...' : 'تأیید و ثبت'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await onConfirm(draft, true);
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="min-h-[44px] px-4 rounded-full bg-[var(--bg-surface-muted)] text-xs font-medium cursor-pointer"
                  >
                    ذخیره به‌عنوان پیش‌نویس
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    className="min-h-[44px] px-4 rounded-full text-xs font-medium text-[var(--status-danger)] cursor-pointer"
                  >
                    لغو
                  </button>
                </div>
              </div>
            )}
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}

export interface CheckPrefill {
  partyId?: string;
  partyName?: string;
  partyConfidence?: number;
  sayadId?: string;
  sayadConfidence?: number;
  serialNumber?: string;
  bankName?: string;
  amountRial?: number;
  amountConfidence?: number;
  dueDateIso?: string;
  dateConfidence?: number;
  /** Parts the photo did not give (serialNumber, bankName, dueDateIso): the person fills them in. */
  missingFields?: string[];
  providerName?: string;
}

/** Below this a part read from a photo has to be corrected or confirmed by a person. */
const PHOTO_CONFIDENCE_FLOOR = 0.85;
const MISSING_CHEQUE_FIELD_FA: Record<string, string> = {
  serialNumber: 'شماره سریال',
  bankName: 'نام بانک',
  dueDateIso: 'تاریخ سررسید',
};

/** An expense read from a typed or spoken command: shown in the form, posted only by the person. */
export interface ExpensePrefill {
  title: string;
  amountRial: number;
  paymentSource: 'cash' | 'bank';
}

export type QuickModalKind =
  | 'sale'
  | 'purchase'
  | 'sale_return'
  | 'purchase_return'
  | 'check'
  | 'expense'
  | 'party'
  | 'settlement'
  | 'product'
  | 'help'
  | null;

interface QuickInvoiceLine {
  productId?: string;
  description: string;
  qty: number;
  unit: string;
  unitPriceToman: number;
  lotNumber?: string;
  expiryDateIso?: string;
}

/** A blank row: the user must pick a real product before the invoice can be submitted. */
function emptyQuickInvoiceLine(): QuickInvoiceLine {
  return { description: '', qty: 1, unit: 'عدد', unitPriceToman: 0 };
}

export function QuickActionModal({
  modalType,
  parties,
  products,
  initialPartyId,
  prefillCheck,
  prefillExpense,
  currentLiquidRial = 0,
  onClose,
  onSubmitInvoice,
  onSubmitCheck,
  onSubmitExpense,
  onSubmitParty,
  onSubmitSettlement,
  onSubmitProduct,
  onRestartOnboarding,
}: {
  modalType: QuickModalKind;
  parties: Party[];
  products: Product[];
  initialPartyId?: string;
  prefillCheck?: CheckPrefill | null;
  prefillExpense?: ExpensePrefill | null;
  currentLiquidRial?: number;
  onClose: () => void;
  /** Answers `false` when nothing was saved and the form should stay open (the person went back to look again). */
  onSubmitInvoice: (payload: Record<string, unknown>, info?: { grandTotalRial: number }) => Promise<void | false>;
  onSubmitCheck: (payload: Record<string, unknown>) => Promise<void>;
  onSubmitExpense: (payload: Record<string, unknown>) => Promise<void>;
  onSubmitParty: (payload: Record<string, unknown>) => Promise<void>;
  onSubmitSettlement?: (payload: Record<string, unknown>) => Promise<void>;
  onSubmitProduct?: (payload: Record<string, unknown>) => Promise<void>;
  onRestartOnboarding?: () => void;
}) {
  const today = todayIsoDate();
  const [partyId, setPartyId] = useState(initialPartyId || parties[0]?.id || '');
  const [dueDays, setDueDays] = useState(30);
  const [paymentMode, setPaymentMode] = useState<'credit' | 'cash' | 'bank' | 'check'>('credit');
  const [discountToman, setDiscountToman] = useState(0);
  const [lines, setLines] = useState<QuickInvoiceLine[]>([emptyQuickInvoiceLine()]);
  const { warehouses } = useWorkspaceContext();
  const [warehouseId, setWarehouseId] = useState('');

  // Check state
  const [sayadId, setSayadId] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const [bankName, setBankName] = useState('');
  const [checkAmountToman, setCheckAmountToman] = useState(0);
  const [checkDueDays, setCheckDueDays] = useState(30);
  // A cheque read from a photo keeps the date written on it; the person says it matches before it is posted.
  const [checkDueDateIso, setCheckDueDateIso] = useState('');
  const [checkComparedWithPhoto, setCheckComparedWithPhoto] = useState(false);

  // Expense state
  const [expTitle, setExpTitle] = useState('');
  const [expCategory, setExpCategory] = useState('حمل‌ونقل');
  const [expAmountToman, setExpAmountToman] = useState(0);
  const [expSource, setExpSource] = useState<'cash' | 'bank'>('cash');

  // Party state
  const [newPartyName, setNewPartyName] = useState('');
  const [newPartyType, setNewPartyType] = useState<'customer' | 'supplier'>('customer');
  const [newPartyPhone, setNewPartyPhone] = useState('');

  // Settlement state
  const [settleDirection, setSettleDirection] = useState<'receive' | 'pay'>('receive');
  const [settleChannel, setSettleChannel] = useState<'cash' | 'bank'>('bank');
  const [settleAmountToman, setSettleAmountToman] = useState(0);
  const [settleNotes, setSettleNotes] = useState('');

  // Product state
  const [prodName, setProdName] = useState('');
  const [prodSku, setProdSku] = useState('');
  const [prodUnit, setProdUnit] = useState('عدد');
  // A new item starts with no figures: a price, a cost or an opening stock is whatever the person types.
  const [prodPriceToman, setProdPriceToman] = useState(0);
  const [prodCostToman, setProdCostToman] = useState(0);
  const [prodStock, setProdStock] = useState(0);
  const [prodMinStock, setProdMinStock] = useState(0);

  const [error, setError] = useState<string | null>(null);
  const [receiptConflict, setReceiptConflict] = useState(false);
  const [returnConflict, setReturnConflict] = useState(false);
  // "It is another return" has to survive the next question (which sale it was), or the two would ask in turns for ever.
  const [returnsSeparate, setReturnsSeparate] = useState(false);
  const [returnCandidates, setReturnCandidates] = useState<Array<{ id: string; number: string; issueDateIso: string }>>([]);
  const [busy, setBusy] = useState(false);

  const partiesRef = useRef(parties);
  partiesRef.current = parties;
  // With a cheque photo the party is the one that was read, or nobody: the first party is never put in its place.
  const partyFromPhotoOnly = modalType === 'check' && Boolean(prefillCheck);
  const partyFromPhotoOnlyRef = useRef(partyFromPhotoOnly);
  partyFromPhotoOnlyRef.current = partyFromPhotoOnly;

  // Reset every form each time the modal opens (or is opened for another party): no drafts carry over.
  // Deliberately NOT dependent on `parties`/`partyId`, so a workspace refetch cannot undo the user's choices.
  useEffect(() => {
    if (!modalType) return;
    setError(null);
    setReceiptConflict(false);
    setReturnConflict(false);
    setReturnsSeparate(false);
    setReturnCandidates([]);
    setBusy(false);
    setDueDays(30);
    setPaymentMode('credit');
    setDiscountToman(0);
    setLines([emptyQuickInvoiceLine()]);
    setWarehouseId('');
    setSayadId('');
    setSerialNumber('');
    setBankName('');
    setCheckAmountToman(0);
    setCheckDueDays(30);
    setCheckDueDateIso('');
    setCheckComparedWithPhoto(false);
    setExpTitle('');
    setExpCategory('حمل‌ونقل');
    setExpAmountToman(0);
    setExpSource('cash');
    setNewPartyName('');
    setNewPartyType('customer');
    setNewPartyPhone('');
    setSettleChannel('bank');
    setSettleAmountToman(0);
    setSettleNotes('');
    setProdName('');
    setProdSku('');
    setProdUnit('عدد');
    setProdPriceToman(0);
    setProdCostToman(0);
    setProdStock(0);
    setProdMinStock(0);
    const known = partiesRef.current;
    const targetParty = initialPartyId ? known.find((p) => p.id === initialPartyId) : undefined;
    setPartyId(initialPartyId || (partyFromPhotoOnlyRef.current ? '' : known[0]?.id) || '');
    setSettleDirection(targetParty?.type === 'supplier' ? 'pay' : 'receive');
  }, [modalType, initialPartyId]);

  // Parties may arrive after the modal opened: only fill an empty selection.
  useEffect(() => {
    if (modalType && !partyFromPhotoOnly && !partyId && parties[0]?.id) setPartyId(parties[0].id);
  }, [modalType, parties, partyId, partyFromPhotoOnly]);

  useEffect(() => {
    if (modalType === 'check' && prefillCheck) {
      setPartyId(prefillCheck.partyId || '');
      if (prefillCheck.sayadId) setSayadId(prefillCheck.sayadId);
      if (prefillCheck.serialNumber) setSerialNumber(prefillCheck.serialNumber);
      if (prefillCheck.bankName) setBankName(prefillCheck.bankName);
      // What the photo did not give stays empty: no stand-in amount, no stand-in date.
      setCheckAmountToman(prefillCheck.amountRial && prefillCheck.amountRial > 0 ? rialToToman(prefillCheck.amountRial) : 0);
      setCheckDueDateIso(prefillCheck.dueDateIso || '');
      setCheckComparedWithPhoto(false);
    }
  }, [modalType, prefillCheck]);

  useEffect(() => {
    if (modalType === 'expense' && prefillExpense) {
      setExpTitle(prefillExpense.title.slice(0, 120));
      const readRial = prefillExpense.amountRial;
      setExpAmountToman(Number.isSafeInteger(readRial) && readRial > 0 ? rialToToman(readRial) : 0);
      setExpSource(prefillExpense.paymentSource);
    }
  }, [modalType, prefillExpense]);

  useEffect(() => {
    if (!modalType) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalType, onClose]);

  const isInvoiceModal =
    modalType === 'sale' ||
    modalType === 'purchase' ||
    modalType === 'sale_return' ||
    modalType === 'purchase_return';

  // The server decides; this only keeps people without the right from meeting a refusal at the last step.
  const { authContext } = useWorkspaceContext();
  // Goods and services are picked from one list; with both kinds present they are grouped.
  const serviceOptions = products.filter((p) => p.kind === 'service');
  const goodsOptions = products.filter((p) => p.kind !== 'service');
  const canPostInvoice =
    !authContext ||
    invoiceConfirmPermissions(isInvoiceModal ? modalType : 'sale').some((p) => authContext.permissions.includes(p));

  const { invPreview, impactSim } = useMemo(() => {
    let preview: ComputedInvoice | null = null;
    let sim: ReturnType<typeof simulateInvoiceImpact> | null = null;
    if (isInvoiceModal && modalType) {
      try {
        const rialLines = lines.map((l) => ({
          productId: l.productId,
          description: l.description,
          qty: Math.max(1, l.qty),
          unit: l.unit,
          unitPriceRial: tomanToRial(Math.max(0, Math.trunc(l.unitPriceToman))),
        }));
        const rawSubtotal = rialLines.reduce((s, l) => s + l.qty * l.unitPriceRial, 0);
        const discRial = Math.min(rawSubtotal, tomanToRial(Math.max(0, Math.trunc(discountToman))));
        const netTotal = Math.max(0, rawSubtotal - discRial);
        preview = computeInvoiceTotals({
          type: modalType,
          partyId,
          issueDateIso: today,
          dueDateIso: addDaysIso(today, dueDays),
          lines: rialLines,
          invoiceDiscountRial: discRial,
          paidCashRial: paymentMode === 'cash' ? netTotal : 0,
          paidBankRial: paymentMode === 'bank' ? netTotal : 0,
          paidCheckRial: paymentMode === 'check' ? netTotal : 0,
        });
        sim = simulateInvoiceImpact({
          type: modalType,
          lines: rialLines,
          products,
          discountRial: discRial,
          paymentMode,
          dueDays,
          currentLiquidRial,
        });
      } catch {
        preview = null;
        sim = null;
      }
    }
    return { invPreview: preview, impactSim: sim };
  }, [isInvoiceModal, modalType, lines, discountToman, partyId, today, dueDays, paymentMode, products, currentLiquidRial]);

  const reducedMotion = useReducedMotion();
  const modalSurface = materialise(reducedMotion);

  if (!modalType) return null;

  const hasUnpickedLine = lines.some((l) => !l.productId);
  const needsLot = (l: QuickInvoiceLine) =>
    (modalType === 'purchase' || modalType === 'sale_return') &&
    Boolean(products.find((p) => p.id === l.productId)?.trackBatches);

  // Parts of a photographed cheque that were read with doubt and still stand as they were read.
  const doubtfulChequeParts: string[] = [];
  if (modalType === 'check' && prefillCheck) {
    const doubt = (confidence: number | undefined) => (confidence ?? 0) < PHOTO_CONFIDENCE_FLOOR;
    if (prefillCheck.partyId && partyId === prefillCheck.partyId && doubt(prefillCheck.partyConfidence)) {
      doubtfulChequeParts.push('صادرکننده');
    }
    if (prefillCheck.sayadId && sayadId === prefillCheck.sayadId && doubt(prefillCheck.sayadConfidence)) {
      doubtfulChequeParts.push('شناسه صیاد');
    }
    if (
      prefillCheck.amountRial &&
      prefillCheck.amountRial > 0 &&
      checkAmountToman === rialToToman(prefillCheck.amountRial) &&
      doubt(prefillCheck.amountConfidence)
    ) {
      doubtfulChequeParts.push('مبلغ');
    }
    if (prefillCheck.dueDateIso && checkDueDateIso === prefillCheck.dueDateIso && doubt(prefillCheck.dateConfidence)) {
      doubtfulChequeParts.push('تاریخ سررسید');
    }
  }
  const missingChequeParts = (prefillCheck?.missingFields ?? [])
    .map((key) => MISSING_CHEQUE_FIELD_FA[key])
    .filter(Boolean);

  const submitInvoice = async (
    answer: { separateFromReceipts?: true; separateFromReturns?: true; originalInvoiceId?: string; withoutOriginalInvoice?: true } = {}
  ) => {
    const keepReturnsSeparate = answer.separateFromReturns === true || (returnsSeparate && Object.keys(answer).length > 0);
    setReturnsSeparate(keepReturnsSeparate);
    setError(null);
    setReceiptConflict(false);
    setReturnConflict(false);
    setReturnCandidates([]);
    const sayad = validateSayadId(sayadId);
    if (paymentMode === 'check' && (!sayad.valid || !serialNumber.trim() || !bankName.trim())) {
      setError(sayad.message ?? 'شماره سریال و نام بانک چک را وارد کنید.');
      return;
    }
    const withoutLot = lines.find((l) => needsLot(l) && (!l.lotNumber?.trim() || !l.expiryDateIso));
    if (withoutLot) {
      setError(`شماره لات و تاریخ انقضای «${withoutLot.description}» را وارد کنید.`);
      return;
    }
    setBusy(true);
    try {
      const rialLines = lines.map((l) => ({
        productId: l.productId,
        description: l.description,
        qty: l.qty,
        unit: l.unit,
        unitPriceRial: tomanToRial(l.unitPriceToman),
        ...(needsLot(l) ? { lotNumber: l.lotNumber?.trim(), expiryDateIso: l.expiryDateIso } : {}),
      }));
      const totalRial = invPreview?.grandTotalRial ?? 0;
      const saved = await onSubmitInvoice({
        type: modalType,
        partyId,
        issueDateIso: today,
        dueDateIso: addDaysIso(today, paymentMode === 'credit' || paymentMode === 'check' ? dueDays : 0),
        lines: rialLines,
        ...(warehouseId ? { warehouseId } : {}),
        invoiceDiscountRial: invPreview?.invoiceDiscountRial ?? 0,
        paidCashRial: paymentMode === 'cash' ? totalRial : 0,
        paidBankRial: paymentMode === 'bank' ? totalRial : 0,
        paidCheckRial: paymentMode === 'check' ? totalRial : 0,
        ...(paymentMode === 'check'
          ? {
              cheque: {
                sayadId: sayad.normalized,
                serialNumber: serialNumber.trim(),
                bankName: bankName.trim(),
                dueDateIso: addDaysIso(today, dueDays),
              },
            }
          : {}),
        confirmNow: canPostInvoice,
        ...answer,
        ...(keepReturnsSeparate ? { separateFromReturns: true } : {}),
      }, { grandTotalRial: totalRial });
      if (saved === false) return;
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا');
      setReceiptConflict(err instanceof ConflictHttpError && Array.isArray(err.payload?.uninvoicedReceipts));
      setReturnConflict(err instanceof ConflictHttpError && Array.isArray(err.payload?.uncreditedCustomerReturns));
      const candidates = err instanceof ConflictHttpError ? err.payload?.originalInvoiceCandidates : undefined;
      setReturnCandidates(Array.isArray(candidates) ? candidates : []);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1, transition: { duration: 0.18 } }}
        onClick={onClose}
        className="scrim-blur fixed inset-0 bg-black/45 backdrop-blur-xs"
      />
      <motion.div
        initial={modalSurface.initial}
        animate={modalSurface.animate}
        style={{ transformOrigin: '50% 100%', boxShadow: 'var(--edge-highlight), var(--shadow-floating)' }}
        className="relative w-full max-w-lg frosted-surface border border-[var(--border-hairline)] sm:rounded-3xl rounded-t-3xl p-5 z-10 max-h-[88vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between pb-3 mb-4 border-b border-[var(--border-hairline)]">
          <h2 className="text-lg font-bold">
            {modalType === 'sale' && 'ثبت فاکتور فروش جدید'}
            {modalType === 'purchase' && 'ثبت فاکتور خرید جدید'}
            {modalType === 'sale_return' && 'ثبت برگشت از فروش'}
            {modalType === 'purchase_return' && 'ثبت برگشت از خرید'}
            {modalType === 'check' && (prefillCheck ? 'تأیید چک استخراج‌شده از عکس' : 'ثبت دریافت چک صیادی')}
            {modalType === 'expense' && (prefillExpense ? 'تأیید هزینهٔ خوانده‌شده از دستور' : 'ثبت هزینه جدید')}
            {modalType === 'party' && 'افزودن مشتری / تأمین‌کننده'}
            {modalType === 'settlement' && 'ثبت دریافت یا پرداخت وجه (تسویه)'}
            {modalType === 'product' && 'تعریف کالای جدید در انبار'}
            {modalType === 'help' && 'راهنمای بریس (Beris) و میانبرها'}
          </h2>
          <button type="button" onClick={onClose} className="w-9 h-9 rounded-full flex items-center justify-center cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <div className="mb-3 p-3 rounded-xl bg-red-500/10 text-[var(--status-danger)] text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {isInvoiceModal && (
          <div className="space-y-4">
            {parties.length === 0 ? (
              <p className="text-sm text-[var(--status-warning)]">
                ابتدا یک مشتری یا تأمین‌کننده ثبت کنید.
              </p>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs text-[var(--text-secondary)]">طرف‌حساب</label>
                    <select
                      value={partyId}
                      onChange={(e) => setPartyId(e.target.value)}
                      className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
                    >
                      {parties.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-xs text-[var(--text-secondary)]">نحوه تسویه</label>
                    <select
                      value={paymentMode}
                      onChange={(e) => setPaymentMode(e.target.value as 'credit' | 'cash' | 'bank' | 'check')}
                      className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
                    >
                      <option value="credit">نسیه ({toPersianDigits(dueDays)} روزه)</option>
                      {(modalType === 'sale' || modalType === 'purchase') && (
                        <option value="check">چک صیادی ({toPersianDigits(dueDays)} روزه)</option>
                      )}
                      <option value="cash">نقدی (صندوق)</option>
                      <option value="bank">کارت‌خوان / انتقال بانکی</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {(paymentMode === 'credit' || paymentMode === 'check') && (
                    <div>
                      <label className="text-xs text-[var(--text-secondary)]">مهلت تسویه / سررسید چک (روز)</label>
                      <input
                        type="number"
                        min={1}
                        value={dueDays}
                        onChange={(e) => setDueDays(Math.max(1, parseInt(e.target.value || '30', 10)))}
                        className="w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm tabular-nums"
                      />
                    </div>
                  )}
                  {warehouses.length > 1 && (
                    <label className="block text-xs text-[var(--text-secondary)]">
                      انبار
                      <select
                        value={warehouseId || (warehouses.find((w) => w.isDefault) ?? warehouses[0]).id}
                        onChange={(e) => setWarehouseId(e.target.value)}
                        className="w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
                      >
                        {warehouses.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <div>
                    <label className="text-xs text-[var(--text-secondary)]">تخفیف کل فاکتور (تومان)</label>
                    <input
                      type="number"
                      min={0}
                      value={discountToman}
                      onChange={(e) => setDiscountToman(Math.max(0, parseInt(e.target.value || '0', 10)))}
                      className="w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm tabular-nums"
                    />
                  </div>
                </div>

                {paymentMode === 'check' && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {(
                      [
                        ['شناسه صیاد (۱۶ رقم)', sayadId, setSayadId, 16],
                        ['شماره سریال چک', serialNumber, setSerialNumber, undefined],
                        ['نام بانک', bankName, setBankName, undefined],
                      ] as const
                    ).map(([label, value, setValue, maxLength]) => (
                      <label key={label} className="block text-xs text-[var(--text-secondary)]">
                        {label}
                        <input
                          type="text"
                          maxLength={maxLength}
                          value={value}
                          onChange={(e) => setValue(e.target.value)}
                          className="w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)] tabular-nums"
                        />
                      </label>
                    ))}
                  </div>
                )}

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[var(--text-secondary)]">اقلام فاکتور</span>
                    <button
                      type="button"
                      onClick={() => setLines([...lines, emptyQuickInvoiceLine()])}
                      className="text-xs text-[var(--brand-primary)] font-medium flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>افزودن ردیف</span>
                    </button>
                  </div>

                  {lines.map((l, idx) => (
                    <div key={idx} className="p-3 rounded-xl bg-[var(--bg-canvas)] space-y-2">
                      <div className="flex items-center gap-2">
                        {products.length > 0 && (
                          <select
                            value={l.productId ?? ''}
                            onChange={(e) => {
                              const pr = products.find((p) => p.id === e.target.value);
                              if (!pr) return;
                              const next = [...lines];
                              next[idx] = {
                                ...l,
                                productId: pr.id,
                                description: pr.name,
                                unit: pr.unit,
                                unitPriceToman: rialToToman(
                                  modalType === 'purchase' ? pr.costPriceRial : pr.unitPriceRial
                                ),
                              };
                              setLines(next);
                            }}
                            className="flex-1 px-2.5 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-xs"
                          >
                            <option value="" disabled>
                              {serviceOptions.length > 0 ? 'انتخاب کالا یا خدمت…' : 'انتخاب کالا…'}
                            </option>
                            {serviceOptions.length === 0 ? (
                              products.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name}
                                </option>
                              ))
                            ) : (
                              <>
                                {goodsOptions.length > 0 && (
                                  <optgroup label="کالاها">
                                    {goodsOptions.map((p) => (
                                      <option key={p.id} value={p.id}>
                                        {p.name}
                                      </option>
                                    ))}
                                  </optgroup>
                                )}
                                <optgroup label="خدمات">
                                  {serviceOptions.map((p) => (
                                    <option key={p.id} value={p.id}>
                                      {p.name}
                                    </option>
                                  ))}
                                </optgroup>
                              </>
                            )}
                          </select>
                        )}
                        {lines.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                            className="p-1.5 text-[var(--status-danger)] cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="text-[12px] text-[var(--text-secondary)]">تعداد ({l.unit})</label>
                          <input
                            type="number"
                            min={1}
                            value={l.qty}
                            onChange={(e) => {
                              const next = [...lines];
                              next[idx] = { ...l, qty: Math.max(1, parseInt(e.target.value || '1', 10)) };
                              setLines(next);
                            }}
                            className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-sm tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="text-[12px] text-[var(--text-secondary)]">فی واحد (تومان)</label>
                          <input
                            type="number"
                            min={0}
                            value={l.unitPriceToman}
                            onChange={(e) => {
                              const next = [...lines];
                              next[idx] = { ...l, unitPriceToman: Math.max(0, parseInt(e.target.value || '0', 10)) };
                              setLines(next);
                            }}
                            className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-sm tabular-nums"
                          />
                        </div>
                        {needsLot(l) && (
                          <>
                            <label className="text-[12px] text-[var(--text-secondary)]">
                              شماره لات
                              <input
                                type="text"
                                value={l.lotNumber ?? ''}
                                onChange={(e) => setLines(lines.map((x, i) => (i === idx ? { ...x, lotNumber: e.target.value } : x)))}
                                className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
                              />
                            </label>
                            <label className="text-[12px] text-[var(--text-secondary)]">
                              تاریخ انقضا
                              <input
                                type="date"
                                value={l.expiryDateIso ?? ''}
                                onChange={(e) => setLines(lines.map((x, i) => (i === idx ? { ...x, expiryDateIso: e.target.value } : x)))}
                                className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
                              />
                            </label>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                  {hasUnpickedLine && (
                    <p className="text-[12px] text-[var(--status-warning)]">
                      {products.length === 0
                        ? 'ابتدا کالا تعریف کنید؛ ثبت فاکتور بدون کالای واقعی ممکن نیست.'
                        : 'برای هر ردیف، یک کالا از فهرست انتخاب کنید.'}
                    </p>
                  )}
                </div>

                {invPreview && (
                  <div className="space-y-2.5">
                    <div className="p-3.5 rounded-2xl bg-[var(--brand-primary-soft)]/60 flex items-center justify-between">
                      <span className="text-xs font-medium">جمع قطعی فاکتور:</span>
                      <span className="text-base font-bold text-[var(--brand-primary)] tabular-nums">
                        {formatToman(invPreview.grandTotalRial)}
                      </span>
                    </div>

                    {impactSim && (
                      <div className="p-3.5 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] space-y-2 text-xs">
                        <div className="font-semibold text-[var(--text-primary)]">
                          شبیه‌ساز لحظه‌ای اثر روی نقدینگی و سود
                        </div>
                        <div className="grid grid-cols-2 gap-2 tabular-nums">
                          <div>
                            <div className="text-[var(--text-secondary)]">تغییر نقدینگی فوری</div>
                            <div className={impactSim.liquidDeltaNowRial >= 0 ? 'font-bold text-[var(--status-success)]' : 'font-bold text-[var(--status-danger)]'}>
                              {impactSim.liquidDeltaNowRial >= 0 ? '+' : ''}
                              {formatToman(impactSim.liquidDeltaNowRial)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[var(--text-secondary)]">مطالبه/تعهد آتی</div>
                            <div className="font-bold text-[var(--text-primary)]">
                              {formatToman(Math.abs(impactSim.deferredReceivableRial))}
                            </div>
                          </div>
                          {modalType === 'sale' && (
                            <>
                              <div>
                                <div className="text-[var(--text-secondary)]">سود ناخالص برآوردی</div>
                                <div className={impactSim.grossProfitRial === null ? 'font-bold text-[var(--text-secondary)]' : impactSim.marginWarning ? 'font-bold text-[var(--status-warning)]' : 'font-bold text-[var(--status-success)]'}>
                                  {impactSim.grossProfitRial === null ? 'نامشخص' : formatToman(impactSim.grossProfitRial)}
                                </div>
                              </div>
                              <div>
                                <div className="text-[var(--text-secondary)]">حاشیه سود (قبل ← بعد)</div>
                                <div className={impactSim.marginWarning ? 'font-bold text-[var(--status-warning)]' : 'font-bold text-[var(--text-primary)]'}>
                                  {impactSim.marginBeforeDiscountPct === null || impactSim.grossMarginPct === null
                                    ? 'نامشخص'
                                    : `${toPersianDigits(impactSim.marginBeforeDiscountPct)}٪ ← ${toPersianDigits(impactSim.grossMarginPct)}٪`}
                                </div>
                              </div>
                            </>
                          )}
                        </div>
                        {impactSim.alternativeSuggestionFa && (
                          <div className="p-2.5 rounded-xl bg-[var(--brand-gold-soft)] text-[var(--brand-gold)] text-[12px] leading-relaxed">
                            {impactSim.alternativeSuggestionFa}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    disabled={busy || !invPreview || hasUnpickedLine}
                    onClick={() => void submitInvoice()}
                    className="flex-1 min-h-[44px] rounded-full bg-[var(--brand-primary)] text-white text-sm font-semibold cursor-pointer"
                  >
                    {busy ? 'در حال ثبت...' : canPostInvoice ? 'تأیید و ثبت قطعی' : 'ثبت پیش‌نویس برای تأیید'}
                  </button>
                  {receiptConflict && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void submitInvoice({ separateFromReceipts: true })}
                      className="flex-1 min-h-[44px] rounded-full border border-[var(--border-hairline)] text-sm font-semibold cursor-pointer disabled:opacity-60"
                    >
                      خرید جداگانه است؛ ثبت شود
                    </button>
                  )}
                  {returnConflict && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void submitInvoice({ separateFromReturns: true })}
                      className="flex-1 min-h-[44px] rounded-full border border-[var(--border-hairline)] text-sm font-semibold cursor-pointer disabled:opacity-60"
                    >
                      برگشت جداگانه است؛ ثبت شود
                    </button>
                  )}
                </div>
                {returnCandidates.length > 0 && (
                  <div className="space-y-2 text-xs">
                    <span className="font-semibold">این کالا با کدام فاکتور فروخته شده بود؟</span>
                    <div className="flex flex-wrap gap-2">
                      <PagedItems items={returnCandidates} pageSize={6} pagerClassName="basis-full">{(c) => (
                        <button
                          key={c.id}
                          type="button"
                          disabled={busy}
                          onClick={() => void submitInvoice({ originalInvoiceId: c.id })}
                          className="min-h-[36px] px-3 rounded-full border border-[var(--border-hairline)] tabular-nums cursor-pointer disabled:opacity-60"
                        >
                          {c.number} · {jalaliDateLabel(c.issueDateIso)}
                        </button>
                      )}</PagedItems>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void submitInvoice({ withoutOriginalInvoice: true })}
                        className="min-h-[36px] px-3 rounded-full border border-[var(--border-hairline)] cursor-pointer disabled:opacity-60"
                      >
                        هیچ‌کدام؛ با بهای فعلی ثبت شود
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {modalType === 'check' && (
          <div className="space-y-3">
            {prefillCheck && (
              <div className="p-3 rounded-xl bg-[var(--brand-gold-soft)] text-[var(--brand-gold)] text-xs space-y-1">
                <div className="font-semibold">
                  مشخصات این چک از تصویر استخراج شد — لطفاً پیش از ثبت قطعی بررسی و تأیید کنید:
                </div>
                <div className="text-[12px] opacity-90 tabular-nums">
                  اطمینان مبلغ: {toPersianDigits(Math.round((prefillCheck.amountConfidence ?? 0.7) * 100))}٪ · اطمینان صیاد:{' '}
                  {toPersianDigits(Math.round((prefillCheck.sayadConfidence ?? 0.7) * 100))}٪
                </div>
                {missingChequeParts.length > 0 && (
                  <div className="text-[12px]">روی عکس خوانده نشد و باید خودتان وارد کنید: {missingChequeParts.join('، ')}.</div>
                )}
              </div>
            )}
            <div>
              <label className="text-xs text-[var(--text-secondary)]">صادرکننده چک (مشتری)</label>
              <select
                aria-label="صادرکننده چک (مشتری)"
                value={partyId}
                onChange={(e) => setPartyId(e.target.value)}
                className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
              >
                {!partyId && <option value="">صادرکننده را انتخاب کنید…</option>}
                {parties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              {prefillCheck && !partyId && (
                <p role="status" className="mt-1 text-[12px] text-[var(--status-warning)]">
                  «{prefillCheck.partyName || 'نام روی چک'}» در طرف‌حساب‌های شما پیدا نشد؛ صادرکننده را خودتان انتخاب کنید.
                </p>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-[var(--text-secondary)]">شناسه صیاد (۱۶ رقم)</label>
                <input
                  type="text"
                  maxLength={16}
                  value={sayadId}
                  onChange={(e) => setSayadId(e.target.value)}
                  placeholder="4059123456789012"
                  className="w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="text-xs text-[var(--text-secondary)]">شماره سریال چک</label>
                <input
                  type="text"
                  value={serialNumber}
                  onChange={(e) => setSerialNumber(e.target.value)}
                  placeholder="۸۷۶۵۴۳"
                  className="w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="text-xs text-[var(--text-secondary)]">نام بانک</label>
                <input
                  type="text"
                  value={bankName}
                  onChange={(e) => setBankName(e.target.value)}
                  className="w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
                />
              </div>
              <div>
                <label className="text-xs text-[var(--text-secondary)]">مبلغ (تومان)</label>
                <input
                  type="number"
                  aria-label="مبلغ (تومان)"
                  value={checkAmountToman || ''}
                  placeholder="۰"
                  onChange={(e) => setCheckAmountToman(Math.max(0, parseInt(e.target.value || '0', 10)))}
                  className="w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm tabular-nums"
                />
              </div>
            </div>
            {prefillCheck ? (
              <div>
                <label className="text-xs text-[var(--text-secondary)]">
                  تاریخ سررسید چک ({checkDueDateIso ? jalaliDateLabel(checkDueDateIso) : 'خوانده نشد'})
                </label>
                <input
                  type="date"
                  aria-label="تاریخ سررسید چک"
                  value={checkDueDateIso}
                  onChange={(e) => setCheckDueDateIso(e.target.value)}
                  className="w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm tabular-nums"
                />
                {checkDueDateIso && checkDueDateIso < today && (
                  <p role="status" className="mt-1 text-[12px] text-[var(--status-warning)]">
                    سررسید این چک گذشته است؛ همان تاریخ روی چک ثبت می‌شود.
                  </p>
                )}
              </div>
            ) : (
              <div>
                <label className="text-xs text-[var(--text-secondary)]">تعداد روز تا سررسید</label>
                <input
                  type="number"
                  min={0}
                  value={checkDueDays}
                  onChange={(e) => setCheckDueDays(Math.max(0, parseInt(e.target.value || '0', 10)))}
                  className="w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm tabular-nums"
                />
              </div>
            )}
            {doubtfulChequeParts.length > 0 && (
              <div className="p-3 rounded-xl border border-[var(--status-warning)] bg-[var(--brand-gold-soft)]/50 text-xs space-y-2">
                <div>با اطمینان کم خوانده شده: {doubtfulChequeParts.join('، ')}. اگر با چک یکی نیست اصلاح کنید.</div>
                <label className="flex items-center gap-2 min-h-[28px] text-[var(--text-primary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={checkComparedWithPhoto}
                    onChange={(e) => setCheckComparedWithPhoto(e.target.checked)}
                  />
                  <span>با عکس چک مقایسه کردم و درست است</span>
                </label>
              </div>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setError(null);
                const sCheck = validateSayadId(sayadId);
                if (!sCheck.valid) {
                  setError(sCheck.message ?? 'شناسه صیاد نامعتبر است.');
                  return;
                }
                if (!serialNumber.trim()) {
                  setError('شماره سریال چک را وارد کنید.');
                  return;
                }
                if (!bankName.trim()) {
                  setError('نام بانک را وارد کنید.');
                  return;
                }
                if (!partyId) {
                  setError('صادرکننده چک را انتخاب کنید.');
                  return;
                }
                if (checkAmountToman <= 0) {
                  setError('مبلغ چک را وارد کنید.');
                  return;
                }
                if (prefillCheck && !checkDueDateIso) {
                  setError('تاریخ سررسید چک خوانده نشد؛ آن را از روی چک وارد کنید.');
                  return;
                }
                if (doubtfulChequeParts.length > 0 && !checkComparedWithPhoto) {
                  setError(`${doubtfulChequeParts.join('، ')} با اطمینان کم خوانده شده است. آن را با عکس چک مقایسه کنید و تیک «مقایسه کردم» را بزنید.`);
                  return;
                }
                setBusy(true);
                try {
                  await onSubmitCheck({
                    direction: 'receivable',
                    partyId,
                    sayadId: sCheck.normalized,
                    serialNumber: serialNumber.trim(),
                    bankName: bankName.trim(),
                    amountRial: tomanToRial(checkAmountToman),
                    issueDateIso: today,
                    dueDateIso: prefillCheck ? checkDueDateIso : addDaysIso(today, checkDueDays),
                  });
                  onClose();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'خطا');
                } finally {
                  setBusy(false);
                }
              }}
              className="w-full min-h-[44px] rounded-full bg-[var(--brand-primary)] text-white text-sm font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              {busy ? 'در حال ثبت...' : 'تأیید و ثبت چک'}
            </button>
          </div>
        )}

        {modalType === 'expense' && (
          <div className="space-y-3">
            {prefillExpense && (
              <div className="p-3 rounded-xl bg-[var(--brand-gold-soft)] text-[var(--brand-gold)] text-xs font-semibold leading-relaxed">
                این هزینه از دستور شما خوانده شد و هنوز ثبت نشده است. شرح، مبلغ و محل پرداخت را بررسی کنید و بعد ثبت کنید.
              </div>
            )}
            <div>
              <label className="text-xs text-[var(--text-secondary)]">شرح هزینه</label>
              <input
                type="text"
                value={expTitle}
                onChange={(e) => setExpTitle(e.target.value)}
                placeholder="مثلاً کرایه بار، قبض برق، بسته‌بندی"
                className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-[var(--text-secondary)]">مبلغ (تومان)</label>
                <input
                  type="number"
                  value={expAmountToman || ''}
                  placeholder="۰"
                  onChange={(e) => setExpAmountToman(Math.max(0, parseInt(e.target.value || '0', 10)))}
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="text-xs text-[var(--text-secondary)]">پرداخت از</label>
                <select
                  value={expSource}
                  onChange={(e) => setExpSource(e.target.value as 'cash' | 'bank')}
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
                >
                  <option value="cash">صندوق (نقد)</option>
                  <option value="bank">حساب بانکی</option>
                </select>
              </div>
            </div>
            <button
              type="button"
              disabled={busy || !expTitle.trim() || expAmountToman <= 0}
              onClick={async () => {
                setError(null);
                setBusy(true);
                try {
                  await onSubmitExpense({
                    title: expTitle.trim(),
                    category: expCategory,
                    amountRial: tomanToRial(expAmountToman),
                    paymentSource: expSource,
                    dateIso: today,
                  });
                  onClose();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'خطا');
                } finally {
                  setBusy(false);
                }
              }}
              className="w-full min-h-[44px] rounded-full bg-[var(--brand-primary)] text-white text-sm font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              تأیید و ثبت هزینه
            </button>
          </div>
        )}

        {modalType === 'party' && (
          <div className="space-y-3">
            <div>
              <label className="text-xs text-[var(--text-secondary)]">نام کامل یا عنوان فروشگاه</label>
              <input
                type="text"
                value={newPartyName}
                onChange={(e) => setNewPartyName(e.target.value)}
                placeholder="مثلاً آقای احمدی (پخش شرق)"
                className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-[var(--text-secondary)]">نوع طرف‌حساب</label>
                <select
                  value={newPartyType}
                  onChange={(e) => setNewPartyType(e.target.value as 'customer' | 'supplier')}
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
                >
                  <option value="customer">مشتری</option>
                  <option value="supplier">تأمین‌کننده</option>
                </select>
              </div>
              <div>
                <label className="text-xs text-[var(--text-secondary)]">شماره تماس</label>
                <input
                  type="text"
                  value={newPartyPhone}
                  onChange={(e) => setNewPartyPhone(e.target.value)}
                  placeholder="0912..."
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm tabular-nums"
                />
              </div>
            </div>
            <button
              type="button"
              disabled={busy || newPartyName.trim().length < 2}
              onClick={async () => {
                setBusy(true);
                try {
                  await onSubmitParty({
                    name: newPartyName.trim(),
                    type: newPartyType,
                    phone: newPartyPhone.trim(),
                  });
                  onClose();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'خطا');
                } finally {
                  setBusy(false);
                }
              }}
              className="w-full min-h-[44px] rounded-full bg-[var(--brand-primary)] text-white text-sm font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              ذخیره طرف‌حساب
            </button>
          </div>
        )}

        {modalType === 'settlement' && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-[var(--text-secondary)]">طرف‌حساب</label>
                <select
                  value={partyId}
                  onChange={(e) => setPartyId(e.target.value)}
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
                >
                  {parties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs text-[var(--text-secondary)]">نوع تراکنش</label>
                <select
                  value={settleDirection}
                  onChange={(e) => setSettleDirection(e.target.value as 'receive' | 'pay')}
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
                >
                  <option value="receive">دریافت وجه از مشتری (کاهش بدهی)</option>
                  <option value="pay">پرداخت وجه به تأمین‌کننده</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-[var(--text-secondary)]">مبلغ (تومان)</label>
                <input
                  type="number"
                  min={1}
                  value={settleAmountToman || ''}
                  placeholder="۰"
                  onChange={(e) => setSettleAmountToman(Math.max(0, parseInt(e.target.value || '0', 10)))}
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="text-xs text-[var(--text-secondary)]">حساب دریافت / پرداخت</label>
                <select
                  value={settleChannel}
                  onChange={(e) => setSettleChannel(e.target.value as 'cash' | 'bank')}
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
                >
                  <option value="bank">حساب بانکی / کارت‌خوان</option>
                  <option value="cash">صندوق (نقد)</option>
                </select>
              </div>
            </div>

            <div>
              <label className="text-xs text-[var(--text-secondary)]">توضیح (اختیاری)</label>
              <input
                type="text"
                value={settleNotes}
                onChange={(e) => setSettleNotes(e.target.value)}
                placeholder="مثلاً واریز کارت به کارت بابت تسویه فاکتور"
                className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
              />
            </div>

            <button
              type="button"
              disabled={busy || !partyId || settleAmountToman <= 0 || !onSubmitSettlement}
              onClick={async () => {
                if (!onSubmitSettlement) return;
                setError(null);
                setBusy(true);
                try {
                  await onSubmitSettlement({
                    partyId,
                    direction: settleDirection,
                    channel: settleChannel,
                    amountRial: tomanToRial(settleAmountToman),
                    dateIso: today,
                    notes: settleNotes.trim(),
                  });
                  onClose();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'خطا');
                } finally {
                  setBusy(false);
                }
              }}
              className="w-full min-h-[44px] rounded-full bg-[var(--brand-primary)] text-white text-sm font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              {busy ? 'در حال ثبت...' : 'تأیید و صدور سند تسویه'}
            </button>
          </div>
        )}

        {modalType === 'product' && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-[var(--text-secondary)]">نام کالا</label>
                <input
                  type="text"
                  value={prodName}
                  onChange={(e) => setProdName(e.target.value)}
                  placeholder="نام کالا، همان‌طور که روی فاکتور می‌آید"
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
                />
              </div>
              <div>
                <label className="text-xs text-[var(--text-secondary)]">کد کالا / بارکد (اختیاری)</label>
                <input
                  type="text"
                  value={prodSku}
                  onChange={(e) => setProdSku(e.target.value)}
                  placeholder="مثلاً D-106"
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm tabular-nums"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="text-xs text-[var(--text-secondary)]">واحد</label>
                <input
                  type="text"
                  value={prodUnit}
                  onChange={(e) => setProdUnit(e.target.value)}
                  className="w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
                />
              </div>
              <div>
                <label className="text-xs text-[var(--text-secondary)]">فی فروش (تومان)</label>
                <input
                  type="number"
                  min={0}
                  value={prodPriceToman || ''}
                  placeholder="۰"
                  onChange={(e) => setProdPriceToman(Math.max(0, parseInt(e.target.value || '0', 10)))}
                  className="w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="text-xs text-[var(--text-secondary)]">فی خرید (تومان)</label>
                <input
                  type="number"
                  min={0}
                  value={prodCostToman || ''}
                  placeholder="۰"
                  onChange={(e) => setProdCostToman(Math.max(0, parseInt(e.target.value || '0', 10)))}
                  className="w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm tabular-nums"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-[var(--text-secondary)]">موجودی اولیه</label>
                <input
                  type="number"
                  min={0}
                  value={prodStock || ''}
                  placeholder="۰"
                  onChange={(e) => setProdStock(Math.max(0, parseInt(e.target.value || '0', 10)))}
                  className="w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="text-xs text-[var(--text-secondary)]">حداقل هشدار کسری</label>
                <input
                  type="number"
                  min={0}
                  value={prodMinStock || ''}
                  placeholder="۰"
                  onChange={(e) => setProdMinStock(Math.max(0, parseInt(e.target.value || '0', 10)))}
                  className="w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm tabular-nums"
                />
              </div>
            </div>

            <button
              type="button"
              disabled={busy || prodName.trim().length < 2 || !onSubmitProduct}
              onClick={async () => {
                if (!onSubmitProduct) return;
                setError(null);
                setBusy(true);
                try {
                  await onSubmitProduct({
                    name: prodName.trim(),
                    sku: prodSku.trim(),
                    unit: prodUnit.trim() || 'عدد',
                    unitPriceRial: tomanToRial(prodPriceToman),
                    costPriceRial: tomanToRial(prodCostToman),
                    stockQty: prodStock,
                    minStockThreshold: prodMinStock,
                  });
                  onClose();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'خطا');
                } finally {
                  setBusy(false);
                }
              }}
              className="w-full min-h-[44px] rounded-full bg-[var(--brand-primary)] text-white text-sm font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              {busy ? 'در حال ثبت...' : 'افزودن کالا به انبار'}
            </button>
          </div>
        )}

        {modalType === 'help' && (
          <div className="space-y-4 text-sm leading-relaxed text-[var(--text-secondary)]">
            <div className="p-3.5 rounded-2xl bg-[var(--brand-primary-soft)]/60 border border-[var(--brand-primary)]/15 text-[var(--text-primary)] space-y-1">
              <div className="font-bold text-sm text-[var(--brand-primary)]">
                بریس (Beris) · دستیار هوشمند کسب‌وکار شما
              </div>
              <p className="text-xs leading-6">
                شما داده وارد نمی‌کنید؛ عکس یا جمله‌تان را به «دستیار» می‌دهید، پیش‌نویس آماده می‌شود و با یک «تأیید و ثبت» همه‌چیز در حسابداری و انبار می‌نشیند.
              </p>
            </div>

            <div className="space-y-2.5 text-xs">
              <div className="flex items-start gap-2.5 text-[var(--text-primary)]">
                <CheckCircle2 className="w-4 h-4 text-[var(--status-success)] mt-0.5 shrink-0" />
                <span>
                  <strong>موتور حسابداری قطعی:</strong> دستیار هوشمند هرگز عدد، جمع کل یا مانده حساب را محاسبه نمی‌کند؛ همه ارقام با عدد صحیح ریال در موتور حسابداری محاسبه می‌شوند.
                </span>
              </div>
              <div className="flex items-start gap-2.5 text-[var(--text-primary)]">
                <CreditCard className="w-4 h-4 text-[var(--brand-primary)] mt-0.5 shrink-0" />
                <span>
                  <strong>مثال‌های فرمان سریع یا صوتی:</strong> «به کلینیک پارسیان ۱۰ جعبه دستکش لاتکس نسیه یک‌ماهه بفروش»، «کرایه پیک ۲۵۰ هزار تومان»، «مانده حساب آقای رضایی چقدره؟».
                </span>
              </div>
              <div className="flex items-start gap-2.5 text-[var(--text-primary)]">
                <Info className="w-4 h-4 text-[var(--brand-gold)] mt-0.5 shrink-0" />
                <span>
                  <strong>شفافیت و برگردان:</strong> کنار هر عدد دکمه «منبع» فرمول و اسناد پشت آن را نشان می‌دهد و هر سند قطعی با یک کلیک «برگردان» (سند معکوس حسابداری) برمی‌گردد.
                </span>
              </div>
            </div>

            <div className="p-3.5 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] space-y-2 text-xs">
              <div className="font-bold text-[var(--text-primary)]">میانبرهای صفحه کلید و حرکت سریع</div>
              <div className="flex items-center justify-between">
                <span>جست‌وجوی سریع و دستور همه‌جانبه</span>
                <kbd className="px-2 py-0.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-hairline)] font-mono text-[12px] text-[var(--text-primary)]">
                  Ctrl + K
                </kbd>
              </div>
              <div className="flex items-center justify-between">
                <span>بستن پنجره یا منوی باز</span>
                <kbd className="px-2 py-0.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-hairline)] font-mono text-[12px] text-[var(--text-primary)]">
                  Esc
                </kbd>
              </div>
            </div>

            {onRestartOnboarding && (
              <div className="pt-2 border-t border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs">می‌خواهید فایل اکسل یا عکس فاکتورهای قبلی را وارد کنید؟</span>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onRestartOnboarding();
                  }}
                  className="min-h-[40px] px-4 rounded-full bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold cursor-pointer"
                >
                  شروع دوباره‌ی راه‌اندازی
                </button>
              </div>
            )}
          </div>
        )}
      </motion.div>
    </div>
  );
}
