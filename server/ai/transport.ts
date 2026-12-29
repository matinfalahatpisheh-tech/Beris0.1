/**
 * One vendor-neutral way to talk to a model, so the prompts and the checks around them are
 * written once and run the same on every service a person may connect.
 */
export type AiPart =
  | { type: 'text'; text: string }
  | { type: 'image' | 'document'; data: string; mimeType: string };

export interface StructuredRequest {
  system: string;
  parts: AiPart[];
  /** JSON Schema of the answer. It is described to the model; the caller still validates. */
  schema?: unknown;
  timeoutMs: number;
}

export interface AgentToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface AgentToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface AgentToolResult {
  callId: string;
  name: string;
  result: string;
}

export interface AgentTurn {
  text: string;
  calls: AgentToolCall[];
}

/** One conversation with tools: the first `send()` asks, later ones return tool results. */
export interface AgentConversation {
  send(results?: AgentToolResult[]): Promise<AgentTurn>;
}

export interface AgentStart {
  system: string;
  userText: string;
  tools: AgentToolDef[];
  signal?: AbortSignal;
}

export interface AiTransport {
  /** Shown to the person as the name of what answered. */
  readonly label: string;
  readonly modelId: string;
  generateJson(request: StructuredRequest): Promise<string>;
  startAgent(start: AgentStart): AgentConversation;
  listModels(): Promise<string[]>;
  transcribe?(audioBase64: string, mimeType: string, lang: 'fa' | 'en'): Promise<string>;
  /** Base64 WAV, or null when nothing was produced. */
  speak?(text: string, lang: 'fa' | 'en'): Promise<string | null>;
}

/** A failed call to an AI service: a status for the caller, and a message that never holds a key. */
export class AiServiceError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'AiServiceError';
    this.status = status;
  }
}

/** Removes anything key-shaped from text that came back from a service before it is shown or logged. */
export function redactSecrets(text: string, secrets: string[] = []): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 8) out = out.split(secret).join('[redacted]');
  }
  return out
    .replace(/\b(sk|xai|gsk|pk)-[A-Za-z0-9_-]{12,}/g, '[redacted]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[redacted]')
    .slice(0, 200);
}

export function jsonInstruction(system: string, schema: unknown): string {
  return (
    `${system}\n\nReturn exactly one JSON object and nothing else: no text before or after it, no code fence.` +
    (schema ? `\nThe object must match this JSON Schema:\n${JSON.stringify(schema)}` : '')
  );
}

interface GeminiShapedRequest {
  model?: unknown;
  system_instruction?: unknown;
  input?: unknown;
  response_format?: unknown;
}

/**
 * The prompts are written as requests for the Gemini Interactions API. This reads the same
 * instruction, parts and schema out of one, so another service can be asked the same thing.
 */
export function fromGeminiRequest(request: GeminiShapedRequest, timeoutMs: number): StructuredRequest {
  const input = request.input;
  const parts: AiPart[] = [];
  if (typeof input === 'string') {
    parts.push({ type: 'text', text: input });
  } else if (Array.isArray(input)) {
    for (const raw of input as Array<Record<string, unknown>>) {
      if (raw?.type === 'text' && typeof raw.text === 'string') {
        parts.push({ type: 'text', text: raw.text });
      } else if ((raw?.type === 'image' || raw?.type === 'document') && typeof raw.data === 'string') {
        parts.push({ type: raw.type, data: raw.data, mimeType: String(raw.mime_type ?? 'application/octet-stream') });
      }
    }
  }
  const schema = (request.response_format as { schema?: unknown } | undefined)?.schema;
  return {
    system: typeof request.system_instruction === 'string' ? request.system_instruction : '',
    parts,
    ...(schema !== undefined ? { schema } : {}),
    timeoutMs,
  };
}
