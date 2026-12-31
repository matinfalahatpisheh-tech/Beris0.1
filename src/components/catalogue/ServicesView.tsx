import { Pencil, Plus } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { formatToman, rialToToman, tomanToRial } from '../../engine/money.ts';
import { formatNumberFa, persianMatch, toAsciiDigits } from '../../engine/persian.ts';
import type { Product } from '../../engine/types.ts';
import { useI18n } from '../../i18n/index.tsx';
import { ListPager, LIST_PAGE_SIZE, usePagedList } from '../os/ListPager.tsx';
import './services.css';

/** What is sent for a service: an item with a rate, and by definition no stock and no cost. */
export interface ServicePayload {
  kind: 'service';
  name: string;
  sku: string;
  unit: string;
  unitPriceRial: number;
  costPriceRial: 0;
  stockQty: 0;
  minStockThreshold: 0;
}

interface ServicesViewProps {
  /** The catalogue items that are services. */
  services: readonly Product[];
  canEdit: boolean;
  searchQuery?: string;
  /** Raised by one each time a new service is asked for from outside this screen. */
  addRequest?: number;
  /** Called once a request has been taken, so the owner of the count can clear it. */
  onAddRequestHandled?: () => void;
  onCreate: (payload: ServicePayload) => Promise<void>;
  onUpdate: (service: Product, payload: ServicePayload) => Promise<void>;
}

/**
 * A whole amount in toman from what a person typed: Persian or Latin digits, with or without
 * separators. Empty is zero; anything that is not a whole, non-negative amount is refused.
 */
export function parseTomanInput(text: string): number | null {
  const cleaned = toAsciiDigits(text).replace(/[\s,٬،]/g, '');
  if (cleaned === '') return 0;
  if (!/^\d+$/.test(cleaned)) return null;
  const amount = Number(cleaned);
  return Number.isSafeInteger(amount) ? amount : null;
}

const UNITS_FA = ['مورد', 'ساعت', 'جلسه', 'روز', 'نفر'] as const;
const UNITS_EN: Record<string, string> = { مورد: 'Item', ساعت: 'Hour', جلسه: 'Session', روز: 'Day', نفر: 'Person' };

interface ServiceFormProps {
  editing: Product | null;
  onCancel: () => void;
  onSubmit: (payload: ServicePayload) => Promise<void>;
}

function ServiceForm({ editing, onCancel, onSubmit }: ServiceFormProps) {
  const { t, lang } = useI18n();
  const id = useId();
  const [name, setName] = useState(editing?.name ?? '');
  const [rate, setRate] = useState(editing ? formatNumberFa(rialToToman(editing.unitPriceRial)) : '');
  const [unit, setUnit] = useState(editing?.unit || UNITS_FA[0]);
  const [sku, setSku] = useState(editing?.sku ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const toman = parseTomanInput(rate);
  const trimmed = name.trim();
  const ready = trimmed.length >= 2 && toman !== null && unit.trim() !== '';
  const units = UNITS_FA.includes(unit as (typeof UNITS_FA)[number]) ? UNITS_FA : [...UNITS_FA, unit];

  const submit = async () => {
    if (!ready || toman === null || busy) return;
    setError('');
    setBusy(true);
    try {
      await onSubmit({
        kind: 'service',
        name: trimmed,
        sku: sku.trim(),
        unit: unit.trim(),
        unitPriceRial: tomanToRial(toman),
        costPriceRial: 0,
        stockQty: 0,
        minStockThreshold: 0,
      });
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('ذخیره نشد. دوباره امتحان کنید.', 'Not saved. Try again.'));
      setBusy(false);
    }
  };

  return (
    <form
      className="svc-form"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="svc-field svc-field-wide">
        <label htmlFor={`${id}-name`}>{t('نام خدمت', 'Service name')}</label>
        <input
          id={`${id}-name`}
          type="text"
          className="svc-input"
          value={name}
          autoFocus
          autoComplete="off"
          placeholder={t('مثلاً تعویض روغن، ویزیت، مشاورهٔ یک‌ساعته', 'e.g. oil change, visit, one-hour consultation')}
          onChange={(event) => setName(event.target.value)}
        />
      </div>

      <div className="svc-field">
        <label htmlFor={`${id}-rate`}>{t('نرخ (تومان)', 'Rate (toman)')}</label>
        <input
          id={`${id}-rate`}
          type="text"
          inputMode="numeric"
          className="svc-input svc-input-number"
          value={rate}
          autoComplete="off"
          placeholder="۰"
          aria-invalid={toman === null}
          aria-describedby={toman === null ? `${id}-rate-hint` : undefined}
          onChange={(event) => setRate(event.target.value)}
          onBlur={() => {
            const parsed = parseTomanInput(rate);
            if (parsed !== null && rate.trim() !== '') setRate(formatNumberFa(parsed));
          }}
        />
        {toman === null && (
          <p id={`${id}-rate-hint`} className="svc-hint svc-hint-error">
            {t('مبلغ را به تومان و بدون اعشار بنویسید.', 'Write the amount in toman, without decimals.')}
          </p>
        )}
      </div>

      <div className="svc-field">
        <label htmlFor={`${id}-sku`}>{t('کد (اختیاری)', 'Code (optional)')}</label>
        <input
          id={`${id}-sku`}
          type="text"
          className="svc-input svc-input-number"
          value={sku}
          autoComplete="off"
          onChange={(event) => setSku(event.target.value)}
        />
      </div>

      <div className="svc-field svc-field-wide">
        <span className="svc-label" id={`${id}-unit`}>
          {t('نرخ برای هر', 'Rate per')}
        </span>
        <div className="svc-units" role="radiogroup" aria-labelledby={`${id}-unit`}>
          {units.map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={unit === option}
              aria-label={option}
              className="svc-unit"
              onClick={() => setUnit(option)}
            >
              {lang === 'en' ? (UNITS_EN[option] ?? option) : option}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <p className="svc-hint svc-hint-error svc-field-wide" role="alert">
          {error}
        </p>
      )}

      <div className="svc-actions svc-field-wide">
        <button type="submit" className="svc-btn svc-btn-primary" disabled={!ready || busy}>
          {busy
            ? t('در حال ذخیره…', 'Saving…')
            : editing
              ? t('ذخیرهٔ تغییر', 'Save change')
              : t('افزودن خدمت', 'Add service')}
        </button>
        <button type="button" className="svc-btn" onClick={onCancel} disabled={busy}>
          {t('انصراف', 'Cancel')}
        </button>
      </div>
    </form>
  );
}

