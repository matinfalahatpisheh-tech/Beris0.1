// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useWorkspaceContext, WorkspaceProvider } from '../../contexts/WorkspaceContext.tsx';
import type { UiExperienceMode } from '../../engine/types.ts';
import { UiModeSetting } from '../experience/UiModeSetting.tsx';
import { OsShellLayout } from '../OsShellLayout.tsx';

function Providers(props: { children: ReactNode; businessUiMode?: UiExperienceMode; userCount?: number }) {
  return (
    <WorkspaceProvider
      activeUser={{ id: 'u_sales', name: 'فروشنده', role: 'salesperson' }}
      activeRoleId="sales"
      canSwitchDemoRole={false}
      activeOrganization={{ id: 'biz_m', name: 'فروشگاه نمونه' }}
      warehouses={[]}
      enabledModules={[]}
      userCount={props.userCount ?? 3}
      businessUiMode={props.businessUiMode}
    >
      {props.children}
    </WorkspaceProvider>
  );
}

function Shell() {
  return (
    <OsShellLayout
      activePillar="home"
      onSelectPillar={vi.fn()}
      businessName="فروشگاه نمونه"
      businesses={[{ id: 'biz_m', name: 'فروشگاه نمونه', tradeSegment: 'medical' }]}
      activeBusinessId="biz_m"
      onSwitchBusiness={vi.fn()}
      userName="فروشنده"
      activeRoleId="sales"
      onSwitchRole={vi.fn()}
      shiftLabelFa="در شیفت"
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
  );
}

function ModeProbe() {
  return <span data-testid="mode">{useWorkspaceContext().uiMode}</span>;
}

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchSpy = vi.fn(() => new Promise(() => {}));
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  document.documentElement.removeAttribute('data-ui-mode');
  document.documentElement.removeAttribute('data-team-shape');
});

describe('one source for the display mode', () => {
  it('shows the business default in the shell when the person has not chosen', () => {
    render(
      <Providers businessUiMode="simple">
        <Shell />
      </Providers>
    );
    expect(screen.getByRole('button', { name: 'تغییر به نمای حرفه‌ای' })).toBeTruthy();
    expect(document.documentElement.getAttribute('data-ui-mode')).toBe('simple');
    expect(document.documentElement.getAttribute('data-team-shape')).toBe('team');
  });

  it('changes only the person’s own view when the shell toggle is used, with no request', () => {
    render(
      <Providers businessUiMode="simple">
        <Shell />
      </Providers>
    );
    const callsBefore = fetchSpy.mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: 'تغییر به نمای حرفه‌ای' }));

    expect(document.documentElement.getAttribute('data-ui-mode')).toBe('pro');
    expect(screen.getByRole('button', { name: 'تغییر به نمای ساده' })).toBeTruthy();
    expect(fetchSpy.mock.calls.length).toBe(callsBefore);
  });
});

describe('UiModeSetting', () => {
  it('lets anyone choose their own view without touching the business default', () => {
    const onSetBusinessDefault = vi.fn();
    render(
      <Providers businessUiMode="pro">
        <UiModeSetting canSetBusinessDefault={false} businessDefault="pro" onSetBusinessDefault={onSetBusinessDefault} />
        <ModeProbe />
      </Providers>
    );

    expect(screen.queryByRole('radiogroup', { name: 'نمای پیش‌فرض همکاران' })).toBeNull();
    const mine = screen.getByRole('radiogroup', { name: 'حالت من' });
    expect(within(mine).getByRole('radio', { name: 'حرفه‌ای' }).getAttribute('aria-checked')).toBe('true');

    fireEvent.click(within(mine).getByRole('radio', { name: 'ساده' }));

    expect(screen.getByTestId('mode').textContent).toBe('simple');
    expect(within(mine).getByRole('radio', { name: 'ساده' }).getAttribute('aria-checked')).toBe('true');
    expect(onSetBusinessDefault).not.toHaveBeenCalled();
  });

  it('lets the owner set the business default separately from their own view', () => {
    const onSetBusinessDefault = vi.fn();
    render(
      <Providers businessUiMode="pro">
        <UiModeSetting canSetBusinessDefault={true} businessDefault="pro" onSetBusinessDefault={onSetBusinessDefault} />
        <ModeProbe />
      </Providers>
    );

    const business = screen.getByRole('radiogroup', { name: 'نمای پیش‌فرض همکاران' });
    fireEvent.click(within(business).getByRole('radio', { name: 'ساده' }));

    expect(onSetBusinessDefault).toHaveBeenCalledWith('simple');
    expect(screen.getByTestId('mode').textContent).toBe('pro');
  });

  it('works from the keyboard like one radio group: one Tab stop, arrows move the choice', () => {
    render(
      <Providers businessUiMode="pro">
        <UiModeSetting canSetBusinessDefault={false} businessDefault="pro" onSetBusinessDefault={vi.fn()} />
        <ModeProbe />
      </Providers>
    );
    const mine = screen.getByRole('radiogroup', { name: 'حالت من' });
    const simple = within(mine).getByRole('radio', { name: 'ساده' });
    const pro = within(mine).getByRole('radio', { name: 'حرفه‌ای' });
    expect(pro.tabIndex).toBe(0);
    expect(simple.tabIndex).toBe(-1);

    pro.focus();
    fireEvent.keyDown(pro, { key: 'ArrowRight' });

    expect(screen.getByTestId('mode').textContent).toBe('simple');
    expect(document.activeElement).toBe(simple);
    expect(simple.tabIndex).toBe(0);

    fireEvent.keyDown(simple, { key: 'ArrowLeft' });
    expect(screen.getByTestId('mode').textContent).toBe('pro');
    expect(document.activeElement).toBe(pro);
  });
});
