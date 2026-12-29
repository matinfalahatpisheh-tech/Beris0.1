// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { appSnapshot, stubAppServer } from './appTestKit.tsx';

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', async () => ({ OsShellLayout: (await import('./appTestKit.tsx')).ShellStub }));
vi.mock('../TodayPulseView.tsx', () => ({ TodayPulseView: () => null }));
vi.mock('../PartiesView.tsx', () => ({
  PartiesView: (props: { onMergeDuplicate: (primary: string, duplicate: string) => Promise<void> }) => (
    <button type="button" onClick={() => void props.onMergeDuplicate('p_keep', 'p_gone')}>merge</button>
  ),
}));

import App from '../../App.tsx';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  document.documentElement.classList.remove('dark');
});

describe('merging two records of the same party', () => {
  it('sends the names the server reads, so the merge is not refused', async () => {
    const fetchMock = stubAppServer(appSnapshot());
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'go:business_space/parties' }));
    fireEvent.click(await screen.findByRole('button', { name: 'merge' }, { timeout: 10000 }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => url === '/api/parties/merge');
      expect(JSON.parse(String(call?.[1]?.body))).toEqual({ primaryPartyId: 'p_keep', duplicatePartyId: 'p_gone' });
    });
  }, 20000);
});
