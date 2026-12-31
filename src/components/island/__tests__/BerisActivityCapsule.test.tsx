// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BerisActivityCapsule } from '../BerisActivityCapsule.tsx';
import type { CapsuleEvent } from '../../os/capsuleTypes.ts';
import { BERIS_CAPSULE_PREFERENCES_EVENT, ISLAND_HEADER_SLOT_ID, ISLAND_MOBILE_CAPSULE_SLOT_ID } from '../slotIds.ts';

function addSlots() {
  const desktop = document.createElement('div');
  desktop.id = ISLAND_HEADER_SLOT_ID;
  const mobile = document.createElement('div');
  mobile.id = ISLAND_MOBILE_CAPSULE_SLOT_ID;
  document.body.append(desktop, mobile);
}

function event(overrides: Partial<CapsuleEvent> = {}): CapsuleEvent {
  return {
    id: 'purchase-scan-1',
    kind: 'document',
    priority: 'attention',
    title: 'فاکتور خرید تأمین‌کننده',
    subtitle: 'سه قلم برای بازبینی استخراج شد',
    actions: [{ id: 'review', label: 'بازبینی سند', intent: 'primary', permission: 'purchase.review' }],
    status: 'active',
    progress: 0.4,
    privacy: 'summary',
    audience: { businessIds: ['business-1'], userIds: ['buyer-1'] },
    ...overrides,
  };
}

