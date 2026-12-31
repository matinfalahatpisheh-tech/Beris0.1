import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { validateSayadId } from '../engine/accounting.ts';
import { jalaliDateLabel } from '../engine/jalali.ts';
import { formatToman } from '../engine/money.ts';
import { toPersianDigits } from '../engine/persian.ts';
import { fetchApiJson, mutateApiJson } from '../lib/apiClient.ts';
import { useAsyncAction } from './enterprise/useAsyncAction.ts';
import { PagedItems } from './os/ListPager.tsx';

interface InventoryPosition {
  layerValueRial: number;
  ledgerInventoryRial: number;
  pendingReceiptsRial: number;
  pendingDeliveriesRial: number;
  pendingReturnsRial: number;
  gapRial: number;
  servicesInStockRial?: number;
  quantityMismatches: Array<{ productId: string; name: string; stockQty: number; layerQty: number }>;
}

interface MissingCheque {
  documentType: 'invoice' | 'settlement';
  documentId: string;
  number: string;
  direction: 'receivable' | 'payable';
  partyName: string;
  amountRial: number;
  dateIso: string;
}

const inputClass =
  'w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]';
const primaryButton =
  'min-h-[38px] px-4 rounded-full bg-[var(--brand-primary)] text-white text-xs font-medium cursor-pointer disabled:opacity-50';
const quietButton = 'min-h-[38px] px-4 rounded-full border border-[var(--border-hairline)] text-xs font-medium cursor-pointer';

