/**
 * Keeps an open screen in step with the business.
 *
 * The server holds a mark for each business that moves whenever something is recorded. While the
 * page is in front of the person, this asks for the mark on a steady beat and loads the data again
 * only when the mark is not the one on screen. A hidden tab rests; coming back to it, or getting the
 * network back, looks at once. One check runs at a time, and a failed check is silent: the next beat
 * tries again.
 *
 * A business that takes long to load is left alone for five times as long as the load took, so a
 * large business with busy colleagues spends at most about a sixth of its time loading; a small one
 * (a load of a fraction of a second) never notices the rest.
 */
export interface LivePage {
  visibilityState: string;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
}
export interface LiveWindow {
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
}

export interface WorkspaceWatch {
  /** The mark the server holds now; null when it cannot be told. */
  readMark: () => Promise<string | null>;
  /** The mark of the data on screen; null when that data carries none. */
  shownMark: () => string | null | undefined;
  /** Loads the data again. */
  refresh: () => Promise<unknown>;
  intervalMs?: number;
  page?: LivePage;
  win?: LiveWindow;
}

/** How often an open, visible screen asks whether anything changed. */
export const LIVE_INTERVAL_MS = 5_000;
/** After a load, the screen rests this many times the time the load took. */
const REST_AFTER_LOAD = 5;

export function watchWorkspace(watch: WorkspaceWatch): () => void {
  const page = watch.page ?? (typeof document === 'undefined' ? undefined : (document as unknown as LivePage));
  const win = watch.win ?? (typeof window === 'undefined' ? undefined : (window as unknown as LiveWindow));
  let stopped = false;
  let busy = false;
  let restUntil = 0;

  const look = async () => {
    if (stopped || busy || page?.visibilityState === 'hidden' || Date.now() < restUntil) return;
    busy = true;
    try {
      // Data that carries no mark (an older server) cannot be compared: ask nothing.
      if (!watch.shownMark()) return;
      const mark = await watch.readMark();
      // Compared with what is on screen now: the person's own save may have loaded newer data meanwhile.
      if (!stopped && mark && mark !== watch.shownMark()) {
        const began = Date.now();
        try {
          await watch.refresh();
        } finally {
          restUntil = Date.now() + REST_AFTER_LOAD * (Date.now() - began);
        }
      }
    } catch {
      // Offline, or the server is restarting: the next beat tries again.
    } finally {
      busy = false;
    }
  };
  const lookNow = () => void look();

  const timer = setInterval(lookNow, watch.intervalMs ?? LIVE_INTERVAL_MS);
  page?.addEventListener('visibilitychange', lookNow);
  win?.addEventListener('focus', lookNow);
  win?.addEventListener('online', lookNow);

  return () => {
    stopped = true;
    clearInterval(timer);
    page?.removeEventListener('visibilitychange', lookNow);
    win?.removeEventListener('focus', lookNow);
    win?.removeEventListener('online', lookNow);
  };
}
