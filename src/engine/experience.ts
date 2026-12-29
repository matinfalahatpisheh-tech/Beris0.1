import type { UiExperienceMode } from './types.ts';

/**
 * Display lenses only. Neither value ever adds or removes a permission:
 * server checks and the deterministic engine are identical in every combination.
 */
export type TeamShape = 'solo' | 'team';

/** A business with at most one user account is run by one person. */
export function resolveTeamShape(userCount: number): TeamShape {
  return userCount >= 2 ? 'team' : 'solo';
}

/** The person's own choice wins, then the business default, then a default that fits the team shape. */
export function resolveUiMode(input: {
  personal?: UiExperienceMode;
  businessDefault?: UiExperienceMode;
  teamShape: TeamShape;
}): UiExperienceMode {
  return input.personal ?? input.businessDefault ?? (input.teamShape === 'solo' ? 'simple' : 'pro');
}
