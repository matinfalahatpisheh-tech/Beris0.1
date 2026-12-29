import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAiRuntimeCooldown } from '../config.ts';
import { TransportAiProvider, type AiProvider } from '../provider.ts';
import { buildAiSources, runAiTaskForOwner, speakForOwner, transcribeForOwner, type AiSource } from '../sources.ts';

const KEY = 'sk-test-FAKE-0000000000000000wxyz';
const LOCAL = {
  baseUrl: 'http://127.0.0.1:11434/v1',
  apiKey: 'local',
  chatModel: 'local-chat',
  visionModel: 'local-vision',
  speechToTextModel: 'local-stt',
  textToSpeechModel: null,
  textToSpeechVoice: 'default',
};

function source(kind: AiSource['kind'], label: string, provider: Partial<AiProvider>, extra: Partial<AiSource> = {}): AiSource {
  return { kind, label, model: 'm', provider: provider as AiProvider, ...extra };
}

describe('buildAiSources', () => {
  it("puts the person's own account first and the business's own server second", () => {
    const sources = buildAiSources({ credential: { vendor: 'openai', apiKey: KEY, model: 'model-a' }, local: LOCAL });
    expect(sources.map((s) => [s.kind, s.label, s.model])).toEqual([
      ['user', 'OpenAI (ChatGPT)', 'model-a'],
      ['server_local', 'هوش مصنوعی بریس', 'local-chat'],
    ]);
    expect(sources[0].provider).toBeInstanceOf(TransportAiProvider);
    expect(JSON.stringify(sources.map(({ label, model, kind }) => ({ label, model, kind })))).not.toContain(KEY);
  });

  it('offers speech only where the service has it', () => {
    const byVendor = (vendor: 'openai' | 'anthropic' | 'xai') =>
      buildAiSources({ credential: { vendor, apiKey: KEY, model: 'model-a' }, local: null })[0];
    expect(typeof byVendor('openai').transport?.transcribe).toBe('function');
    expect(byVendor('anthropic').transport?.transcribe).toBeUndefined();
    expect(byVendor('xai').transport?.speak).toBeUndefined();
  });

  it('keeps a Gemini key for the Gemini paths', () => {
    const [gemini] = buildAiSources({ credential: { vendor: 'gemini', apiKey: KEY, model: 'model-g' }, local: null });
    expect(gemini.geminiKey).toBe(KEY);
    expect(buildAiSources({ credential: null, local: null })).toEqual([]);
  });
});

describe('runAiTaskForOwner', () => {
  beforeEach(() => {
    vi.stubEnv('GEMINI_API_KEY', '');
    clearAiRuntimeCooldown();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const task = (provider: AiProvider) => provider.parseCommand('فروش', { parties: [], products: [] });
  const answering = (name: string): Partial<AiProvider> => ({
    parseCommand: vi.fn(async () => ({ providerName: name }) as never),
  });
  const failing = (message: string): Partial<AiProvider> => ({
    parseCommand: vi.fn(async () => {
      throw Object.assign(new Error(message), { status: 401 });
    }),
  });

  it("answers from the person's own account when it works", async () => {
    const { result, aiStatus } = await runAiTaskForOwner('gemini', task, [source('user', 'OpenAI', answering('own'))]);
    expect((result as { providerName: string }).providerName).toBe('own');
    expect(aiStatus).toMatchObject({ mode: 'online', source: 'user', fallbackUsed: false });
    expect(aiStatus.model).toContain('OpenAI');
  });

  it('moves on to the next source when the first fails, and says so without leaking the key', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result, aiStatus } = await runAiTaskForOwner('gemini', task, [
      source('user', 'OpenAI', failing(`Incorrect API key provided: ${KEY}`)),
      source('server_local', 'هوش مصنوعی بریس', answering('local-server')),
    ]);
    expect((result as { providerName: string }).providerName).toBe('local-server');
    expect(aiStatus).toMatchObject({ mode: 'online', source: 'server_local', fallbackUsed: true });
    expect(aiStatus.reason).toContain('OpenAI');
    expect(JSON.stringify(aiStatus)).not.toContain(KEY);
  });

  it('ends on the built-in rules when every source fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result, aiStatus } = await runAiTaskForOwner('gemini', task, [source('user', 'Claude', failing('boom'))]);
    expect((result as { providerName: string }).providerName).toMatch(/محلی|بومی|قاعده|Local/i);
    expect(aiStatus).toMatchObject({ mode: 'local', fallbackUsed: true });
    expect(aiStatus.reason).toContain('Claude');
  });

  it('does not call any account when the person chose the offline rules', async () => {
    const own = answering('own');
    const { aiStatus } = await runAiTaskForOwner('local', task, [source('user', 'OpenAI', own)]);
    expect(own.parseCommand).not.toHaveBeenCalled();
    expect(aiStatus.mode).toBe('local');
  });
});

describe('speech for a person', () => {
  beforeEach(() => vi.stubEnv('GEMINI_API_KEY', ''));
  afterEach(() => vi.unstubAllEnvs());

  it('uses the first source that can hear, skipping those that cannot', async () => {
    const transcribe = vi.fn(async () => 'فروش به علی');
    const text = await transcribeForOwner('AAAA', 'audio/webm', 'fa', [
      source('user', 'Claude', {}, { transport: {} as never }),
      source('server_local', 'بریس', {}, { transport: { transcribe } as never }),
    ]);
    expect(text).toBe('فروش به علی');
    expect(transcribe).toHaveBeenCalledWith('AAAA', 'audio/webm', 'fa');
  });

  it('gives no audio, rather than failing, when no source can speak', async () => {
    expect(await speakForOwner('سلام', 'fa', [source('user', 'Claude', {}, { transport: {} as never })])).toBeNull();
  });
});
