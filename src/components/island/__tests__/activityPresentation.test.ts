import { describe, expect, it } from 'vitest';
import type { CapsuleEvent } from '../../os/capsuleTypes.ts';
import {
  getTimerElapsedSeconds,
  getTimerRemainingSeconds,
  isCapsuleEventInAudience,
  selectCapsulePresentation,
} from '../activityPresentation.ts';

function event(overrides: Partial<CapsuleEvent> = {}): CapsuleEvent {
  return {
    id: 'event-1',
    kind: 'document',
    priority: 'normal',
    title: 'پردازش فاکتور',
    actions: [],
    ...overrides,
  };
}

const context = {
  businessId: 'business-a',
  userId: 'buyer-1',
  workspaceId: 'purchases',
  officeIds: ['office-a'],
  warehouseIds: ['warehouse-a'],
};

describe('capsule audience and activity selection', () => {
  it('keeps legacy events visible while enforcing every supplied audience scope', () => {
    expect(isCapsuleEventInAudience(event(), context)).toBe(true);
    expect(isCapsuleEventInAudience(event({ audience: { userIds: ['accountant-1'] } }), context)).toBe(false);
    expect(isCapsuleEventInAudience(event({ audience: { workspaceIds: ['sales'] } }), context)).toBe(false);
    expect(isCapsuleEventInAudience(event({ audience: { officeIds: ['office-b'] } }), context)).toBe(false);
    expect(isCapsuleEventInAudience(event({ audience: { warehouseIds: ['warehouse-b'] } }), context)).toBe(false);
    expect(isCapsuleEventInAudience(event({ audience: { userIds: ['buyer-1'], workspaceIds: ['purchases'], officeIds: ['office-a'], warehouseIds: ['warehouse-a'] } }), context)).toBe(true);
  });

  it('filters another business before selecting the primary activity', () => {
    const result = selectCapsulePresentation([
      event({ id: 'foreign', audience: { businessIds: ['business-b'] } }),
      event({ id: 'current', audience: { businessIds: ['business-a'] } }),
    ], { ...context, businessId: 'business-a' });
    expect(result.visibleEvents.map((item) => item.id)).toEqual(['current']);
  });

  it('selects by explicit pin, then priority, then most recently updated', () => {
    const low = event({ id: 'low', priority: 'background', updatedAtIso: '2026-01-01T00:00:00Z' });
    const urgent = event({ id: 'urgent', priority: 'attention', updatedAtIso: '2026-01-01T00:00:00Z' });
    const recent = event({ id: 'recent', priority: 'normal', updatedAtIso: '2026-01-02T00:00:00Z' });
    expect(selectCapsulePresentation([low, recent, urgent], context).primary?.id).toBe('urgent');
    expect(selectCapsulePresentation([low, recent, urgent], context, { pinnedEventIds: ['low'] }).primary?.id).toBe('low');
  });

  it('uses activity kind as a deterministic tie-breaker after urgency', () => {
    const reminder = event({ id: 'timer', kind: 'reminder', priority: 'normal' });
    const command = event({ id: 'voice', kind: 'command', priority: 'normal' });
    const document = event({ id: 'document', kind: 'document', priority: 'normal' });
    const approval = event({ id: 'approval', kind: 'approval', priority: 'normal' });
    const result = selectCapsulePresentation([reminder, command, document, approval], context);
    expect(result.visibleEvents.map((item) => item.id)).toEqual(['approval', 'document', 'voice', 'timer']);
  });

  it('hides dismissed and completed events as well as user-disabled activity kinds', () => {
    const result = selectCapsulePresentation([
      event({ id: 'dismissed', status: 'dismissed' }),
      event({ id: 'completed', status: 'completed' }),
      event({ id: 'timer', kind: 'reminder' }),
      event({ id: 'invoice', kind: 'document' }),
    ], context, { hiddenKinds: ['reminder'] });
    expect(result.visibleEvents.map((item) => item.id)).toEqual(['invoice']);
  });

  it('returns the next item count without cycling the primary activity', () => {
    const result = selectCapsulePresentation([
      event({ id: 'one', priority: 'attention' }),
      event({ id: 'two', priority: 'normal' }),
      event({ id: 'three', priority: 'background' }),
    ], context);
    expect(result.primary?.id).toBe('one');
    expect(result.remainingCount).toBe(2);
  });
});

describe('timestamp-based timers', () => {
  const timer = {
    startedAtIso: '2026-12-31T10:00:00.000Z',
    durationSeconds: 1800,
    accumulatedSeconds: 120,
  };

  it('continues accurately after the app sleeps or reloads', () => {
    expect(getTimerElapsedSeconds(timer, '2026-12-31T10:10:00.000Z')).toBe(720);
    expect(getTimerRemainingSeconds(timer, '2026-12-31T10:10:00.000Z')).toBe(1080);
  });

  it('stops elapsed time at the saved pause timestamp', () => {
    expect(getTimerElapsedSeconds({ ...timer, pausedAtIso: '2026-12-31T10:05:00.000Z' }, '2026-12-31T11:00:00.000Z')).toBe(420);
  });

  it('never returns negative elapsed or remaining values', () => {
    expect(getTimerElapsedSeconds({ ...timer, startedAtIso: '2026-12-31T11:00:00.000Z' }, '2026-12-31T10:00:00.000Z')).toBe(120);
    expect(getTimerRemainingSeconds({ ...timer, accumulatedSeconds: 5000 }, '2026-12-31T12:00:00.000Z')).toBe(0);
  });
});
