import { describe, expect, it } from 'vitest';
import { resolveTeamShape, resolveUiMode } from '../experience.ts';

describe('resolveTeamShape', () => {
  it('is solo for zero or one user and team for more', () => {
    expect(resolveTeamShape(0)).toBe('solo');
    expect(resolveTeamShape(1)).toBe('solo');
    expect(resolveTeamShape(2)).toBe('team');
    expect(resolveTeamShape(Number.NaN)).toBe('solo');
  });
});

describe('resolveUiMode', () => {
  it('prefers the personal choice, then the business default', () => {
    expect(resolveUiMode({ personal: 'pro', businessDefault: 'simple', teamShape: 'solo' })).toBe('pro');
    expect(resolveUiMode({ businessDefault: 'simple', teamShape: 'team' })).toBe('simple');
  });

  it('falls back to simple for solo and pro for team', () => {
    expect(resolveUiMode({ teamShape: 'solo' })).toBe('simple');
    expect(resolveUiMode({ teamShape: 'team' })).toBe('pro');
  });
});
