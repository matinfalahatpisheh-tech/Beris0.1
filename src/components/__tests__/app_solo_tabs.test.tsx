// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { appSnapshot, stubAppServer } from './appTestKit.tsx';

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', async () => ({ OsShellLayout: (await import('./appTestKit.tsx')).ShellStub }));
vi.mock('../TodayPulseView.tsx', () => ({ TodayPulseView: () => null }));
vi.mock('../workcenter/WorkCenterView.tsx', () => ({ WorkCenterView: () => null }));

import App from '../../App.tsx';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  document.documentElement.classList.remove('dark');
});

const second = { id: 'usr_2', businessId: 'biz_1', name: 'همکار', role: 'accountant' };

describe('work centre tabs', () => {
  it('leave out the team screens when one person runs the business', async () => {
    stubAppServer(appSnapshot());
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'go:work_center/inbox' }));
    expect(await screen.findByRole('button', { name: 'کارهای من' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'منتظر تأیید شما' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'میز کار من' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'غرفه‌های همکاری' })).toBeNull();
  }, 20000);

  it('stay complete for a team', async () => {
    stubAppServer(appSnapshot({ users: [...appSnapshot().users, second] }));
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'go:work_center/inbox' }));
    expect(await screen.findByRole('button', { name: 'میز کار من' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'غرفه‌های همکاری' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'صندوق یکپارچه' })).toBeTruthy();
  }, 20000);
});
