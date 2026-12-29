import Anthropic from '@anthropic-ai/sdk';
import {
  AiServiceError,
  jsonInstruction,
  type AgentConversation,
  type AgentStart,
  type AgentToolResult,
  type AgentTurn,
  type AiTransport,
  type StructuredRequest,
} from './transport.ts';

type BetaParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
type BetaMessage = Anthropic.Beta.Messages.BetaMessage;
type BetaMessageParam = Anthropic.Beta.Messages.BetaMessageParam;
type BetaContentBlockParam = Anthropic.Beta.Messages.BetaContentBlockParam;

export interface ClaudeTransportOptions {
  apiKey: string;
  model: string;
  /** Injected in tests; otherwise one client for this key. */
  client?: Anthropic;
}

const MAX_TOKENS = 16_000;
const MIN_TIMEOUT_MS = 60_000;
const AGENT_STEP_TIMEOUT_MS = 90_000;

/** Models whose safety refusals the API can re-run on a fallback model inside the same call. */
const FALLBACK_MODELS = /^claude-(fable-5-[12]|opus-5(-[56])?|sonnet-5-[56])$/;
/** Models that accept `output_config.effort`. */
const EFFORT_MODELS = /^claude-(fable|mythos|opus-5|sonnet-5|haiku-5|opus-4-[5-8]|sonnet-4-6)/;

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

function toServiceError(err: unknown): AiServiceError {
  if (err instanceof AiServiceError) return err;
  if (err instanceof Anthropic.AuthenticationError) return new AiServiceError('Claude: کلید پذیرفته نشد.', 401);
  if (err instanceof Anthropic.PermissionDeniedError) return new AiServiceError('Claude: این کلید به این مدل دسترسی ندارد.', 403);
  if (err instanceof Anthropic.RateLimitError) return new AiServiceError('Claude: سقف استفاده حساب پر شده است.', 429);
  if (err instanceof Anthropic.NotFoundError) return new AiServiceError('Claude: این مدل در حساب شما پیدا نشد.', 404);
  if (err instanceof Anthropic.APIConnectionTimeoutError) return new AiServiceError('TIMEOUT_Claude');
  if (err instanceof Anthropic.APIError) return new AiServiceError(`Claude ${err.status ?? ''}`.trim(), err.status);
  return new AiServiceError('Claude: ارتباط برقرار نشد.');
}

/** Claude through the official SDK, with the person's own key. */
export class ClaudeTransport implements AiTransport {
  readonly label = 'Claude';
  readonly modelId: string;
  private readonly client: Anthropic;

  constructor(options: ClaudeTransportOptions) {
    this.modelId = options.model;
    this.client = options.client ?? new Anthropic({ apiKey: options.apiKey, maxRetries: 1 });
  }

  private async create(
    params: Pick<BetaParams, 'system' | 'messages' | 'tools'>,
    effort: 'low' | 'medium',
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<BetaMessage> {
    const request: BetaParams = {
      model: this.modelId,
      max_tokens: MAX_TOKENS,
      ...params,
      ...(EFFORT_MODELS.test(this.modelId) ? { output_config: { effort } } : {}),
      // A request declined by a safety classifier is re-run on a fallback model in the same call.
      ...(FALLBACK_MODELS.test(this.modelId)
        ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }
        : {}),
    };
    let message: BetaMessage;
    try {
      message = await this.client.beta.messages.create(request, { timeout: timeoutMs, signal });
    } catch (err) {
      throw toServiceError(err);
    }
    if (message.stop_reason === 'refusal') throw new AiServiceError('Claude: این درخواست پاسخ داده نشد.');
    if (message.stop_reason === 'max_tokens') throw new AiServiceError('Claude: پاسخ ناتمام ماند.');
    return message;
  }

  private static text(message: BetaMessage): string {
    return message.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('')
      .trim();
  }

  async generateJson(request: StructuredRequest): Promise<string> {
    // Pictures and documents go before the text that asks about them.
    const media: BetaContentBlockParam[] = [];
    const texts: BetaContentBlockParam[] = [];
    for (const part of request.parts) {
      if (part.type === 'text') {
        texts.push({ type: 'text', text: part.text });
      } else if (part.type === 'document') {
        media.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: part.data } });
      } else if (IMAGE_TYPES.has(part.mimeType)) {
        media.push({
          type: 'image',
          source: { type: 'base64', media_type: part.mimeType as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp', data: part.data },
        });
      } else {
        throw new AiServiceError('Claude: این نوع تصویر پشتیبانی نمی‌شود؛ JPEG یا PNG بفرستید.');
      }
    }
    const message = await this.create(
      {
        system: jsonInstruction(request.system, request.schema),
        messages: [{ role: 'user', content: [...media, ...texts] }],
      },
      request.timeoutMs <= 15_000 ? 'low' : 'medium',
      Math.max(request.timeoutMs, MIN_TIMEOUT_MS)
    );
    const text = ClaudeTransport.text(message);
    if (!text) throw new AiServiceError('EMPTY_RESPONSE_Claude');
    return text;
  }

  startAgent(start: AgentStart): AgentConversation {
    const messages: BetaMessageParam[] = [{ role: 'user', content: start.userText }];
    const tools = start.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters as Anthropic.Beta.Messages.BetaTool['input_schema'],
    }));
    return {
      send: async (results?: AgentToolResult[]): Promise<AgentTurn> => {
        if (results && results.length > 0) {
          messages.push({
            role: 'user',
            content: results.map((result) => ({
              type: 'tool_result' as const,
              tool_use_id: result.callId,
              content: result.result,
            })),
          });
        }
        const message = await this.create(
          { system: start.system, messages, ...(tools.length > 0 ? { tools } : {}) },
          'medium',
          AGENT_STEP_TIMEOUT_MS,
          start.signal
        );
        // The whole content goes back unchanged, thinking blocks included.
        messages.push({ role: 'assistant', content: message.content as BetaContentBlockParam[] });
        const calls =
          message.stop_reason === 'tool_use'
            ? message.content.flatMap((block) =>
                block.type === 'tool_use'
                  ? [{ id: block.id, name: block.name, args: (block.input ?? {}) as Record<string, unknown> }]
                  : []
              )
            : [];
        return { text: ClaudeTransport.text(message), calls };
      },
    };
  }

  async listModels(): Promise<string[]> {
    const ids: string[] = [];
    try {
      for await (const model of this.client.models.list()) {
        ids.push(model.id);
        if (ids.length >= 200) break;
      }
    } catch (err) {
      throw toServiceError(err);
    }
    return ids.sort((a, b) => a.localeCompare(b));
  }
}
