import { useState } from 'react';
import type { InventoryValuationMethod } from '../../engine/types.ts';
import { useI18n } from '../../i18n/index.tsx';

interface ValuationMethodSettingProps {
  value: InventoryValuationMethod;
  /** Rejects with the server's reason when the method may not change now. */
  onChange: (method: InventoryValuationMethod) => Promise<void>;
  disabled?: boolean;
}

/**
 * How the cost of goods leaving stock is worked out. The server refuses a change part-way through
 * a period; the reason is shown here, next to the control, instead of being lost in a toast.
 */
export function ValuationMethodSetting({ value, onChange, disabled = false }: ValuationMethodSettingProps) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState('');
  const label = t('روش ارزش‌گذاری موجودی کالا', 'Inventory valuation method');
  const options: Array<{ id: InventoryValuationMethod; label: string; short: string }> = [
    { id: 'weighted_avg', label: t('میانگین موزون', 'Weighted average'), short: t('میانگین موزون', 'Weighted avg') },
    { id: 'fifo', label: t('اولین ورود، اولین خروج (FIFO)', 'First in, first out (FIFO)'), short: 'FIFO' },
  ];

  const choose = async (method: InventoryValuationMethod) => {
    if (method === value || busy) return;
    setRefusal('');
    setBusy(true);
    try {
      await onChange(method);
    } catch (err) {
      setRefusal(err instanceof Error && err.message ? err.message : t('تغییر روش ذخیره نشد.', 'The change was not saved.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pt-3 border-t border-[var(--border-hairline)]">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-sm font-medium">{label}</div>
          <div className="text-xs text-[var(--text-secondary)] leading-relaxed">
            {t(
              'بهای کالایی که فروخته می‌شود با این روش حساب می‌شود. فقط در شروع دوره می‌توان آن را عوض کرد.',
              'The cost of goods sold is worked out this way. It can only change at the start of a period.'
            )}
          </div>
        </div>
        <div
          role="radiogroup"
          aria-label={label}
          className="inline-flex rounded-full bg-[var(--bg-surface-muted)] p-1 text-xs shrink-0"
        >
          {options.map((option) => {
            const checked = value === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={checked}
                aria-label={option.label}
                disabled={disabled || busy}
                onClick={() => void choose(option.id)}
                className={`min-h-[44px] md:min-h-[32px] px-3.5 rounded-full transition-colors disabled:opacity-60 ${
                  checked
                    ? 'bg-[var(--brand-primary)] text-white font-semibold'
                    : 'text-[var(--text-secondary)] enabled:hover:text-[var(--text-primary)] enabled:cursor-pointer'
                }`}
              >
                {option.short}
              </button>
            );
          })}
        </div>
      </div>
      {refusal && (
        <p role="alert" className="mt-2 text-xs leading-relaxed text-[var(--status-danger)]">
          {refusal}
        </p>
      )}
    </div>
  );
}
