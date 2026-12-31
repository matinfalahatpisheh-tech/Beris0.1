// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { buildI18nValue, I18nContext } from '../../i18n/index.tsx';

vi.mock('../ai/AiCommandCenterPanel.tsx', () => ({ AiCommandCenterPanel: () => null }));

import { AssistantWorkspaceView } from '../AssistantWorkspaceView.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const workspace = {
  business: { id: 'b1', name: 'فروشگاه' },
  aiMemories: [],
  activeUserPolicy: { role: 'admin' },
} as never;

const baseProps = {
  workspace,
  token: 't',
  aiProviderMode: 'local' as const,
  aiStatus: { mode: 'local' as const, model: 'm', fallbackUsed: false },
  onRefreshWorkspace: async () => {},
  onNavigate: () => {},
  onSaveDraftFromAgent: async () => {},
};

describe('AssistantWorkspaceView language toggle', () => {
  it('keeps typed input and does not refetch the conversation when the language changes', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ conversation: null }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    );
    vi.stubGlobal('fetch', fetchMock);
    const ui = (lang: 'fa' | 'en') => (
      <I18nContext.Provider value={buildI18nValue(lang)}>
        <AssistantWorkspaceView {...baseProps} />
      </I18nContext.Provider>
    );
    const { rerender } = render(ui('fa'));
    fireEvent.click(screen.getByText('گفتگو و حافظه کسب‌وکار'));
    await waitFor(() => expect((screen.getAllByRole('textbox')[0] as HTMLInputElement).disabled).toBe(false));
    const input = screen.getAllByRole('textbox')[0] as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'سلام' } });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    rerender(ui('en'));
    expect((screen.getAllByRole('textbox')[0] as HTMLInputElement).value).toBe('سلام');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // welcome text follows the language without clearing the conversation
    expect(screen.getByText(/Hello! I am your AI Business Agent/)).toBeTruthy();
  });

  it('aborts the conversation fetch on unmount', async () => {
    let captured: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        captured = init?.signal ?? undefined;
        return new Promise<Response>(() => {});
      })
    );
    const { unmount } = render(<AssistantWorkspaceView {...baseProps} />);
    await waitFor(() => expect(captured).toBeTruthy());
    unmount();
    expect(captured?.aborted).toBe(true);
  });
});

describe('AssistantWorkspaceView business memory', () => {
  it('names the kind of each saved rule in words, never by its internal code', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ conversation: null }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    ));
    const withMemory = {
      business: { id: 'b1', name: 'فروشگاه' },
      aiMemories: [
        { id: 'm1', businessId: 'b1', scope: 'pricing', title: 'سقف تخفیف', content: 'بیشتر از ده درصد نه', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' },
      ],
      activeUserPolicy: { role: 'admin' },
    } as never;
    render(<AssistantWorkspaceView {...baseProps} workspace={withMemory} />);
    fireEvent.click(screen.getByRole('button', { name: /گفتگو و حافظه/ }));
    const card = (await screen.findByText('سقف تخفیف')).closest('div')!.parentElement!;
    expect(card.textContent).toContain('قیمت');
    expect(card.textContent).not.toContain('pricing');
  });
});

