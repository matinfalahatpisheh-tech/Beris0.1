// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiInlineConversationPanel } from '../os/AiInlineConversationPanel.tsx';

function jsonResponse(payload: unknown): Response {
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    json: async () => payload,
  } as unknown as Response;
}

function makeProps(overrides: Record<string, unknown> = {}) {
  return {
    open: true,
    queuedQuestion: null,
    onQuestionConsumed: vi.fn(),
    token: 'test-token',
    businessId: 'biz_1',
    aiProviderMode: 'gemini' as const,
    lang: 'fa' as const,
    activeWorkspace: 'business_space',
    activeSubTab: 'sales',
    onAiStatusChange: vi.fn(),
    onAssistantBusyChange: vi.fn(),
    onSaveDraftFromAgent: vi.fn(async () => undefined),
    onNavigate: vi.fn(),
    onNavigateHub: vi.fn(),
    onTriggerScan: vi.fn(),
    onRefreshWorkspace: vi.fn(async () => undefined),
    onOpenFullAssistant: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
}

describe('AiInlineConversationPanel fixes', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renders an AI draft with a fractional quantity without crashing', async () => {
    const draft = {
      docKind: 'invoice',
      invoiceType: 'sale',
      partyId: 'p1',
      partyName: 'مشتری آزمایشی',
      issueDateIso: '2026-12-28',
      dueDateIso: '2026-12-28',
      lines: [{ description: 'کالا', qty: 1.5, unit: 'kg', unitPriceRial: 10001 }],
      grandTotalRial: 15002,
    };
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/conversation/latest')) {
        return jsonResponse({
          conversation: {
            id: 'c1',
            title: 't',
            messages: [
              { id: 'm1', role: 'user', content: 'سؤال' },
              { id: 'm2', role: 'assistant', content: 'پیش‌نویس آماده است', responseMetadata: { preparedDraft: draft } },
            ],
          },
        });
      }
      throw new Error('Unexpected request: ' + url);
    }));

    render(<AiInlineConversationPanel {...makeProps()} />);
    await screen.findByText('پیش‌نویس آماده است');
    fireEvent.click(screen.getByRole('button', { name: 'نمایش گفتگوی کامل' }));
    expect(await screen.findAllByTestId('ai-prepared-draft')).toBeTruthy();
  });

  it('does not reload history after an answer while the history panel is closed', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/conversation/latest')) return jsonResponse({ conversation: null });
      if (url === '/api/ai/advisor') {
        return jsonResponse({
          conversationId: 'c1',
          answer: { providerName: 'Beris Agent', reply: 'پاسخ' },
        });
      }
      if (url.includes('/conversations?')) return jsonResponse({ conversations: [] });
      throw new Error('Unexpected request: ' + url);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AiInlineConversationPanel
        {...makeProps({ queuedQuestion: { id: 'q1', text: 'سلام' } })}
      />
    );
    await screen.findByText('پاسخ');
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u) === '/api/ai/advisor')).toBe(true));
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/conversations?'))).toBe(false);
  });
});
