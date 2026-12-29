import type { DatabaseSync } from 'node:sqlite';
import { type AiMode, type AiRuntimeStatus, rulesStatus } from './config.ts';
import {
  discoverLocalAi,
  forgetLocalAi,
  LOCAL_AI_ROLES,
  type LocalAiChoice,
  type LocalAiRole,
  type LocalModel,
  readLocalAiChoice,
  type ResolvedLocalAi,
  resolveLocalAi,
} from './localModels.ts';
import { OpenAiCompatibleTransport } from './openAiCompatible.ts';
import { canRenderPdf, type PdfRenderer } from './pdfPages.ts';
import { type AiProvider, LocalPersianRuleProvider, ModelAiProvider } from './provider.ts';
import { AiAbilityMissingError, type AiTransport, redactSecrets } from './transport.ts';

/**
 * Where an AI answer comes from: the model on the business's own computer, then the built-in
 * Persian rules. Nothing here can reach an outside service.
 */
export interface LocalAi {
  label: string;
  /** The model that answers questions, or the one that is there when none does. */
  model: string;
  provider: AiProvider;
  transport: AiTransport;
  has: Record<LocalAiRole, boolean>;
}

export const LOCAL_AI_LABEL = 'هوش مصنوعی بریس';
export const NO_MODEL_FA = 'هوش مصنوعی بریس روی این رایانه وصل نیست. راه وصل کردن آن در تنظیمات، بخش هوش مصنوعی، آمده است.';

export function localAiFrom(resolved: ResolvedLocalAi, options: { renderPdf?: PdfRenderer } = {}): LocalAi | null {
  const { chat, vision, hear, speak } = resolved;
  const main = chat ?? vision ?? hear ?? speak;
  if (!main) return null;
  const label = `${LOCAL_AI_LABEL} · ${main.model}`;
  const transport = new OpenAiCompatibleTransport({ label, chat, vision, hear, speak, speakVoice: process.env.LOCAL_AI_TTS_VOICE?.trim() || undefined });
  return {
    label: LOCAL_AI_LABEL,
    model: main.model,
    provider: new ModelAiProvider(transport, options),
    transport,
    has: { chat: chat !== null, vision: vision !== null, hear: hear !== null, speak: speak !== null },
  };
}

/** The model this business uses right now, or null when none is connected. */
export async function localAiFor(db: DatabaseSync, businessId: string): Promise<LocalAi | null> {
  return localAiFrom(resolveLocalAi(await discoverLocalAi(), readLocalAiChoice(db, businessId)));
}

/** What to tell the person when the model did not answer. Never the program's own words. */
export function describeAiFailure(err: unknown): string {
  if (err instanceof AiAbilityMissingError) return err.message;
  const status = (err as { status?: unknown } | null)?.status;
  const message = err instanceof Error ? err.message : String(err ?? '');
  if (status === 404) return `${LOCAL_AI_LABEL}: مدل انتخاب‌شده دیگر نصب نیست.`;
  if (status === 401 || status === 403) return `${LOCAL_AI_LABEL}: سرور مدل اجازهٔ دسترسی نداد.`;
  if (/^TIMEOUT/i.test(message)) return `${LOCAL_AI_LABEL}: پاسخ به‌موقع نرسید.`;
  if (/^CUT_OFF/.test(message)) return `${LOCAL_AI_LABEL}: پاسخ نیمه‌تمام ماند. فایل را کوچک‌تر کنید یا ظرفیت متن مدل (context) را بیشتر کنید.`;
  if (/^UNREACHABLE/.test(message)) return `${LOCAL_AI_LABEL}: برنامهٔ مدل باز نیست یا جواب نداد.`;
  if (typeof status === 'number' && status >= 500) return `${LOCAL_AI_LABEL}: مدل اجرا نشد؛ شاید حافظهٔ رایانه برای آن کم است.`;
  // Messages written by Beris itself are Persian and meant to be read.
  if (/^[\u0600-\u06ff]/.test(message)) return message;
  return `${LOCAL_AI_LABEL}: پاسخ درستی نداد.`;
}

/** Logs a failure without the question or the answer, and looks for the model again next time. */
export function noteAiFailure(err: unknown): void {
  const status = (err as { status?: unknown } | null)?.status;
  const message = err instanceof Error ? err.message : String(err ?? '');
  if (/^UNREACHABLE/.test(message) || status === 404) forgetLocalAi();
  console.error(`[beris-ai] failed${typeof status === 'number' ? ` status=${status}` : ''} ${redactSecrets(message)}`);
}

