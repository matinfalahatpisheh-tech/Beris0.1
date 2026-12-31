// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthGate, type GateBusiness } from '../AuthGate.tsx';
import type { UserAccount } from '../../engine/types.ts';

const owner = {
  id: 'usr_bahar_owner',
  businessId: 'biz_bahar',
  name: 'علی‌رضا کریمی',
  phoneOrEmail: '09121000001',
  role: 'owner',
} as UserAccount;

const emptyOwner = {
  id: 'usr_empty_owner',
  businessId: 'biz_new',
  name: 'علی‌رضا کریمی',
  phoneOrEmail: '09121000001',
  role: 'owner',
} as UserAccount;

const sampleBusinesses: GateBusiness[] = [
  { id: 'biz_bahar', name: 'پخش و فروشگاه لبنیات بهار', demoUnlocked: true, demoEntryAvailable: true },
  { id: 'biz_new', name: 'کسب‌وکار جدید (شروع از صفر)', demoUnlocked: true, demoEntryAvailable: true },
];

describe('AuthGate demo entry', () => {
  afterEach(cleanup);

  it('offers one-click entry only for a development-enabled sample business', async () => {
    const onDemoEnter = vi.fn().mockResolvedValue({ token: 'demo-token', user: owner });
    const onSignedIn = vi.fn().mockResolvedValue(undefined);

    render(<AuthGate businesses={[
      sampleBusinesses[0]!,
      { id: 'real-business', name: 'کسب‌وکار واقعی', demoUnlocked: false, demoEntryAvailable: false },
    ]} onDemoEnter={onDemoEnter} onSignedIn={onSignedIn} />);

    expect(screen.getByRole('button', { name: 'ورود سریع به محیط نمونه' })).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: 'کسب‌وکار' }), { target: { value: 'real-business' } });
    expect(screen.queryByRole('button', { name: 'ورود سریع به محیط نمونه' })).toBeNull();

    fireEvent.change(screen.getByRole('combobox', { name: 'کسب‌وکار' }), { target: { value: 'biz_bahar' } });
    fireEvent.click(screen.getByRole('button', { name: 'ورود سریع به محیط نمونه' }));

    await waitFor(() => expect(onDemoEnter).toHaveBeenCalledWith('biz_bahar'));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith(
      'demo-token',
      owner,
      { registered: false, setupRequired: false }
    ));
  });

  it('routes the empty sample business into first-run setup', async () => {
    const onDemoEnter = vi.fn().mockResolvedValue({ token: 'empty-token', user: emptyOwner, setupRequired: true });
    const onSignedIn = vi.fn().mockResolvedValue(undefined);

    render(<AuthGate businesses={sampleBusinesses} onDemoEnter={onDemoEnter} onSignedIn={onSignedIn} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'کسب‌وکار' }), { target: { value: 'biz_new' } });
    fireEvent.click(screen.getByRole('button', { name: 'ورود سریع به محیط نمونه' }));

    await waitFor(() => expect(onDemoEnter).toHaveBeenCalledWith('biz_new'));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith(
      'empty-token',
      emptyOwner,
      { registered: false, setupRequired: true }
    ));
  });

  it('does not show a sample-entry button for production-disabled or ordinary businesses', () => {
    render(<AuthGate
      businesses={[
        { id: 'production-demo-flag', name: 'Blocked fixture', demoUnlocked: true, demoEntryAvailable: false },
        { id: 'real-business', name: 'Real business', demoUnlocked: false, demoEntryAvailable: false },
      ]}
      onDemoEnter={vi.fn()}
      onSignedIn={vi.fn().mockResolvedValue(undefined)}
    />);
    expect(screen.queryByRole('button', { name: 'ورود سریع به محیط نمونه' })).toBeNull();
  });
});
