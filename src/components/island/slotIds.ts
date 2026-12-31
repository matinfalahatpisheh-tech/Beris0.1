/** Stable portal targets for the activity capsule and the bottom assistant dock. */
export const ISLAND_HEADER_SLOT_ID = 'beris-island-slot';
export const ISLAND_MOBILE_CAPSULE_SLOT_ID = 'beris-mobile-capsule-slot';


export const BERIS_TIMER_REQUEST_EVENT = 'beris-personal-timer:start';

export function requestPersonalTimer(durationSeconds = 25 * 60): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(BERIS_TIMER_REQUEST_EVENT, {
    detail: { durationSeconds },
  }));
}


export const BERIS_CAPSULE_PREFERENCES_EVENT = 'beris-activity-capsule:open-preferences';

export function requestCapsulePreferences(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(BERIS_CAPSULE_PREFERENCES_EVENT));
}
