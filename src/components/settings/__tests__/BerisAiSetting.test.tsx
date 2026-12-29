// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildI18nValue, I18nContext } from '../../../i18n/index.tsx';
import { BerisAiSetting } from '../BerisAiSetting.tsx';

const can = (parts: object) => ({ chat: false, tools: false, vision: false, hears: false, speaks: false, ...parts });
const ability = (id: string, model: string | null, missing: string | null) => ({ id, ready: model !== null, model, missing });

const connected = {
  connected: true,
  model: 'qwen3.8:27b',
  servers: ['Ollama'],
  models: [
    { server: 'ollama', serverLabel: 'Ollama', id: 'qwen3.8:27b', can: can({ chat: true, tools: true, vision: true }), declared: true },
    { server: 'ollama', serverLabel: 'Ollama', id: 'words:4b', can: can({ chat: true }), declared: true },
  ],
  choice: {},
  using: { chat: { server: 'ollama', model: 'qwen3.8:27b' }, vision: { server: 'ollama', model: 'qwen3.8:27b' }, hear: null, speak: null },
  missingChoices: [],
  abilities: [
    ability('chat', 'qwen3.8:27b', null), ability('assistant', 'qwen3.8:27b', null), ability('photo', 'qwen3.8:27b', null),
    ability('pdf', 'qwen3.8:27b', null), ability('excel', 'qwen3.8:27b', null),
    ability('hear', null, 'hearing_model'), ability('speak', null, 'speaking_model'),
  ],
  checkedAtIso: '2026-12-29T00:00:00Z',
};
const nothing = {
  ...connected, connected: false, model: null, servers: [], models: [], using: { chat: null, vision: null, hear: null, speak: null },
  abilities: connected.abilities.map((item) => ({ ...item, ready: false, model: null, missing: item.missing ?? 'chat_model' })),
};

const pick = (id: string) => ({ pick: { id, sizeGb: 1, installed: false }, reasonFa: 'دلیل', reasonEn: 'reason' });
/** The computer as ModelSetup sees it: strong enough, with no program to run a model yet. */
const plan = {
  hardware: { ramGb: 64, cpuCores: 16, freeDiskGb: 500, gpu: null },
  advice: { chat: pick('a'), hear: pick('b'), speak: pick('c') },
  runners: { chat: false, voice: false }, canDownload: [], downloadGb: 0,
  download: { status: 'idle', items: [], error: null },
};

function show(answers: (url: string, init?: RequestInit) => unknown, props: object = {}) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const body = String(url).endsWith('/api/ai/local/models') ? plan : answers(String(url), init);
    const failed = Boolean(body && typeof body === 'object' && 'error' in body);
    return new Response(JSON.stringify(body), { status: failed ? 503 : 200, headers: { 'Content-Type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  const onChangeProviderMode = vi.fn();
  render(
    <I18nContext.Provider value={buildI18nValue('fa')}>
      <BerisAiSetting authToken="t" providerMode="beris" onChangeProviderMode={onChangeProviderMode} canChoose {...props} />
    </I18nContext.Provider>
  );
  return { fetchMock, onChangeProviderMode };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('BerisAiSetting', () => {
  it('names the model that answers and says of each ability whether it works or what is missing', async () => {
    show(() => ({ ai: connected }));
    expect(await screen.findByText(/وصل است/)).toBeTruthy();
    const list = screen.getByRole('list', { name: 'توانایی‌ها' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(7);
    expect(within(list).getByText('خواندن عکس فاکتور و چک').closest('li')!.textContent).toContain('کار می‌کند');
    expect(within(list).getByText('فهمیدن صدا').closest('li')!.textContent).toContain('مدل شنیدن صدا نصب نیست');
  });

  it('offers only two sources: Beris AI and the built-in rules', async () => {
    const { onChangeProviderMode } = show(() => ({ ai: connected }));
    await screen.findByText(/وصل است/);
    expect(screen.getAllByRole('radio').map((radio) => radio.getAttribute('aria-label'))).toEqual(['هوش مصنوعی بریس', 'قواعد داخلی']);
    fireEvent.click(screen.getByRole('radio', { name: 'قواعد داخلی' }));
    expect(onChangeProviderMode).toHaveBeenCalledWith('local');
    expect(document.querySelector('input[type="password"]')).toBeNull();
  });

  it('lets the owner pick among the models that can do each job, by name only', async () => {
    const { fetchMock } = show((_url, init) => ({ ai: init?.method === 'PUT' ? { ...connected, choice: { chat: { server: 'ollama', model: 'words:4b' } } } : connected }));
    const chat = (await screen.findByLabelText('گفت‌وگو و دستیار')) as HTMLSelectElement;
    expect(Array.from(chat.options).map((option) => option.value)).toEqual(['', 'ollama|qwen3.8:27b', 'ollama|words:4b']);
    const vision = screen.getByLabelText('خواندن عکس و PDF') as HTMLSelectElement;
    expect(Array.from(vision.options).map((option) => option.value)).toEqual(['', 'ollama|qwen3.8:27b']);
    fireEvent.change(chat, { target: { value: 'ollama|words:4b' } });
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(true));
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')!;
    expect(JSON.parse(String(put[1]!.body))).toEqual({ chat: { server: 'ollama', model: 'words:4b' } });
  });

  it('shows what to do when nothing is connected, and looks again on demand', async () => {
    const { fetchMock } = show((url) => ({ ai: url.includes('refresh=1') ? connected : nothing }));
    expect(await screen.findByText(/setup-beris-ai/)).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'دوباره بگرد' }));
    expect(await screen.findByText(/وصل است/)).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('refresh=1'))).toBe(true);
  });

  it('checks the connection with a real answer and reports a failure in words', async () => {
    show((url) => (url.endsWith('/test') ? { error: 'هوش مصنوعی بریس: پاسخ به‌موقع نرسید.' } : { ai: connected }));
    fireEvent.click(await screen.findByRole('button', { name: 'آزمایش' }));
    expect((await screen.findByRole('alert')).textContent).toContain('به‌موقع');
  });

  it('shows staff the state without the owner\'s controls', async () => {
    const { fetchMock } = show(() => ({ ai: connected }), { canChoose: false });
    await screen.findByText(/وصل است/);
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'آزمایش' })).toBeNull();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/ai/local']);
  });
});
