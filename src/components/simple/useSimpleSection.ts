import { useCallback, useLayoutEffect, useState } from 'react';
import type { SimpleTabId } from './simpleHubModel.ts';

/**
 * Which Simple section the person is in, and whether its own screen is showing.
 *
 * The section screen belongs to one place in the app. If the app moves anywhere else, by any route
 * (a search result, a notification, a finished scan), the screen underneath shows instead. So no
 * navigation can happen invisibly behind a section screen.
 */
export function useSimpleSection(locationKey: string) {
  const [tab, setTab] = useState<SimpleTabId>('today');
  const [hubKey, setHubKey] = useState<string | null>(locationKey);
  const [request, setRequest] = useState(0);

  // A section was asked for: pin its screen to wherever the app has moved to for it.
  useLayoutEffect(() => {
    if (request > 0) setHubKey(locationKey);
    // Only a new request pins; later moves must not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  const openTab = useCallback((next: SimpleTabId) => {
    setTab(next);
    setRequest((count) => count + 1);
  }, []);
  const closeHub = useCallback(() => setHubKey(null), []);

  return { tab, hubOpen: hubKey === locationKey, openTab, closeHub };
}
