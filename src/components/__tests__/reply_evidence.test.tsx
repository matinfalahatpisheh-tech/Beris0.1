// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentReplyPart } from '../../engine/assistantReply.ts';
import { buildI18nValue, I18nContext } from '../../i18n/index.tsx';
import { ReplyEvidence } from '../assistant/ReplyEvidence.tsx';
import { AiInlineConversationPanel } from '../os/AiInlineConversationPanel.tsx';

const parts: AgentReplyPart[] = [
  {
    kind: 'series',
    title: 'خرید هر مشتری',
    unit: 'rial',
    points: [{ label: 'سپهر', value: 900_000_000 }, { label: 'رضایی', value: 300_000_000 }],
  },
  {
    kind: 'table',
    title: 'مشتریان به ترتیب خرید',
    columns: [
      { key: 'customer', label: 'مشتری', format: 'text' },
      { key: 'sales', label: 'فروش خالص', format: 'money' },
      { key: 'share', label: 'سهم', format: 'percent' },
      { key: 'since', label: 'از تاریخ', format: 'date' },
    ],
    rows: [{ customer: 'سپهر', sales: 900_000_000, share: 75, since: '2026-12-19' }, { customer: 'رضایی', sales: 300_000_000, share: 25, since: null }],
    totalRows: 5,
  },
  {
    kind: 'documents',
    title: 'فاکتورهای مبنا',
    documents: [
      { kind: 'invoice', id: 'inv_1', number: 'F-1001', dateIso: '2026-12-19', amountRial: 900_000_000, partyName: 'سپهر', target: { section: 'business', subTab: 'sales' } },
      { kind: 'payment', id: 'pay_1', number: 'دریافت', amountRial: 50_000_000 },
    ],
    totalCount: 7,
  },
];

/** The app's own Persian formatting: grouped digits and the business's currency display. */
const show = (ui: React.ReactElement) => render(<I18nContext.Provider value={buildI18nValue('fa', 'toman')}>{ui}</I18nContext.Provider>);

beforeEach(() => {
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the evidence under an assistant answer', () => {
  it('shows the figures as bars and a table, with the unit written once and money in toman', () => {
    show(<ReplyEvidence parts={parts} />);
    const table = screen.getByRole('table', { name: 'مشتریان به ترتیب خرید' });
    expect(within(table).getByRole('columnheader', { name: 'فروش خالص (تومان)' })).toBeTruthy();
    expect(within(table).getByText('۹۰٬۰۰۰٬۰۰۰')).toBeTruthy();
    expect(within(table).getByText('۷۵٪')).toBeTruthy();
    expect(within(table).getByText('۱۴۰۵/۰۹/۲۸')).toBeTruthy();
    // A cell with nothing recorded is a dash, never a zero.
    expect(within(table).getByText('—')).toBeTruthy();
    expect(screen.getByText('۲ ردیف از ۵ ردیف.', { exact: false })).toBeTruthy();
    expect(screen.getByText('خرید هر مشتری (تومان)')).toBeTruthy();
    const fills = Array.from(document.querySelectorAll<HTMLElement>('.reply-evidence-bar-fill')).map((bar) => bar.style.inlineSize);
    expect(fills).toEqual(['100%', '33%']);
  });

  it('keeps the source documents behind one disclosure and opens the list a document lives in', () => {
    const onOpen = vi.fn();
    show(<ReplyEvidence parts={parts} onOpen={onOpen} />);
    expect(screen.queryByText('F-1001')).toBeNull();
    expect(screen.getByText('۷ سند مبنای این پاسخ')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'نمایش جزئیات بیشتر' }));
    expect(screen.getByText('F-1001')).toBeTruthy();
    expect(screen.getByText('سپهر · ۱۴۰۵/۰۹/۲۸ · ۹۰٬۰۰۰٬۰۰۰ تومان')).toBeTruthy();
    expect(screen.getByText('۲ سند از ۷ سند.')).toBeTruthy();
    // Only the document whose list the person may open has a link.
    const links = screen.getAllByRole('button', { name: /در فهرست/ });
    expect(links).toHaveLength(1);
    fireEvent.click(links[0]);
    expect(onOpen).toHaveBeenCalledWith('business', 'sales');
  });

  it('names a figure the recorded data does not hold, in plain words', () => {
    show(<ReplyEvidence caution={{ figures: ['۱۲٬۵۰۰٬۰۰۰'] }} />);
    expect(screen.getByRole('note').textContent).toBe('رقم ۱۲٬۵۰۰٬۰۰۰ در داده‌های ثبت‌شده پیدا نشد. پیش از تکیه بر آن، خودتان بررسی کنید.');
  });

  it('renders nothing when an answer has no evidence', () => {
    const { container } = show(<ReplyEvidence parts={[]} caution={null} />);
    expect(container.innerHTML).toBe('');
  });
});

describe('the inline conversation', () => {
  const jsonResponse = (payload: unknown): Response =>
    ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => payload }) as unknown as Response;
  const props = (overrides: Record<string, unknown> = {}) => ({
    open: true, queuedQuestion: null, onQuestionConsumed: vi.fn(), token: 't', businessId: 'biz_1', aiProviderMode: 'beris' as const,
    lang: 'fa' as const, activeWorkspace: 'home', onAiStatusChange: vi.fn(), onAssistantBusyChange: vi.fn(),
    onSaveDraftFromAgent: vi.fn(async () => undefined), onNavigate: vi.fn(), onNavigateHub: vi.fn(), onTriggerScan: vi.fn(),
    onRefreshWorkspace: vi.fn(async () => undefined), onOpenFullAssistant: vi.fn(), onClose: vi.fn(), ...overrides,
  });

  it('shows the evidence of a stored answer and of a new one, the caution included, and names tools in Persian', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/conversation/latest')) {
        return jsonResponse({
          conversation: {
            id: 'c1', title: 'گفتگو',
            messages: [
              { id: 'm1', role: 'user', content: 'مشتری‌های برتر؟', createdAtIso: '2026-12-30T10:00:00Z' },
              {
                id: 'm2', role: 'assistant', content: 'سپهر بیشترین خرید را دارد.', providerName: 'دستیار', createdAtIso: '2026-12-30T10:00:01Z',
                responseMetadata: { toolsUsed: ['analyze_customer_value'], evidence: parts, figureCaution: { figures: ['۴۴٬۰۰۰'] } },
              },
            ],
          },
        });
      }
      if (url.includes('/api/ai/advisor/conversations?')) return jsonResponse({ conversations: [] });
      throw new Error('Unexpected request: ' + url);
    }));
    const onNavigate = vi.fn();
    const onClose = vi.fn();
    render(<AiInlineConversationPanel {...props({ onNavigate, onClose })} />);
    expect(await screen.findByText('سپهر بیشترین خرید را دارد.')).toBeTruthy();
    expect(screen.getByRole('table', { name: 'مشتریان به ترتیب خرید' })).toBeTruthy();
    expect(screen.getByRole('note').textContent).toContain('۴۴٬۰۰۰');
    expect(screen.getByText('ارزش مشتریان')).toBeTruthy();
    expect(screen.queryByText('analyze_customer_value')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'نمایش جزئیات بیشتر' }));
    fireEvent.click(screen.getByRole('button', { name: /در فهرست/ }));
    expect(onNavigate).toHaveBeenCalledWith('business', 'sales');
    expect(onClose).toHaveBeenCalled();
  });
});
