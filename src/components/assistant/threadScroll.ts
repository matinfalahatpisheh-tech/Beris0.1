/**
 * Brings the newest message of a chat thread into view from its first line. A short message ends up
 * whole at the end of the thread; a long one (an answer with a table and source documents under it)
 * starts at the top, so the answer is read before its evidence. Messages are the elements marked
 * `data-thread-message` inside the scrolling container.
 */
export function scrollThreadToLatest(container: HTMLElement | null): void {
  if (!container || typeof container.scrollTo !== 'function') return;
  const end = Math.max(0, container.scrollHeight - container.clientHeight);
  const messages = container.querySelectorAll<HTMLElement>('[data-thread-message]');
  const latest = messages.length > 0 ? messages[messages.length - 1] : null;
  let top = end;
  if (latest) {
    const start = latest.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
    top = Math.max(0, Math.min(end, start - 12));
  }
  container.scrollTo({ top, behavior: 'smooth' });
}
