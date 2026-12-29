import express from 'express';
import http from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPersistedSessionToken, setSessionDatabase } from '../../auth.ts';
import { db as appDb, initDatabase } from '../../db.ts';
import { registerAiAccountRoutes } from '../aiAccount.ts';

const KEY = 'sk-test-FAKE-0000000000000000wxyz';
const realFetch = globalThis.fetch;

/** Lets the test reach its own server while standing in for the outside AI service. */
function stubVendor(models: (authorization: string) => Response) {
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
    if (url === 'https://api.openai.com/v1/models') {
      return Promise.resolve(models(String((init?.headers as Record<string, string>)?.Authorization ?? '')));
    }
    return Promise.reject(new Error(`unexpected outside call: ${url}`));
  });
}

describe('personal AI account routes', () => {
  let server: http.Server;
  let baseUrl = '';
  let first = '';
  let second = '';

  beforeAll(async () => {
    vi.stubEnv('AI_KEYS_SECRET', 'route-test-secret-0123456789abcdef0123');
    initDatabase();
    setSessionDatabase(appDb);
    const users = appDb
      .prepare("SELECT id, name, role FROM users WHERE business_id = 'biz_bahar' ORDER BY id LIMIT 2")
      .all() as Array<{ id: string; name: string; role: never }>;
    expect(users.length).toBe(2);
    [first, second] = users.map(
      (user) =>
        createPersistedSessionToken(appDb, { userId: user.id, businessId: 'biz_bahar', name: user.name, role: user.role }).token
    );
    const app = express();
    app.use(express.json());
    registerAiAccountRoutes(app);
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr !== 'string') baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  afterAll(async () => {
    appDb.prepare("DELETE FROM user_ai_credentials WHERE business_id = 'biz_bahar'").run();
    vi.unstubAllEnvs();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const call = (token: string | null, method: string, path: string, body?: unknown) =>
    realFetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

  it('needs a signed-in person', async () => {
    expect((await call(null, 'GET', '/api/ai/account')).status).toBe(401);
    expect((await call(null, 'PUT', '/api/ai/account', { vendor: 'openai', apiKey: KEY, model: 'model-a' })).status).toBe(401);
  });

  it('does not save a key the service rejects', async () => {
    stubVendor(() => new Response(JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}` } }), { status: 401 }));
    const res = await call(first, 'PUT', '/api/ai/account', { vendor: 'openai', apiKey: KEY, model: 'model-a' });
    const text = await res.text();
    expect(res.status).toBe(400);
    expect(text).toContain('کلید پذیرفته نشد');
    expect(text).not.toContain(KEY);
    const after = (await (await call(first, 'GET', '/api/ai/account')).json()) as { aiAccount: { personal: unknown } };
    expect(after.aiAccount.personal).toBeNull();
  });

  it('saves an accepted key for its owner only and never sends it back', async () => {
    const seen: string[] = [];
    stubVendor((authorization) => {
      seen.push(authorization);
      return new Response(JSON.stringify({ data: [{ id: 'model-a' }, { id: 'model-b' }] }), { status: 200 });
    });
    const listed = await call(first, 'POST', '/api/ai/account/models', { vendor: 'openai', apiKey: KEY });
    expect(((await listed.json()) as { models: string[] }).models).toEqual(['model-a', 'model-b']);

    const saved = await call(first, 'PUT', '/api/ai/account', { vendor: 'openai', apiKey: KEY, model: 'model-b' });
    const savedText = await saved.text();
    expect(saved.status).toBe(200);
    expect(savedText).not.toContain(KEY);
    expect(JSON.parse(savedText).aiAccount.personal).toMatchObject({ vendor: 'openai', model: 'model-b', keyLast4: 'wxyz', enabled: true });
    expect(seen.every((authorization) => authorization === `Bearer ${KEY}`)).toBe(true);

    const mine = await (await call(first, 'GET', '/api/ai/account')).text();
    expect(mine).not.toContain(KEY);
    const theirs = (await (await call(second, 'GET', '/api/ai/account')).json()) as { aiAccount: { personal: unknown } };
    expect(theirs.aiAccount.personal).toBeNull();

    // The other person cannot list models with the first person's saved key.
    const borrowed = await call(second, 'POST', '/api/ai/account/models', { vendor: 'openai' });
    expect(borrowed.status).toBe(400);

    const stored = JSON.stringify(appDb.prepare("SELECT * FROM user_ai_credentials WHERE business_id = 'biz_bahar'").all());
    expect(stored).not.toContain(KEY);
  });

  it('can be switched off and removed by its owner', async () => {
    const off = (await (await call(first, 'PATCH', '/api/ai/account', { enabled: false })).json()) as {
      aiAccount: { personal: { enabled: boolean } };
    };
    expect(off.aiAccount.personal.enabled).toBe(false);
    expect((await call(second, 'PATCH', '/api/ai/account', { enabled: true })).status).toBe(404);
    const gone = (await (await call(first, 'DELETE', '/api/ai/account')).json()) as { aiAccount: { personal: unknown } };
    expect(gone.aiAccount.personal).toBeNull();
  });
});
