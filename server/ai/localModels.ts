import type { DatabaseSync } from 'node:sqlite';
import { berisModelName, CHAT_TIER_IDS } from './modelAdvice.ts';

/**
 * Finds the model servers on this computer and decides which model does which work.
 *
 * Addresses come from this file or from the environment, never from a request: a request (and the
 * stored setting) names a server by its id and a model by its name, nothing more. So the choice in
 * Settings can never make Beris send business data to an address someone typed in.
 */
export type LocalAiServerId = 'env' | 'env_speech' | 'ollama' | 'lmstudio' | 'llamacpp' | 'speech' | 'port8000';

export interface LocalAiAddress {
  id: LocalAiServerId;
  label: string;
  /** OpenAI-compatible base URL, ending in /v1. */
  baseUrl: string;
  apiKey: string;
}

export interface LocalModelAbilities {
  chat: boolean;
  tools: boolean;
  vision: boolean;
  hears: boolean;
  speaks: boolean;
}

export interface LocalModel {
  server: LocalAiServerId;
  serverLabel: string;
  id: string;
  can: LocalModelAbilities;
  /** False when the server says nothing about abilities, so `can` is only an assumption. */
  declared: boolean;
}

export interface LocalAiFound {
  addresses: LocalAiAddress[];
  models: LocalModel[];
  /** Servers that answered, with or without a model on them. */
  reachable: Array<{ id: LocalAiServerId; label: string; isOllama: boolean; isBerisSpeech: boolean }>;
  checkedAtIso: string;
}

export type LocalAiRole = 'chat' | 'vision' | 'hear' | 'speak';
export const LOCAL_AI_ROLES: LocalAiRole[] = ['chat', 'vision', 'hear', 'speak'];

export interface LocalModelRef {
  server: LocalAiServerId;
  model: string;
}
export type LocalAiChoice = Partial<Record<LocalAiRole, LocalModelRef>>;

/** One model on one server, ready to be asked. */
export interface LocalAiEndpoint {
  baseUrl: string;
  apiKey: string;
  model: string;
  isOllama: boolean;
  declared: boolean;
  tools: boolean;
}

export interface ResolvedLocalAi {
  chat: LocalAiEndpoint | null;
  vision: LocalAiEndpoint | null;
  hear: LocalAiEndpoint | null;
  speak: LocalAiEndpoint | null;
  /** Work whose chosen model is no longer installed; another one stands in when there is one. */
  missingChoices: LocalAiRole[];
}

/** The port scripts/beris_speech_server.py listens on. */
export const BERIS_SPEECH_PORT = 8771;

const PROBE_TIMEOUT_MS = 1_500;
const DETAILS_TIMEOUT_MS = 5_000;
const FRESH_MS = 60_000;
const FRESH_WHEN_EMPTY_MS = 15_000;
const MAX_MODELS_PER_SERVER = 60;

/** The models Beris installs, strongest first; used only when the owner has not chosen. */
const PREFERRED_CHAT = CHAT_TIER_IDS.flatMap((id) => [berisModelName(id), id]);

function cleanBaseUrl(raw: string | undefined): string | null {
  const url = raw?.trim().replace(/\/+$/, '');
  return url && /^https?:\/\//i.test(url) ? url : null;
}

export function localAiAddresses(env: NodeJS.ProcessEnv = process.env): LocalAiAddress[] {
  const apiKey = env.LOCAL_AI_API_KEY?.trim() || 'local';
  const addresses: LocalAiAddress[] = [];
  const fromEnv = cleanBaseUrl(env.LOCAL_AI_BASE_URL);
  if (fromEnv) addresses.push({ id: 'env', label: 'سرور هوش مصنوعی', baseUrl: fromEnv, apiKey });
  const speechFromEnv = cleanBaseUrl(env.LOCAL_AI_SPEECH_BASE_URL);
  if (speechFromEnv) addresses.push({ id: 'env_speech', label: 'سرور صدا', baseUrl: speechFromEnv, apiKey });
  if (env.LOCAL_AI_DISCOVERY?.trim().toLowerCase() === 'off') return addresses;

  const usual: Array<[LocalAiServerId, string, number]> = [
    ['ollama', 'Ollama', 11434],
    ['speech', 'Beris Speech', BERIS_SPEECH_PORT],
    ['lmstudio', 'LM Studio', 1234],
    ['llamacpp', 'llama.cpp', 8080],
    ['port8000', 'vLLM / Speaches', 8000],
  ];
  const ownPort = Number(env.PORT) || 3000;
  for (const [id, label, port] of usual) {
    const baseUrl = `http://127.0.0.1:${port}/v1`;
    if (port === ownPort || addresses.some((known) => known.baseUrl.replace('localhost', '127.0.0.1') === baseUrl)) continue;
    // The key in the environment belongs to the address in the environment, so nothing else is given it.
    addresses.push({ id, label, baseUrl, apiKey: 'local' });
  }
  return addresses;
}

