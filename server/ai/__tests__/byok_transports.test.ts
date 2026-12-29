import { describe, expect, it, vi } from 'vitest';
import { ClaudeTransport } from '../claudeTransport.ts';
import { OpenAiCompatibleTransport } from '../openAiCompatible.ts';
import { fromGeminiRequest } from '../transport.ts';

const KEY = 'sk-test-FAKE-0000000000000000wxyz';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function openAi(fetchImpl: typeof fetch) {
  return new OpenAiCompatibleTransport({
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: KEY,
    model: 'model-a',
    fetchImpl,
  });
}

describe('fromGeminiRequest', () => {
  it('reads the instruction, text, picture and schema out of the request the prompts build', () => {
    const neutral = fromGeminiRequest(
      {
        model: 'm',
        system_instruction: 'SYS',
        input: [
          { type: 'image', data: 'AAAA', mime_type: 'image/png' },
          { type: 'document', data: 'BBBB', mime_type: 'application/pdf' },
          { type: 'text', text: 'hello' },
        ],
        response_format: { type: 'text', mime_type: 'application/json', schema: { type: 'object' } },
      },
      9000
    );
    expect(neutral).toEqual({
      system: 'SYS',
      parts: [
        { type: 'image', data: 'AAAA', mimeType: 'image/png' },
        { type: 'document', data: 'BBBB', mimeType: 'application/pdf' },
        { type: 'text', text: 'hello' },
      ],
      schema: { type: 'object' },
      timeoutMs: 9000,
    });
    expect(fromGeminiRequest({ model: 'm', input: 'plain' }, 1).parts).toEqual([{ type: 'text', text: 'plain' }]);
  });
});

describe('OpenAI-compatible transport (OpenAI, Grok, the local server)', () => {
  it('asks for JSON with the schema, sends a picture as a data URL, and returns the text', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ choices: [{ message: { content: '{"a":1}' } }] }));
    const out = await openAi(fetchImpl as unknown as typeof fetch).generateJson({
      system: 'SYS',
      parts: [
        { type: 'image', data: 'AAAA', mimeType: 'image/png' },
        { type: 'text', text: 'read it' },
      ],
      schema: { type: 'object', properties: { a: { type: 'integer' } } },
      timeoutMs: 5000,
    });
    expect(out).toBe('{"a":1}');
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('model-a');
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[0].content).toContain('SYS');
    expect(body.messages[0].content).toContain('"integer"');
    expect(body.messages[1].content).toEqual([
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
      { type: 'text', text: 'read it' },
    ]);
  });

  it('reports a rejected key with its status and never repeats the key', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: { message: `Incorrect API key provided: ${KEY}` } }, 401));
    const err = await openAi(fetchImpl as unknown as typeof fetch)
      .generateJson({ system: 's', parts: [{ type: 'text', text: 't' }], timeoutMs: 5000 })
      .catch((e: unknown) => e as Error & { status?: number });
    expect((err as { status?: number }).status).toBe(401);
    expect(String((err as Error).message)).not.toContain(KEY);
  });

  it('refuses a PDF instead of sending something the service cannot read', async () => {
    const fetchImpl = vi.fn();
    await expect(
      openAi(fetchImpl as unknown as typeof fetch).generateJson({
        system: 's',
        parts: [{ type: 'document', data: 'BBBB', mimeType: 'application/pdf' }],
        timeoutMs: 5000,
      })
    ).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('carries a tool call to the caller and the result back to the model', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          choices: [
            {
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'search_parties', arguments: '{"query":"علی"}' } }],
              },
            },
          ],
        })
      )
      .mockResolvedValueOnce(jsonResponse({ choices: [{ message: { role: 'assistant', content: 'پاسخ' } }] }));
    const chat = openAi(fetchImpl as unknown as typeof fetch).startAgent({
      system: 'SYS',
      userText: 'سلام',
      tools: [{ name: 'search_parties', description: 'd', parameters: { type: 'object', properties: {} } }],
    });
    const first = await chat.send();
    expect(first.calls).toEqual([{ id: 'call_1', name: 'search_parties', args: { query: 'علی' } }]);
    const second = await chat.send([{ callId: 'call_1', name: 'search_parties', result: '{"rows":[]}' }]);
    expect(second).toEqual({ text: 'پاسخ', calls: [] });
    const body = JSON.parse(String((fetchImpl.mock.calls[1] as unknown as [string, RequestInit])[1].body));
    expect(body.tools[0]).toEqual({
      type: 'function',
      function: { name: 'search_parties', description: 'd', parameters: { type: 'object', properties: {} } },
    });
    expect(body.messages.at(-1)).toEqual({ role: 'tool', tool_call_id: 'call_1', content: '{"rows":[]}' });
    expect(body.messages.at(-2).tool_calls[0].id).toBe('call_1');
  });

  it('lists the models of the account', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ data: [{ id: 'model-b' }, { id: 'model-a' }] }));
    expect(await openAi(fetchImpl as unknown as typeof fetch).listModels()).toEqual(['model-a', 'model-b']);
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe('https://api.openai.com/v1/models');
  });
});

