import type { DatabaseSync } from 'node:sqlite';
import { ClaudeTransport } from './claudeTransport.ts';
import { type AiRuntimeStatus, createGeminiClient, isGeminiConfigured, runWithAiTimeout } from './config.ts';
import {
  type AiCredentialOwner,
  getAiKeysSecret,
  getUserAiCredentialSummary,
  loadUserAiCredential,
  type UserAiCredential,
  type UserAiCredentialSummary,
} from './credentialStore.ts';
import { OpenAiCompatibleTransport } from './openAiCompatible.ts';
import {
  type AiProvider,
  GeminiAiProvider,
  runAiTaskWithFallback,
  synthesizeBriefAudio,
  transcribeAudioCommand,
  TransportAiProvider,
} from './provider.ts';
import { AiServiceError, type AiTransport, redactSecrets, type StructuredRequest } from './transport.ts';
import { AI_VENDOR_IDS, AI_VENDORS, type AiVendorId, getLocalAiServerConfig, type LocalAiServerConfig } from './vendors.ts';

/**
 * Where an AI answer may come from, in the order tried:
 * the person's own account, then the business's own model on its own server.
 * After these come the server's shared service and the built-in offline rules.
 */
export interface AiSource {
  kind: 'user' | 'server_local';
  vendor?: AiVendorId;
  label: string;
  model: string;
  provider: AiProvider;
  /** Absent for Gemini, which is reached through its own client. */
  transport?: AiTransport;
  geminiKey?: string;
}

export const LOCAL_AI_LABEL = 'هوش مصنوعی بریس';

export function buildAiSources(input: {
  credential: UserAiCredential | null;
  local: LocalAiServerConfig | null;
  fetchImpl?: typeof fetch;
}): AiSource[] {
  const sources: AiSource[] = [];
  const { credential, local, fetchImpl } = input;
  if (credential) {
    const vendor = AI_VENDORS[credential.vendor];
    if (credential.vendor === 'gemini') {
      sources.push({
        kind: 'user',
        vendor: 'gemini',
        label: vendor.labelFa,
        model: credential.model,
        provider: new GeminiAiProvider(credential.apiKey, credential.model),
        geminiKey: credential.apiKey,
      });
    } else {
      const transport: AiTransport =
        credential.vendor === 'anthropic'
          ? new ClaudeTransport({ apiKey: credential.apiKey, model: credential.model })
          : new OpenAiCompatibleTransport({
              label: vendor.labelFa,
              baseUrl: String(vendor.baseUrl),
              apiKey: credential.apiKey,
              model: credential.model,
              speechToTextModel: vendor.capabilities.speechToText ? vendor.speechToTextModel : null,
              textToSpeechModel: vendor.capabilities.textToSpeech ? vendor.textToSpeechModel : null,
              fetchImpl,
            });
      sources.push({
        kind: 'user',
        vendor: credential.vendor,
        label: vendor.labelFa,
        model: credential.model,
        provider: new TransportAiProvider(transport),
        transport,
      });
    }
  }
  if (local) {
    const transport = new OpenAiCompatibleTransport({
      label: LOCAL_AI_LABEL,
      baseUrl: local.baseUrl,
      apiKey: local.apiKey,
      model: local.chatModel,
      visionModel: local.visionModel,
      speechToTextModel: local.speechToTextModel,
      textToSpeechModel: local.textToSpeechModel,
      textToSpeechVoice: local.textToSpeechVoice,
      fetchImpl,
    });
    sources.push({
      kind: 'server_local',
      label: LOCAL_AI_LABEL,
      model: local.chatModel,
      provider: new TransportAiProvider(transport),
      transport,
    });
  }
  return sources;
}

/** The sources for one signed-in person. `owner` comes only from the verified session. */
export function aiSourcesFor(db: DatabaseSync, owner: AiCredentialOwner | null | undefined): AiSource[] {
  return buildAiSources({
    credential: owner ? loadUserAiCredential(db, owner) : null,
    local: getLocalAiServerConfig(),
  });
}