async function askJson(url: string, apiKey: string, timeoutMs: number, body?: unknown): Promise<Record<string, unknown> | null> {
  try {
    const response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      // A server on this computer must not be able to hand the request on to somewhere else.
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const parsed: unknown = await response.json();
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Ollama lists models that run on its own cloud beside the installed ones; those are never used. */
function isCloudName(id: string): boolean {
  return /[:-]cloud$/i.test(id);
}

function abilitiesFrom(entry: Record<string, unknown>, id: string): { can: LocalModelAbilities; declared: boolean } {
  const words = [
    ...(Array.isArray(entry.capabilities) ? entry.capabilities : []),
    entry.task,
    entry.type,
  ].filter((word): word is string => typeof word === 'string');
  const has = (pattern: RegExp) => words.some((word) => pattern.test(word));
  const none: LocalModelAbilities = { chat: false, tools: false, vision: false, hears: false, speaks: false };
  if (has(/transcription|speech-recognition/i)) return { can: { ...none, hears: true }, declared: true };
  if (has(/^speech$|text-to-speech/i)) return { can: { ...none, speaks: true }, declared: true };
  if (has(/^completion$/i)) {
    return { can: { ...none, chat: true, tools: has(/^tools$/i), vision: has(/^vision$/i), hears: has(/^audio$/i) }, declared: true };
  }
  if (has(/^embeddings?$/i)) return { can: none, declared: true };
  // The server only gave a name.
  if (/whisper|transcri|[-_/]asr\b/i.test(id)) return { can: { ...none, hears: true }, declared: false };
  if (/piper|[-_/]tts\b|\btts[-_]/i.test(id)) return { can: { ...none, speaks: true }, declared: false };
  if (/embed/i.test(id)) return { can: none, declared: false };
  return { can: { ...none, chat: true, tools: true, vision: true }, declared: false };
}

async function modelsAt(address: LocalAiAddress): Promise<{ isOllama: boolean; isBerisSpeech: boolean; models: LocalModel[] } | null> {
  const list = await askJson(`${address.baseUrl}/models`, address.apiKey, PROBE_TIMEOUT_MS);
  if (!list) return null;
  const entries = (Array.isArray(list.data) ? list.data : [])
    .filter((entry): entry is Record<string, unknown> & { id: string } => Boolean(entry) && typeof entry.id === 'string' && entry.id.length > 0)
    .slice(0, MAX_MODELS_PER_SERVER);
  const root = address.baseUrl.replace(/\/v1$/, '');
  const version = await askJson(`${root}/api/version`, address.apiKey, PROBE_TIMEOUT_MS);
  const isOllama = typeof version?.version === 'string';
  const models = await Promise.all(
    entries.map(async (entry): Promise<LocalModel | null> => {
      let described: Record<string, unknown> = entry;
      if (isOllama) {
        if (isCloudName(entry.id)) return null;
        const details = await askJson(`${root}/api/show`, address.apiKey, DETAILS_TIMEOUT_MS, { model: entry.id });
        // Without its details a model cannot be told apart from one that runs on Ollama's cloud.
        if (!details || details.remote_host || details.remote_model) return null;
        described = { ...entry, ...details };
      }
      return { server: address.id, serverLabel: address.label, id: entry.id, ...abilitiesFrom(described, entry.id) };
    })
  );
  return {
    isOllama,
    isBerisSpeech: typeof version?.beris_speech === 'string',
    models: models
      .filter((model): model is LocalModel => model !== null && Object.values(model.can).some(Boolean))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}

let cached: { found: LocalAiFound; at: number } | null = null;
let running: Promise<LocalAiFound> | null = null;

async function lookAround(addresses: LocalAiAddress[]): Promise<LocalAiFound> {
  const answers = await Promise.all(addresses.map(async (address) => ({ address, answer: await modelsAt(address) })));
  const reached = answers.filter((entry) => entry.answer !== null);
  return {
    addresses,
    models: reached.flatMap((entry) => entry.answer!.models),
    reachable: reached.map(({ address, answer }) => ({ id: address.id, label: address.label, isOllama: answer!.isOllama, isBerisSpeech: answer!.isBerisSpeech })),
    checkedAtIso: new Date().toISOString(),
  };
}

/**
 * What is installed right now. The answer is kept for a minute; after that the old answer is still
 * given at once while a new look is taken, so no request waits for closed ports. `force` waits.
 */
export async function discoverLocalAi(options: { force?: boolean; addresses?: LocalAiAddress[] } = {}): Promise<LocalAiFound> {
  if (options.addresses) return lookAround(options.addresses);
  const refresh = () => {
    running ??= lookAround(localAiAddresses())
      .then((found) => {
        cached = { found, at: Date.now() };
        return found;
      })
      .finally(() => {
        running = null;
      });
    return running;
  };
  if (options.force || !cached) return refresh();
  const freshFor = cached.found.models.length > 0 ? FRESH_MS : FRESH_WHEN_EMPTY_MS;
  if (Date.now() - cached.at > freshFor) void refresh();
  return cached.found;
}

/** The next question looks again; used when a model that was there stops answering. */
export function forgetLocalAi(): void {
  cached = null;
}

const ROLE_ABILITY: Record<LocalAiRole, keyof LocalModelAbilities> = { chat: 'chat', vision: 'vision', hear: 'hears', speak: 'speaks' };

function automaticModel(role: LocalAiRole, models: LocalModel[], env: NodeJS.ProcessEnv, ollamaServers: Set<LocalAiServerId>): LocalModel | null {
  const named = {
    chat: env.LOCAL_AI_MODEL,
    vision: env.LOCAL_AI_VISION_MODEL || env.LOCAL_AI_MODEL,
    hear: env.LOCAL_AI_STT_MODEL,
    speak: env.LOCAL_AI_TTS_MODEL,
  }[role]?.trim();
  if (named) {
    const match = models.find((model) => model.id === named || model.id === `${named}:latest`);
    // A server may name its models without saying what they do; the environment then says it.
    if (match && (match.can[ROLE_ABILITY[role]] || !match.declared)) return match;
  }
  const able = models.filter((model) => model.can[ROLE_ABILITY[role]]);
  if (role === 'hear' || role === 'speak') {
    // A model made for the job before a chat model that also hears. Ollama's own voices do not speak Persian,
    // so one is used only when it was chosen.
    const dedicated = able.filter((model) => !model.can.chat && !(role === 'speak' && ollamaServers.has(model.server)));
    return dedicated[0] ?? (role === 'hear' ? able[0] : undefined) ?? null;
  }
  const preferred = PREFERRED_CHAT.map((id) => able.find((model) => model.id === id)).find(Boolean);
  return (
    preferred ??
    able.find((model) => model.can.tools && model.can.vision) ??
    able.find((model) => model.can.tools) ??
    able[0] ??
    null
  );
}

export function resolveLocalAi(found: LocalAiFound, choice: LocalAiChoice, env: NodeJS.ProcessEnv = process.env): ResolvedLocalAi {
  const missingChoices: LocalAiRole[] = [];
  const ollamaServers = new Set(found.reachable.filter((entry) => entry.isOllama).map((entry) => entry.id));
  const endpointFor = (role: LocalAiRole): LocalAiEndpoint | null => {
    const chosen = choice[role];
    let model = chosen ? found.models.find((entry) => entry.server === chosen.server && entry.id === chosen.model) : undefined;
    if (chosen && !model) missingChoices.push(role);
    model ??= automaticModel(role, found.models, env, ollamaServers) ?? undefined;
    if (!model) return null;
    const address = found.addresses.find((entry) => entry.id === model.server)!;
    return {
      baseUrl: address.baseUrl,
      apiKey: address.apiKey,
      model: model.id,
      isOllama: ollamaServers.has(model.server),
      declared: model.declared,
      tools: model.can.tools,
    };
  };
  return { chat: endpointFor('chat'), vision: endpointFor('vision'), hear: endpointFor('hear'), speak: endpointFor('speak'), missingChoices };
}

function readSettings(db: DatabaseSync, businessId: string): Record<string, unknown> | null {
  const row = db.prepare('SELECT settings_json FROM businesses WHERE id = ?').get(businessId) as { settings_json: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.settings_json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** The stored choice: a server id and a model name for each kind of work, nothing else. */
export function readLocalAiChoice(db: DatabaseSync, businessId: string): LocalAiChoice {
  const stored = readSettings(db, businessId)?.localAi as Record<string, { server?: unknown; model?: unknown } | undefined> | undefined;
  const choice: LocalAiChoice = {};
  for (const role of LOCAL_AI_ROLES) {
    const entry = stored?.[role];
    if (entry && typeof entry.server === 'string' && typeof entry.model === 'string') {
      choice[role] = { server: entry.server as LocalAiServerId, model: entry.model };
    }
  }
  return choice;
}

export type SaveLocalAiChoiceResult = { ok: true; choice: LocalAiChoice } | { ok: false; message: string };

/** `null` for a kind of work goes back to choosing by itself; a kind that is not mentioned stays as it is. */
export function saveLocalAiChoice(
  db: DatabaseSync,
  businessId: string,
  input: Partial<Record<LocalAiRole, unknown>>,
  found: LocalAiFound
): SaveLocalAiChoiceResult {
  const choice = readLocalAiChoice(db, businessId);
  for (const role of LOCAL_AI_ROLES) {
    const wanted = input[role];
    if (wanted === undefined) continue;
    if (wanted === null) {
      delete choice[role];
      continue;
    }
    const { server, model } = wanted as { server?: unknown; model?: unknown };
    const match = found.models.find((entry) => entry.server === server && entry.id === model);
    if (!match) return { ok: false, message: 'این مدل روی این رایانه پیدا نشد. فهرست را تازه کنید و دوباره انتخاب کنید.' };
    if (match.declared && !match.can[ROLE_ABILITY[role]]) return { ok: false, message: `مدل ${match.id} این کار را انجام نمی‌دهد.` };
    choice[role] = { server: match.server, model: match.id };
  }
  const settings = readSettings(db, businessId);
  if (!settings) return { ok: false, message: 'کسب‌وکار یافت نشد.' };
  db.prepare('UPDATE businesses SET settings_json = ? WHERE id = ?').run(JSON.stringify({ ...settings, localAi: choice }), businessId);
  return { ok: true, choice };
}