describe('Claude transport', () => {
  function claude(create: (...args: unknown[]) => unknown) {
    const client = { messages: { create }, beta: { messages: { create } }, models: { list: vi.fn() } };
    return new ClaudeTransport({ apiKey: KEY, model: 'claude-opus-5-6', client: client as never });
  }

  it('sends the picture before the text and returns the text blocks', async () => {
    const create = vi.fn(async () => ({
      stop_reason: 'end_turn',
      content: [
        { type: 'thinking', thinking: '' },
        { type: 'text', text: '{"a":1}' },
      ],
    }));
    const out = await claude(create).generateJson({
      system: 'SYS',
      parts: [
        { type: 'text', text: 'read it' },
        { type: 'image', data: 'AAAA', mimeType: 'image/png' },
      ],
      schema: { type: 'object' },
      timeoutMs: 5000,
    });
    expect(out).toBe('{"a":1}');
    const params = (create.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(params.model).toBe('claude-opus-5-6');
    expect(String(params.system)).toContain('SYS');
    expect(params).not.toHaveProperty('temperature');
    const content = (params.messages as Array<{ content: Array<Record<string, unknown>> }>)[0].content;
    expect(content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } });
    expect(content[1]).toEqual({ type: 'text', text: 'read it' });
  });

  it('treats a refusal as a failure instead of handing back an empty answer', async () => {
    const create = vi.fn(async () => ({ stop_reason: 'refusal', content: [] }));
    await expect(
      claude(create).generateJson({ system: 's', parts: [{ type: 'text', text: 't' }], timeoutMs: 5000 })
    ).rejects.toThrow();
  });

  it('carries a tool call to the caller and the result back to the model', async () => {
    const toolUse = { type: 'tool_use', id: 'toolu_1', name: 'search_parties', input: { query: 'علی' } };
    const create = vi
      .fn()
      .mockResolvedValueOnce({ stop_reason: 'tool_use', content: [toolUse] })
      .mockResolvedValueOnce({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'پاسخ' }] });
    const chat = claude(create).startAgent({
      system: 'SYS',
      userText: 'سلام',
      tools: [{ name: 'search_parties', description: 'd', parameters: { type: 'object', properties: {} } }],
    });
    expect((await chat.send()).calls).toEqual([{ id: 'toolu_1', name: 'search_parties', args: { query: 'علی' } }]);
    expect(await chat.send([{ callId: 'toolu_1', name: 'search_parties', result: '{"rows":[]}' }])).toEqual({
      text: 'پاسخ',
      calls: [],
    });
    const params = (create.mock.calls[1] as unknown as [Record<string, unknown>])[0];
    expect((params.tools as Array<Record<string, unknown>>)[0]).toEqual({
      name: 'search_parties',
      description: 'd',
      input_schema: { type: 'object', properties: {} },
    });
    const messages = params.messages as Array<{ role: string; content: unknown }>;
    expect(messages[1]).toEqual({ role: 'assistant', content: [toolUse] });
    expect(messages[2]).toEqual({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '{"rows":[]}' }],
    });
  });
});