/** What to tell the person when a source did not answer. Never the service's own words. */
export function describeSourceFailure(source: Pick<AiSource, 'label'>, err: unknown): string {
  const status = (err as { status?: unknown } | null)?.status;
  const message = err instanceof Error ? err.message : String(err ?? '');
  if (status === 401 || status === 403) return `${source.label}: کلید پذیرفته نشد.`;
  if (status === 429) return `${source.label}: سقف استفاده حساب پر شده است.`;
  if (status === 404) return `${source.label}: مدل انتخاب‌شده پیدا نشد.`;
  if (/TIMEOUT/i.test(message)) return `${source.label}: پاسخ به‌موقع نرسید.`;
  if (/PDF/.test(message)) return `${source.label}: این سرویس PDF را مستقیم نمی‌خواند.`;
  return `${source.label}: در دسترس نبود.`;
}

function logSourceFailure(source: AiSource, err: unknown): void {
  const status = (err as { status?: unknown } | null)?.status;
  const message = err instanceof Error ? err.message : String(err ?? '');
  console.error(
    `[ai-source] ${source.kind} ${source.vendor ?? 'local'} failed` +
      `${typeof status === 'number' ? ` status=${status}` : ''} ${redactSecrets(message)}`
  );
}

export function sourceStatus(source: AiSource, failures: string[]): AiRuntimeStatus {
  return {
    mode: 'online',
    model: `${source.label} · ${source.model}`,
    fallbackUsed: failures.length > 0,
    source: source.kind,
    ...(failures.length > 0 ? { reason: failures.join(' ') } : {}),
  };
}

/**
 * Runs a task on the person's sources in order, then on the server's shared service and the
 * offline rules. A source that fails is named in the status so the person knows why.
 */
export async function runAiTaskForOwner<T>(
  preferredMode: 'gemini' | 'local' | undefined,
  task: (provider: AiProvider) => Promise<T>,
  sources: AiSource[]
): Promise<{ result: T; aiStatus: AiRuntimeStatus }> {
  const failures: string[] = [];
  if (preferredMode !== 'local') {
    for (const source of sources) {
      try {
        const result = await task(source.provider);
        return { result, aiStatus: sourceStatus(source, failures) };
      } catch (err) {
        failures.push(describeSourceFailure(source, err));
        logSourceFailure(source, err);
      }
    }
  }
  const tail = await runAiTaskWithFallback(preferredMode, task);
  if (failures.length === 0) {
    return tail.aiStatus.mode === 'online' ? { ...tail, aiStatus: { ...tail.aiStatus, source: 'server' } } : tail;
  }
  return {
    result: tail.result,
    aiStatus: {
      ...tail.aiStatus,
      fallbackUsed: true,
      reason: [failures.join(' '), tail.aiStatus.reason].filter(Boolean).join(' '),
      ...(tail.aiStatus.mode === 'online' ? { source: 'server' as const } : {}),
    },
  };
}

export async function transcribeForOwner(
  audioBase64: string,
  mimeType: string,
  lang: 'fa' | 'en',
  sources: AiSource[]
): Promise<string> {
  for (const source of sources) {
    try {
      if (source.transport?.transcribe) {
        const text = await source.transport.transcribe(audioBase64, mimeType, lang);
        if (text) return text;
      } else if (source.geminiKey) {
        return await transcribeAudioCommand(audioBase64, mimeType, lang, source.geminiKey);
      }
    } catch (err) {
      logSourceFailure(source, err);
    }
  }
  return transcribeAudioCommand(audioBase64, mimeType, lang);
}

export async function speakForOwner(text: string, lang: 'fa' | 'en', sources: AiSource[]): Promise<string | null> {
  for (const source of sources) {
    try {
      const audio = source.transport?.speak
        ? await source.transport.speak(text, lang)
        : source.geminiKey
          ? await synthesizeBriefAudio(text, lang, source.geminiKey)
          : null;
      if (audio) return audio;
    } catch (err) {
      logSourceFailure(source, err);
    }
  }
  return synthesizeBriefAudio(text, lang);
}

