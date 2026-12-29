// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { appSnapshot, stubAppServer } from './appTestKit.tsx';

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', async () => ({ OsShellLayout: (await import('./appTestKit.tsx')).ShellStub }));
vi.mock('../TodayPulseView.tsx', () => ({ TodayPulseView: () => null }));
import App from '../../App.tsx';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  document.documentElement.classList.remove('dark');
});

describe('payroll and assets page', () => {
  it('opens for the owner while the module is off, because the menu offers it', async () => {
    stubAppServer(appSnapshot());
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'go:business_space/hr_assets' }));

    expect(await screen.findByRole('heading', { name: 'پرسنل، دارایی‌های ثابت و تسهیلات' }, { timeout: 10000 })).toBeTruthy();
    // And it says why there is nothing on it.
    expect(screen.getByText(/از بخش تنظیمات روشنشان کنید/)).toBeTruthy();
  }, 20000);

  it('does not show the switched-off note once payroll is on', async () => {
    stubAppServer(appSnapshot({ enabledModules: ['hr_payroll'] }));
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'go:business_space/hr_assets' }));
    await screen.findByRole('heading', { name: 'پرسنل، دارایی‌های ثابت و تسهیلات' }, { timeout: 10000 });
    expect(screen.queryByText(/از بخش تنظیمات روشنشان کنید/)).toBeNull();
    await waitFor(() => expect(screen.getByTestId('place').textContent).toBe('business_space/hr_assets'));
  }, 20000);
});
