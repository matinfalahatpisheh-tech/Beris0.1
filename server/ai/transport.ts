/**
 * One way to talk to a model, so the prompts and the checks around them are written once
 * whatever program on the computer is running the model.
 */
export type AiPart =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface StructuredRequest {
  system: string;
  parts: AiPart[];
  /** JSON Schema of the answer. The server is asked to keep to it; the caller still validates. */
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

/**
 * One conversation with tools: the first `send()` asks, later ones return tool results.
 * With `answerNow` the model is given no tools and is asked to answer from what it already has.
 */
export interface AgentConversation {
  send(results?: AgentToolResult[], options?: { answerNow?: boolean }): Promise<AgentTurn>;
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
  transcribe?(audioBase64: string, mimeType: string, lang: 'fa' | 'en'): Promise<string>;
  /** Base64 WAV, or null when nothing was produced. */
  speak?(text: string, lang: 'fa' | 'en'): Promise<string | null>;
}

/** A failed call to the model: a status for the caller, and a message safe to log. */
export class AiServiceError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'AiServiceError';
    this.status = status;
  }
}

/** Work no installed model can do. The message is Persian and meant for the person. */
export class AiAbilityMissingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiAbilityMissingError';
  }
}

/** Removes the server's key, and anything key-shaped, from text that came back before it is logged. */
export function redactSecrets(text: string, secrets: string[] = []): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 8) out = out.split(secret).join('[redacted]');
  }
  return out.replace(/\bsk-[A-Za-z0-9_-]{12,}/g, '[redacted]').slice(0, 200);
}

export function jsonInstruction(system: string, schema: unknown): string {
  return (
    `${system}\n\nReturn exactly one JSON object and nothing else: no text before or after it, no code fence.` +
    (schema ? `\nThe object must match this JSON Schema:\n${JSON.stringify(schema)}` : '')
  );
}
