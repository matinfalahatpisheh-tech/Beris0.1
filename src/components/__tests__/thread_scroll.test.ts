// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { scrollThreadToLatest } from '../assistant/threadScroll.ts';

/** A scrolling thread 200px tall holding 1000px of messages, its top edge 100px down the page. */
function thread(messageTops: number[], scrollTop = 0) {
  const container = document.createElement('div');
  Object.defineProperties(container, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 1000 },
    scrollTop: { value: scrollTop, writable: true },
  });
  container.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
  const scrollTo = vi.fn();
  container.scrollTo = scrollTo as unknown as typeof container.scrollTo;
  for (const top of messageTops) {
    const message = document.createElement('div');
    message.setAttribute('data-thread-message', '');
    message.getBoundingClientRect = () => ({ top: 100 + top - scrollTop }) as DOMRect;
    container.appendChild(message);
  }
  return { container, scrollTo };
}

describe('keeping the newest message of a thread in view', () => {
  it('starts a long answer at its first line, so the answer is read before the evidence under it', () => {
    const { container, scrollTo } = thread([0, 40, 500]);
    scrollThreadToLatest(container);
    expect(scrollTo).toHaveBeenCalledWith({ top: 488, behavior: 'smooth' });
  });

  it('gives the same place wherever the thread was scrolled to before', () => {
    const { container, scrollTo } = thread([0, 40, 500], 300);
    scrollThreadToLatest(container);
    expect(scrollTo).toHaveBeenCalledWith({ top: 488, behavior: 'smooth' });
  });

  it('shows a short last message whole at the end of the thread', () => {
    const { container, scrollTo } = thread([0, 40, 950]);
    scrollThreadToLatest(container);
    expect(scrollTo).toHaveBeenCalledWith({ top: 800, behavior: 'smooth' });
  });

  it('goes to the end when no message is marked, and does nothing without a thread', () => {
    const { container, scrollTo } = thread([]);
    scrollThreadToLatest(container);
    expect(scrollTo).toHaveBeenCalledWith({ top: 800, behavior: 'smooth' });
    expect(() => scrollThreadToLatest(null)).not.toThrow();
  });
});