describe('BerisActivityCapsule', () => {
  afterEach(() => {
    cleanup();
    document.getElementById(ISLAND_HEADER_SLOT_ID)?.remove();
    document.getElementById(ISLAND_MOBILE_CAPSULE_SLOT_ID)?.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    window.localStorage.clear();
  });

  it('renders status without composer or voice controls', async () => {
    addSlots();
    render(<BerisActivityCapsule businessId="business-1" userId="buyer-1" capsuleEvent={event({
      target: { pillar: 'business_space', subTarget: 'purchases', recordId: 'draft-42' },
    })} />);
    const capsule = await screen.findByTestId('beris-activity-capsule');
    expect(capsule.textContent).toContain('فاکتور خرید تأمین‌کننده');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /صدا|میکروفون|voice/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /بارگذاری|upload/i })).toBeNull();
  });


  it('keeps direct navigation on the compact activity and reveals details separately', async () => {
    addSlots();
    const onOpenTarget = vi.fn();
    render(<BerisActivityCapsule
      businessId="business-1"
      userId="buyer-1"
      onOpenTarget={onOpenTarget}
      capsuleEvent={event({
        target: { pillar: 'business_space', subTarget: 'purchases', recordId: 'draft-42' },
      })}
    />);
    const capsule = await screen.findByTestId('beris-activity-capsule');
    expect(capsule.getAttribute('data-presentation')).toBe('compact');
    const mainAction = screen.getByRole('button', { name: /رفتن به فاکتور خرید تأمین‌کننده/ });
    expect(mainAction).toBeTruthy();
    fireEvent.click(mainAction);
    expect(onOpenTarget).toHaveBeenCalledWith({ pillar: 'business_space', subTarget: 'purchases', recordId: 'draft-42' });

    fireEvent.click(screen.getByRole('button', { name: 'نمایش جزئیات فعالیت' }));
    expect(capsule.getAttribute('data-presentation')).toBe('expanded');
    expect(screen.getByText('سه قلم برای بازبینی استخراج شد')).toBeTruthy();
    expect(screen.getByText('پیشرفت ۴۰٪')).toBeTruthy();
  });
  it('keeps a persistent compact Island in its resting state when no activity is running', async () => {
    addSlots();
    render(<BerisActivityCapsule businessId="business-1" userId="buyer-1" />);
    const capsule = await screen.findByTestId('beris-activity-capsule');
    expect(capsule.getAttribute('data-idle')).toBe('true');
    expect(capsule.getAttribute('data-presentation')).toBe('compact');
    expect(capsule.textContent).toContain('بریس');
    expect(capsule.textContent).toContain('آماده‌به‌کار');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /میکروفون|دستور صوتی/ })).toBeNull();
  });

  it('uses the active role workspace label in the persistent resting Island', async () => {
    addSlots();
    render(<BerisActivityCapsule businessId="business-1" userId="buyer-1" idleLabel="میز کار مسئول خرید" />);
    const capsule = await screen.findByTestId('beris-activity-capsule');
    expect(capsule.getAttribute('data-idle')).toBe('true');
    expect(capsule.textContent).toContain('میز کار مسئول خرید');
  });

  it('uses the separate Split presentation when another live activity is running', async () => {
    addSlots();
    const timer: CapsuleEvent = {
      id: 'timer-two',
      kind: 'reminder',
      priority: 'background',
      title: 'زمان‌سنج شخصی',
      subtitle: '۰۸:۴۵',
      status: 'active',
      privacy: 'summary',
      audience: { businessIds: ['business-1'], userIds: ['buyer-1'] },
      actions: [],
    };
    render(
      <BerisActivityCapsule
        businessId="business-1"
        userId="buyer-1"
        capsuleEvent={event()}
        backgroundTasks={[timer]}
      />
    );
    const capsule = await screen.findByTestId('beris-activity-capsule');
    expect(capsule.getAttribute('data-presentation')).toBe('split');
    const split = screen.getByTestId('beris-activity-capsule-split');
    expect(split.getAttribute('aria-label')).toContain('زمان‌سنج شخصی');
    fireEvent.click(split);
    expect(capsule.getAttribute('data-presentation')).toBe('expanded');
    expect(screen.getByText('زمان‌سنج شخصی')).toBeTruthy();
  });

  it('marks active AI work as the command activity kind', async () => {
    addSlots();
    render(<BerisActivityCapsule businessId="business-1" userId="buyer-1" commandBusy />);
    const capsule = await screen.findByTestId('beris-activity-capsule');
    expect(capsule.getAttribute('data-activity-kind')).toBe('command');
    expect(capsule.className).toContain('beris-activity-capsule');
  });

  it('renders as a compact top activity pill and expands in place without adding composer controls', async () => {
    addSlots();
    render(<BerisActivityCapsule businessId="business-1" userId="buyer-1" capsuleEvent={event()} />);
    const capsule = await screen.findByTestId('beris-activity-capsule');
    expect(capsule.className).toContain('beris-activity-capsule');
    expect(capsule.getAttribute('data-presentation')).toBe('compact');
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'دستور صوتی' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'نمایش جزئیات فعالیت' }));
    expect(capsule.getAttribute('data-presentation')).toBe('expanded');
    expect(capsule.className).toContain('is-expanded');
    expect(screen.getByText('سه قلم برای بازبینی استخراج شد')).toBeTruthy();
  });

  it('plays the capsule exit transition when its active event disappears', async () => {
    addSlots();
    const view = render(<BerisActivityCapsule businessId="business-1" userId="buyer-1" capsuleEvent={event()} />);
    expect(await screen.findByTestId('beris-activity-capsule')).toBeTruthy();

    view.rerender(<BerisActivityCapsule businessId="business-1" userId="buyer-1" />);
    await waitFor(() => expect(screen.queryByTestId('beris-activity-capsule')).toBeNull(), { timeout: 1500 });
  });

  it('redacts private event titles and details', async () => {
    addSlots();
    render(<BerisActivityCapsule businessId="business-1" userId="buyer-1" capsuleEvent={event({ privacy: 'private', title: 'حقوق آقای الف', subtitle: 'مبلغ محرمانه' })} />);
    const capsule = await screen.findByTestId('beris-activity-capsule');
    expect(capsule.textContent).not.toContain('حقوق آقای الف');
    expect(capsule.textContent).not.toContain('مبلغ محرمانه');
    expect(capsule.textContent).toContain('در حال پردازش سند');
  });


  it('redacts unclassified activity details by default', async () => {
    addSlots();
    render(<BerisActivityCapsule
      businessId="business-1"
      userId="buyer-1"
      capsuleEvent={event({ privacy: undefined, title: 'نام مشتری و مبلغ محرمانه' })}
    />);
    const capsule = await screen.findByTestId('beris-activity-capsule');
    expect(capsule.textContent).not.toContain('نام مشتری و مبلغ محرمانه');
    expect(capsule.textContent).toContain('در حال پردازش سند');
  });

  it('keeps the Island visible and reports offline state without inventing a live activity', async () => {
    addSlots();
    render(<BerisActivityCapsule businessId="business-1" userId="buyer-1" isOffline />);
    const capsule = await screen.findByTestId('beris-activity-capsule');
    expect(capsule.getAttribute('data-has-activity')).toBe('false');
    expect(capsule.textContent).toContain('آفلاین');
  });

  it('redacts summaries that do not declare an active business audience', async () => {
    addSlots();
    render(<BerisActivityCapsule businessId="business-1" userId="buyer-1" capsuleEvent={event({
      audience: undefined,
      title: 'نام مشتری و جزئیات اختصاصی خرید',
    })} />);
    const capsule = await screen.findByTestId('beris-activity-capsule');
    expect(capsule.textContent).not.toContain('نام مشتری و جزئیات اختصاصی خرید');
    expect(capsule.textContent).toContain('در حال پردازش سند');
  });
  it('does not show an event addressed to a different user or workspace', async () => {
    addSlots();
    render(<BerisActivityCapsule businessId="business-1" userId="buyer-1" workspaceId="purchases" capsuleEvent={event({
      audience: { businessIds: ['other-business'], userIds: ['buyer-1'], workspaceIds: ['purchases'] },
    })} />);
    await act(async () => Promise.resolve());
    expect(screen.queryByTestId('beris-activity-capsule')).toBeNull();
  });

  it('expands to show only actions permitted by the current server permission set', async () => {
    addSlots();
    const onAction = vi.fn();
    render(<BerisActivityCapsule
      businessId="business-1"
      userId="buyer-1"
      capsuleEvent={event({ actions: [
        { id: 'review', label: 'بازبینی سند', intent: 'primary', permission: 'purchase.review' },
        { id: 'post', label: 'ثبت قطعی', intent: 'secondary', permission: 'purchase.post' },
      ] })}
      grantedPermissions={new Set(['purchase.review'])}
      onAction={onAction}
    />);
    const capsule = await screen.findByTestId('beris-activity-capsule');
    expect(screen.queryByRole('button', { name: 'بازبینی سند' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /فاکتور خرید تأمین‌کننده/ }));
    expect(screen.getByRole('button', { name: 'بازبینی سند' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'ثبت قطعی' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'بازبینی سند' }));
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ id: 'purchase-scan-1' }), 'review');
    expect(capsule.getAttribute('data-private')).toBe('false');
  });

  it('opens the related record directly from the compact capsule', async () => {
    addSlots();
    const onOpenTarget = vi.fn();
    render(<BerisActivityCapsule
      businessId="business-1"
      userId="buyer-1"
      workspaceId="purchases"
      capsuleEvent={event({ target: { pillar: 'business_space', subTarget: 'purchases', recordId: 'draft-42' } })}
      onOpenTarget={onOpenTarget}
    />);
    await screen.findByTestId('beris-activity-capsule');
    fireEvent.click(screen.getByRole('button', { name: /رفتن به فاکتور خرید تأمین‌کننده/ }));
    expect(onOpenTarget).toHaveBeenCalledWith({ pillar: 'business_space', subTarget: 'purchases', recordId: 'draft-42' });
  });

  it('starts a personal timer from the dock event and persists its timestamps', async () => {
    addSlots();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-31T12:00:00.000Z'));
    render(<BerisActivityCapsule businessId="business-1" userId="buyer-1" />);
    await act(async () => Promise.resolve());
    act(() => {
      window.dispatchEvent(new CustomEvent('beris-personal-timer:start', { detail: { durationSeconds: 90 } }));
    });
    expect(screen.getByTestId('beris-activity-capsule')).toBeTruthy();
    expect(screen.getByText('زمان‌سنج شخصی')).toBeTruthy();
    expect(screen.getByText('۰۱:۳۰')).toBeTruthy();
    const stored = JSON.parse(window.localStorage.getItem('beris.personal-timer.business-1.buyer-1') ?? 'null');
    expect(stored).toMatchObject({ durationSeconds: 90, startedAtIso: '2026-12-31T12:00:00.000Z' });
  });

  it('pauses, resumes and ends the user timer through the expanded capsule', async () => {
    addSlots();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-31T12:00:00.000Z'));
    render(<BerisActivityCapsule businessId="business-1" userId="buyer-1" />);
    await act(async () => Promise.resolve());
    act(() => window.dispatchEvent(new CustomEvent('beris-personal-timer:start', { detail: { durationSeconds: 300 } })));
    screen.getByTestId('beris-activity-capsule');
    fireEvent.click(screen.getByRole('button', { name: /زمان‌سنج شخصی/ }));
    fireEvent.click(screen.getByRole('button', { name: 'مکث زمان‌سنج' }));
    expect(screen.getByText('متوقف')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'ادامه زمان‌سنج' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'ادامه زمان‌سنج' }));
    expect(screen.getByRole('button', { name: 'مکث زمان‌سنج' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'پایان زمان‌سنج' }));
    vi.useRealTimers(); // exit animation is time-based; do not strand waitFor behind fake timers.
    await waitFor(() => expect(screen.queryByTestId('beris-activity-capsule')).toBeNull(), { timeout: 1500 });
    expect(window.localStorage.getItem('beris.personal-timer.business-1.buyer-1')).toBeNull();
  });

  it('keeps personal timers isolated by business and user', async () => {
    addSlots();
    window.localStorage.setItem('beris.personal-timer.business-1.buyer-1', JSON.stringify({
      startedAtIso: new Date().toISOString(),
      durationSeconds: 900,
      accumulatedSeconds: 0,
      pausedAtIso: null,
    }));
    render(<BerisActivityCapsule businessId="business-2" userId="accountant-1" />);
    await act(async () => Promise.resolve());
    expect(screen.queryByTestId('beris-activity-capsule')).toBeNull();
  });


  it('persists per-user capsule visibility and pin preferences', async () => {
    addSlots();
    render(<BerisActivityCapsule businessId="business-1" userId="buyer-1" capsuleEvent={event()} />);
    await screen.findByTestId('beris-activity-capsule');

    act(() => window.dispatchEvent(new Event(BERIS_CAPSULE_PREFERENCES_EVENT)));
    expect(screen.getByRole('button', { name: 'بستن تنظیمات نمایش' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /اسناد/ }));
    let stored = JSON.parse(window.localStorage.getItem('beris.activity-prefs.business-1.buyer-1') ?? '{}');
    expect(stored.hiddenKinds).toContain('document');
    expect(screen.queryByText('فاکتور خرید تأمین‌کننده')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /اسناد/ }));
    expect(screen.getByText('فاکتور خرید تأمین‌کننده')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'سنجاق‌کردن این فعالیت' }));
    stored = JSON.parse(window.localStorage.getItem('beris.activity-prefs.business-1.buyer-1') ?? '{}');
    expect(stored.pinnedEventIds).toContain('purchase-scan-1');

    fireEvent.click(screen.getByRole('button', { name: 'بازنشانی تنظیمات نمایش' }));
    stored = JSON.parse(window.localStorage.getItem('beris.activity-prefs.business-1.buyer-1') ?? '{}');
    expect(stored.hiddenKinds).toEqual([]);
    expect(stored.pinnedEventIds).toEqual([]);
  });

  it('does not copy a timer or display preferences when the active business/user changes', async () => {
    addSlots();
    const view = render(<BerisActivityCapsule businessId="business-1" userId="buyer-1" />);
    await act(async () => Promise.resolve());

    act(() => window.dispatchEvent(new CustomEvent('beris-personal-timer:start', { detail: { durationSeconds: 600 } })));
    expect(screen.getByTestId('beris-activity-capsule')).toBeTruthy();
    expect(window.localStorage.getItem('beris.personal-timer.business-1.buyer-1')).not.toBeNull();

    view.rerender(<BerisActivityCapsule businessId="business-2" userId="accountant-1" />);
    await act(async () => Promise.resolve());
    expect(screen.queryByTestId('beris-activity-capsule')).toBeNull();
    expect(window.localStorage.getItem('beris.personal-timer.business-2.accountant-1')).toBeNull();

    act(() => window.dispatchEvent(new CustomEvent('beris-personal-timer:start', { detail: { durationSeconds: 300 } })));
    expect(screen.getByTestId('beris-activity-capsule')).toBeTruthy();
    expect(window.localStorage.getItem('beris.personal-timer.business-2.accountant-1')).not.toBeNull();
    expect(window.localStorage.getItem('beris.personal-timer.business-1.buyer-1')).not.toBeNull();

    view.rerender(<BerisActivityCapsule businessId="business-1" userId="buyer-1" />);
    expect(screen.getByTestId('beris-activity-capsule')).toBeTruthy();
    expect(window.localStorage.getItem('beris.personal-timer.business-1.buyer-1')).not.toBeNull();
  });
  it('uses the mobile slot on a narrow viewport', async () => {
    addSlots();
    vi.stubGlobal('matchMedia', vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('max-width') && window.innerWidth < 768,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })));
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    render(<BerisActivityCapsule businessId="business-1" userId="buyer-1" capsuleEvent={event()} />);
    const capsule = await screen.findByTestId('beris-activity-capsule');
    expect(document.getElementById(ISLAND_MOBILE_CAPSULE_SLOT_ID)?.contains(capsule)).toBe(true);
  });
});
