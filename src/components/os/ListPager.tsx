/**
 * A long list a page at a time, so no screen runs down without end (docs/design-tokens.md, section 14).
 *
 * `usePagedList` cuts the list; `ListPager` is the one quiet row under it: where the person is, and two
 * round buttons. A list that fits on one page gets no pager at all.
 */
import { useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { toPersianDigits } from '../../engine/persian.ts';
import { useI18n } from '../../i18n/index.tsx';

/** The default page: about one screenful of one-line rows. */
export const LIST_PAGE_SIZE = 8;

export interface PagedList<T> {
  items: T[];
  page: number;
  pageCount: number;
  /** 1-based positions of the first and last item shown; both 0 for an empty list. */
  from: number;
  to: number;
  total: number;
  setPage: (page: number) => void;
}

/**
 * `resetKey` names the list being shown (a filter, a tab, a search): when it changes the person is
 * back on the first page. When the list shrinks under the current page, the last real page is shown.
 */
export function usePagedList<T>(all: readonly T[], pageSize: number = LIST_PAGE_SIZE, resetKey: string | number = ''): PagedList<T> {
  const [state, setState] = useState<{ key: string | number; page: number }>({ key: resetKey, page: 1 });
  const total = all.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const wanted = state.key === resetKey ? state.page : 1;
  const page = Math.min(Math.max(1, wanted), pageCount);
  const start = (page - 1) * pageSize;
  const items = all.slice(start, start + pageSize);
  return {
    items,
    page,
    pageCount,
    from: total === 0 ? 0 : start + 1,
    to: start + items.length,
    total,
    setPage: (next) => setState({ key: resetKey, page: next }),
  };
}

export function ListPager<T>({ paged, className = '' }: { paged: PagedList<T>; className?: string }) {
  const { lang, t } = useI18n();
  const isEn = lang === 'en';
  if (paged.pageCount <= 1) return null;
  const n = (value: number) => (isEn ? String(value) : toPersianDigits(value));
  // In a right-to-left page "next" points left.
  const PrevIcon = isEn ? ChevronLeft : ChevronRight;
  const NextIcon = isEn ? ChevronRight : ChevronLeft;
  return (
    <nav aria-label={t('صفحه‌های فهرست', 'List pages')} className={`list-pager ${className}`}>
      <span className="list-pager-where tabular-nums" aria-live="polite">
        {isEn ? `${n(paged.from)} to ${n(paged.to)} of ${n(paged.total)}` : `${n(paged.from)} تا ${n(paged.to)} از ${n(paged.total)}`}
      </span>
      <span className="list-pager-steps">
        <button
          type="button"
          className="list-pager-btn"
          aria-label={t('قبلی', 'Previous')}
          title={t('قبلی', 'Previous')}
          disabled={paged.page <= 1}
          onClick={() => paged.setPage(paged.page - 1)}
        >
          <PrevIcon className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="list-pager-btn"
          aria-label={t('بعدی', 'Next')}
          title={t('بعدی', 'Next')}
          disabled={paged.page >= paged.pageCount}
          onClick={() => paged.setPage(paged.page + 1)}
        >
          <NextIcon className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
        </button>
      </span>
    </nav>
  );
}

/**
 * The same paging where a hook cannot stand: under an early return, or one list inside each card of
 * another. It takes the place of `items.map(...)`; `index` is the place in the whole list, not the page.
 */
export function PagedItems<T>({
  items,
  pageSize,
  resetKey,
  pagerClassName,
  children,
}: {
  items: readonly T[];
  pageSize?: number;
  resetKey?: string | number;
  pagerClassName?: string;
  children: (item: T, index: number) => ReactNode;
}) {
  const paged = usePagedList(items, pageSize, resetKey);
  return (
    <>
      {paged.items.map((item, position) => children(item, paged.from - 1 + position))}
      <ListPager paged={paged} className={pagerClassName} />
    </>
  );
}
