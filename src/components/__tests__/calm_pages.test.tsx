// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { WorkspaceProvider } from '../../contexts/WorkspaceContext.tsx';
import { OsShellLayout } from '../OsShellLayout.tsx';
import { MoreDetails } from '../os/MoreDetails.tsx';
import type { ShellPillarId } from '../../navigation/navigationRegistry.ts';

function renderShell(activePillar: ShellPillarId, activeSubTarget?: string) {
  return render(
    <WorkspaceProvider
      activeUser={{ id: 'u1', name: 'علی رضایی', role: 'owner' }}
      activeRoleId="admin"
      canSwitchDemoRole={false}
      activeOrganization={{ id: 'biz_test', name: 'بازرگانی تست', demoUnlocked: false }}
      warehouses={[]}
      enabledModules={['hr_payroll']}
    >
      <OsShellLayout
        activePillar={activePillar}
        activeSubTarget={activeSubTarget}
        onSelectPillar={() => {}}
        businessName="بازرگانی تست"
        businesses={[]}
        activeBusinessId="biz_test"
        onSwitchBusiness={() => {}}
        userName="علی رضایی"
        activeRoleId="admin"
        onSwitchRole={() => {}}
        shiftLabelFa="شیفت مجاز"
        isInShift={true}
        isOffline={false}
        pendingQueueCount={0}
        workflowBadgeCount={0}
        financeBadgeCount={0}
        darkMode={false}
        onToggleDarkMode={() => {}}
        commandInput=""
        onCommandInputChange={() => {}}
        onSubmitCommand={() => {}}
        commandBusy={false}
        isRecordingVoice={false}
        onToggleVoice={() => {}}
        onTriggerScanCamera={() => {}}
        onOpenCommandPalette={() => {}}
        onOpenQuickAdd={() => {}}
        primaryActionLabel="ایجاد جدید"
      >
        <div>محتوای صفحه</div>
      </OsShellLayout>
    </WorkspaceProvider>
  );
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe('The sidebar shows one group of pages at a time', () => {
  it('opens only the group of the page on screen, so the whole menu fits the height of the window', () => {
    renderShell('business_space', 'checks');
    const nav = screen.getByRole('navigation', { name: 'بخش‌های اصلی سیستم' });

    // The pages of the section on screen are listed.
    expect(within(nav).getByRole('button', { name: /چک‌های صیادی/ })).toBeTruthy();
    // The pages of the other sections wait behind their own heading.
    expect(within(nav).queryByRole('button', { name: /میز کار من/ })).toBeNull();
    expect(within(nav).getByRole('button', { name: 'باز کردن گروه مرکز کار' }).getAttribute('aria-expanded')).toBe('false');
  });

  it('lets a person open another group without leaving the page, and close the current one', () => {
    renderShell('business_space', 'checks');
    const nav = screen.getByRole('navigation', { name: 'بخش‌های اصلی سیستم' });

    fireEvent.click(within(nav).getByRole('button', { name: 'باز کردن گروه مرکز کار' }));
    expect(within(nav).getByRole('button', { name: /میز کار من/ })).toBeTruthy();

    fireEvent.click(within(nav).getByRole('button', { name: 'جمع کردن گروه فضای کسب‌وکار' }));
    expect(within(nav).queryByRole('button', { name: /چک‌های صیادی/ })).toBeNull();
  });

  it('tells the page whether the full menu is on screen, so pages need not repeat it', () => {
    renderShell('business_space', 'checks');
    const shell = document.querySelector('header')?.closest('[data-workspace="business_space"]');
    expect(shell?.getAttribute('data-rail')).toBe('open');

    fireEvent.click(screen.getByRole('button', { name: 'جمع کردن منو' }));
    expect(shell?.getAttribute('data-rail')).toBe('collapsed');
  });
});

describe('Secondary panels of a page wait behind one disclosure', () => {
  it('is closed at first, opens on request and remembers the choice for that page', () => {
    const { unmount } = render(
      <MoreDetails pageId="sales">
        <p>خلاصهٔ موجودی</p>
      </MoreDetails>
    );

    const toggle = screen.getByRole('button', { name: 'نمایش جزئیات بیشتر' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('خلاصهٔ موجودی')).toBeNull();

    fireEvent.click(toggle);
    expect(screen.getByText('خلاصهٔ موجودی')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'نمایش کمتر' }).getAttribute('aria-expanded')).toBe('true');

    unmount();
    render(
      <MoreDetails pageId="sales">
        <p>خلاصهٔ موجودی</p>
      </MoreDetails>
    );
    expect(screen.getByText('خلاصهٔ موجودی')).toBeTruthy();
  });

  it('keeps each page’s choice apart and can say what is waiting inside', () => {
    window.localStorage.setItem('beris.page.details.sales', '1');
    render(
      <MoreDetails pageId="purchases" hint="۲۵ هشدار تطبیق">
        <p>هشدارهای تطبیق سه‌جانبه</p>
      </MoreDetails>
    );
    expect(screen.queryByText('هشدارهای تطبیق سه‌جانبه')).toBeNull();
    expect(screen.getByText('۲۵ هشدار تطبیق')).toBeTruthy();
  });

  it('shows no disclosure when nothing waits inside, and keeps the filters that share its row', () => {
    render(
      <MoreDetails pageId="parties" hasContent={false} trailing={<button type="button">مشتری‌ها</button>}>
        <p>پرونده‌های تکراری</p>
      </MoreDetails>
    );
    expect(screen.queryByRole('button', { name: 'نمایش جزئیات بیشتر' })).toBeNull();
    expect(screen.queryByText('پرونده‌های تکراری')).toBeNull();
    expect(screen.getByRole('button', { name: 'مشتری‌ها' })).toBeTruthy();
  });
});
