import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LocalAiAddress } from '../localModels.ts';
import { cancelModelDownload, modelDownloadState, startModelDownload } from '../modelDownload.ts';
import { type FakeModelServer, startFakeModelServer } from './fakeModelServer.ts';
import http from 'node:http';

const servers: FakeModelServer[] = [];
const raw: http.Server[] = [];
afterEach(async () => {
  cancelModelDownload();
  await Promise.all(servers.splice(0).map((server) => server.close()));
  for (const server of raw.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});
const lines = (...events: object[]) => ({ bytes: Buffer.from(events.map((event) => JSON.stringify(event)).join('\n') + '\n'), type: 'application/x-ndjson' });
const at = (id: LocalAiAddress['id'], baseUrl: string): LocalAiAddress => ({ id, label: id, baseUrl, apiKey: 'local' });
const settled = () => vi.waitFor(() => expect(modelDownloadState().status).not.toBe('running'), { timeout: 5_000 });

describe('downloading the models', () => {
  it('asks the runner itself to pull, then makes the version with the longer context', async () => {
    const server = await startFakeModelServer((request) =>
      request.path === '/api/pull'
        ? lines({ status: 'pulling manifest' }, { status: 'pulling a', digest: 'a', total: 100, completed: 40 }, { status: 'pulling a', digest: 'a', total: 100, completed: 100 }, { status: 'pulling b', digest: 'b', total: 50, completed: 50 }, { status: 'success' })
        : lines({ status: 'success' })
    );
    servers.push(server);
    expect(startModelDownload([{ role: 'chat', id: 'qwen3.5:9b', sizeGb: 6.6, address: at('ollama', server.baseUrl), contextTokens: 32768 }])).toBe(true);
    await settled();
    const state = modelDownloadState();
    expect(state).toMatchObject({ status: 'done', items: [{ id: 'qwen3.5:9b', status: 'done', completedBytes: 150, totalBytes: 150 }] });
    expect(server.seen.map((request) => [request.path, request.json])).toEqual([
      ['/api/pull', { model: 'qwen3.5:9b', stream: true }],
      ['/api/create', { model: 'beris-qwen3.5:9b', from: 'qwen3.5:9b', parameters: { num_ctx: 32768 }, stream: true }],
    ]);
    expect(JSON.stringify(state)).not.toContain('127.0.0.1');
  });

  it('reports a failure in words and can be tried again', async () => {
    let full = true;
    const server = await startFakeModelServer(() => (full ? lines({ status: 'pulling' }, { error: 'write: no space left on device' }) : lines({ status: 'success' })));
    servers.push(server);
    const item = { role: 'speak' as const, id: 'beris-speak-fa', sizeGb: 0.07, address: at('speech', server.baseUrl) };
    startModelDownload([item]);
    await settled();
    expect(modelDownloadState().status).toBe('failed');
    expect(modelDownloadState().error).toContain('فضا');
    full = false;
    startModelDownload([item]);
    await settled();
    expect(modelDownloadState()).toMatchObject({ status: 'done', error: null });
  });

  it('does not take a stream that just stops for a finished download', async () => {
    const server = await startFakeModelServer(() => lines({ status: 'pulling', digest: 'a', total: 100, completed: 40 }));
    servers.push(server);
    startModelDownload([{ role: 'chat', id: 'm', sizeGb: 1, address: at('ollama', server.baseUrl), contextTokens: 1 }]);
    await settled();
    expect(modelDownloadState().status).toBe('failed');
    expect(server.seen.map((request) => request.path)).toEqual(['/api/pull']);
  });

  it('runs one at a time and stops when cancelled', async () => {
    let closed = false;
    const slow = http.createServer((_req, res) => {
      res.writeHead(200);
      res.write(`${JSON.stringify({ status: 'pulling', digest: 'a', total: 100, completed: 10 })}\n`);
      res.on('close', () => {
        closed = true;
      });
    });
    raw.push(slow);
    await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', () => resolve()));
    const item = { role: 'chat' as const, id: 'm', sizeGb: 1, address: at('ollama', `http://127.0.0.1:${(slow.address() as { port: number }).port}/v1`), contextTokens: 1 };
    expect(startModelDownload([item])).toBe(true);
    await vi.waitFor(() => expect(modelDownloadState().items[0].completedBytes).toBe(10));
    expect(startModelDownload([item])).toBe(false);
    cancelModelDownload();
    expect(modelDownloadState().status).toBe('cancelled');
    await vi.waitFor(() => expect(closed).toBe(true));
    expect(modelDownloadState().status).toBe('cancelled');
  });
});
