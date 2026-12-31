import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowLeft, Camera, Check, CheckCircle2, Lock, Trash2, Upload } from 'lucide-react';
import { computeInvoiceTotals } from '../engine/accounting.ts';
import { jalaliDateLabel, todayIsoDate } from '../engine/jalali.ts';
import { formatToman, rialToToman, tomanToRial } from '../engine/money.ts';
import type { WorkPod } from '../engine/osContracts.ts';
import { toPersianDigits } from '../engine/persian.ts';
import { buildOcrDocumentDraft, ocrFieldsChangedByReviewer } from '../engine/policies.ts';
import type { OcrReviewItem, Party, Product, SourceTrace, UserAccount } from '../engine/types.ts';
import { prepareUploadDocumentDataUrl } from '../lib/imageUpload.ts';
import { ListPager, usePagedList } from './os/ListPager.tsx';
import { SourceTraceButton } from './SourceTraceButton.tsx';

interface PhotoReviewViewProps {
  items: OcrReviewItem[];
  parties: Party[];
  products?: Product[];
  workPods?: WorkPod[];
  users?: UserAccount[];
  onUploadPhoto: (imageDataUrl: string, title: string) => Promise<void>;
  onVerifyFields?: (id: string, fieldKeys: string[]) => Promise<void>;
  onHandoffToPod?: (reviewId: string, podId: string, targetWarehouseUserId?: string) => Promise<void>;
  onResolveItem: (
    id: string,
    decision: 'approve' | 'reject',
    edited?: {
      editedPartyId?: string;
      editedIssueDateIso?: string;
      editedLines?: Array<{ description: string; qty: number; unit: string; unitPriceRial: number; productId?: string }>;
      verifiedFieldKeys?: string[];
    }
  ) => Promise<void>;
  onInspectTrace: (trace: SourceTrace) => void;
}

/** Photos in the queue strip at a time. */
const QUEUE_PAGE_SIZE = 6;

/** A line the reader was unsure of, or one with no price: a person has to look at it. */
const lineNeedsReview = (line: { confidence: number; unitPriceRial: number }): boolean =>
  line.confidence < 0.85 || line.unitPriceRial === 0;

