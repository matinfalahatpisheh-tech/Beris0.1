import { describe, expect, it } from 'vitest';
import { ROLE_WORKSPACES, toKnownRoleId } from '../policies.ts';

describe('a role the app does not know never opens the app wider, and never breaks it', () => {
  it('keeps every role the app has a desk for', () => {
    for (const role of Object.keys(ROLE_WORKSPACES)) expect(toKnownRoleId(role)).toBe(role);
  });

  it('treats anything else as the most limited role', () => {
    // A level from the organisation chart, a role a newer server added, a business id, nothing at all.
    for (const odd of ['logistics', 'auditor', 'biz_bahar', '', undefined, null, 7, {}]) {
      expect(toKnownRoleId(odd)).toBe('restricted');
    }
    // Names that every object has are not roles either.
    expect(toKnownRoleId('constructor')).toBe('restricted');
    expect(toKnownRoleId('toString')).toBe('restricted');
  });
});
