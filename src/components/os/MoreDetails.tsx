import { Suspense, useId, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { useI18n } from '../../i18n/index.tsx';
import { DetailSections, presentSections, type DetailSectionInput } from './DetailSections.tsx';

const STORAGE_PREFIX = 'beris.page.details.';

function readOpen(pageId: string): boolean {
  try {
    return window.localStorage.getItem(STORAGE_PREFIX + pageId) === '1';
  } catch {
    return false;
  }
}

interface MoreDetailsProps {
  /** One id per page; the open or closed choice is remembered under it. */
  pageId: string;
  /** A few words on what is waiting inside (for example a count of warnings), shown while closed. */
  hint?: ReactNode;
  /** Controls that share the row with the disclosure (for example the list's filters). */
  trailing?: ReactNode;
  /** False when nothing waits inside right now: the row keeps `trailing` and drops the disclosure. */
  hasContent?: boolean;
  className?: string;
  /**
   * The parts that wait inside, by name. One part is on screen at a time, so opening the details never
   * turns a calm page into a long one. A page with a single small panel may pass `children` instead.
   */
  sections?: readonly DetailSectionInput[];
  /** The part to open on when the person has not chosen one. */
  initialSectionId?: string;
  children?: ReactNode;
}

/**
 * The calm-page rule (see the calm home): a page opens with its title, its main action and its work.
 * Summaries, breakdowns and explanations stay one click away behind this disclosure; nothing is removed.
 */
export function MoreDetails({
  pageId,
  hint,
  trailing,
  hasContent = true,
  className = '',
  sections,
  initialSectionId,
  children,
}: MoreDetailsProps) {
  const { t } = useI18n();
  const regionId = useId();
  const [open, setOpen] = useState(() => readOpen(pageId));
  const anythingInside = hasContent && (sections ? presentSections(sections).length > 0 || Boolean(children) : true);

  const toggle = () =>
    setOpen((wasOpen) => {
      try {
        window.localStorage.setItem(STORAGE_PREFIX + pageId, wasOpen ? '0' : '1');
      } catch {
        /* private mode: the choice lasts for this visit only */
      }
      return !wasOpen;
    });

  if (!anythingInside) {
    return trailing ? (
      <div className={`more-details ${className}`}>
        <div className="more-details-bar">
          <div className="more-details-trailing">{trailing}</div>
        </div>
      </div>
    ) : null;
  }

  return (
    <div className={`more-details ${className}`}>
      <div className="more-details-bar">
        <button type="button" className="details-toggle" aria-expanded={open} aria-controls={regionId} onClick={toggle}>
          <span>{open ? t('نمایش کمتر', 'Show less') : t('نمایش جزئیات بیشتر', 'Show more detail')}</span>
          <ChevronDown className="w-4 h-4" aria-hidden="true" />
        </button>
        {!open && hint ? <span className="more-details-hint">{hint}</span> : null}
        {trailing ? <div className="more-details-trailing">{trailing}</div> : null}
      </div>
      {open && (
        <div id={regionId} className="more-details-body">
          {/* A panel that loads on demand must not blank the page around it while it arrives. */}
          <Suspense fallback={null}>
            {children}
            {sections ? <DetailSections sections={sections} storageKey={pageId} initialId={initialSectionId} /> : null}
          </Suspense>
        </div>
      )}
    </div>
  );
}
