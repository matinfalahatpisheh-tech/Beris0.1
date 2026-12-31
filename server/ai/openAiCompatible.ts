import type { LocalAiEndpoint } from './localModels.ts';
import {
  AiAbilityMissingError,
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
  chat: LocalAiEndpoint | null;
  vision: LocalAiEndpoint | null;
  hear: LocalAiEndpoint | null;
  speak: LocalAiEndpoint | null;
  speakVoice?: string;
}

/** The first question after a quiet spell also waits for the model to be loaded from disk. */
const AGENT_STEP_TIMEOUT_MS = 120_000;
const AUDIO_TIMEOUT_MS = 120_000;

type ChatMessage = Record<string, unknown>;

interface ChatCompletion {
  choices?: Array<{
    finish_reason?: string;
    message?: {
      content?: string | null;
      tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string | Record<string, unknown> } }>;
    };
  }>;
}

function parseArgs(raw: string | Record<string, unknown> | undefined): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === 'object') return Array.isArray(raw) ? {} : raw;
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

/** Local servers turn a schema into a grammar, and a length limit into thousands of rules. The answer is cut by the caller. */
function withoutLengthLimits(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(withoutLengthLimits);
  if (!schema || typeof schema !== 'object') return schema;
  return Object.fromEntries(
    Object.entries(schema)
      .filter(([key, value]) => !(key === 'maxLength' && typeof value === 'number'))
      .map(([key, value]) => [key, withoutLengthLimits(value)])
  );
}

/** Some models write their reasoning into the answer itself. */
function withoutThinking(text: string): string {
  return text.replace(/^\s*<think>[\s\S]*?<\/think>/i, '').trim();
}

/**
 * Talks to the programs that run models on the business's own computer (Ollama, LM Studio,
 * llama.cpp, vLLM, the Beris speech server): they all speak the OpenAI HTTP API.
 */
export class OpenAiCompatibleTransport implements AiTransport {
  readonly label: string;
  readonly modelId: string;
  private readonly options: OpenAiCompatibleOptions;

  constructor(options: OpenAiCompatibleOptions) {
    this.options = options;
    this.label = options.label;
    this.modelId = (options.chat ?? options.vision ?? options.hear ?? options.speak)?.model ?? '';
    const { hear, speak } = options;
    if (hear) this.transcribe = (audio, mimeType, lang) => this.transcribeAudio(hear, audio, mimeType, lang);
    if (speak) this.speak = (text) => this.synthesize(speak, text);
  }

  transcribe?: AiTransport['transcribe'];
  speak?: AiTransport['speak'];

