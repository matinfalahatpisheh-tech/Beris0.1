// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { appSnapshot, stubAppServer } from './appTestKit.tsx';

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', async () => ({ OsShellLayout: (await import('./appTestKit.tsx')).ShellStub }));
vi.mock('../TodayPulseView.tsx', () => ({ TodayPulseView: () => null }));
vi.mock('../enterprise/EnterpriseOpsView.tsx', () => ({ EnterpriseOpsView: () => <p>صفحهٔ تدارکات</p> }));

import App from '../../App.tsx';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  document.documentElement.classList.remove('dark');
});

describe('the procurement and controls destination', () => {
  it('opens its own page, not Settings', async () => {
    stubAppServer(appSnapshot());
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'go:system_admin/enterprise' }));
    expect(await screen.findByText('صفحهٔ تدارکات', undefined, { timeout: 10000 })).toBeTruthy();
    expect(screen.getByTestId('place').textContent).toBe('system_admin/enterprise');
  }, 20000);
});
