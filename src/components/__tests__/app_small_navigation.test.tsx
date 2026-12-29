// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { appSnapshot, stubAppServer } from './appTestKit.tsx';

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', async () => {
  const { ShellStub } = await import('./appTestKit.tsx');
  return {
    OsShellLayout: (props: Parameters<typeof ShellStub>[0]) => (
      <>
        <button type="button" onClick={() => props.onSelectPillar('intelligence', 'reports')}>go reports</button>
        <ShellStub {...props} />
      </>
    ),
  };
});
// The plain-mode cover is not what is tested here.
vi.mock('../simple/SimpleExperience.tsx', () => ({ SimpleExperience: (props: { children?: ReactNode }) => props.children }));
vi.mock('../TodayPulseView.tsx', () => ({
  TodayPulseView: (props: { onQuickAction: (kind: string) => void }) => (
    <button type="button" onClick={() => props.onQuickAction('product')}>quick product</button>
  ),
}));

import App from '../../App.tsx';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('small navigation facts', () => {
  it('the menu is told which intelligence page is open', async () => {
    stubAppServer(appSnapshot());
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'go reports' }));
    await waitFor(() => expect(screen.getByTestId('place').textContent).toBe('intelligence/reports'));
  }, 20000);

  it('the quick “item” button adds a service where the business keeps no goods', async () => {
    const base = appSnapshot({ enabledModules: ['services'] });
    stubAppServer({ ...base, business: { ...base.business, settings: { ...base.business.settings, trade: { id: 'x', withoutGoods: true } } } });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'quick product' }));
    await waitFor(() => expect(screen.getByTestId('place').textContent).toBe('business_space/inventory'));
  }, 20000);
});
