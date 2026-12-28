/**
 * Beris motion vocabulary. One place for every spring/timing so the whole app moves the same way.
 * Use these instead of ad-hoc durations. See docs/design-tokens.md ("Motion").
 *
 * - `default`: critically damped, no overshoot. Most UI (panels, the island, sheets opening).
 * - `snappy`: small elements (toggles, thumbs, chips, sliding indicators).
 * - `momentum`: slight bounce. ONLY after a user flick or drag release.
 */
export const spring = {
  default: { type: 'spring', bounce: 0, duration: 0.4 },
  snappy: { type: 'spring', bounce: 0, duration: 0.28 },
  momentum: { type: 'spring', bounce: 0.18, duration: 0.42 },
} as const;

/** Short opacity cross-fade used when the user prefers reduced motion. */
export const reducedFade = { duration: 0.15, ease: 'linear' } as const;

/** Outgoing view fades fast; incoming view rises a few pixels. */
export const viewTransition = {
  enter: { opacity: 1, y: 0 },
  initial: { opacity: 0, y: 8 },
  exit: { opacity: 0, y: 0 },
  enterTransition: spring.default,
  exitTransition: { duration: 0.12, ease: 'easeIn' },
} as const;

/** Pick the spring, or a plain fade when reduced motion is requested. */
export function motionFor(reduced: boolean | null | undefined, preset: keyof typeof spring = 'default') {
  return reduced ? reducedFade : spring[preset];
}

/**
 * Apple's momentum projection: where a flick would come to rest.
 * `velocity` in px/s. Use the projected point (not the release point) to choose a snap target.
 */
export function projectMomentum(velocity: number, decelerationRate = 0.998): number {
  return ((velocity / 1000) * decelerationRate) / (1 - decelerationRate);
}

/** Progressive resistance past a boundary: the further you pull, the less it follows. */
export function rubberband(overshoot: number, dimension: number, constant = 0.55): number {
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}
