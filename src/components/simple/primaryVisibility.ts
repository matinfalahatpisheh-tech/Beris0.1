import { useSyncExternalStore } from 'react';

/**
 * Whether a Simple screen's main action is on screen. When it scrolls away, the island offers the
 * same action in its page strip, the way a large title collapses into the bar.
 */
let visible = true;
const listeners = new Set<() => void>();

export function setPrimaryActionVisible(next: boolean): void {
  if (next === visible) return;
  visible = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePrimaryActionVisible(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => visible,
    () => true
  );
}
