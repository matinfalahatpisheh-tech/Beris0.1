/**
 * What waits behind «نمایش جزئیات بیشتر» obeys the calm-page rule too (docs/design-tokens.md, section 14).
 *
 * A disclosure that opens onto a stack of every secondary panel only moves the clutter one click away.
 * So the parts are named in one row, one part is on screen at a time, and opening the details adds
 * about half a screen to the page instead of five.
 */
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { toPersianDigits } from '../../engine/persian.ts';
import { useI18n } from '../../i18n/index.tsx';

export interface DetailSection {
  id: string;
  label: string;
  /** How many things wait in this part; shown beside its name. Zero is not shown. */
  count?: number;
  /** A part that holds a live warning says so on its name, so the warning is not hidden by the tabs. */
  tone?: 'danger' | 'warning';
  /** A function is called only for the part on screen, so the other parts cost nothing. */
  content: ReactNode | (() => ReactNode);
}

/** A page lists its parts with plain conditions: `cond && { ... }`. */
export type DetailSectionInput = DetailSection | false | null | undefined;

const STORAGE_PREFIX = 'beris.page.details.part.';

export function presentSections(sections: readonly DetailSectionInput[]): DetailSection[] {
  return sections.filter((section): section is DetailSection => Boolean(section));
}

function readChosen(storageKey: string): string | null {
  try {
    return window.localStorage.getItem(STORAGE_PREFIX + storageKey);
  } catch {
    return null;
  }
}

interface DetailSectionsProps {
  sections: readonly DetailSectionInput[];
  /** One key per page; the part a person was reading is remembered under it. */
  storageKey: string;
  /** Names the row of parts for a screen reader. */
  label?: string;
  /** The part to open on when the person has not chosen one (for example the setup guide of a new business). */
  initialId?: string;
  className?: string;
}

export function DetailSections({ sections, storageKey, label, initialId, className = '' }: DetailSectionsProps) {
  const { t, dir, lang } = useI18n();
  const baseId = useId();
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [chosen, setChosen] = useState<string | null>(() => readChosen(storageKey));
  const parts = presentSections(sections);
  const active = parts.find((part) => part.id === chosen) ?? parts.find((part) => part.id === initialId) ?? parts[0];
  if (!active) return null;

  const choose = (id: string) => {
    setChosen(id);
    try {
      window.localStorage.setItem(STORAGE_PREFIX + storageKey, id);
    } catch {
      /* private mode: the choice lasts for this visit only */
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const forward = dir === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
    const backward = dir === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
    const target =
      event.key === forward
        ? parts[(index + 1) % parts.length]
        : event.key === backward
          ? parts[(index - 1 + parts.length) % parts.length]
          : event.key === 'Home'
            ? parts[0]
            : event.key === 'End'
              ? parts[parts.length - 1]
              : null;
    if (!target) return;
    event.preventDefault();
    choose(target.id);
    tabRefs.current[target.id]?.focus();
  };

  const tabId = (id: string) => `${baseId}-tab-${id}`;
  const content = typeof active.content === 'function' ? active.content() : active.content;
  const many = parts.length > 1;

  return (
    <div className={`detail-sections ${className}`}>
      {many && (
        <div role="tablist" aria-label={label ?? t('بخش‌های جزئیات', 'Parts of the details')} className="detail-tabs">
          {parts.map((part, index) => {
            const selected = part.id === active.id;
            return (
              <button
                key={part.id}
                ref={(node) => {
                  tabRefs.current[part.id] = node;
                }}
                type="button"
                role="tab"
                id={tabId(part.id)}
                aria-selected={selected}
                aria-controls={`${baseId}-panel`}
                tabIndex={selected ? 0 : -1}
                data-tone={part.tone}
                className="detail-tab"
                onClick={() => choose(part.id)}
                onKeyDown={(event) => onKeyDown(event, index)}
              >
                <span>{part.label}</span>
                {typeof part.count === 'number' && part.count > 0 && (
                  <span className="detail-tab-count tabular-nums">{lang === 'en' ? part.count : toPersianDigits(part.count)}</span>
                )}
              </button>
            );
          })}
        </div>
      )}
      <div
        key={active.id}
        id={`${baseId}-panel`}
        role={many ? 'tabpanel' : undefined}
        aria-labelledby={many ? tabId(active.id) : undefined}
        className="detail-panel"
      >
        {content}
      </div>
    </div>
  );
}
