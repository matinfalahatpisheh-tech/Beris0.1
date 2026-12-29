import { useRef, type KeyboardEvent } from 'react';
import { useWorkspaceContext } from '../../contexts/WorkspaceContext.tsx';
import type { UiExperienceMode } from '../../engine/types.ts';
import { useI18n } from '../../i18n/index.tsx';

interface ModeSegmentProps {
  label: string;
  value: UiExperienceMode | undefined;
  onChange: (mode: UiExperienceMode) => void;
}

function ModeSegment({ label, value, onChange }: ModeSegmentProps) {
  const { t } = useI18n();
  const options: Array<{ id: UiExperienceMode; label: string }> = [
    { id: 'simple', label: t('ساده', 'Simple') },
    { id: 'pro', label: t('حرفه‌ای', 'Pro') },
  ];
  const group = useRef<HTMLDivElement>(null);
  // With nothing chosen yet, the first option is the one Tab lands on.
  const tabStop = value ?? options[0].id;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const current = options.findIndex((option) => option.id === tabStop);
    const step = event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? 1 : -1;
    const next = options[(current + step + options.length) % options.length];
    onChange(next.id);
    group.current?.querySelector<HTMLButtonElement>(`[data-mode="${next.id}"]`)?.focus();
  };
  return (
    <div
      ref={group}
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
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
            data-mode={option.id}
            tabIndex={option.id === tabStop ? 0 : -1}
            onClick={() => onChange(option.id)}
            className={`min-h-[44px] md:min-h-[32px] px-3.5 rounded-full cursor-pointer transition-colors ${
              checked
                ? 'bg-[var(--brand-primary)] text-white font-semibold'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

interface UiModeSettingProps {
  /** Only the owner may change what colleagues see before they choose for themselves. */
  canSetBusinessDefault: boolean;
  businessDefault: UiExperienceMode | undefined;
  onSetBusinessDefault: (mode: UiExperienceMode) => void;
}

/**
 * The two Simple/Pro controls: the person's own view (stored for them only) and, for the owner,
 * the business default. Both are display lenses; neither changes what anyone is allowed to do.
 */
export function UiModeSetting({ canSetBusinessDefault, businessDefault, onSetBusinessDefault }: UiModeSettingProps) {
  const { t } = useI18n();
  const { uiMode, setUiMode } = useWorkspaceContext();
  const myLabel = t('حالت من', 'My view');
  const businessLabel = t('نمای پیش‌فرض همکاران', 'Default view for colleagues');

  return (
    <>
      <div className="flex items-center justify-between gap-3 pt-3 border-t border-[var(--border-hairline)]">
        <div>
          <div className="text-sm font-medium">{myLabel}</div>
          <div className="text-xs text-[var(--text-secondary)] leading-relaxed">
            {t(
              'ساده: هر صفحه یک کار، با زبان روزمره. حرفه‌ای: جدول‌های فشرده و اصطلاح دقیق حسابداری. همهٔ امکانات در هر دو حالت در دسترس است.',
              'Simple: one task per screen, in everyday words. Pro: dense tables and exact accounting terms. Every feature is available in both.'
            )}
          </div>
        </div>
        <ModeSegment label={myLabel} value={uiMode} onChange={setUiMode} />
      </div>

      {canSetBusinessDefault && (
        <div className="flex items-center justify-between gap-3 pt-3 border-t border-[var(--border-hairline)]">
          <div>
            <div className="text-sm font-medium">{businessLabel}</div>
            <div className="text-xs text-[var(--text-secondary)] leading-relaxed">
              {t(
                'همکاری که هنوز خودش انتخاب نکرده، برنامه را با این نما می‌بیند. روی صفحهٔ خود شما، حسابداری و دسترسی‌ها اثری ندارد.',
                'A colleague who has not chosen yet sees the app in this view. It does not change your own screen, the books or anyone\'s access.'
              )}
            </div>
          </div>
          <ModeSegment label={businessLabel} value={businessDefault} onChange={onSetBusinessDefault} />
        </div>
      )}
    </>
  );
}
