/**
 * Beris Live Capsule — Core Contracts, Spring Motion Tokens,
 * Deterministic Priority/Stacking State Machine & Permission Gate.
 *
 * Strictly follows beris-capsule-spec-v1:
 * - One persistent shape at bottom-center with 8 morphing states + split bubble
 * - Zero fake progress, zero auto-commit, always-visible undo after confirm
 * - Monetary amounts are integer Rial from the deterministic engine
 */
import { spring } from '../../lib/motion.ts';

export type CapsuleState =
  | 'idle'
  | 'listening'
  | 'typing'
  | 'working'
  | 'draft'
  | 'answer'
  | 'confirmed'
  | 'alert';

export type CapsuleEventKind =
  | 'command'
  | 'document'
  | 'cheque'
  | 'stock'
  | 'reminder'
  | 'approval'
  | 'sync'
  | 'system';

export type CapsulePriority = 'background' | 'normal' | 'attention';

export interface CapsuleDraftField {
  label: string;
  value: string;
  confidence?: number;
  sourceId?: string;
}

export interface CapsuleAction {
  id: string;
  label: string;
  intent: 'primary' | 'secondary';
  permission?: string;
}

export interface CapsuleAudience {
  businessIds?: string[];
  userIds?: string[];
  workspaceIds?: string[];
  officeIds?: string[];
  warehouseIds?: string[];
}

export type CapsuleActivityStatus = 'active' | 'paused' | 'completed' | 'failed' | 'dismissed';
export type CapsulePrivacy = 'summary' | 'private';

export interface CapsuleEvent {
  id: string;
  kind: CapsuleEventKind;
  priority: CapsulePriority;
  title: string;
  subtitle?: string;
  /** 0..1 from a real job — never fabricated. */
  progress?: number;
  /** 0..1 extraction/model confidence when supplied by engine/OCR. */
  confidence?: number;
  draft?: {
    ref: string;
    docKind?: 'invoice' | 'quote' | 'order' | 'cheque' | 'policy';
    fields: CapsuleDraftField[];
    total?: { amountRial: number; sourceId: string };
  };
  /** Optional single clarifying question for low-confidence fields. */
  question?: { text: string; options: string[] };
  /** Sourced summary lines for `answer` state (≤3). */
  items?: Array<{ label: string; value: string; sourceId?: string }>;
  /** Invoice ID eligible for reversing-entry undo after confirmation. */
  undoInvoiceId?: string;
  /** Deterministic source trace label shown when user taps «منبع». */
  sourceLabel?: string;
  actions: CapsuleAction[];
  expiresMs?: number;
  /** Optional lifecycle metadata; older producers remain valid during migration. */
  status?: CapsuleActivityStatus;
  startedAtIso?: string;
  updatedAtIso?: string;
  audience?: CapsuleAudience;
  privacy?: CapsulePrivacy;
  /** The server-owned record destination; a UI deep link is not an authorization grant. */
  target?: { pillar: string; subTarget?: string; recordId?: string; category?: 'customers' | 'suppliers' | 'products' | 'invoices' | 'orders' | 'documents' | 'tasks' | 'payments' | 'checks' | 'employees' | 'activities'; title?: string; subtitle?: string };
}

export interface CapsuleMachineSnapshot {
  state: CapsuleState;
  activeEvent: CapsuleEvent | null;
  /** Pending attention alerts waiting while user is typing/listening/viewing a draft. */
  attentionQueue: CapsuleEvent[];
  /** At most 2 real background tasks; 1 renders as the split 56px bubble on small states. */
  backgroundTasks: CapsuleEvent[];
}

/** The island morphs with the app-wide spring vocabulary (src/lib/motion.ts). */
export const CAPSULE_SPRING = spring.default;

export const CAPSULE_HEIGHT_SPRING = spring.default;

export const CAPSULE_CONTENT_EASE = [0.2, 0.8, 0.2, 1] as const;

export const CAPSULE_UNDO_WINDOW_MS = 6000;
export const CAPSULE_MAX_BACKGROUND_TASKS = 2;

export const INITIAL_CAPSULE_SNAPSHOT: CapsuleMachineSnapshot = {
  state: 'idle',
  activeEvent: null,
  attentionQueue: [],
  backgroundTasks: [],
};

const INTERRUPT_PROTECTED_STATES = new Set<CapsuleState>([
  'listening',
  'typing',
  'draft',
]);

/** Pure state check: may an incoming attention alert interrupt the user right now? */
export function canPresentAttentionAlert(current: CapsuleState): boolean {
  return !INTERRUPT_PROTECTED_STATES.has(current);
}

/** Pure state check: may the split 56px background bubble render beside the capsule? */
export function canShowSplitBubble(
  state: CapsuleState,
  backgroundTasks: CapsuleEvent[],
  trayOpen: boolean
): boolean {
  if (trayOpen) return false;
  if (state !== 'idle' && state !== 'confirmed') return false;
  return backgroundTasks.length > 0;
}

/** Filter capsule actions against server-derived permission keys. */
export function filterPermittedCapsuleActions(
  actions: CapsuleAction[],
  grantedPermissions?: ReadonlySet<string> | null
): CapsuleAction[] {
  if (!grantedPermissions) {
    // When caller does not supply an explicit permission set, hide actions that explicitly require one
    return actions.filter((action) => !action.permission);
  }
  return actions.filter(
    (action) => !action.permission || grantedPermissions.has(action.permission)
  );
}

