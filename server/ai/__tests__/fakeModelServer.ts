import http from 'node:http';

export interface SeenRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  json: Record<string, unknown> | null;
}

export type FakeAnswer = { status?: number; json?: unknown; bytes?: Buffer; type?: string; headers?: Record<string, string> };

/** A stand-in for a model server on this computer: it answers what the test tells it to and remembers what it was asked. */
export async function startFakeModelServer(answer: (request: SeenRequest) => FakeAnswer | undefined | Promise<FakeAnswer | undefined>) {
  const seen: SeenRequest[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(body.toString('utf8')) as Record<string, unknown>;
    } catch {
      // Not every request carries JSON.
    }
    const request: SeenRequest = { method: req.method ?? '', path: req.url ?? '', headers: req.headers, body, json };
    seen.push(request);
    const out = (await answer(request)) ?? { status: 404, json: { error: 'not found' } };
    const payload = out.bytes ?? Buffer.from(JSON.stringify(out.json ?? {}));
    res.writeHead(out.status ?? 200, { 'Content-Type': out.type ?? 'application/json', ...(out.headers ?? {}) });
    res.end(payload);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = address && typeof address !== 'string' ? address.port : 0;
  return {
    root: `http://127.0.0.1:${port}`,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    port,
    seen,
    chats: () => seen.filter((request) => request.path === '/v1/chat/completions'),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export type FakeModelServer = Awaited<ReturnType<typeof startFakeModelServer>>;

/** What Ollama answers about the models it holds. */
export function ollamaAnswers(models: Record<string, { capabilities: string[]; remote?: boolean }>) {
  return (request: SeenRequest): FakeAnswer | undefined => {
    if (request.path === '/api/version') return { json: { version: '0.40.26' } };
    if (request.path === '/v1/models') return { json: { data: Object.keys(models).map((id) => ({ id, object: 'model' })) } };
    if (request.path === '/api/show') {
      const model = models[String(request.json?.model)];
      if (!model) return { status: 404, json: { error: 'model not found' } };
      return { json: { capabilities: model.capabilities, ...(model.remote ? { remote_model: 'x', remote_host: 'https://ollama.com' } : {}) } };
    }
    return undefined;
  };
}

export const chatAnswer = (content: string, toolCalls?: Array<{ id: string; name: string; args: unknown }>): FakeAnswer => ({
  json: {
    choices: [
      {
        message: {
          role: 'assistant',
          content,
          ...(toolCalls
            ? { tool_calls: toolCalls.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } })) }
            : {}),
        },
      },
    ],
  },
});
