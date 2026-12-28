// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { UserPoliciesPanel } from '../UserPoliciesPanel.tsx';

afterEach(cleanup);

const makePolicy = (over: Record<string, unknown> = {}) =>
  ({
    userId: 'u1',
    fullName: 'علی',
    role: 'sales',
    active: true,
    shift: { daysOfWeek: [0, 1], startTime: '08:00', endTime: '17:00', timezone: 'Asia/Tehran' },
    approvalLimitRial: 20_000_000,
    allowedWarehouseIds: [],
    allowedCustomerGroupIds: [],
    canOverrideAfterHours: false,
    commissionRatePct: 2,
    ...over,
  }) as never;

describe('UserPoliciesPanel unsaved edits', () => {
  it('keeps unsaved edits when the workspace refetch yields an identical policy object', () => {
    const save = async () => {};
    const { rerender } = render(<UserPoliciesPanel policies={[makePolicy()]} onSavePolicy={save} />);
    const commission = screen.getByDisplayValue('2') as HTMLInputElement;
    fireEvent.change(commission, { target: { value: '7' } });
    expect(commission.value).toBe('7');
    rerender(<UserPoliciesPanel policies={[makePolicy()]} onSavePolicy={save} />);
    expect((screen.getByDisplayValue('7') as HTMLInputElement).value).toBe('7');
  });

  it('re-initialises when the saved policy really changes', () => {
    const save = async () => {};
    const { rerender } = render(<UserPoliciesPanel policies={[makePolicy()]} onSavePolicy={save} />);
    rerender(<UserPoliciesPanel policies={[makePolicy({ commissionRatePct: 5 })]} onSavePolicy={save} />);
    expect(screen.getByDisplayValue('5')).toBeTruthy();
  });
});
