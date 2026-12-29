// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { useWorkspaceContext, WorkspaceProvider } from '../../contexts/WorkspaceContext.tsx';
import type { UiExperienceMode } from '../../engine/types.ts';
import { pickDefaultWorkspaceId, resolveAuthorizedWorkspaces } from '../../engine/workspaces.ts';

const PREFS_KEY = 'beris.shell.prefs.biz_x.u_owner.admin';

let latest: ReturnType<typeof useWorkspaceContext>;

function Probe() {
  const ctx = useWorkspaceContext();
  latest = ctx;
  return (
    <div>
      <span data-testid="mode">{ctx.uiMode}</span>
      <span data-testid="shape">{ctx.teamShape}</span>
      <span data-testid="workspace">{ctx.activeWorkspaceId ?? 'none'}</span>
    </div>
  );
}

function tree(props: { userCount?: number; businessUiMode?: UiExperienceMode }) {
  return (
    <WorkspaceProvider
      activeUser={{ id: 'u_owner', name: 'مالک', role: 'owner' }}
      activeRoleId="admin"
      canSwitchDemoRole={false}
      activeOrganization={{ id: 'biz_x', name: 'فروشگاه نمونه' }}
      warehouses={[]}
      enabledModules={[]}
      {...props}
    >
      <Probe />
    </WorkspaceProvider>
  );
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe('WorkspaceProvider experience lenses', () => {
  it('treats a one-person business as solo and defaults it to simple', () => {
    render(tree({ userCount: 1 }));
    expect(screen.getByTestId('shape').textContent).toBe('solo');
    expect(screen.getByTestId('mode').textContent).toBe('simple');
  });

  it('treats an empty user list as solo', () => {
    render(tree({ userCount: 0 }));
    expect(screen.getByTestId('shape').textContent).toBe('solo');
  });

  it('treats several users as a team and defaults it to pro', () => {
    render(tree({ userCount: 3 }));
    expect(screen.getByTestId('shape').textContent).toBe('team');
    expect(screen.getByTestId('mode').textContent).toBe('pro');
  });

  it('uses the business default until the person chooses, then keeps the personal choice', () => {
    render(tree({ userCount: 3, businessUiMode: 'simple' }));
    expect(screen.getByTestId('mode').textContent).toBe('simple');

    act(() => latest.setUiMode('pro'));

    expect(screen.getByTestId('mode').textContent).toBe('pro');
    const saved = JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? '{}');
    expect(saved.uiModeOverride).toBe('pro');
  });

  it('ignores a stored preferred workspace for a one-person business', () => {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({ preferredWorkspaceId: 'treasury' }));
    const expected = pickDefaultWorkspaceId(resolveAuthorizedWorkspaces(null, 'admin'), 'admin');

    render(tree({ userCount: 1 }));

    expect(expected).not.toBe('treasury');
    expect(screen.getByTestId('workspace').textContent).toBe(expected);
  });

  it('keeps a stored preferred workspace for a team', () => {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({ preferredWorkspaceId: 'treasury' }));
    render(tree({ userCount: 2 }));
    expect(screen.getByTestId('workspace').textContent).toBe('treasury');
  });

  it('switches to team as soon as a second user exists', () => {
    const view = render(tree({ userCount: 1 }));
    expect(screen.getByTestId('shape').textContent).toBe('solo');
    view.rerender(tree({ userCount: 2 }));
    expect(screen.getByTestId('shape').textContent).toBe('team');
  });

  it('stays team and pro when the user count is not supplied or there is no provider', () => {
    const view = render(tree({}));
    expect(screen.getByTestId('shape').textContent).toBe('team');
    expect(screen.getByTestId('mode').textContent).toBe('pro');
    view.unmount();

    render(<Probe />);
    expect(screen.getByTestId('shape').textContent).toBe('team');
    expect(screen.getByTestId('mode').textContent).toBe('pro');
  });
});
