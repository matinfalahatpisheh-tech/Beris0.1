// @vitest-environment jsdom
// Rewritten for the bottom island: the separate header search (GlobalSearchBar) was merged into
// BerisIsland. The rule it guarded still holds — there is exactly ONE command input, and it has
// no separate "command mode" picker.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getPermissionsForRole } from '../../navigation/navigationRegistry.ts';
import { BerisIsland } from '../island/BerisIsland.tsx';

describe('Beris universal command surface', () => {
  afterEach(() => cleanup());

  it('has a single search-or-ask input and no second AI command box or mode picker', () => {
    render(
      <BerisIsland
        roleId="admin"
        navPermissions={getPermissionsForRole('admin')}
        onNavigate={vi.fn()}
        onAsk={vi.fn()}
        authToken={null}
        isEn={false}
      />
    );

    expect(screen.getAllByRole('combobox')).toHaveLength(1);
    expect(screen.getByRole('combobox', { name: 'جست‌وجو یا پرسش از بریس' })).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'انتخاب حالت فرمان' })).toBeNull();
  });
});
