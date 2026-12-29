// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { computeInvoiceTotals } from '../../engine/accounting.ts';
import { appSnapshot, stubAppServer } from './appTestKit.tsx';

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', () => ({
  OsShellLayout: (props: { onRunQuickAiPrompt: (text: string) => void; children?: ReactNode }) => (
    <div>
      <button type="button" onClick={() => props.onRunQuickAiPrompt('فروش')}>command</button>
      {props.children}
    </div>
  ),
}));
vi.mock('../TodayPulseView.tsx', () => ({ TodayPulseView: () => null }));

import App from '../../App.tsx';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function draftOf(unitPriceRial: number) {
  const base = { type: 'sale' as const, partyId: 'p_1', issueDateIso: '2026-12-01', dueDateIso: '2026-12-31' };
  const lines = [{ productId: 'prd_1', description: 'چای', qty: 1, unit: 'بسته', unitPriceRial }];
  return { ...base, partyName: 'امید', paymentMode: 'credit', computed: computeInvoiceTotals({ ...base, lines }) };
}

const start = (unitPriceRial: number) => {
  const posts: Array<{ confirmNow: boolean }> = [];
  stubAppServer(appSnapshot(), (url, init) => {
    if (url === '/api/ai/command') return { parsed: { action: 'create_sale_draft' }, draftPreview: draftOf(unitPriceRial) };
    if (url === '/api/invoices' && init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return { invoice: { id: `inv_${posts.length}` } };
    }
    return undefined;
  });
  render(<App />);
  return posts;
};

const askAndPress = async (button: string) => {
  fireEvent.click(await screen.findByRole('button', { name: 'command' }));
  fireEvent.click(await screen.findByRole('button', { name: button }));
};

const confirmThree = async (posts: unknown[]) => {
  for (let n = 1; n <= 3; n++) {
    await askAndPress('تأیید و ثبت');
    await waitFor(() => expect(posts).toHaveLength(n));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'تأیید و ثبت' })).toBeNull());
  }
};

describe('confirming the assistant’s drafts one after another', () => {
  it('pauses at the fourth large one, and posts it once after the person has looked again', async () => {
    const posts = start(60_000_000);
    await confirmThree(posts);
    await askAndPress('تأیید و ثبت');
    const proceed = await screen.findByRole('button', { name: 'بررسی کردم، تأیید و ثبت' });
    expect(posts).toHaveLength(3);
    fireEvent.click(proceed);
    // The sheet is still open behind the question; pressing it again must not post twice.
    fireEvent.click(screen.getByRole('button', { name: 'تأیید و ثبت' }));
    await waitFor(() => expect(posts).toHaveLength(4));
    expect(posts[3].confirmNow).toBe(true);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'تأیید و ثبت' })).toBeNull());
    expect(posts).toHaveLength(4);
  }, 30000);

  it('does not pause for small ones, or when only a draft is kept', async () => {
    const posts = start(1_000_000);
    await confirmThree(posts);
    await askAndPress('ذخیره به‌عنوان پیش‌نویس');
    await waitFor(() => expect(posts).toHaveLength(4));
    expect(screen.queryByText(/هشدار تأیید سریع/)).toBeNull();
  }, 30000);
});
