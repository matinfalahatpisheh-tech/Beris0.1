import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchWorkspace } from '../liveWorkspace.ts';

/** A page and a window small enough to drive by hand. */
function fakePage() {
  const listeners = new Map<string, Set<() => void>>();
  const on = (type: string, listener: () => void) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type)!.add(listener);
  };
  const off = (type: string, listener: () => void) => listeners.get(type)?.delete(listener);
  const page = {
    visibilityState: 'visible' as 'visible' | 'hidden',
    addEventListener: on,
    removeEventListener: off,
  };
  return {
    page,
    fire: (type: string) => listeners.get(type)?.forEach((listener) => listener()),
    listening: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('the screen follows the business while it is open', () => {
  it('asks for the mark on a steady beat and loads the data again only when the mark has moved', async () => {
    const { page } = fakePage();
    let serverMark = 'm1';
    let shown = 'm1';
    const readMark = vi.fn(async () => serverMark);
    const refresh = vi.fn(async () => {
      shown = serverMark;
    });
    const stop = watchWorkspace({ readMark, shownMark: () => shown, refresh, intervalMs: 10_000, page, win: page });

    await vi.advanceTimersByTimeAsync(10_000);
    expect(readMark).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();

    serverMark = 'm2'; // a colleague posted something
    await vi.advanceTimersByTimeAsync(10_000);
    expect(refresh).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    stop();
  });

  it('rests while the tab is hidden and looks at once when the person comes back', async () => {
    const { page, fire } = fakePage();
    const readMark = vi.fn(async () => 'm2');
    const refresh = vi.fn(async () => undefined);
    const stop = watchWorkspace({ readMark, shownMark: () => 'm1', refresh, intervalMs: 10_000, page, win: page });

    page.visibilityState = 'hidden';
    await vi.advanceTimersByTimeAsync(60_000);
    expect(readMark).not.toHaveBeenCalled();

    page.visibilityState = 'visible';
    fire('visibilitychange');
    await vi.advanceTimersByTimeAsync(0);
    expect(readMark).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    stop();
  });

  it('never runs two checks at once, and a slow answer does not pile up requests', async () => {
    const { page, fire } = fakePage();
    let release: (mark: string) => void = () => undefined;
    const readMark = vi.fn(() => new Promise<string>((resolve) => { release = resolve; }));
    const refresh = vi.fn(async () => undefined);
    const stop = watchWorkspace({ readMark, shownMark: () => 'm1', refresh, intervalMs: 10_000, page, win: page });

    await vi.advanceTimersByTimeAsync(10_000);
    fire('focus');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(readMark).toHaveBeenCalledTimes(1);
    release('m1');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(readMark).toHaveBeenCalledTimes(2);
    stop();
  });

  it('stays quiet when the mark cannot be read, and tries again on the next beat', async () => {
    const { page } = fakePage();
    const readMark = vi
      .fn<() => Promise<string | null>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(null)
      .mockResolvedValue('m2');
    const refresh = vi.fn(async () => undefined);
    const stop = watchWorkspace({ readMark, shownMark: () => 'm1', refresh, intervalMs: 10_000, page, win: page });

    await vi.advanceTimersByTimeAsync(20_000);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    stop();
  });

  it('asks nothing while the data on screen carries no mark', async () => {
    const { page } = fakePage();
    const readMark = vi.fn(async () => 'm2');
    const refresh = vi.fn(async () => undefined);
    const stop = watchWorkspace({ readMark, shownMark: () => null, refresh, intervalMs: 10_000, page, win: page });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(readMark).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    stop();
  });

  it('does not load again when the person\'s own save brought the new data while the check was on its way', async () => {
    const { page } = fakePage();
    let shown = 'm1';
    const readMark = vi.fn(async () => {
      shown = 'm2'; // their own save finished and loaded the workspace during the check
      return 'm2';
    });
    const refresh = vi.fn(async () => undefined);
    const stop = watchWorkspace({ readMark, shownMark: () => shown, refresh, intervalMs: 10_000, page, win: page });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(readMark).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
    stop();
  });

  it('rests after a slow load, so a large business is not loaded over and over while colleagues keep working', async () => {
    const { page, fire } = fakePage();
    let serverMark = 1;
    let shown = '1';
    // Something changes all the time, and loading this business takes four seconds.
    const readMark = vi.fn(async () => String(++serverMark));
    const refresh = vi.fn(
      () => new Promise<void>((resolve) => setTimeout(() => { shown = String(serverMark); resolve(); }, 4_000))
    );
    const stop = watchWorkspace({ readMark, shownMark: () => shown, refresh, intervalMs: 5_000, page, win: page });

    await vi.advanceTimersByTimeAsync(9_000); // looked at 5s, loaded until 9s
    expect(refresh).toHaveBeenCalledTimes(1);
    // Five times the load is left alone: nothing is asked or loaded before 29s, even on coming back to the tab.
    fire('focus');
    await vi.advanceTimersByTimeAsync(19_500);
    expect(readMark).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000); // the beat at 30s
    expect(refresh).toHaveBeenCalledTimes(2);
    stop();
  });

  it('stops for good when told to', async () => {
    const { page, fire, listening } = fakePage();
    const readMark = vi.fn(async () => 'm1');
    const refresh = vi.fn(async () => undefined);
    const stop = watchWorkspace({ readMark, shownMark: () => 'm1', refresh, intervalMs: 10_000, page, win: page });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(readMark).toHaveBeenCalledTimes(1);

    stop();
    expect(listening()).toBe(0);
    fire('focus');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(readMark).toHaveBeenCalledTimes(1);
  });
});