/** Return a plain Persian aria-live announcement for every state transition. */
export function getCapsuleAnnouncementFa(
  state: CapsuleState,
  event: CapsuleEvent | null,
  isEn = false
): string {
  if (isEn) {
    switch (state) {
      case 'idle':
        return 'Beris assistant capsule ready.';
      case 'listening':
        return 'Listening for your voice command.';
      case 'typing':
        return 'Command input open.';
      case 'working':
        return event?.title ? `Working: ${event.title}` : 'Working on your request.';
      case 'draft':
        return event?.title
          ? `Draft ready for review: ${event.title}. Confirmation required.`
          : 'Draft ready for review. Human confirmation required.';
      case 'answer':
        return event?.title ? `Answer ready: ${event.title}` : 'Answer ready.';
      case 'confirmed':
        return event?.undoInvoiceId
          ? 'Saved. Undo is available for 6 seconds.'
          : event?.title || 'Saved.';
      case 'alert':
        return event?.title ? `Attention: ${event.title}` : 'New alert.';
    }
  }
  switch (state) {
    case 'idle':
      return 'کپسول هوشمند بریس آماده است.';
    case 'listening':
      return 'در حال شنیدن فرمان صوتی شما.';
    case 'typing':
      return 'ورودی فرمان متنی باز است.';
    case 'working':
      return event?.title ? `در حال انجام: ${event.title}` : 'در حال پردازش درخواست شما.';
    case 'draft':
      return event?.title
        ? `پیش‌نویس آماده بررسی: ${event.title}. برای ثبت قطعی تأیید شما لازم است.`
        : 'پیش‌نویس آماده بررسی است. برای ثبت قطعی تأیید شما لازم است.';
    case 'answer':
      return event?.title ? `پاسخ آماده است: ${event.title}` : 'پاسخ دستیار آماده است.';
    case 'confirmed':
      return event?.undoInvoiceId
        ? 'ثبت شد. امکان برگردان تا ۶ ثانیه فعال است.'
        : event?.title || 'با موفقیت ثبت شد.';
    case 'alert':
      return event?.title ? `توجه: ${event.title}` : 'هشدار تازه ثبت شد.';
  }
}

export type CapsuleReducerAction =
  | { type: 'PUSH_EVENT'; event: CapsuleEvent }
  | { type: 'COMPLETE_BACKGROUND'; id: string }
  | { type: 'SET_MODE'; mode: 'idle' | 'listening' | 'typing' }
  | { type: 'DISMISS_ACTIVE' };

/**
 * Deterministic reducer enforcing Live Capsule priority & stacking rules:
 * - Never interrupts listening, typing, or draft review with an attention alert (queues it).
 * - At most 1 attention alert shown at a time; others queue FIFO.
 * - Max 2 concurrent background tasks.
 * - Closing an active overlay automatically surfaces the next queued attention alert if safe.
 */
export function capsuleReducer(
  snapshot: CapsuleMachineSnapshot,
  action: CapsuleReducerAction
): CapsuleMachineSnapshot {
  switch (action.type) {
    case 'SET_MODE': {
      if (action.mode === 'idle') {
        const [nextAlert, ...restAlerts] = snapshot.attentionQueue;
        if (nextAlert && snapshot.state !== 'idle') {
          return {
            ...snapshot,
            state: 'alert',
            activeEvent: nextAlert,
            attentionQueue: restAlerts,
          };
        }
        return {
          ...snapshot,
          state: 'idle',
          activeEvent: null,
        };
      }
      return {
        ...snapshot,
        state: action.mode,
        activeEvent: null,
      };
    }

    case 'DISMISS_ACTIVE': {
      const [nextAlert, ...restAlerts] = snapshot.attentionQueue;
      if (nextAlert && snapshot.state !== 'alert') {
        return {
          ...snapshot,
          state: 'alert',
          activeEvent: nextAlert,
          attentionQueue: restAlerts,
        };
      }
      return {
        ...snapshot,
        state: 'idle',
        activeEvent: null,
      };
    }

    case 'COMPLETE_BACKGROUND': {
      return {
        ...snapshot,
        backgroundTasks: snapshot.backgroundTasks.filter((t) => t.id !== action.id),
      };
    }

    case 'PUSH_EVENT': {
      const { event } = action;
      if (event.priority === 'background') {
        const exists = snapshot.backgroundTasks.some((t) => t.id === event.id);
        const updated = exists
          ? snapshot.backgroundTasks.map((t) => (t.id === event.id ? event : t))
          : [...snapshot.backgroundTasks, event].slice(-CAPSULE_MAX_BACKGROUND_TASKS);
        return {
          ...snapshot,
          backgroundTasks: updated,
        };
      }

      if (event.priority === 'attention') {
        if (!canPresentAttentionAlert(snapshot.state) || snapshot.state === 'alert') {
          const alreadyQueued =
            snapshot.activeEvent?.id === event.id ||
            snapshot.attentionQueue.some((a) => a.id === event.id);
          return alreadyQueued
            ? snapshot
            : { ...snapshot, attentionQueue: [...snapshot.attentionQueue, event] };
        }
        return {
          ...snapshot,
          state: 'alert',
          activeEvent: event,
        };
      }

      // Normal-priority event directly drives the appropriate capsule state
      const targetState: CapsuleState = event.undoInvoiceId
        ? 'confirmed'
        : event.draft
          ? 'draft'
          : typeof event.progress === 'number'
            ? 'working'
            : event.items
              ? 'answer'
              : 'confirmed';

      return {
        ...snapshot,
        state: targetState,
        activeEvent: event,
      };
    }
  }
}