/** What the ledger is known to be missing from older versions, with the action that closes each gap. */
export function LedgerGapNotice({ token }: { token?: string | null }) {
  const [position, setPosition] = useState<InventoryPosition | null>(null);
  const [cheques, setCheques] = useState<MissingCheque[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [openCheque, setOpenCheque] = useState<string | null>(null);
  const [form, setForm] = useState({ sayadId: '', serialNumber: '', bankName: '', dueDateIso: '' });
  const [busy, setBusy] = useState(false);
  const { run: runOnce } = useAsyncAction();
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!token) return;
      const [nextPosition, nextCheques] = await Promise.all([
        fetchApiJson<InventoryPosition>({ url: '/api/accounting/inventory-position', token, signal }),
        fetchApiJson<{ missing: MissingCheque[] }>({ url: '/api/checks/missing', token, signal }),
      ]);
      setPosition(nextPosition);
      setCheques(nextCheques.missing ?? []);
    },
    [token]
  );

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).catch(() => {
      /* roles without access to these reports simply see no notice */
    });
    return () => controller.abort();
  }, [load]);

  const run = async (url: string, body: unknown) => {
    if (!token || busy) return;
    setBusy(true);
    setError(null);
    try {
      // A retry after a lost connection keeps its key, so the correction cannot be posted twice.
      await runOnce(`${url}:${JSON.stringify(body)}`, (idempotencyKey) =>
        mutateApiJson({ url, method: 'POST', token, body, idempotencyKey })
      );
      setConfirming(false);
      setOpenCheque(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ثبت انجام نشد.');
    } finally {
      setBusy(false);
    }
  };

  const stockDiffers = Boolean(position && (position.gapRial !== 0 || position.quantityMismatches.length > 0));
  if (!stockDiffers && cheques.length === 0) return null;

  return (
    <section className="soft-card p-4 space-y-3 text-sm" aria-label="هشدار اختلاف دفتر کل">
      <div className="flex items-center gap-2 font-semibold">
        <AlertTriangle className="w-4 h-4 text-[var(--status-warning)] shrink-0" />
        <span>دفتر کل با انبار یا چک‌ها اختلاف دارد</span>
      </div>

      {position && stockDiffers && (
        <div className="space-y-2">
          <p className="text-xs leading-relaxed text-[var(--text-secondary)] tabular-nums">
            ارزش انبار {formatToman(position.layerValueRial)} و مانده حساب موجودی کالا {formatToman(position.ledgerInventoryRial)} است.
            {position.pendingReceiptsRial !== 0 && ` ${formatToman(position.pendingReceiptsRial)} رسید بدون فاکتور کنار گذاشته شده است.`}
            {position.pendingDeliveriesRial !== 0 && ` ${formatToman(position.pendingDeliveriesRial)} ارسال بدون فاکتور کنار گذاشته شده است.`}
            {position.pendingReturnsRial !== 0 && ` ${formatToman(position.pendingReturnsRial)} مرجوعی مشتری بدون سند کنار گذاشته شده است.`}
            {` اختلاف: ${formatToman(position.gapRial)}.`}
            {position.gapRial !== 0 && Boolean(position.servicesInStockRial) &&
              ` ${formatToman(position.servicesInStockRial ?? 0)} از این اختلاف خرید خدمات است که پیش‌تر در موجودی کالا ثبت شده؛ پیش از ثبت سند اصلاحی با حسابدار بررسی کنید.`}
            {position.quantityMismatches.length > 0 &&
              ` تعداد ${toPersianDigits(position.quantityMismatches.length)} کالا با لایه‌های ارزش‌گذاری نمی‌خواند.`}
          </p>
          {confirming ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs">
                یک سند به تاریخ امروز به مبلغ {formatToman(Math.abs(position.gapRial))} با حساب سرمایه و مانده افتتاحیه ثبت شود؟
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => run('/api/accounting/inventory-correction', { expectedGapRial: position.gapRial })}
                className={primaryButton}
              >
                تأیید و ثبت سند
              </button>
              <button type="button" onClick={() => setConfirming(false)} className={quietButton}>
                انصراف
              </button>
            </div>
          ) : (
            <button type="button" onClick={() => setConfirming(true)} className={quietButton}>
              ثبت سند اصلاحی افتتاحیه
            </button>
          )}
        </div>
      )}

      <PagedItems items={cheques} pageSize={4}>{(c) => {
        const key = `${c.documentType}:${c.documentId}`;
        const sayad = validateSayadId(form.sayadId);
        return (
          <div key={key} className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
              <span>
                پرداخت چکی بدون چک ثبت‌شده: {c.documentType === 'invoice' ? `فاکتور ${c.number}` : 'سند تسویه'} · {c.partyName} ·{' '}
                {jalaliDateLabel(c.dateIso)} · {formatToman(c.amountRial)}
              </span>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setForm({ sayadId: '', serialNumber: '', bankName: '', dueDateIso: '' });
                  setOpenCheque(openCheque === key ? null : key);
                }}
                className={quietButton}
              >
                ثبت مشخصات چک
              </button>
            </div>
            {openCheque === key && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!sayad.valid) {
                    setError(sayad.message ?? 'شناسه صیاد نامعتبر است.');
                    return;
                  }
                  void run('/api/checks/missing', { documentType: c.documentType, documentId: c.documentId, cheque: form });
                }}
                className="grid grid-cols-1 sm:grid-cols-2 gap-3"
              >
                {(
                  [
                    ['sayadId', 'شناسه صیاد (۱۶ رقم)', 'text'],
                    ['serialNumber', 'شماره سریال چک', 'text'],
                    ['bankName', 'نام بانک', 'text'],
                    ['dueDateIso', 'تاریخ سررسید', 'date'],
                  ] as const
                ).map(([field, label, type]) => (
                  <label key={field} className="block text-xs text-[var(--text-secondary)]">
                    {label}
                    <input
                      type={type}
                      required
                      value={form[field]}
                      onChange={(e) => setForm({ ...form, [field]: e.target.value })}
                      className={inputClass}
                    />
                  </label>
                ))}
                <button type="submit" disabled={busy} className={primaryButton}>
                  ثبت چک
                </button>
              </form>
            )}
          </div>
        );
      }}</PagedItems>

      {error && (
        <p role="alert" className="text-xs text-[var(--status-danger)]">
          {error}
        </p>
      )}
    </section>
  );
}
