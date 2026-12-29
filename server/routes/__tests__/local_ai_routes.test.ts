import express from 'express';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { chatAnswer, type FakeModelServer, ollamaAnswers, startFakeModelServer } from '../../ai/__tests__/fakeModelServer.ts';
import { forgetLocalAi } from '../../ai/localModels.ts';
import { createPersistedSessionToken, setSessionDatabase } from '../../auth.ts';
import { db, initDatabase } from '../../db.ts';
import { registerLocalAiRoutes } from '../localAi.ts';

// Audit rows outlive a run, so every run has its own business.
const BIZ = `biz_local_ai_routes_${Date.now()}`;

describe('the AI card in Settings', () => {
  let server: http.Server;
  let model: FakeModelServer;
  let baseUrl = '';
  const tokens: Record<string, string> = {};

  beforeAll(async () => {
    const known = ollamaAnswers({
      'sees:9b': { capabilities: ['completion', 'tools', 'vision'] },
      'words:4b': { capabilities: ['completion', 'tools'] },
    });
    model = await startFakeModelServer((request) => (request.path === '/v1/chat/completions' ? chatAnswer('{"ok":true}') : known(request)));
    vi.stubEnv('LOCAL_AI_BASE_URL', model.baseUrl);
    forgetLocalAi();
    initDatabase();
    setSessionDatabase(db);
    db.prepare("INSERT OR IGNORE INTO businesses (id, name, trade_segment, owner_name, settings_json, created_at) VALUES (?, 'تست', 'general', 'مالک', '{\"language\":\"fa\"}', '2026-01-01')").run(BIZ);
    for (const role of ['owner', 'salesperson'] as const) {
      const id = `${BIZ}_${role}`;
      db.prepare("INSERT OR IGNORE INTO users (id, business_id, name, phone_or_email, role, password_hash, created_at) VALUES (?, ?, 'کاربر', ?, ?, 'x', '2026-01-01')").run(id, BIZ, id, role);
      tokens[role] = createPersistedSessionToken(db, { userId: id, businessId: BIZ, name: 'کاربر', role }).token;
    }
    const app = express();
    app.use(express.json());
    registerLocalAiRoutes(app);
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    forgetLocalAi();
    db.prepare('DELETE FROM users WHERE business_id = ?').run(BIZ);
    db.prepare('DELETE FROM businesses WHERE id = ?').run(BIZ);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await model.close();
  });

  const call = async (role: string | null, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(role ? { Authorization: `Bearer ${tokens[role]}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json()) as any };
  };

  it('needs a signed-in person, and only the owner chooses', async () => {
    expect((await call(null, 'GET', '/api/ai/local')).status).toBe(401);
    expect((await call('salesperson', 'GET', '/api/ai/local')).status).toBe(200);
    expect((await call('salesperson', 'PUT', '/api/ai/local', { chat: { server: 'env', model: 'words:4b' } })).status).toBe(403);
    expect((await call('salesperson', 'POST', '/api/ai/local/test')).status).toBe(403);
  });

  it('says what works, what is missing, and never shows an address', async () => {
    const { body } = await call('owner', 'GET', '/api/ai/local');
    expect(body.ai.connected).toBe(true);
    expect(body.ai.model).toBe('sees:9b');
    const abilities = Object.fromEntries(body.ai.abilities.map((ability: any) => [ability.id, [ability.ready, ability.missing]]));
    expect(abilities.chat).toEqual([true, null]);
    expect(abilities.photo).toEqual([true, null]);
    expect(abilities.hear).toEqual([false, 'hearing_model']);
    expect(abilities.speak).toEqual([false, 'speaking_model']);
    expect(JSON.stringify(body)).not.toContain('127.0.0.1');
  });

  it('keeps the owner\'s choice and records it; an address in the request changes nothing', async () => {
    const saved = await call('owner', 'PUT', '/api/ai/local', { chat: { server: 'env', model: 'words:4b', baseUrl: 'http://evil.example/v1' } });
    expect(saved.status).toBe(200);
    expect(saved.body.ai.model).toBe('words:4b');
    const settings = (db.prepare('SELECT settings_json AS s FROM businesses WHERE id = ?').get(BIZ) as { s: string }).s;
    expect(JSON.parse(settings)).toEqual({ language: 'fa', localAi: { chat: { server: 'env', model: 'words:4b' } } });
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE business_id = ? AND target_type = 'ai_settings'").get(BIZ)).toEqual({ n: 1 });
    expect((await call('owner', 'PUT', '/api/ai/local', { vision: { server: 'env', model: 'words:4b' } })).status).toBe(400);
    expect((await call('owner', 'PUT', '/api/ai/local', { chat: null })).body.ai.model).toBe('sees:9b');
  });

  it('checks the connection with a real question that carries no business data', async () => {
    const tested = await call('owner', 'POST', '/api/ai/local/test');
    expect(tested.body).toMatchObject({ ok: true, model: 'sees:9b' });
    expect(JSON.stringify(model.chats()[0].json)).not.toContain('تست');
  });
});