  private async call(endpoint: LocalAiEndpoint, path: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal): Promise<Response> {
    const timeout = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await fetch(`${endpoint.baseUrl}${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${endpoint.apiKey}`, ...(init.headers as Record<string, string> | undefined) },
        // Business data goes to the address Beris chose and nowhere that address points to.
        redirect: 'error',
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
    } catch (err) {
      if (timeout.aborted) throw new AiServiceError(`TIMEOUT_${endpoint.model}`);
      const reason = err instanceof Error ? err.message : String(err ?? '');
      throw new AiServiceError(`UNREACHABLE_${endpoint.model}: ${redactSecrets(reason, [endpoint.apiKey])}`);
    }
    if (!response.ok) {
      let detail = '';
      try {
        const body = (await response.json()) as { error?: { message?: string } | string };
        detail = typeof body.error === 'string' ? body.error : (body.error?.message ?? '');
      } catch {
        // A body that is not JSON carries nothing worth logging.
      }
      throw new AiServiceError(
        `${endpoint.model} ${response.status}${detail ? `: ${redactSecrets(detail, [endpoint.apiKey])}` : ''}`,
        response.status
      );
    }
    return response;
  }

  private async chat(endpoint: LocalAiEndpoint, body: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<ChatCompletion> {
    const response = await this.call(
      endpoint,
      '/chat/completions',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: endpoint.model,
          temperature: 0,
          // Thinking models would spend a minute before a one-line answer. Only Ollama is known to take 'none'.
          ...(endpoint.isOllama ? { reasoning_effort: 'none' } : {}),
          ...body,
        }),
      },
      timeoutMs,
      signal
    );
    return (await response.json()) as ChatCompletion;
  }

  async generateJson(request: StructuredRequest): Promise<string> {
    const hasImage = request.parts.some((part) => part.type === 'image');
    const endpoint = hasImage ? this.options.vision : this.options.chat;
    if (!endpoint) {
      throw new AiAbilityMissingError(
        hasImage
          ? 'مدلی که عکس را بخواند نصب نیست. در تنظیمات، بخش هوش مصنوعی، یک مدل با توانایی دیدن عکس انتخاب کنید.'
          : 'مدل گفت‌وگو نصب نیست. در تنظیمات، بخش هوش مصنوعی، راه وصل کردن آن آمده است.'
      );
    }
    const content = hasImage
      ? request.parts.map((part) =>
          part.type === 'text'
            ? { type: 'text', text: part.text }
            : { type: 'image_url', image_url: { url: `data:${part.mimeType};base64,${part.data}` } }
        )
      : request.parts.map((part) => (part.type === 'text' ? part.text : '')).join('\n');
    const messages = [
      { role: 'system', content: jsonInstruction(request.system, request.schema) },
      { role: 'user', content },
    ];
    const deadline = Date.now() + request.timeoutMs;
    let completion: ChatCompletion;
    try {
      completion = await this.chat(
        endpoint,
        {
          messages,
          response_format:
            request.schema === undefined
              ? { type: 'json_object' }
              : { type: 'json_schema', json_schema: { name: 'answer', schema: withoutLengthLimits(request.schema) } },
        },
        request.timeoutMs
      );
    } catch (err) {
      // A server that cannot hold the model to a schema still gets the schema in the instruction.
      if (!(err instanceof AiServiceError) || (err.status !== 400 && err.status !== 422)) throw err;
      completion = await this.chat(endpoint, { messages }, Math.max(1_000, deadline - Date.now()));
    }
    // A cut answer can still be read as JSON, with rows missing and nothing to show for it.
    if (completion.choices?.[0]?.finish_reason === 'length') throw new AiServiceError(`CUT_OFF_${endpoint.model}`);
    const text = withoutThinking(completion.choices?.[0]?.message?.content ?? '');
    if (!text) throw new AiServiceError(`EMPTY_RESPONSE_${endpoint.model}`);
    return text;
  }

  startAgent(start: AgentStart): AgentConversation {
    const endpoint = this.options.chat;
    if (!endpoint) throw new AiAbilityMissingError('مدل گفت‌وگو نصب نیست.');
    const messages: ChatMessage[] = [
      { role: 'system', content: start.system },
      { role: 'user', content: start.userText },
    ];
    const tools = start.tools.map((tool) => ({
      type: 'function',
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    }));
    return {
      send: async (results?: AgentToolResult[], options: { answerNow?: boolean } = {}): Promise<AgentTurn> => {
        for (const result of results ?? []) {
          messages.push({ role: 'tool', tool_call_id: result.callId, content: result.result });
        }
        if (options.answerNow) {
          messages.push({ role: 'user', content: 'دیگر ابزاری صدا نزن. با همین نتیجه‌هایی که گرفته‌ای، جواب کاربر را کوتاه و روشن بنویس؛ اگر داده کافی نیست همین را بگو.' });
        }
        const completion = await this.chat(
          endpoint,
          { messages, ...(tools.length > 0 && !options.answerNow ? { tools } : {}) },
          AGENT_STEP_TIMEOUT_MS,
          start.signal
        );
        const message = completion.choices?.[0]?.message ?? {};
        const turn = messages.length;
        const calls = (options.answerNow ? [] : message.tool_calls ?? []).map((call, index) => ({
          id: call.id || `call_${turn}_${index}`,
          name: call.function?.name ?? 'unknown',
          args: parseArgs(call.function?.arguments),
        }));
        messages.push({
          role: 'assistant',
          content: message.content ?? '',
          ...(calls.length > 0
            ? { tool_calls: calls.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } })) }
            : {}),
        });
        return { text: withoutThinking(message.content ?? ''), calls };
      },
    };
  }

  private async transcribeAudio(endpoint: LocalAiEndpoint, audioBase64: string, mimeType: string, lang: 'fa' | 'en'): Promise<string> {
    const form = new FormData();
    form.append('file', new Blob([Buffer.from(audioBase64, 'base64')], { type: mimeType }), audioFileName(mimeType));
    form.append('model', endpoint.model);
    form.append('language', lang);
    const response = await this.call(endpoint, '/audio/transcriptions', { method: 'POST', body: form }, AUDIO_TIMEOUT_MS);
    const body = (await response.json()) as { text?: unknown };
    return typeof body.text === 'string' ? body.text.trim() : '';
  }

  private async synthesize(endpoint: LocalAiEndpoint, text: string): Promise<string | null> {
    const response = await this.call(
      endpoint,
      '/audio/speech',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: endpoint.model,
          input: text,
          voice: this.options.speakVoice ?? 'default',
          response_format: 'wav',
        }),
      },
      AUDIO_TIMEOUT_MS
    );
    const audio = Buffer.from(await response.arrayBuffer());
    return audio.length > 0 ? audio.toString('base64') : null;
  }
}
