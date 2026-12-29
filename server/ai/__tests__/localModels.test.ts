import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runMigrations } from '../../migrations.ts';
import {
  discoverLocalAi,
  forgetLocalAi,
  localAiAddresses,
  readLocalAiChoice,
  resolveLocalAi,
  saveLocalAiChoice,
  type LocalAiAddress,
} from '../localModels.ts';
import { type FakeModelServer, ollamaAnswers, startFakeModelServer } from './fakeModelServer.ts';

const servers: FakeModelServer[] = [];
async function fake(...args: Parameters<typeof startFakeModelServer>) {
  const server = await startFakeModelServer(...args);
  servers.push(server);
  return server;
}
const at = (id: LocalAiAddress['id'], server: FakeModelServer): LocalAiAddress => ({ id, label: id, baseUrl: server.baseUrl, apiKey: 'local' });

beforeEach(() => forgetLocalAi());
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

describe('where Beris looks for its model', () => {
  it('looks only at this computer unless the environment names another address', () => {
    for (const address of localAiAddresses({})) {
      expect(new URL(address.baseUrl).hostname).toBe('127.0.0.1');
    }
    const withEnv = localAiAddresses({ LOCAL_AI_BASE_URL: 'http://10.0.0.5:8000/v1/', LOCAL_AI_API_KEY: 'k' });
    expect(withEnv[0]).toMatchObject({ id: 'env', baseUrl: 'http://10.0.0.5:8000/v1', apiKey: 'k' });
    expect(localAiAddresses({ LOCAL_AI_DISCOVERY: 'off' })).toEqual([]);
    expect(localAiAddresses({ LOCAL_AI_DISCOVERY: 'off', LOCAL_AI_BASE_URL: 'http://127.0.0.1:9/v1' })).toHaveLength(1);
  });

  it('does not ask its own port', () => {
    expect(localAiAddresses({ PORT: '8000' }).some((address) => address.baseUrl.includes(':8000/'))).toBe(false);
  });
});

describe('finding the models that are installed', () => {
  it('lists each model with what it can do, and leaves out models that run on someone else\'s server', async () => {
    const ollama = await fake(
      ollamaAnswers({
        'qwen3.8:27b': { capabilities: ['completion', 'tools', 'vision', 'thinking'] },
        'plain:7b': { capabilities: ['completion'] },
        'nomic-embed-text:latest': { capabilities: ['embedding'] },
        'gemma4:31b-cloud': { capabilities: ['completion', 'tools', 'vision'] },
        'renamed:latest': { capabilities: ['completion', 'tools'], remote: true },
      })
    );
    const speech = await fake((request) =>
      request.path === '/v1/models'
        ? { json: { data: [{ id: 'whisper-persian', capabilities: ['transcription'] }, { id: 'piper-fa', capabilities: ['speech'] }] } }
        : undefined
    );
    const found = await discoverLocalAi({ addresses: [at('ollama', ollama), at('speech', speech)] });
    expect(found.models.map((model) => [model.server, model.id, model.can])).toEqual([
      ['ollama', 'plain:7b', { chat: true, tools: false, vision: false, hears: false, speaks: false }],
      ['ollama', 'qwen3.8:27b', { chat: true, tools: true, vision: true, hears: false, speaks: false }],
      ['speech', 'piper-fa', { chat: false, tools: false, vision: false, hears: false, speaks: true }],
      ['speech', 'whisper-persian', { chat: false, tools: false, vision: false, hears: true, speaks: false }],
    ]);
  });

  it('is empty, not an error, when nothing answers', async () => {
    const gone = await fake(() => undefined);
    const address = at('ollama', gone);
    await servers.pop()!.close();
    expect((await discoverLocalAi({ addresses: [address] })).models).toEqual([]);
  });

  it('does not follow a local server that points somewhere else', async () => {
    const outside = await fake(() => ({ json: { data: [{ id: 'far-away' }] } }));
    const local = await fake(() => ({ status: 307, headers: { Location: `${outside.baseUrl}/models` } }));
    expect((await discoverLocalAi({ addresses: [at('ollama', local)] })).models).toEqual([]);
    expect(outside.seen).toHaveLength(0);
  });
});

