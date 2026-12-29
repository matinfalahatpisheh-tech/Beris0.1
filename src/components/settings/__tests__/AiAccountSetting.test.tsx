// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiAccountSetting } from '../AiAccountSetting.tsx';

const KEY = 'sk-test-FAKE-0000000000000000wxyz';
const VENDORS = [
  { id: 'gemini', label: 'Google Gemini', suggestedModel: null, keyPageHint: 'aistudio.google.com', capabilities: { chat: true, vision: true, pdf: true, speechToText: true, textToSpeech: true } },
  { id: 'openai', label: 'OpenAI (ChatGPT)', suggestedModel: null, keyPageHint: 'platform.openai.com', capabilities: { chat: true, vision: true, pdf: false, speechToText: true, textToSpeech: true } },
  { id: 'anthropic', label: 'Anthropic Claude', suggestedModel: 'claude-opus-5-6', keyPageHint: 'platform.claude.com', capabilities: { chat: true, vision: true, pdf: true, speechToText: false, textToSpeech: false } },
  { id: 'xai', label: 'xAI Grok', suggestedModel: null, keyPageHint: 'console.x.ai', capabilities: { chat: true, vision: true, pdf: false, speechToText: false, textToSpeech: false } },
];
const setup = (personal: unknown = null) => ({
  aiAccount: { personalKeysAvailable: true, personal, serverLocal: null, serverShared: true, vendors: VENDORS },
});
const SAVED = { vendor: 'openai', model: 'model-b', keyLast4: 'wxyz', enabled: true, updatedAtIso: '2026-12-29T00:00:00.000Z' };

type Call = { url: string; method: string; body: Record<string, unknown> | null };

function mockApi(answers: Record<string, unknown>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
      const answer = answers[`${method} ${url}`];
      return new Response(JSON.stringify(answer ?? {}), { status: answer ? 200 : 404 });
    })
  );
  return calls;
}

function renderSetting(providerMode: 'gemini' | 'local' = 'gemini') {
  const onChange = vi.fn();
  render(
    <AiAccountSetting authToken="tok" providerMode={providerMode} onChangeProviderMode={onChange} />
  );
  return onChange;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AiAccountSetting', () => {
  it('offers the three sources and marks the one in use', async () => {
    mockApi({ 'GET /api/ai/account': setup() });
    renderSetting();
    const beris = await screen.findByRole('radio', { name: /هوش مصنوعی بریس/ });
    expect(beris.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: /حساب خودم/ }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('radio', { name: /بدون اینترنت/ }).getAttribute('aria-checked')).toBe('false');
  });

  it('connects an account: check the key, pick a model, save; the key is then gone from the page', async () => {
    const calls = mockApi({
      'GET /api/ai/account': setup(),
      'POST /api/ai/account/models': { models: ['model-a', 'model-b'], suggestedModel: null },
      'PUT /api/ai/account': setup(SAVED),
    });
    renderSetting();
    fireEvent.click(await screen.findByRole('radio', { name: /حساب خودم/ }));
    fireEvent.click(screen.getByRole('radio', { name: 'OpenAI (ChatGPT)' }));
    const keyInput = screen.getByLabelText('کلید حساب') as HTMLInputElement;
    expect(keyInput.type).toBe('password');
    fireEvent.change(keyInput, { target: { value: KEY } });
    fireEvent.click(screen.getByRole('button', { name: 'بررسی کلید' }));
    const modelSelect = (await screen.findByLabelText('مدل')) as HTMLSelectElement;
    fireEvent.change(modelSelect, { target: { value: 'model-b' } });
    fireEvent.click(screen.getByRole('button', { name: 'ذخیره و اتصال' }));
    await screen.findByText(/wxyz/);
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ vendor: 'openai', apiKey: KEY });
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ vendor: 'openai', apiKey: KEY, model: 'model-b' });
    expect(document.body.innerHTML).not.toContain(KEY);
    expect(screen.queryByLabelText('کلید حساب')).toBeNull();
  });

  it('shows what the service said when the key is refused, and saves nothing', async () => {
    const calls = mockApi({ 'GET /api/ai/account': setup() });
    renderSetting();
    fireEvent.click(await screen.findByRole('radio', { name: /حساب خودم/ }));
    fireEvent.change(screen.getByLabelText('کلید حساب'), { target: { value: KEY } });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'OpenAI (ChatGPT): کلید پذیرفته نشد.' }), { status: 400 }))
    );
    fireEvent.click(screen.getByRole('button', { name: 'بررسی کلید' }));
    expect((await screen.findByRole('alert')).textContent).toContain('کلید پذیرفته نشد');
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('stops using a saved account when the person goes back to Beris, without deleting it', async () => {
    const calls = mockApi({
      'GET /api/ai/account': setup(SAVED),
      'PATCH /api/ai/account': setup({ ...SAVED, enabled: false }),
    });
    renderSetting();
    const own = await screen.findByRole('radio', { name: /حساب خودم/ });
    expect(own.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: /هوش مصنوعی بریس/ }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ enabled: false }));
    await waitFor(() => expect(screen.getByRole('radio', { name: /هوش مصنوعی بریس/ }).getAttribute('aria-checked')).toBe('true'));
  });

  it('switches to the offline rules', async () => {
    mockApi({ 'GET /api/ai/account': setup() });
    const onChange = renderSetting();
    fireEvent.click(await screen.findByRole('radio', { name: /بدون اینترنت/ }));
    expect(onChange).toHaveBeenCalledWith('local');
  });
});
