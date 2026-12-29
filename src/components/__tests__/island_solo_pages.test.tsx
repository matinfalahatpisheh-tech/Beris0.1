// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
        activePillar="home"
        onSelectPillar={vi.fn()}
        businessName="فروشگاه نمونه"
        businesses={[]}
        activeBusinessId="biz_s"
        onSwitchBusiness={vi.fn()}
        userName="مالک"
        activeRoleId="admin"
        onSwitchRole={vi.fn()}
        shiftLabelFa=""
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

const searchFor = (text: string) => {
  fireEvent.keyDown(window, { key: 'k', code: 'KeyK', ctrlKey: true });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: text } });
  return screen.queryAllByRole('option').map((option) => option.textContent ?? '');
};

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
  window.localStorage.setItem('beris.shell.prefs.biz_s.u_owner.admin', JSON.stringify({ uiModeOverride: 'pro' }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('island search and the shape of the team', () => {
  it('finds the shared rooms for a team', () => {
    render(shell(2));
    expect(searchFor('اتاق‌های همکاری').some((text) => text.startsWith('اتاق‌های همکاری'))).toBe(true);
  });

  it('does not find the hidden team pages for one person, and uses the menu’s own names', () => {
    render(shell(1));
    expect(searchFor('اتاق‌های همکاری').some((text) => text.startsWith('اتاق‌های همکاری'))).toBe(false);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'کارهای من' } });
    expect(screen.queryAllByRole('option').some((option) => option.textContent?.startsWith('کارهای من'))).toBe(true);
  });
});