export function PhotoReviewView({
  items,
  parties,
  products = [],
  workPods = [],
  users = [],
  onUploadPhoto,
  onVerifyFields,
  onHandoffToPod,
  onResolveItem,
  onInspectTrace,
}: PhotoReviewViewProps) {
  const pendingItems = items.filter((i) => i.status === 'pending');
  const [selectedId, setSelectedId] = useState<string>(pendingItems[0]?.id ?? items[0]?.id ?? '');
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ current: number; total: number } | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [focusedFieldKey, setFocusedFieldKey] = useState<string | null>(null);
  // The lines of a document are reviewed one at a time, so a long invoice stays one screen.
  const [lineIndex, setLineIndex] = useState(0);

  const activeItem =
    pendingItems.find((i) => i.id === selectedId) ??
    items.find((i) => i.id === selectedId) ??
    pendingItems[0] ??
    items[0];

  // Every photo ever scanned stays in this strip, so it is paged and follows the one being reviewed.
  const queuePages = usePagedList(items, QUEUE_PAGE_SIZE, 'queue');
  const activeIndex = activeItem ? items.findIndex((i) => i.id === activeItem.id) : -1;
  useEffect(() => {
    if (activeIndex >= 0) queuePages.setPage(Math.floor(activeIndex / QUEUE_PAGE_SIZE) + 1);
    // Only another active photo moves the strip; paging it by hand must not be undone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeItem?.id]);
  const [editedPartyId, setEditedPartyId] = useState<string>('');
  const [editedIssueDateIso, setEditedIssueDateIso] = useState<string>('');
  const [editedLines, setEditedLines] = useState<OcrReviewItem['lines']>([]);
  const [manualVerifiedMap, setManualVerifiedMap] = useState<Record<string, string[]>>({});
  const [handoffPodId, setHandoffPodId] = useState<string>('');
  const [handoffUserId, setHandoffUserId] = useState<string>('');
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [handoffError, setHandoffError] = useState<string | null>(null);

  const defaultHandoffPodId = handoffPodId || workPods[0]?.id || '';
  const defaultWarehouseUser =
    users.find((u) => u.role === 'warehouse')?.id || users[0]?.id || '';
  const selectedHandoffUserId = handoffUserId || defaultWarehouseUser;

  const activeInvoiceType = activeItem?.invoiceType;
  const eligibleParties = useMemo(
    () =>
      activeInvoiceType
        ? parties.filter((party) => {
            const expectedType = activeInvoiceType === 'purchase' || activeInvoiceType === 'purchase_return'
              ? 'supplier'
              : 'customer';
            return party.type === expectedType || party.type === 'both';
          })
        : parties,
    [parties, activeInvoiceType]
  );
  const currentPartyId =
    (editedPartyId && eligibleParties.some((party) => party.id === editedPartyId) ? editedPartyId : '') ||
    (activeItem?.partyId && eligibleParties.some((party) => party.id === activeItem.partyId) ? activeItem.partyId : '') ||
    // A name that matched nobody stays unpicked: the person chooses, the screen never guesses.
    '';
  // Never invent a date: a missing OCR date stays empty and blocks approval until entered.
  const currentIssueDateIso = editedIssueDateIso || activeItem?.issueDateIso || '';
  const dateLabel = (iso: string) => (iso ? jalaliDateLabel(iso) : '—');

  // Option lists are built once per catalog / party change, not per line and keystroke.
  const eligiblePartyOptions = useMemo(
    () =>
      eligibleParties.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      )),
    [eligibleParties]
  );
  const productOptions = useMemo(
    () =>
      products.map((product) => (
        <option key={product.id} value={product.id}>
          {product.name}{product.sku ? ` · ${product.sku}` : ''}
        </option>
      )),
    [products]
  );
  const productOptionById = useMemo(() => new Map(products.map((p, i) => [p.id, i] as const)), [products]);
  const currentLines = editedLines.length > 0 ? editedLines : activeItem?.lines ?? [];
  const shownLine = Math.min(lineIndex, Math.max(0, currentLines.length - 1));
  const linesToReview = currentLines.filter(lineNeedsReview).length;
  const purchaseLinesMatched =
    activeItem?.invoiceType !== 'purchase' || currentLines.every((line) => Boolean(line.productId));

  const selectItem = (item: OcrReviewItem) => {
    const expectedType = item.invoiceType === 'purchase' || item.invoiceType === 'purchase_return'
      ? 'supplier'
      : 'customer';
    const itemParties = parties.filter((party) => party.type === expectedType || party.type === 'both');
    setSelectedId(item.id);
    setEditedPartyId(
      item.partyId && itemParties.some((party) => party.id === item.partyId)
        ? item.partyId
        : ''
    );
    setEditedIssueDateIso(item.issueDateIso || '');
    setEditedLines(item.lines.map((line) => ({ ...line })));
    setFocusedFieldKey(null);
    setLineIndex(0);
    setResolveError(null);
  };

  const handleFilesChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    setUploadError(null);
    setUploading(true);
    setUploadProgress({ current: 0, total: files.length });

    const errors: string[] = [];
    for (let idx = 0; idx < files.length; idx++) {
      const file = files[idx];
      setUploadProgress({ current: idx + 1, total: files.length });
      try {
        const dataUrl = await prepareUploadDocumentDataUrl(file, { maxDimension: 1600, quality: 0.85 });
        await onUploadPhoto(dataUrl, file.name.replace(/\.[^.]+$/, ''));
      } catch (err) {
        errors.push(`${file.name}: ${err instanceof Error ? err.message : 'خطای استخراج'}`);
      }
    }

    setEditedLines([]);
    setEditedPartyId('');
    setEditedIssueDateIso('');
    setFocusedFieldKey(null);
    setLineIndex(0);
    if (errors.length > 0) {
      setUploadError(errors.join(' | '));
    }
    setUploading(false);
    setUploadProgress(null);
    e.target.value = '';
  };

  let deterministicPreview = null;
  if (activeItem && currentLines.length > 0) {
    try {
      // Preview arithmetic only; the missing date itself is never submitted (approval is blocked).
      const previewDateIso = currentIssueDateIso || todayIsoDate();
      deterministicPreview = computeInvoiceTotals(
        {
          type: activeItem.invoiceType,
          partyId: currentPartyId || 'unknown',
          issueDateIso: previewDateIso,
          dueDateIso: activeItem.dueDateIso || previewDateIso,
          lines: currentLines,
        },
        activeItem.id
      );
    } catch {
      deterministicPreview = null;
    }
  }

  const totalFields = activeItem?.fields.length ?? 0;
  const reviewCount = activeItem?.fields.filter((f) => f.needsReview).length ?? 0;
  const dateFieldMeta = activeItem?.fields.find((f) => f.key === 'issueDateIso');
  const dateMissing = !currentIssueDateIso;

  const effectiveVerifiedKeys = activeItem
    ? Array.from(
        new Set([
          ...(activeItem.verifiedFields ?? []),
          ...(manualVerifiedMap[activeItem.id] ?? []),
          // The same rule the server applies: only what differs from the photo counts as reviewed.
          ...ocrFieldsChangedByReviewer(activeItem, {
            partyId: editedPartyId,
            issueDateIso: editedIssueDateIso,
            lines: editedLines,
          }),
        ])
      )
    : [];

  const ocrDraft = activeItem ? buildOcrDocumentDraft(activeItem, effectiveVerifiedKeys) : null;
  const toggleManualFieldVerify = async (key: string) => {
    if (!activeItem) return;
    const current = new Set(manualVerifiedMap[activeItem.id] ?? activeItem.verifiedFields ?? []);
    if (current.has(key)) current.delete(key);
    else current.add(key);
    const nextList = [...current];
    setManualVerifiedMap((prev) => ({ ...prev, [activeItem.id]: nextList }));
    if (onVerifyFields && nextList.length > 0) {
      await onVerifyFields(activeItem.id, [key]).catch(() => undefined);
    }
  };

  const hasPrintedMismatch =
    Boolean(activeItem?.extractedTotalRial) &&
    Boolean(deterministicPreview) &&
    activeItem!.extractedTotalRial !== deterministicPreview!.grandTotalRial;

  return (
    <div className="space-y-5 pb-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">ثبت با عکس و صف بررسی</h1>
          <p className="text-sm text-[var(--text-secondary)] mt-0.5">
            می‌توانید یک یا چند عکس فاکتور را هم‌زمان بارگذاری کنید؛ هیچ سندی بدون تأیید شما ذخیره نمی‌شود.
          </p>
        </div>

        <label className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 rounded-full bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-sm font-medium cursor-pointer transition-colors active:scale-[0.97] shrink-0">
          <Camera className="w-4 h-4" />
          <span>
            {uploading && uploadProgress
              ? uploadProgress.total > 1
                ? `در حال خواندن ${toPersianDigits(uploadProgress.current)} از ${toPersianDigits(uploadProgress.total)}…`
                : 'در حال خواندن سند…'
              : 'بارگذاری عکس یا PDF فاکتور'}
          </span>
          <input
            type="file"
            accept="image/*,.heic,.heif,application/pdf"
            multiple
            onChange={handleFilesChange}
            className="hidden"
            disabled={uploading}
          />
        </label>
      </div>

      {uploadError && (
        <div className="soft-card p-4 border-[var(--status-danger)] text-[var(--status-danger)] text-sm flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{uploadError}</span>
        </div>
      )}

      {/* Queue selector */}
      {items.length > 0 && (
        <div>
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {queuePages.items.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => selectItem(item)}
              className={`px-3.5 py-2 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 border transition-colors cursor-pointer ${
                activeItem?.id === item.id
                  ? 'bg-[var(--brand-primary)] text-white border-[var(--brand-primary)]'
                  : 'bg-[var(--bg-surface)] text-[var(--text-primary)] border-[var(--border-hairline)]'
              }`}
            >
              {item.title} ·{' '}
              {item.status === 'pending'
                ? 'در انتظار بررسی'
                : item.status === 'approved'
                  ? 'ثبت شده ✓'
                  : 'رد شده'}
            </button>
          ))}
        </div>
        <ListPager paged={queuePages} />
        </div>
      )}

      {!activeItem ? (
        <div className="soft-card p-10 text-center girih-subtle-bg">
          <Upload className="w-10 h-10 mx-auto text-[var(--brand-primary)] mb-3" />
          <div className="font-semibold text-base">صف بررسی خالی است</div>
          <p className="text-sm text-[var(--text-secondary)] mt-1">
            از یک یا چند فاکتور کاغذی عکس بگیرید یا فایل انتخاب کنید تا فیلدها برای بررسی آماده شوند.
          </p>
        </div>
      ) : (
        /* Split View: Photo with interactive highlights + Extracted Form */
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
          {/* Photo Preview with interactive synced bounding boxes. On a desk it stays beside the form
              while the form scrolls, so each field is compared with the paper without scrolling back. */}
          <div className="soft-card p-4 space-y-3 lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto">
            <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
              <span>تصویر سند · {activeItem.providerName}</span>
              <span>{dateLabel(currentIssueDateIso)}</span>
            </div>
            <div className="relative rounded-2xl overflow-hidden bg-[var(--bg-canvas)] border border-[var(--border-hairline)]">
              {activeItem.imageDataUrl ? (
                <img
                  src={activeItem.imageDataUrl}
                  alt={activeItem.title}
                  referrerPolicy="no-referrer"
                  className="w-full h-auto block"
                />
              ) : (
                <div className="h-72 flex items-center justify-center text-sm text-[var(--text-secondary)]">
                  پیش‌نمایش تصویر موجود نیست
                </div>
              )}

              {/* Interactive Highlight Overlays */}
              {activeItem.fields.map((f) => {
                if (!f.box) return null;
                const isFocused = focusedFieldKey === f.key;
                return (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setFocusedFieldKey(f.key)}
                    title={`${f.label} (${toPersianDigits(Math.round(f.confidence * 100))}٪)`}
                    style={{
                      left: `${f.box.x}%`,
                      top: `${f.box.y}%`,
                      width: `${f.box.w}%`,
                      height: `${f.box.h}%`,
                    }}
                    className={`absolute rounded-lg border-2 transition-all cursor-pointer ${
                      isFocused
                        ? 'border-[var(--brand-primary)] bg-[var(--brand-primary)]/20 ring-2 ring-[var(--brand-primary)]/40 z-10'
                        : f.needsReview
                          ? 'border-[var(--status-warning)] bg-amber-400/15 hover:bg-amber-400/25'
                          : 'border-[var(--status-success)]/60 bg-emerald-400/10 hover:bg-emerald-400/20'
                    }`}
                  />
                );
              })}
            </div>
            <p className="text-[12px] text-[var(--text-secondary)]">
              با انتخاب هر فیلد یا کادر روی تصویر، بخش متناظر به‌صورت هم‌زمان برجسته می‌شود.
            </p>
          </div>

          {/* Extracted form with per-field confidence */}
          <div className="soft-card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--border-hairline)]">
              <div>
                <h2 className="text-base font-semibold">{activeItem.title}</h2>
                <p className="text-xs text-[var(--text-secondary)] mt-0.5 tabular-nums">
                  {toPersianDigits(reviewCount)} مورد برای بررسی از {toPersianDigits(totalFields)} فیلد
                </p>
              </div>
              {activeItem.status === 'pending' && totalFields > reviewCount && (
                <p className="text-xs text-[var(--text-secondary)]">
                  {toPersianDigits(totalFields - reviewCount)} فیلد با اطمینان خوانده شده و تأیید جداگانه نمی‌خواهد.
                </p>
              )}
            </div>

            {activeItem.status === 'pending' && ocrDraft?.requiresManualLock && (
              <div className="p-3 rounded-xl border border-[var(--status-warning)] bg-[var(--brand-gold-soft)]/50 text-xs text-[var(--text-primary)] flex items-start gap-2">
                <Lock className="w-4 h-4 text-[var(--status-warning)] shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">قفل اطمینان زیر ۸۵٪ فعال است</div>
                  <div className="text-[var(--text-secondary)] mt-0.5">
                    تا زمانی که فیلدهای نیازمند بررسی را اصلاح یا تیک «تأیید دستی» نزنید، ثبت نهایی فاکتور باز نمی‌شود.
                  </div>
                </div>
              </div>
            )}

            {/* Party Selector */}
            <div
              onClick={() => setFocusedFieldKey('partyName')}
              className={`space-y-1.5 p-2.5 rounded-xl border transition-colors ${
                focusedFieldKey === 'partyName'
                  ? 'border-[var(--brand-primary)] bg-[var(--brand-primary-soft)]/30'
                  : 'border-transparent'
              }`}
            >
              <div className="flex items-center justify-between text-xs">
                <label className="font-medium text-[var(--text-secondary)]">
                  طرف‌حساب ({activeItem.invoiceType === 'purchase' ? 'فروشنده' : 'خریدار'})
                </label>
                {activeItem.fields.find((f) => f.key === 'partyName')?.needsReview ? (
                  <span className="text-[var(--status-warning)] font-medium flex items-center gap-1">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    نیاز به بررسی
                  </span>
                ) : (
                  <span className="text-[var(--status-success)] font-medium flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    مطمئن
                  </span>
                )}
              </div>
              <select
                value={currentPartyId}
                onFocus={() => setFocusedFieldKey('partyName')}
                onChange={(e) => setEditedPartyId(e.target.value)}
                disabled={activeItem.status !== 'pending'}
                className="w-full min-h-[42px] px-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
              >
                {!currentPartyId && <option value="">طرف‌حساب را انتخاب کنید…</option>}
                {eligiblePartyOptions}
              </select>
              {!currentPartyId && activeItem.status === 'pending' && (
                <p role="status" className="text-[12px] text-[var(--status-warning)]">
                  «{activeItem.partyName}» در طرف‌حساب‌های شما پیدا نشد؛ برای ثبت باید خودتان طرف‌حساب را انتخاب کنید.
                </p>
              )}
              {activeItem.status === 'pending' && ocrDraft && !ocrDraft.vendorOrPartyName.verified && (
                <label className="flex items-center gap-2 text-xs text-[var(--brand-primary)] pt-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={effectiveVerifiedKeys.includes('partyName')}
                    onChange={() => toggleManualFieldVerify('partyName')}
                  />
                  <span>نام طرف‌حساب را با تصویر تطبیق و تأیید دستی می‌کنم</span>
                </label>
              )}
            </div>

            {/* Editable Issue Date */}
            <div
              onClick={() => setFocusedFieldKey('issueDateIso')}
              className={`space-y-1.5 p-2.5 rounded-xl border transition-colors ${
                focusedFieldKey === 'issueDateIso'
                  ? 'border-[var(--brand-primary)] bg-[var(--brand-primary-soft)]/30'
                  : 'border-transparent'
              }`}
            >
              <div className="flex items-center justify-between text-xs">
                <label className="font-medium text-[var(--text-secondary)]">
                  تاریخ فاکتور ({dateLabel(currentIssueDateIso)})
                </label>
                {dateFieldMeta?.needsReview || dateMissing ? (
                  <span className="text-[var(--status-warning)] font-medium flex items-center gap-1">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    نیاز به بررسی
                  </span>
                ) : (
                  <span className="text-[var(--status-success)] font-medium flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    مطمئن
                  </span>
                )}
              </div>
              <input
                type="date"
                aria-label="تاریخ صدور سند"
                value={currentIssueDateIso}
                onFocus={() => setFocusedFieldKey('issueDateIso')}
                onChange={(e) => setEditedIssueDateIso(e.target.value)}
                disabled={activeItem.status !== 'pending'}
                className="w-full min-h-[40px] px-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm tabular-nums"
              />
              {dateMissing && activeItem.status === 'pending' && (
                <p role="status" className="text-[12px] text-[var(--status-warning)]">
                  تاریخ فاکتور روی سند خوانده نشد؛ برای ثبت باید آن را خودتان وارد کنید.
                </p>
              )}
              {activeItem.status === 'pending' && ocrDraft && !ocrDraft.issueDateJalali.verified && (
                <label className="flex items-center gap-2 text-xs text-[var(--brand-primary)] pt-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={effectiveVerifiedKeys.includes('issueDateIso')}
                    onChange={() => toggleManualFieldVerify('issueDateIso')}
                  />
                  <span>تاریخ فاکتور را بررسی و تأیید دستی می‌کنم</span>
                </label>
              )}
            </div>

            {/* Editable Extracted Lines */}
            <div className="space-y-2.5">
              <div className="text-xs font-medium text-[var(--text-secondary)]">
                {activeItem.invoiceType === 'purchase' ? 'ردیف‌های فاکتور خرید · تطبیق با کاتالوگ' : 'ردیف‌های استخراج‌شده'}
              </div>
              {activeItem.invoiceType === 'purchase' && (
                <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed">
                  پیشنهادهای کاتالوگ فقط راهنما هستند. هر کالا باید توسط شما انتخاب شود؛ تأیید این فاکتور صرفاً پیش‌نویس خرید می‌سازد و موجودی را تغییر نمی‌دهد.
                </p>
              )}
              {activeItem.status === 'pending' && activeItem.priceCurrency === 'unknown' && (
                <p role="status" className="p-2.5 rounded-xl border border-[var(--status-warning)] bg-[var(--brand-gold-soft)]/50 text-xs text-[var(--text-primary)] leading-relaxed">
                  روی این برگه ننوشته که مبلغ‌ها ریال است یا تومان. بریس عددها را تبدیل نکرده و عدد چاپ‌شده را ریال گرفته است.
                  فی هر ردیف را با برگه مقایسه کنید؛ اگر برگه به تومان است، در «فی واحد (تومان)» همان عدد روی برگه را بنویسید.
                </p>
              )}
              {currentLines.length > 1 && (
                <>
                  <div role="tablist" aria-label="ردیف‌های سند" className="detail-tabs">
                    {currentLines.map((line, idx) => {
                      const unsure = lineNeedsReview(line);
                      return (
                        <button
                          key={idx}
                          type="button"
                          role="tab"
                          aria-selected={idx === shownLine}
                          aria-label={`ردیف ${toPersianDigits(idx + 1)}${unsure ? '، نیاز به بررسی' : ''}`}
                          data-tone={unsure ? 'warning' : undefined}
                          onClick={() => {
                            setLineIndex(idx);
                            setFocusedFieldKey(`line_${idx}`);
                          }}
                          className="detail-tab"
                        >
                          {unsure && <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />}
                          {toPersianDigits(idx + 1)}
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-[12px] text-[var(--text-secondary)]">
                    {linesToReview > 0
                      ? `${toPersianDigits(linesToReview)} ردیف از ${toPersianDigits(currentLines.length)} ردیف نیاز به بررسی دارد.`
                      : `${toPersianDigits(currentLines.length)} ردیف، همه با اطمینان خوانده شده‌اند.`}
                  </p>
                </>
              )}
              {currentLines.map((line, idx) => {
                if (idx !== shownLine) return null;
                const fieldKey = `line_${idx}`;
                const needsReview = lineNeedsReview(line);
                const isFocused = focusedFieldKey === fieldKey;
                return (
                  <div
                    key={idx}
                    onClick={() => setFocusedFieldKey(fieldKey)}
                    className={`p-3 rounded-xl border transition-colors ${
                      isFocused
                        ? 'border-[var(--brand-primary)] bg-[var(--brand-primary-soft)]/25'
                        : needsReview
                          ? 'border-[var(--status-warning)] bg-[var(--brand-gold-soft)]/50'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]/50'
                    } space-y-2`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium">ردیف {toPersianDigits(idx + 1)}</span>
                      {needsReview ? (
                        <span className="text-[var(--status-warning)] flex items-center gap-1 font-medium">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          اطمینان {toPersianDigits(Math.round(line.confidence * 100))}٪ · نیاز به بررسی
                        </span>
                      ) : (
                        <span className="text-[var(--status-success)] flex items-center gap-1 font-medium">
                          <Check className="w-3.5 h-3.5" />
                          اطمینان {toPersianDigits(Math.round(line.confidence * 100))}٪
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input
                        type="text"
                        value={line.description}
                        disabled={activeItem.status !== 'pending'}
                        onFocus={() => setFocusedFieldKey(fieldKey)}
                        onChange={(e) => {
                          const next = [...currentLines];
                          next[idx] = { ...line, description: e.target.value };
                          setEditedLines(next);
                        }}
                        className="sm:col-span-3 px-3 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-sm"
                        aria-label="شرح کالا"
                      />
                      {activeItem.invoiceType === 'purchase' && (
                        <div className="sm:col-span-3 space-y-1">
                          <label className="text-[12px] text-[var(--text-secondary)]">تطبیق با کالای ثبت‌شده در بریس</label>
                          <select
                            value={line.productId ?? ''}
                            disabled={activeItem.status !== 'pending'}
                            onChange={(e) => {
                              const next = [...currentLines];
                              next[idx] = { ...line, productId: e.target.value || undefined };
                              setEditedLines(next);
                            }}
                            className="w-full min-h-[40px] px-3 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-xs"
                            aria-label={`انتخاب کالای بریس برای ردیف ${idx + 1}`}
                          >
                            <option value="">انتخاب کالا از کاتالوگ…</option>
                            {(line.productMatchCandidates?.length ?? 0) > 0 && (
                              <optgroup label="پیشنهادهای تطبیق">
                                {line.productMatchCandidates?.map((candidate) => (
                                  <option key={candidate.productId} value={candidate.productId}>
                                    {candidate.productName} · {toPersianDigits(Math.round(candidate.score * 100))}٪
                                  </option>
                                ))}
                              </optgroup>
                            )}
                            <optgroup label="همه کالاها">
                              {line.productMatchCandidates?.length
                                ? (() => {
                                    const suggested = new Set(
                                      line.productMatchCandidates.map((candidate) => productOptionById.get(candidate.productId))
                                    );
                                    return productOptions.filter((_, optionIndex) => !suggested.has(optionIndex));
                                  })()
                                : productOptions}
                            </optgroup>
                          </select>
                          {line.productId ? (
                            <span className="text-[12px] text-[var(--status-success)]">کالا انتخاب شد</span>
                          ) : (
                            <span className="text-[12px] text-[var(--status-warning)]">برای ساخت پیش‌نویس خرید، این ردیف باید به یک کالا متصل شود.</span>
                          )}
                        </div>
                      )}
                      <div>
                        <label className="text-[12px] text-[var(--text-secondary)]">تعداد ({line.unit})</label>
                        <input
                          type="number"
                          min={1}
                          aria-label={`تعداد (${line.unit})`}
                          value={line.qty}
                          disabled={activeItem.status !== 'pending'}
                          onFocus={() => setFocusedFieldKey(fieldKey)}
                          onChange={(e) => {
                            const next = [...currentLines];
                            next[idx] = { ...line, qty: Math.max(1, parseInt(e.target.value || '1', 10)) };
                            setEditedLines(next);
                          }}
                          className="w-full px-3 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-sm tabular-nums"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="text-[12px] text-[var(--text-secondary)]">فی واحد (تومان)</label>
                        <input
                          type="number"
                          min={0}
                          aria-label="فی واحد (تومان)"
                          value={rialToToman(line.unitPriceRial)}
                          disabled={activeItem.status !== 'pending'}
                          onFocus={() => setFocusedFieldKey(fieldKey)}
                          onChange={(e) => {
                            const tomanVal = Math.max(0, parseInt(e.target.value || '0', 10));
                            const next = [...currentLines];
                            next[idx] = { ...line, unitPriceRial: tomanToRial(tomanVal) };
                            setEditedLines(next);
                          }}
                          className="w-full px-3 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-sm tabular-nums"
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
              {activeItem.status === 'pending' && ocrDraft && !ocrDraft.totalAmountRial.verified && (
                <label className="flex items-center gap-2 text-xs text-[var(--brand-primary)] p-2 rounded-xl bg-[var(--brand-primary-soft)]/30 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={effectiveVerifiedKeys.includes('totalAmountRial')}
                    onChange={() => toggleManualFieldVerify('totalAmountRial')}
                  />
                  <span>تعداد، فی واحد و جمع اقلام با اطمینان زیر ۸۵٪ را بررسی و تأیید دستی می‌کنم</span>
                </label>
              )}
            </div>

            {/* Deterministic Engine Total Summary */}
            {deterministicPreview && (
              <div className="p-3.5 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-[var(--text-secondary)]">جمع کل محاسبه‌شده (موتور قطعی):</span>
                  <div className="flex items-center gap-2">
                    <span className="text-base font-bold tabular-nums text-[var(--brand-primary)]">
                      {formatToman(deterministicPreview.grandTotalRial)}
                    </span>
                    <SourceTraceButton trace={deterministicPreview.trace} onInspect={onInspectTrace} />
                  </div>
                </div>
                {hasPrintedMismatch && (
                  <div className="text-xs text-[var(--status-warning)] flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      توجه: جمع چاپی روی برگه ({formatToman(activeItem.extractedTotalRial!)}) با جمع محاسبه‌شده متفاوت است.
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Approval / Reject buttons */}
            {activeItem.status === 'pending' && (
              <>
                {activeItem.invoiceType === 'purchase' && (
                <p className="text-[12px] text-[var(--text-secondary)]">
                  پس از تأیید، فاکتور به‌صورت پیش‌نویس مالی ذخیره می‌شود. ورود تعداد و ارزش موجودی فقط با رسید کالا (GRN) انجام خواهد شد.
                </p>
              )}
              <div className="flex items-center gap-3 pt-2">
                <button
                  type="button"
                  disabled={submitting || dateMissing || !currentPartyId || !deterministicPreview || Boolean(ocrDraft?.requiresManualLock) || !purchaseLinesMatched}
                  onClick={async () => {
                    if (submitting) return;
                    setSubmitting(true);
                    setResolveError(null);
                    try {
                      await onResolveItem(activeItem.id, 'approve', {
                        editedPartyId: currentPartyId,
                        editedIssueDateIso: currentIssueDateIso,
                        editedLines: currentLines.map((l) => ({
                          description: l.description,
                          qty: l.qty,
                          unit: l.unit,
                          unitPriceRial: l.unitPriceRial,
                          ...(l.productId ? { productId: l.productId } : {}),
                        })),
                        verifiedFieldKeys: effectiveVerifiedKeys,
                      });
                    } catch (err) {
                      setResolveError(err instanceof Error && err.message ? err.message : 'ثبت سند انجام نشد. دوباره تلاش کنید.');
                    } finally {
                      setSubmitting(false);
                    }
                  }}
                  className="flex-1 min-h-[44px] rounded-full bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-sm font-semibold transition-colors active:scale-[0.97] disabled:opacity-50 cursor-pointer"
                >
                  {submitting ? 'در حال ثبت سند...' : activeItem.invoiceType === 'purchase' ? 'ساخت پیش‌نویس خرید' : 'تأیید و ثبت فاکتور'}
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={async () => {
                    if (submitting) return;
                    setSubmitting(true);
                    setResolveError(null);
                    try {
                      await onResolveItem(activeItem.id, 'reject');
                    } catch (err) {
                      setResolveError(err instanceof Error && err.message ? err.message : 'رد سند انجام نشد. دوباره تلاش کنید.');
                    } finally {
                      setSubmitting(false);
                    }
                  }}
                  className="min-h-[44px] px-4 rounded-full bg-[var(--bg-surface-muted)] text-[var(--status-danger)] text-sm font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>رد</span>
                </button>
                </div>
                {resolveError && (
                  <div role="alert" className="text-xs text-[var(--status-danger)] flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>{resolveError}</span>
                  </div>
                )}
              </>
            )}

            {/* Handoff verified OCR invoice straight to WorkPod (e.g. buyer -> warehouse) */}
            {activeItem.status === 'pending' && onHandoffToPod && workPods.length > 0 && (
              <details className="pt-3 border-t border-[var(--border-hairline)] space-y-2.5 group">
                <summary className="details-toggle w-fit list-none cursor-pointer text-xs font-medium text-[var(--text-secondary)]">
                  ارجاع به غرفه همکاری، پیش از ثبت نهایی
                </summary>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <select
                    value={defaultHandoffPodId}
                    onChange={(e) => setHandoffPodId(e.target.value)}
                    aria-label="انتخاب غرفه همکاری"
                    className="min-h-[38px] px-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                  >
                    {workPods.map((pod) => (
                      <option key={pod.id} value={pod.id}>
                        {pod.nameFa}
                      </option>
                    ))}
                  </select>
                  {users.length > 0 && (
                    <select
                      value={selectedHandoffUserId}
                      onChange={(e) => setHandoffUserId(e.target.value)}
                      aria-label="همکار مقصد"
                      className="min-h-[38px] px-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                    >
                      {users.map((u) => (
                        <option key={u.id} value={u.id}>
                          مقصد: {u.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                {handoffError && (
                  <div className="text-xs text-[var(--status-danger)] flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>{handoffError}</span>
                  </div>
                )}
                <button
                  type="button"
                  disabled={handoffBusy || !defaultHandoffPodId || Boolean(ocrDraft?.requiresManualLock)}
                  onClick={async () => {
                    setHandoffError(null);
                    setHandoffBusy(true);
                    try {
                      await onHandoffToPod(
                        activeItem.id,
                        defaultHandoffPodId,
                        selectedHandoffUserId || undefined
                      );
                    } catch (err) {
                      setHandoffError(
                        err instanceof Error ? err.message : 'ارجاع فاکتور به غرفه همکاری ناموفق بود.'
                      );
                    } finally {
                      setHandoffBusy(false);
                    }
                  }}
                  className="w-full min-h-[40px] rounded-full bg-[var(--brand-primary-soft)] text-[var(--brand-primary)] hover:bg-[var(--brand-primary)] hover:text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <span>
                    {handoffBusy ? 'در حال ارجاع به غرفه…' : 'ارجاع فاکتور به انبار / غرفه همکاری'}
                  </span>
                  <ArrowLeft className="w-3.5 h-3.5" />
                </button>
              </details>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
