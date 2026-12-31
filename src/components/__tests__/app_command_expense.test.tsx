// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { appSnapshot, stubAppServer } from './appTestKit.tsx';

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', () => ({
  OsShellLayout: (props: { onRunQuickAiPrompt: (text: string) => void; children?: ReactNode }) => (
    <div>
      <button type="button" onClick={() => props.onRunQuickAiPrompt('۲۵۰ هزار تومان کرایه بار')}>command</button>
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

const start = () => {
  const posts: Array<{ title: string; amountRial: number; paymentSource: string }> = [];
  stubAppServer(appSnapshot(), (url, init) => {
    if (url === '/api/ai/command') {
      return {
        parsed: {
          action: 'create_expense_draft',
          expenseTitle: 'کرایه بار',
          expenseAmountRial: 2_500_000,
          paymentMode: 'bank',
          confidence: 0.9,
        },
        draftPreview: null,
      };
    }
    if (url === '/api/expenses' && init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return { expense: { id: 'exp_1' } };
    }
    return undefined;
  });
  render(<App />);
  return posts;
};

describe('an expense asked of the assistant', () => {
  it('is put in the expense form and posted only when the person confirms it', async () => {
    const posts = start();
    fireEvent.click(await screen.findByRole('button', { name: 'command' }));

    const confirm = await screen.findByRole('button', { name: 'تأیید و ثبت هزینه' });
    expect(posts).toHaveLength(0);
    await waitFor(() =>
      expect((screen.getByPlaceholderText(/کرایه بار، قبض برق/) as HTMLInputElement).value).toBe('کرایه بار')
    );
    expect((screen.getByRole('spinbutton') as HTMLInputElement).value).toBe('250000');
    expect(screen.getByText(/از دستور شما خوانده شد/)).toBeTruthy();

    fireEvent.click(confirm);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ title: 'کرایه بار', amountRial: 2_500_000, paymentSource: 'bank' });
  }, 30000);

  it('posts the amount the person typed, not the one that was read', async () => {
    const posts = start();
    fireEvent.click(await screen.findByRole('button', { name: 'command' }));
    await screen.findByRole('button', { name: 'تأیید و ثبت هزینه' });
    await waitFor(() => expect((screen.getByRole('spinbutton') as HTMLInputElement).value).toBe('250000'));

    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '25000' } });
    fireEvent.click(screen.getByRole('button', { name: 'تأیید و ثبت هزینه' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].amountRial).toBe(250_000);
  }, 30000);
});
