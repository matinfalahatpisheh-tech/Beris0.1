import type { CapsuleEvent, CapsuleEventKind } from '../os/capsuleTypes.ts';

export interface CapsuleAudienceContext {
  businessId: string;
  userId: string;
  workspaceId?: string | null;
  officeIds?: readonly string[];
  warehouseIds?: readonly string[];
}

export interface CapsuleTimerState {
  startedAtIso: string;
  durationSeconds: number;
  /** Time already elapsed before the current running segment. */
  accumulatedSeconds?: number;
  /** Non-null means paused; the clock stops at this timestamp. */
  pausedAtIso?: string | null;
}

export interface CapsulePresetPreferences {
  hiddenKinds?: readonly CapsuleEventKind[];
  pinnedEventIds?: readonly string[];
}

export interface CapsulePresentation {
  primary: CapsuleEvent | null;
  remainingCount: number;
  visibleEvents: CapsuleEvent[];
}

/**
 * An audience restriction is an intersection, not a union: every scope dimension
 * supplied by the event must match the current authenticated workspace context.
 * Missing audience fields preserve legacy events while they are migrated.
 */
export function isCapsuleEventInAudience(
  event: CapsuleEvent,
  context: CapsuleAudienceContext
): boolean {
  const audience = event.audience;
  if (!audience) return true;

  if (audience.businessIds?.length && !audience.businessIds.includes(context.businessId)) return false;
  if (audience.userIds?.length && !audience.userIds.includes(context.userId)) return false;
  if (audience.workspaceIds?.length) {
    if (!context.workspaceId || !audience.workspaceIds.includes(context.workspaceId)) return false;
  }
  if (audience.officeIds?.length) {
    const offices = new Set(context.officeIds ?? []);
    if (!audience.officeIds.some((id) => offices.has(id))) return false;
  }
  if (audience.warehouseIds?.length) {
    const warehouses = new Set(context.warehouseIds ?? []);
    if (!audience.warehouseIds.some((id) => warehouses.has(id))) return false;
  }
  return true;
}

function priorityRank(event: CapsuleEvent): number {
  switch (event.priority) {
    case 'attention': return 300;
    case 'normal': return 200;
    case 'background': return 100;
  }
}

function kindRank(event: CapsuleEvent): number {
  switch (event.kind) {
    case 'approval': return 8;
    case 'document': return 7;
    case 'command': return 6;
    case 'cheque': return 5;
    case 'stock': return 4;
    case 'reminder': return 3;
    case 'sync': return 2;
    case 'system': return 1;
  }
}

function updatedAt(event: CapsuleEvent): number {
  const value = event.updatedAtIso ?? event.startedAtIso;
  if (!value) return 0;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : 0;
}

/**
 * Select a stable, context-scoped capsule item. This is presentation filtering only;
 * the server must still authorize every action when it is invoked.
 */
export function selectCapsulePresentation(
  events: readonly CapsuleEvent[],
  context: CapsuleAudienceContext,
  preferences: CapsulePresetPreferences = {}
): CapsulePresentation {
  const hidden = new Set(preferences.hiddenKinds ?? []);
  const pinned = new Map((preferences.pinnedEventIds ?? []).map((id, index) => [id, index]));

  const visibleEvents = events
    .filter((event) => event.status !== 'dismissed' && event.status !== 'completed')
    .filter((event) => !hidden.has(event.kind))
    .filter((event) => isCapsuleEventInAudience(event, context))
    .slice()
    .sort((a, b) => {
      const pinA = pinned.get(a.id);
      const pinB = pinned.get(b.id);
      if (pinA !== undefined || pinB !== undefined) {
        if (pinA === undefined) return 1;
        if (pinB === undefined) return -1;
        if (pinA !== pinB) return pinA - pinB;
      }
      return (
        priorityRank(b) - priorityRank(a) ||
        kindRank(b) - kindRank(a) ||
        updatedAt(b) - updatedAt(a) ||
        a.id.localeCompare(b.id)
      );
    });

  return {
    primary: visibleEvents[0] ?? null,
    remainingCount: Math.max(0, visibleEvents.length - 1),
    visibleEvents,
  };
}

/** Calculate elapsed time from timestamps so sleep/reload never resets a timer. */
export function getTimerElapsedSeconds(timer: CapsuleTimerState, nowIso: string): number {
  const start = Date.parse(timer.startedAtIso);
  const end = Date.parse(timer.pausedAtIso || nowIso);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return Math.max(0, timer.accumulatedSeconds ?? 0);
  const runningSeconds = Math.max(0, Math.floor((end - start) / 1000));
  return Math.max(0, Math.floor(timer.accumulatedSeconds ?? 0) + runningSeconds);
}

export function getTimerRemainingSeconds(timer: CapsuleTimerState, nowIso: string): number {
  return Math.max(0, Math.floor(timer.durationSeconds) - getTimerElapsedSeconds(timer, nowIso));
}
