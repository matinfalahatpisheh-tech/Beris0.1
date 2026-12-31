// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { appSnapshot, stubAppServer } from './appTestKit.tsx';

const draft = (draftId?: string) => ({
  ...(draftId ? { draftId } : {}),
  docKind: 'invoice',
  invoiceType: 'sale',
  partyId: 'p_1',
  partyName: 'امید',
  issueDateIso: '2026-12-01',
  dueDateIso: '2026-12-31',
  lines: [{ productId: 'prd_1', description: 'چای', qty: 1, unit: 'بسته', unitPriceRial: 1_000_000 }],
  grandTotalRial: 1_000_000,
});

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', () => ({
  OsShellLayout: (props: { onOpenAiConversation: () => void; assistantThread?: ReactNode; liveActivity?: { message: string } | null; children?: ReactNode }) => (
    <div>
      <button type="button" onClick={props.onOpenAiConversation}>open assistant</button>
      <p>{props.liveActivity?.message}</p>
      {props.assistantThread}
      {props.children}
    </div>
  ),
}));
vi.mock('../TodayPulseView.tsx', () => ({ TodayPulseView: () => null }));
// The conversation screen shows the same prepared draft again whenever the conversation is opened from history.
vi.mock('../os/AiInlineConversationPanel.tsx', () => ({
  AiInlineConversationPanel: (props: { onSaveDraftFromAgent: (d: unknown, confirmNow: boolean) => Promise<void> }) => (
    <div>
      <button type="button" onClick={() => void props.onSaveDraftFromAgent(draft('agd_one'), false)}>save draft one</button>
      <button type="button" onClick={() => void props.onSaveDraftFromAgent(draft('agd_one'), true)}>post draft one</button>
      <button type="button" onClick={() => void props.onSaveDraftFromAgent(draft('agd_two'), false)}>save draft two</button>
    </div>
  ),
}));

import App from '../../App.tsx';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

// The app and then the conversation screen are loaded on first use; on a busy machine that takes longer than
// the one second a query waits by default, and the test is about the keys, not about how fast that is.
const SLOW_START = { timeout: 15000 };

const start = () => {
  const keys: string[] = [];
  stubAppServer(appSnapshot(), (url, init) => {
    if (url === '/api/invoices' && init?.method === 'POST') {
      const key = String((init.headers as Record<string, string>)['Idempotency-Key'] ?? '');
      const replayed = keys.includes(key);
      keys.push(key);
      return { invoice: { id: 'inv_1' }, replayed };
    }
    return undefined;
  });
  render(<App />);
  return keys;
};

describe('a draft prepared by the assistant', () => {
  it('reaches the server under the same key every time it is saved, so the server keeps one document', async () => {
    const keys = start();
    fireEvent.click(await screen.findByRole('button', { name: 'open assistant' }, SLOW_START));
    fireEvent.click(await screen.findByRole('button', { name: 'save draft one' }, SLOW_START));
    await waitFor(() => expect(keys).toHaveLength(1));
    await screen.findByText(/پیش‌نویس ذخیره شد/);

    fireEvent.click(screen.getByRole('button', { name: 'post draft one' }));
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[0]).toContain('agd_one');
    await screen.findByText(/قبلاً در بریس ذخیره شده است/);
    expect(screen.queryByText(/ثبت قطعی شد/)).toBeNull();
  }, 30000);

  it('uses a different key for a different draft', async () => {
    const keys = start();
    fireEvent.click(await screen.findByRole('button', { name: 'open assistant' }, SLOW_START));
    fireEvent.click(await screen.findByRole('button', { name: 'save draft one' }, SLOW_START));
    await waitFor(() => expect(keys).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'save draft two' }));
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[1]).not.toBe(keys[0]);
  }, 30000);
});
