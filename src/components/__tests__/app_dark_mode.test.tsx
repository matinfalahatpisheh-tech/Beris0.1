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

const isDark = () => document.documentElement.classList.contains('dark');
const osPrefersDark = (dark: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: dark && query.includes('prefers-color-scheme: dark'),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));

describe('dark mode', () => {
  it('is remembered the next time the app opens', async () => {
    stubAppServer(appSnapshot());
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'toggle-dark' }));
    await waitFor(() => expect(isDark()).toBe(true));

    cleanup();
    document.documentElement.classList.remove('dark');
    render(<App />);
    await waitFor(() => expect(isDark()).toBe(true));
  }, 20000);

  it('follows the computer until the person chooses, and their choice wins after that', async () => {
    osPrefersDark(true);
    stubAppServer(appSnapshot());
    render(<App />);
    await waitFor(() => expect(isDark()).toBe(true));
    fireEvent.click(await screen.findByRole('button', { name: 'toggle-dark' }));
    await waitFor(() => expect(isDark()).toBe(false));

    cleanup();
    render(<App />);
    await screen.findByRole('button', { name: 'toggle-dark' });
    expect(isDark()).toBe(false);
  }, 20000);
});
