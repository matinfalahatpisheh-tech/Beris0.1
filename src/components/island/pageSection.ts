/**
 * Which part of the page the person is reading, so the island can name it.
 *
 * The way a large title moves into the bar when it scrolls away: while the page title is on screen the
 * island says nothing about place; once the title has gone under the header it names the page, and
 * after that the last section heading that has passed the header.
 *
 * Arrangement only: the label is text already on the page, never a figure.
 */
import { useEffect, useState } from 'react';

export interface SectionMark {
  label: string;
  /** Distance of the mark's top and bottom edges from the top of the viewport, in px. */
  top: number;
  bottom: number;
  /** 'title' is the page's own title; 'section' is a heading inside the page. */
  kind: 'title' | 'section';
}

const MAX_LABEL = 40;
/** Headings whose tops are this close sit in one row of columns. */
const SAME_ROW = 24;

/** One short line of text, or null when there is nothing to say. */
export function sectionLabel(text: string | null | undefined): string | null {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  return clean.length > MAX_LABEL ? `${clean.slice(0, MAX_LABEL).trimEnd()}…` : clean;
}

/**
 * `line` is the bottom edge of the sticky header. A title counts once it is wholly above the line; a
 * section counts once its top has reached the line. Of two sections side by side, the leading one wins.
 */
export function pickActiveSection(marks: readonly SectionMark[], line: number): string | null {
  let active: SectionMark | null = null;
  for (const mark of marks) {
    const passed = mark.kind === 'title' ? mark.bottom <= line : mark.top <= line;
    if (!passed) continue;
    if (!active) active = mark;
    else if (mark.kind === 'section' && (active.kind === 'title' || mark.top > active.top + SAME_ROW)) active = mark;
  }
  return active?.label ?? null;
}

const MARK_SELECTOR = 'h1, h2, [data-island-section]';

function readMarks(root: HTMLElement): SectionMark[] {
  const marks: SectionMark[] = [];
  let titleSeen = false;
  for (const element of root.querySelectorAll<HTMLElement>(MARK_SELECTOR)) {
    if (element.closest('[role="dialog"], [aria-hidden="true"], [hidden]')) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    const isTitle = element.tagName === 'H1';
    if (isTitle && titleSeen) continue;
    const label = sectionLabel(element.getAttribute('data-island-section') ?? element.textContent);
    if (!label) continue;
    if (isTitle) titleSeen = true;
    marks.push({ label, top: rect.top, bottom: rect.bottom, kind: isTitle ? 'title' : 'section' });
  }
  return marks;
}

/**
 * The label of the part of the page under the header, or null at the top of the page.
 * `pageKey` changes with the page, so a new page starts with no label.
 */
export function useActivePageSection(pageKey: string, enabled = true): string | null {
  const [state, setState] = useState<{ page: string; label: string | null }>({ page: pageKey, label: null });

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return undefined;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const root = document.querySelector<HTMLElement>('main');
      const header = document.querySelector<HTMLElement>('header');
      const line = (header?.getBoundingClientRect().bottom ?? 0) + 4;
      const label = root && window.scrollY > 8 ? pickActiveSection(readMarks(root), line) : null;
      setState((previous) => (previous.page === pageKey && previous.label === label ? previous : { page: pageKey, label }));
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(measure);
    };
    schedule();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [pageKey, enabled]);

  return enabled && state.page === pageKey ? state.label : null;
}