export function modelStatus(ai: LocalAi): AiRuntimeStatus {
  return { mode: 'online', model: `${ai.label} · ${ai.model}`, fallbackUsed: false, source: 'server_local' };
}

/** Asks the model; when it is missing or fails, the built-in rules answer and the status says why. */
export async function runAiTask<T>(
  mode: AiMode | undefined,
  task: (provider: AiProvider) => Promise<T>,
  ai: LocalAi | null
): Promise<{ result: T; aiStatus: AiRuntimeStatus }> {
  let failure: string | undefined;
  if (mode !== 'local' && ai?.has.chat) {
    try {
      return { result: await task(ai.provider), aiStatus: modelStatus(ai) };
    } catch (err) {
      failure = describeAiFailure(err);
      noteAiFailure(err);
    }
  }
  return {
    result: await task(new LocalPersianRuleProvider()),
    aiStatus: rulesStatus({ chosen: mode === 'local', reason: failure, attemptedModel: failure ? ai?.model : undefined }),
  };
}

/** For work the built-in rules cannot do (reading a picture or a document). Throws a message for the person. */
export async function readWithAi<T>(
  mode: AiMode | undefined,
  task: (provider: AiProvider) => Promise<T>,
  ai: LocalAi | null
): Promise<{ result: T; aiStatus: AiRuntimeStatus }> {
  if (mode === 'local') return { result: await task(new LocalPersianRuleProvider()), aiStatus: rulesStatus({ chosen: true }) };
  if (!ai) throw new AiAbilityMissingError(NO_MODEL_FA);
  try {
    return { result: await task(ai.provider), aiStatus: modelStatus(ai) };
  } catch (err) {
    if (!(err instanceof AiAbilityMissingError)) noteAiFailure(err);
    throw new Error(describeAiFailure(err), { cause: err });
  }
}

export type AbilityId = 'chat' | 'assistant' | 'photo' | 'pdf' | 'excel' | 'hear' | 'speak';

export interface AiSetupDescription {
  connected: boolean;
  /** The model that answers questions. */
  model: string | null;
  servers: string[];
  models: LocalModel[];
  choice: LocalAiChoice;
  /** What is used for each kind of work now, chosen or automatic. */
  using: Record<LocalAiRole, { server: string; model: string } | null>;
  missingChoices: LocalAiRole[];
  abilities: Array<{ id: AbilityId; ready: boolean; model: string | null; missing: 'chat_model' | 'tool_model' | 'vision_model' | 'hearing_model' | 'speaking_model' | 'pdf_renderer' | null }>;
  checkedAtIso: string;
}

/** Everything Settings shows about the AI. */
export async function describeAiSetup(db: DatabaseSync, businessId: string, options: { force?: boolean } = {}): Promise<AiSetupDescription> {
  const found = await discoverLocalAi(options);
  const choice = readLocalAiChoice(db, businessId);
  const resolved = resolveLocalAi(found, choice);
  const pdf = await canRenderPdf();
  const using = Object.fromEntries(
    LOCAL_AI_ROLES.map((role) => {
      const endpoint = resolved[role];
      return [role, endpoint ? { server: found.addresses.find((address) => address.baseUrl === endpoint.baseUrl)!.id, model: endpoint.model } : null];
    })
  ) as AiSetupDescription['using'];
  const { chat, vision, hear, speak } = resolved;
  return {
    connected: chat !== null,
    model: chat?.model ?? null,
    servers: found.reachable.map((server) => server.label),
    models: found.models,
    choice,
    using,
    missingChoices: resolved.missingChoices,
    abilities: [
      { id: 'chat', ready: chat !== null, model: chat?.model ?? null, missing: chat ? null : 'chat_model' },
      { id: 'assistant', ready: Boolean(chat?.tools), model: chat?.tools ? chat.model : null, missing: !chat ? 'chat_model' : chat.tools ? null : 'tool_model' },
      { id: 'photo', ready: vision !== null, model: vision?.model ?? null, missing: vision ? null : 'vision_model' },
      { id: 'pdf', ready: vision !== null && pdf, model: vision && pdf ? vision.model : null, missing: !vision ? 'vision_model' : pdf ? null : 'pdf_renderer' },
      { id: 'excel', ready: chat !== null, model: chat?.model ?? null, missing: chat ? null : 'chat_model' },
      { id: 'hear', ready: hear !== null, model: hear?.model ?? null, missing: hear ? null : 'hearing_model' },
      { id: 'speak', ready: speak !== null, model: speak?.model ?? null, missing: speak ? null : 'speaking_model' },
    ],
    checkedAtIso: found.checkedAtIso,
  };
}
