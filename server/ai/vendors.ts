/**
 * The outside AI services a person may connect with their own account.
 * Base URLs are fixed here and never come from a request, so a saved key can only ever be sent
 * to the service it belongs to.
 */
export type AiVendorId = 'gemini' | 'openai' | 'anthropic' | 'xai';

export interface AiVendorCapabilities {
  /** Understanding typed commands, the advisor and the assistant with tools. */
  chat: boolean;
  /** Reading a photographed invoice or cheque. */
  vision: boolean;
  /** Reading a PDF directly. */
  pdf: boolean;
  speechToText: boolean;
  textToSpeech: boolean;
}

export interface AiVendor {
  id: AiVendorId;
  labelFa: string;
  labelEn: string;
  /** OpenAI-compatible base URL; absent for vendors reached through their own SDK. */
  baseUrl?: string;
  /** Offered first in the model list when the account has it. */
  suggestedModel?: string;
  /** Used for audio when the account has them; a person's chat model is not an audio model. */
  speechToTextModel?: string;
  textToSpeechModel?: string;
  capabilities: AiVendorCapabilities;
  /** Where a person creates a key, shown as plain text in Settings. */
  keyPageHint: string;
}

export const AI_VENDORS: Record<AiVendorId, AiVendor> = {
  gemini: {
    id: 'gemini',
    labelFa: 'Google Gemini',
    labelEn: 'Google Gemini',
    capabilities: { chat: true, vision: true, pdf: true, speechToText: true, textToSpeech: true },
    keyPageHint: 'aistudio.google.com',
  },
  openai: {
    id: 'openai',
    labelFa: 'OpenAI (ChatGPT)',
    labelEn: 'OpenAI (ChatGPT)',
    baseUrl: 'https://api.openai.com/v1',
    speechToTextModel: 'gpt-4o-mini-transcribe',
    textToSpeechModel: 'gpt-4o-mini-tts',
    capabilities: { chat: true, vision: true, pdf: false, speechToText: true, textToSpeech: true },
    keyPageHint: 'platform.openai.com',
  },
  anthropic: {
    id: 'anthropic',
    labelFa: 'Anthropic Claude',
    labelEn: 'Anthropic Claude',
    suggestedModel: 'claude-opus-5-6',
    capabilities: { chat: true, vision: true, pdf: true, speechToText: false, textToSpeech: false },
    keyPageHint: 'platform.claude.com',
  },
  xai: {
    id: 'xai',
    labelFa: 'xAI Grok',
    labelEn: 'xAI Grok',
    baseUrl: 'https://api.x.ai/v1',
    capabilities: { chat: true, vision: true, pdf: false, speechToText: false, textToSpeech: false },
    keyPageHint: 'console.x.ai',
  },
};

export const AI_VENDOR_IDS = Object.keys(AI_VENDORS) as AiVendorId[];

export function isAiVendorId(value: unknown): value is AiVendorId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(AI_VENDORS, value);
}

/** A model name as vendors write them; it travels in a request body, never in a URL path. */
export function isSafeModelName(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(value);
}

/**
 * The business's own model, served on its own machine through an OpenAI-compatible server
 * (Ollama, vLLM, llama.cpp, LM Studio). Configured only by environment, never by a request.
 */
export interface LocalAiServerConfig {
  baseUrl: string;
  apiKey: string;
  chatModel: string;
  visionModel: string;
  speechToTextModel: string | null;
  textToSpeechModel: string | null;
  textToSpeechVoice: string;
}

export function getLocalAiServerConfig(env: NodeJS.ProcessEnv = process.env): LocalAiServerConfig | null {
  const baseUrl = env.LOCAL_AI_BASE_URL?.trim().replace(/\/+$/, '');
  const chatModel = env.LOCAL_AI_MODEL?.trim();
  if (!baseUrl || !chatModel || !/^https?:\/\//i.test(baseUrl)) return null;
  return {
    baseUrl,
    apiKey: env.LOCAL_AI_API_KEY?.trim() || 'local',
    chatModel,
    visionModel: env.LOCAL_AI_VISION_MODEL?.trim() || chatModel,
    speechToTextModel: env.LOCAL_AI_STT_MODEL?.trim() || null,
    textToSpeechModel: env.LOCAL_AI_TTS_MODEL?.trim() || null,
    textToSpeechVoice: env.LOCAL_AI_TTS_VOICE?.trim() || 'default',
  };
}
