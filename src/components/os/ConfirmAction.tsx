import { useState, type ReactNode } from 'react';
import { useI18n } from '../../i18n/index.tsx';
import { useAsyncAction } from '../enterprise/useAsyncAction.ts';

/**
 * A button for a step that is hard to undo: the first click asks in place, the second one does it.
 * While it runs, more clicks do nothing; if it is refused, the reason stays beside the question.
 */
export function ConfirmAction({
  children,
  question,
  confirmLabel,
  onConfirm,
  className,
  disabled = false,
}: {
  /** What the closed button shows. */
  children: ReactNode;
  question: string;
  confirmLabel: string;
  onConfirm: () => Promise<void>;
  className: string;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { run, isBusy } = useAsyncAction();
  const busy = isBusy('confirm');

  if (!asking) {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation();
          setError(null);
          setAsking(true);
        }}
        className={className}
      >
        {children}
      </button>
    );
  }

  const confirm = async () => {
    setError(null);
    try {
      await run('confirm', async () => {
        await onConfirm();
        setAsking(false);
      });
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('انجام نشد. دوباره تلاش کنید.', 'That did not work. Please try again.'));
    }
  };

  return (
    <span
      role="group"
      aria-label={question}
      onClick={(event) => event.stopPropagation()}
      className="inline-flex flex-wrap items-center gap-1.5 text-xs"
    >
      <span className="text-[var(--text-primary)]">{question}</span>
      <button
        type="button"
        disabled={busy || disabled}
        onClick={() => void confirm()}
        className="min-h-[34px] px-3 rounded-full bg-[var(--brand-primary)] text-white font-semibold cursor-pointer disabled:opacity-50"
      >
        {confirmLabel}
      </button>
      <button
        type="button"
        autoFocus
        disabled={busy}
        onClick={() => setAsking(false)}
        className="min-h-[34px] px-3 rounded-full border border-[var(--border-hairline)] font-medium cursor-pointer disabled:opacity-50"
      >
        {t('انصراف', 'Cancel')}
      </button>
      {error && (
        <span role="alert" className="w-full text-[var(--status-danger)]">
          {error}
        </span>
      )}
    </span>
  );
}
