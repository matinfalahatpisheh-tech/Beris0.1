// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { WorkspaceProvider } from '../../contexts/WorkspaceContext.tsx';
import { OsShellLayout } from '../OsShellLayout.tsx';

function shell(userCount: number) {
  return (
    <WorkspaceProvider
      activeUser={{ id: 'u_owner', name: 'مالک', role: 'owner' }}
      activeRoleId="admin"
      canSwitchDemoRole={false}
      activeOrganization={{ id: 'biz_s', name: 'فروشگاه نمونه' }}
      warehouses={[]}
      enabledModules={[]}
      userCount={userCount}
    >
      <OsShellLayout
        activePillar="work_center"
        onSelectPillar={vi.fn()}
        businessName="فروشگاه نمونه"
        businesses={[{ id: 'biz_s', name: 'فروشگاه نمونه', tradeSegment: 'medical' }]}
        activeBusinessId="biz_s"
        onSwitchBusiness={vi.fn()}
        userName="مالک"
        activeRoleId="admin"
        onSwitchRole={vi.fn()}
        shiftLabelFa="شیفت صبح ۸ تا ۱۷"
        isInShift={true}
        isOffline={false}
        pendingQueueCount={0}
        workflowBadgeCount={0}
        financeBadgeCount={0}
        darkMode={false}
        onToggleDarkMode={vi.fn()}
        commandInput=""
        onCommandInputChange={vi.fn()}
        onSubmitCommand={vi.fn()}
        commandBusy={false}
        isRecordingVoice={false}
        onToggleVoice={vi.fn()}
        onTriggerScanCamera={vi.fn()}
      >
        <div>محتوا</div>
      </OsShellLayout>
    </WorkspaceProvider>
  );
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
  // The solo default is the simple lens, which trims the rail; pin Pro so the rail is comparable.
  window.localStorage.setItem('beris.shell.prefs.biz_s.u_owner.admin', JSON.stringify({ uiModeOverride: 'pro' }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  document.documentElement.removeAttribute('data-ui-mode');
  document.documentElement.removeAttribute('data-team-shape');
});

describe('shell for a one-person business', () => {
  it('shows team collaboration, the workspace switcher and the shift label to a team', () => {
    render(shell(2));
    expect(document.documentElement.getAttribute('data-team-shape')).toBe('team');
    expect(screen.queryAllByText('اتاق‌های همکاری').length).toBeGreaterThan(0);
    expect(screen.queryAllByTestId('workspace-switcher').length).toBeGreaterThan(0);
    expect(screen.queryAllByText('شیفت صبح ۸ تا ۱۷').length).toBeGreaterThan(0);
  });

  it('hides them when one person runs the business', () => {
    render(shell(1));
    expect(document.documentElement.getAttribute('data-team-shape')).toBe('solo');
    expect(screen.queryAllByText('اتاق‌های همکاری').length).toBe(0);
    expect(screen.queryAllByText('میز کار من').length).toBe(0);
    expect(screen.queryAllByTestId('workspace-switcher').length).toBe(0);
    expect(screen.queryAllByText('شیفت صبح ۸ تا ۱۷').length).toBe(0);
    expect(screen.queryAllByText('کارهای من').length).toBeGreaterThan(0);
    expect(screen.queryAllByText('منتظر تأیید شما').length).toBeGreaterThan(0);
  });
});