export interface AiSetupDescription {
  /** False when this server cannot keep keys; the personal-account form is then not offered. */
  personalKeysAvailable: boolean;
  personal: UserAiCredentialSummary | null;
  serverLocal: { model: string; hears: boolean; speaks: boolean } | null;
  serverShared: boolean;
  vendors: Array<{
    id: AiVendorId;
    label: string;
    suggestedModel: string | null;
    keyPageHint: string;
    capabilities: (typeof AI_VENDORS)[AiVendorId]['capabilities'];
  }>;
}

/** Everything Settings needs to show; it holds no key. */
export function describeAiSetup(db: DatabaseSync, owner: AiCredentialOwner): AiSetupDescription {
  const local = getLocalAiServerConfig();
  return {
    personalKeysAvailable: getAiKeysSecret() !== null,
    personal: getUserAiCredentialSummary(db, owner),
    serverLocal: local
      ? { model: local.chatModel, hears: Boolean(local.speechToTextModel), speaks: Boolean(local.textToSpeechModel) }
      : null,
    serverShared: isGeminiConfigured(),
    vendors: AI_VENDOR_IDS.map((id) => ({
      id,
      label: AI_VENDORS[id].labelFa,
      suggestedModel: AI_VENDORS[id].suggestedModel ?? null,
      keyPageHint: AI_VENDORS[id].keyPageHint,
      capabilities: AI_VENDORS[id].capabilities,
    })),
  };
}

export type PersonalAttempt<T> =
  | { answered: true; result: T; aiStatus: AiRuntimeStatus; failures: string[] }
  | { answered: false; failures: string[] };

/**
 * For work the offline rules cannot do (reading a picture or a document): the first of the
 * person's sources that answers. When none does, the caller goes on to the shared service.
 */
export async function tryAiSources<T>(
  preferredMode: 'gemini' | 'local' | undefined,
  sources: AiSource[],
  task: (provider: AiProvider) => Promise<T>
): Promise<PersonalAttempt<T>> {
  const failures: string[] = [];
  if (preferredMode === 'local') return { answered: false, failures };
  for (const source of sources) {
    try {
      const result = await task(source.provider);
      return { answered: true, result, aiStatus: sourceStatus(source, failures), failures };
    } catch (err) {
      failures.push(describeSourceFailure(source, err));
      logSourceFailure(source, err);
    }
  }
  return { answered: false, failures };
}

export function canHear(source: AiSource): boolean {
  return Boolean(source.transport?.transcribe || source.geminiKey);
}

export function canSpeak(source: AiSource): boolean {
  return Boolean(source.transport?.speak || source.geminiKey);
}

/** The models an account can use, read from the service itself with the given key. */
export async function listModelsForKey(vendor: AiVendorId, apiKey: string, fetchImpl?: typeof fetch): Promise<string[]> {
  if (vendor === 'gemini') {
    const pager = await createGeminiClient(apiKey).models.list();
    const ids: string[] = [];
    for await (const model of pager) {
      const name = typeof model.name === 'string' ? model.name.replace(/^models\//, '') : '';
      if (name) ids.push(name);
      if (ids.length >= 300) break;
    }
    return ids.sort((a, b) => a.localeCompare(b));
  }
  const [source] = buildAiSources({ credential: { vendor, apiKey, model: 'unset' }, local: null, fetchImpl });
  return (source.transport as AiTransport).listModels();
}

/** One structured question to a source, whichever service is behind it. */
export async function generateJsonWith(source: AiSource, request: StructuredRequest): Promise<string> {
  if (source.transport) return source.transport.generateJson(request);
  if (!source.geminiKey) throw new AiServiceError(`${source.label}: در دسترس نبود.`);
  const client = createGeminiClient(source.geminiKey);
  const input = request.parts.map((part) =>
    part.type === 'text' ? { type: 'text', text: part.text } : { type: part.type, data: part.data, mime_type: part.mimeType }
  );
  const interaction = await runWithAiTimeout(
    client.interactions.create({
      model: source.model,
      input,
      system_instruction: request.system,
      store: false,
      ...(request.schema !== undefined
        ? { response_format: { type: 'text', mime_type: 'application/json', schema: request.schema } }
        : {}),
    } as Parameters<typeof client.interactions.create>[0]),
    request.timeoutMs,
    'TIMEOUT_gemini'
  );
  return (interaction as { output_text?: string }).output_text ?? '';
}