/**
 * The services a business sells, with their rates. A service is picked on an invoice like any
 * other item; it never has stock, so this screen has nothing about warehouses.
 */
export function ServicesView({ services, canEdit, searchQuery = '', addRequest = 0, onAddRequestHandled, onCreate, onUpdate }: ServicesViewProps) {
  const { t } = useI18n();
  const headingId = useId();
  // 'new' while adding, a service id while editing that one, null when only the list shows.
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    if (addRequest <= 0) return;
    if (canEdit) setOpen('new');
    onAddRequestHandled?.();
    // Only a new request should run this; the callback's identity is not one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addRequest, canEdit]);
  const query = searchQuery.trim();
  const shown = useMemo(
    () =>
      [...services]
        .filter((item) => !query || persianMatch(`${item.name} ${item.sku}`, query))
        .sort((a, b) => a.name.localeCompare(b.name, 'fa')),
    [services, query]
  );

  const pages = usePagedList(shown, LIST_PAGE_SIZE, query);
  /** The row's form holds what is being typed, so the page waits until it is saved or cancelled. */
  const editingOnPage = pages.items.some((item) => item.id === open);

  const addButton = canEdit && open !== 'new' && (
    <button type="button" className="svc-btn svc-btn-primary" onClick={() => setOpen('new')}>
      <Plus className="svc-btn-icon" aria-hidden="true" />
      {t('خدمت جدید', 'New service')}
    </button>
  );

  return (
    <section className="svc soft-card" aria-labelledby={headingId}>
      <header className="svc-header">
        <div>
          <h2 id={headingId} className="svc-title">
            {t('خدمات', 'Services')}
          </h2>
          <p className="svc-lede">
            {t(
              'کارهایی که می‌فروشید، با نرخشان. در فاکتور با یک انتخاب می‌آیند و موجودی ندارند.',
              'The work you sell, with its rate. Picked on an invoice in one step; no stock involved.'
            )}
          </p>
        </div>
        {services.length > 0 && addButton}
      </header>

      {open === 'new' && (
        <ServiceForm
          editing={null}
          onCancel={() => setOpen(null)}
          onSubmit={async (payload) => {
            await onCreate(payload);
            setOpen(null);
          }}
        />
      )}

      {services.length === 0 && open !== 'new' && (
        <div className="svc-empty">
          <p>
            {t(
              'هنوز خدمتی تعریف نشده. خدمت‌هایی که می‌فروشید را با نرخشان این‌جا بنویسید تا در فاکتور آماده باشند.',
              'No service yet. List what you sell with its rate so it is ready on invoices.'
            )}
          </p>
          {addButton}
        </div>
      )}

      {services.length > 0 && shown.length === 0 && (
        <p className="svc-empty">{t('خدمتی با این نام پیدا نشد.', 'No service by that name.')}</p>
      )}

      {shown.length > 0 && (
        <ul className="svc-list" aria-label={t('خدمات', 'Services')}>
          {pages.items.map((item) =>
            open === item.id ? (
              <li key={item.id} className="svc-row-editing">
                <ServiceForm
                  editing={item}
                  onCancel={() => setOpen(null)}
                  onSubmit={async (payload) => {
                    await onUpdate(item, payload);
                    setOpen(null);
                  }}
                />
              </li>
            ) : (
              <li key={item.id} className="svc-row">
                <div className="svc-row-main">
                  <span className="svc-row-name">{item.name}</span>
                  {item.sku && <span className="svc-row-code">{item.sku}</span>}
                </div>
                <div className="svc-row-rate">
                  <span className="svc-row-amount">{formatToman(item.unitPriceRial)}</span>
                  <span className="svc-row-unit">{t(`هر ${item.unit}`, `per ${UNITS_EN[item.unit] ?? item.unit}`)}</span>
                </div>
                {canEdit && (
                  <button
                    type="button"
                    className="svc-row-edit"
                    aria-label={t(`ویرایش ${item.name}`, `Edit ${item.name}`)}
                    onClick={() => setOpen(item.id)}
                  >
                    <Pencil aria-hidden="true" />
                  </button>
                )}
              </li>
            )
          )}
        </ul>
      )}
      {!editingOnPage && <ListPager paged={pages} />}
    </section>
  );
}