describe('which model answers', () => {
  const tools = { capabilities: ['completion', 'tools'] };
  const sees = { capabilities: ['completion', 'tools', 'vision'] };

  it('works without any choice: a model that can use tools, and one that can see', async () => {
    const ollama = await fake(ollamaAnswers({ 'a-plain:1b': { capabilities: ['completion'] }, 'b-tools:7b': tools, 'c-sees:9b': sees }));
    const found = await discoverLocalAi({ addresses: [at('ollama', ollama)] });
    const ai = resolveLocalAi(found, {});
    expect(ai.chat?.model).toBe('c-sees:9b');
    expect(ai.vision?.model).toBe('c-sees:9b');
    expect(ai.hear).toBeNull();
    expect(ai.speak).toBeNull();
  });

  it('uses the owner\'s choice, and says so when that model is gone', async () => {
    const ollama = await fake(ollamaAnswers({ 'b-tools:7b': tools, 'c-sees:9b': sees }));
    const found = await discoverLocalAi({ addresses: [at('ollama', ollama)] });
    expect(resolveLocalAi(found, { chat: { server: 'ollama', model: 'b-tools:7b' } }).chat?.model).toBe('b-tools:7b');
    const missing = resolveLocalAi(found, { chat: { server: 'ollama', model: 'removed:7b' } });
    expect(missing.chat?.model).toBe('c-sees:9b');
    expect(missing.missingChoices).toEqual(['chat']);
  });

  it('takes the models the environment names', async () => {
    vi.stubEnv('LOCAL_AI_MODEL', 'custom-name');
    vi.stubEnv('LOCAL_AI_STT_MODEL', 'my-ears');
    const server = await fake((request) => (request.path === '/v1/models' ? { json: { data: [{ id: 'custom-name' }, { id: 'my-ears' }] } } : undefined));
    const ai = resolveLocalAi(await discoverLocalAi({ addresses: [at('env', server)] }), {});
    expect(ai.chat?.model).toBe('custom-name');
    expect(ai.vision?.model).toBe('custom-name');
    expect(ai.hear?.model).toBe('my-ears');
  });
});

describe('the stored choice', () => {
  function database() {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE businesses (id TEXT PRIMARY KEY, settings_json TEXT NOT NULL)');
    db.prepare("INSERT INTO businesses VALUES ('b1', ?), ('b2', ?)").run('{"language":"fa"}', '{}');
    return db;
  }

  it('keeps names only, never an address, and leaves the other settings and businesses alone', async () => {
    const db = database();
    const ollama = await fake(ollamaAnswers({ 'c-sees:9b': { capabilities: ['completion', 'vision', 'tools'] } }));
    const found = await discoverLocalAi({ addresses: [at('ollama', ollama)] });
    const saved = saveLocalAiChoice(db, 'b1', { chat: { server: 'ollama', model: 'c-sees:9b', baseUrl: 'http://evil.example/v1' } }, found);
    expect(saved).toEqual({ ok: true, choice: { chat: { server: 'ollama', model: 'c-sees:9b' } } });
    expect(readLocalAiChoice(db, 'b1')).toEqual({ chat: { server: 'ollama', model: 'c-sees:9b' } });
    expect(readLocalAiChoice(db, 'b2')).toEqual({});
    const raw = (db.prepare("SELECT settings_json AS s FROM businesses WHERE id = 'b1'").get() as { s: string }).s;
    expect(raw).toContain('"language":"fa"');
    expect(raw).not.toContain('http');
  });

  it('refuses a model that is not installed, or that cannot do the work', async () => {
    const db = database();
    const ollama = await fake(ollamaAnswers({ 'plain:7b': { capabilities: ['completion'] } }));
    const found = await discoverLocalAi({ addresses: [at('ollama', ollama)] });
    expect(saveLocalAiChoice(db, 'b1', { chat: { server: 'ollama', model: 'other' } }, found).ok).toBe(false);
    expect(saveLocalAiChoice(db, 'b1', { vision: { server: 'ollama', model: 'plain:7b' } }, found).ok).toBe(false);
    expect(saveLocalAiChoice(db, 'b1', { chat: { server: 'http://evil.example', model: 'plain:7b' } }, found).ok).toBe(false);
    expect(readLocalAiChoice(db, 'b1')).toEqual({});
  });
});

describe('the keys people had saved', () => {
  it('are dropped by the migration, whether the table exists or not', () => {
    const db = new DatabaseSync(':memory:');
    db.exec("CREATE TABLE user_ai_credentials (business_id TEXT, key_ciphertext TEXT); INSERT INTO user_ai_credentials VALUES ('b', 'secret')");
    db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, applied_at TEXT NOT NULL)');
    expect(runMigrations(new DatabaseSync(':memory:'))).toContain('043_drop_personal_ai_keys');
    const applied = runMigrations(db);
    expect(applied).toContain('043_drop_personal_ai_keys');
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'user_ai_credentials'").get()).toBeUndefined();
  });
});
