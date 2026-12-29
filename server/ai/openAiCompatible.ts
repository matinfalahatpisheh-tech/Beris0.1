import {
  AiServiceError,
  jsonInstruction,
  redactSecrets,
  type AgentConversation,
  type AgentStart,
  type AgentToolResult,
  type AgentTurn,
  type AiTransport,
  type StructuredRequest,
} from './transport.ts';

export interface OpenAiCompatibleOptions {
  label: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Model for pictures when it differs from the chat model (a local server often has two). */
  visionModel?: string;
  speechToTextModel?: string | null;
  textToSpeechModel?: string | null;
  textToSpeechVoice?: string;
  fetchImpl?: typeof fetch;
}

/** Thinking models and small local machines both need more time than a hosted fast model. */
const MIN_TIMEOUT_MS = 45_000;
const AGENT_STEP_TIMEOUT_MS = 60_000;

type ChatMessage = Record<string, unknown>;

interface ChatCompletion {
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
    };
  }>;
}

function parseArgs(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function audioFileName(mimeType: string): string {
  const ext = /webm/.test(mimeType) ? 'webm' : /ogg/.test(mimeType) ? 'ogg' : /mp4|m4a|aac/.test(mimeType) ? 'm4a' : /mpeg|mp3/.test(mimeType) ? 'mp3' : 'wav';
  return `command.${ext}`;
}

/**
 * Talks to any server that speaks the OpenAI HTTP API: OpenAI itself, xAI Grok, and the
 * business's own local server (Ollama, vLLM, llama.cpp, LM Studio).
 */
export class OpenAiCompatibleTransport implements AiTransport {
  readonly label: string;
  readonly modelId: string;
  private readonly options: OpenAiCompatibleOptions;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAiCompatibleOptions) {
    this.options = options;
    this.label = options.label;
    this.modelId = options.model;
    this.fetchImpl = options.fetchImpl ?? fetch;
    if (options.speechToTextModel) this.transcribe = this.transcribeAudio.bind(this);
    if (options.textToSpeechModel) this.speak = this.synthesize.bind(this);
  }

  transcribe?: AiTransport['transcribe'];
  speak?: AiTransport['speak'];

  private async call(path: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal): Promise<Response> {
    const timeout = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.options.baseUrl}${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${this.options.apiKey}`, ...(init.headers as Record<string, string> | undefined) },
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
    } catch (err) {
      if (timeout.aborted) throw new AiServiceError(`TIMEOUT_${this.label}`);
      const reason = err instanceof Error ? err.message : String(err ?? '');
      throw new AiServiceError(`${this.label}: ${redactSecrets(reason, [this.options.apiKey])}`);
    }
    if (!response.ok) {
      let detail = '';
      try {
        const body = (await response.json()) as { error?: { message?: string } | string };
        detail = typeof body.error === 'string' ? body.error : (body.error?.message ?? '');
      } catch {
        // A body that is not JSON carries nothing worth showing.
      }
      throw new AiServiceError(
        `${this.label} ${response.status}${detail ? `: ${redactSecrets(detail, [this.options.apiKey])}` : ''}`,
        response.status
      );
    }
    return response;
  }

  private async chat(body: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<ChatCompletion> {
    const response = await this.call(
      '/chat/completions',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
      timeoutMs,
      signal
    );
    return (await response.json()) as ChatCompletion;
  }

  async generateJson(request: StructuredRequest): Promise<string> {
    if (request.parts.some((part) => part.type === 'document')) {
      throw new AiServiceError(`${this.label}: این سرویس فایل PDF را مستقیم نمی‌خواند؛ عکس صفحه را بفرستید.`);
    }
    const hasImage = request.parts.some((part) => part.type === 'image');
    const content = request.parts.map((part) =>
      part.type === 'text'
        ? { type: 'text', text: part.text }
        : { type: 'image_url', image_url: { url: `data:${part.mimeType};base64,${part.data}` } }
    );
    const completion = await this.chat(
      {
        model: hasImage ? (this.options.visionModel ?? this.options.model) : this.options.model,
        messages: [
          { role: 'system', content: jsonInstruction(request.system, request.schema) },
          { role: 'user', content: hasImage ? content : request.parts.map((part) => (part.type === 'text' ? part.text : '')).join('\n') },
        ],
        response_format: { type: 'json_object' },
      },
      Math.max(request.timeoutMs, MIN_TIMEOUT_MS)
    );
    const text = completion.choices?.[0]?.message?.content ?? '';
    if (!text.trim()) throw new AiServiceError(`EMPTY_RESPONSE_${this.label}`);
    return text;
  }

  startAgent(start: AgentStart): AgentConversation {
    const messages: ChatMessage[] = [
      { role: 'system', content: start.system },
      { role: 'user', content: start.userText },
    ];
    const tools = start.tools.map((tool) => ({
      type: 'function',
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    }));
    return {
      send: async (results?: AgentToolResult[]): Promise<AgentTurn> => {
        for (const result of results ?? []) {
          messages.push({ role: 'tool', tool_call_id: result.callId, content: result.result });
        }
        const completion = await this.chat(
          { model: this.options.model, messages, ...(tools.length > 0 ? { tools } : {}) },
          AGENT_STEP_TIMEOUT_MS,
          start.signal
        );
        const message = completion.choices?.[0]?.message ?? {};
        messages.push({ role: 'assistant', ...message });
        return {
          text: (message.content ?? '').trim(),
          calls: (message.tool_calls ?? []).map((call, index) => ({
            id: call.id ?? `call_${index}`,
            name: call.function?.name ?? 'unknown',
            args: parseArgs(call.function?.arguments),
          })),
        };
      },
    };
  }

  async listModels(): Promise<string[]> {
    const response = await this.call('/models', { method: 'GET' }, 15_000);
    const body = (await response.json()) as { data?: Array<{ id?: unknown }> };
    return (body.data ?? [])
      .map((entry) => entry.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
      .sort((a, b) => a.localeCompare(b));
  }

  private async transcribeAudio(audioBase64: string, mimeType: string, lang: 'fa' | 'en'): Promise<string> {
    const form = new FormData();
    form.append('file', new Blob([Buffer.from(audioBase64, 'base64')], { type: mimeType }), audioFileName(mimeType));
    form.append('model', String(this.options.speechToTextModel));
    form.append('language', lang);
    const response = await this.call('/audio/transcriptions', { method: 'POST', body: form }, 30_000);
    const body = (await response.json()) as { text?: unknown };
    return typeof body.text === 'string' ? body.text.trim() : '';
  }

  private async synthesize(text: string): Promise<string | null> {
    const response = await this.call(
      '/audio/speech',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.options.textToSpeechModel,
          input: text,
          voice: this.options.textToSpeechVoice ?? 'alloy',
          response_format: 'wav',
        }),
      },
      30_000
    );
    const audio = Buffer.from(await response.arrayBuffer());
    return audio.length > 0 ? audio.toString('base64') : null;
  }
}
