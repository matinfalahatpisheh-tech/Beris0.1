import express from 'express';
import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type FakeModelServer, ollamaAnswers, startFakeModelServer } from '../../ai/__tests__/fakeModelServer.ts';
import type { Hardware } from '../../ai/hardware.ts';
import { forgetLocalAi } from '../../ai/localModels.ts';
import { createPersistedSessionToken, setSessionDatabase } from '../../auth.ts';
import { db, initDatabase } from '../../db.ts';
import { registerLocalAiRoutes } from '../localAi.ts';

const computer = vi.hoisted(() => ({ now: null as unknown }));
vi.mock('../../ai/hardware.ts', async (original) => ({ ...(await original<object>()), probeHardware: async () => computer.now }));

// Audit rows outlive a run, so every run has its own business.
const BIZ = `biz_local_ai_download_${Date.now()}`;
const STRONG: Hardware = { ramGb: 64, cpuCores: 16, freeDiskGb: 500, gpu: { name: 'NVIDIA GeForce RTX 4090', vramGb: 24 } };

describe('downloading the recommended models from Settings', () => {
  let server: http.Server;
  let runner: FakeModelServer;
  let baseUrl = '';
  const installed: Record<string, { capabilities: string[] }> = {};
  const tokens: Record<string, string> = {};
  const pulls = () => runner.seen.filter((request) => request.path === '/api/pull').map((request) => request.json?.model);

  beforeAll(async () => {
    runner = await startFakeModelServer((request) => {
      if (request.path === '/api/pull' || request.path === '/api/create') {
        installed[String(request.json?.model)] = { capabilities: ['completion', 'tools', 'vision'] };
        return { bytes: Buffer.from('{"status":"success"}\n') };
      }
      return ollamaAnswers(installed)(request);
    });
    initDatabase();
    setSessionDatabase(db);
    db.prepare("INSERT OR IGNORE INTO businesses (id, name, trade_segment, owner_name, settings_json, created_at) VALUES (?, 'تست', 'general', 'مالک', '{}', '2026-01-01')").run(BIZ);
    for (const role of ['owner', 'accountant'] as const) {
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

  beforeEach(() => {
    computer.now = STRONG;
    for (const key of Object.keys(installed)) delete installed[key];
    runner.seen.length = 0;
    vi.stubEnv('LOCAL_AI_BASE_URL', runner.baseUrl);
    forgetLocalAi();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    forgetLocalAi();
    db.prepare('DELETE FROM users WHERE business_id = ?').run(BIZ);
    db.prepare('DELETE FROM businesses WHERE id = ?').run(BIZ);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await runner.close();
  });

  const call = async (role: string | null, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(role ? { Authorization: `Bearer ${tokens[role]}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json()) as any };
  };

  it('is for the owner only, looking included', async () => {
    for (const [method, path] of [['GET', '/api/ai/local/models'], ['POST', '/api/ai/local/download'], ['DELETE', '/api/ai/local/download']]) {
      expect((await call(null, method, path)).status).toBe(401);
      expect((await call('accountant', method, path)).status).toBe(403);
    }
    expect(pulls()).toEqual([]);
  });

  it('shows the computer, the advice and the size, and downloads nothing by looking', async () => {
    const { status, body } = await call('owner', 'GET', '/api/ai/local/models');
    expect(status).toBe(200);
    expect(body.hardware).toEqual(STRONG);
    expect(body.advice.chat.pick).toMatchObject({ id: 'qwen3.8:27b', installed: false });
    // The runner is here and the speech server is not, so only the chat model can be fetched now.
    expect(body).toMatchObject({ runners: { chat: true, voice: false }, canDownload: ['chat'], downloadGb: 17.8, download: { status: 'idle' } });
    expect(pulls()).toEqual([]);
  });

  it('downloads the recommended model, whatever name the request carries', async () => {
    const started = await call('owner', 'POST', '/api/ai/local/download', { model: 'evil/model', chat: 'evil/model' });
    expect(started.status).toBe(202);
    await vi.waitFor(async () => expect((await call('owner', 'GET', '/api/ai/local/models')).body.download.status).toBe('done'));
    expect(pulls()).toEqual(['qwen3.8:27b']);
    expect((await call('owner', 'GET', '/api/ai/local')).body.ai.model).toBe('beris-qwen3.8:27b');
    expect((await call('owner', 'GET', '/api/ai/local/models')).body).toMatchObject({ canDownload: [], downloadGb: 0 });
    expect((await call('owner', 'POST', '/api/ai/local/download')).status).toBe(409);
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE business_id = ? AND target_type = 'ai_settings'").get(BIZ)).toEqual({ n: 1 });
  });

  it('says the setup script comes first when no runner is here', async () => {
    vi.stubEnv('LOCAL_AI_BASE_URL', 'http://127.0.0.1:9/v1');
    forgetLocalAi();
    expect((await call('owner', 'GET', '/api/ai/local/models')).body).toMatchObject({ runners: { chat: false, voice: false }, canDownload: [] });
    const refused = await call('owner', 'POST', '/api/ai/local/download');
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain('setup-beris-ai');
  });

  it('does not start on a computer without room', async () => {
    computer.now = { ...STRONG, freeDiskGb: 5 };
    const refused = await call('owner', 'POST', '/api/ai/local/download');
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain('فضای دیسک');
    expect(pulls()).toEqual([]);
  });
});
