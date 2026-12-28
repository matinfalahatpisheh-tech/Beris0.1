import { describe, expect, it } from 'vitest';
import {
  canShowSplitBubble,
  capsuleReducer,
  filterPermittedCapsuleActions,
  getCapsuleAnnouncementFa,
  INITIAL_CAPSULE_SNAPSHOT,
  type CapsuleEvent,
} from '../os/capsuleTypes.ts';

const alertEvent = (id: string, title = 'چک برگشتی'): CapsuleEvent => ({
  id,
  kind: 'cheque',
  priority: 'attention',
  title,
  actions: [{ id: 'view', label: 'ببین', intent: 'primary' }],
});

const bgEvent = (id: string, progress = 0.4): CapsuleEvent => ({
  id,
  kind: 'sync',
  priority: 'background',
  title: `همگام‌سازی ${id}`,
  progress,
  actions: [],
});

describe('Beris Live Capsule state machine', () => {
  it('queues attention alerts without interrupting typing, listening, or draft review', () => {
    const typingState = capsuleReducer(INITIAL_CAPSULE_SNAPSHOT, { type: 'SET_MODE', mode: 'typing' });
    const afterAlert = capsuleReducer(typingState, { type: 'PUSH_EVENT', event: alertEvent('a1') });
    expect(afterAlert.state).toBe('typing');
    expect(afterAlert.attentionQueue).toHaveLength(1);

    const listeningState = capsuleReducer(afterAlert, { type: 'SET_MODE', mode: 'listening' });
    const afterSecond = capsuleReducer(listeningState, { type: 'PUSH_EVENT', event: alertEvent('a2') });
    expect(afterSecond.state).toBe('listening');
    expect(afterSecond.attentionQueue.map((e) => e.id)).toEqual(['a1', 'a2']);

    // Returning to idle surfaces the first queued alert instead of dropping it
    const released = capsuleReducer(afterSecond, { type: 'SET_MODE', mode: 'idle' });
    expect(released.state).toBe('alert');
    expect(released.activeEvent?.id).toBe('a1');
    expect(released.attentionQueue.map((e) => e.id)).toEqual(['a2']);
  });

  it('caps concurrent background tasks at 2 and shows split bubble only on idle/confirmed', () => {
    let snap = INITIAL_CAPSULE_SNAPSHOT;
    snap = capsuleReducer(snap, { type: 'PUSH_EVENT', event: bgEvent('b1', 0.2) });
    snap = capsuleReducer(snap, { type: 'PUSH_EVENT', event: bgEvent('b2', 0.5) });
    snap = capsuleReducer(snap, { type: 'PUSH_EVENT', event: bgEvent('b3', 0.8) });
    expect(snap.backgroundTasks.map((t) => t.id)).toEqual(['b2', 'b3']);
    expect(canShowSplitBubble('idle', snap.backgroundTasks, false)).toBe(true);
    expect(canShowSplitBubble('confirmed', snap.backgroundTasks, false)).toBe(true);
    expect(canShowSplitBubble('typing', snap.backgroundTasks, false)).toBe(false);
    expect(canShowSplitBubble('draft', snap.backgroundTasks, false)).toBe(false);
    expect(canShowSplitBubble('idle', snap.backgroundTasks, true)).toBe(false);

    snap = capsuleReducer(snap, { type: 'COMPLETE_BACKGROUND', id: 'b2' });
    expect(snap.backgroundTasks.map((t) => t.id)).toEqual(['b3']);
  });

  it('routes draft events with explicit confirmation notice and confirmed events with undo', () => {
    const draftEvt: CapsuleEvent = {
      id: 'd1',
      kind: 'document',
      priority: 'normal',
      title: 'پیش‌نویس فاکتور فروش',
      confidence: 0.92,
      draft: {
        ref: 'INV-104',
        fields: [{ label: 'مشتری', value: 'داروخانه سینا' }],
        total: { amountRial: 15_000_000, sourceId: 'calc:INV-104' },
      },
      actions: [{ id: 'confirm', label: 'تأیید و ثبت', intent: 'primary', permission: 'sales.invoice.confirm' }],
    };

    const draftSnap = capsuleReducer(INITIAL_CAPSULE_SNAPSHOT, { type: 'PUSH_EVENT', event: draftEvt });
    expect(draftSnap.state).toBe('draft');
    expect(getCapsuleAnnouncementFa(draftSnap.state, draftSnap.activeEvent)).toContain('تأیید شما لازم است');

    const confirmedEvt: CapsuleEvent = {
      id: 'c1',
      kind: 'document',
      priority: 'normal',
      title: 'سند با موفقیت ثبت قطعی شد ✓',
      undoInvoiceId: 'inv_104',
      actions: [],
    };
    const confirmedSnap = capsuleReducer(draftSnap, { type: 'PUSH_EVENT', event: confirmedEvt });
    expect(confirmedSnap.state).toBe('confirmed');
    expect(getCapsuleAnnouncementFa(confirmedSnap.state, confirmedSnap.activeEvent)).toContain('برگردان');
  });

  it('filters capsule actions strictly by server-granted permissions', () => {
    const actions: CapsuleEvent['actions'] = [
      { id: 'view', label: 'مشاهده', intent: 'secondary' },
      { id: 'confirm', label: 'تأیید و ثبت', intent: 'primary', permission: 'sales.invoice.confirm' },
    ];
    expect(filterPermittedCapsuleActions(actions, null).map((a) => a.id)).toEqual(['view']);
    expect(filterPermittedCapsuleActions(actions, new Set(['sales.read'])).map((a) => a.id)).toEqual(['view']);
    expect(
      filterPermittedCapsuleActions(actions, new Set(['sales.invoice.confirm'])).map((a) => a.id)
    ).toEqual(['view', 'confirm']);
  });
});
