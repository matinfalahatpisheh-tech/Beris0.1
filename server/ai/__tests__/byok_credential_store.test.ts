import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  deleteUserAiCredential,
  getUserAiCredentialSummary,
  loadUserAiCredential,
  saveUserAiCredential,
  setUserAiCredentialEnabled,
} from '../credentialStore.ts';

const SECRET = 'test-secret-for-ai-keys-0123456789abcdef';
const OWNER = { businessId: 'biz_1', userId: 'u_1' };
const KEY = 'sk-test-FAKE-0000000000000000wxyz';

describe('per-user AI credential store', () => {
  it('stores the key encrypted and gives it back only to its owner', () => {
    const db = new DatabaseSync(':memory:');
    const saved = saveUserAiCredential(db, OWNER, { vendor: 'openai', apiKey: KEY, model: 'model-a' }, SECRET);
    expect(saved.ok).toBe(true);
    const raw = JSON.stringify(db.prepare('SELECT * FROM user_ai_credentials').all());
    expect(raw).not.toContain(KEY);
    expect(raw).not.toContain('FAKE');
    expect(loadUserAiCredential(db, OWNER, SECRET)).toMatchObject({ vendor: 'openai', apiKey: KEY, model: 'model-a' });
    expect(loadUserAiCredential(db, { businessId: 'biz_1', userId: 'u_2' }, SECRET)).toBeNull();
    expect(loadUserAiCredential(db, { businessId: 'biz_2', userId: 'u_1' }, SECRET)).toBeNull();
  });

  it('describes a saved key without ever revealing more than its last four characters', () => {
    const db = new DatabaseSync(':memory:');
    saveUserAiCredential(db, OWNER, { vendor: 'anthropic', apiKey: KEY, model: 'claude-sonnet-5-6' }, SECRET);
    const summary = getUserAiCredentialSummary(db, OWNER);
    expect(summary).toMatchObject({ vendor: 'anthropic', model: 'claude-sonnet-5-6', keyLast4: 'wxyz', enabled: true });
    expect(JSON.stringify(summary)).not.toContain(KEY);
  });

  it('keeps one credential per person: saving again replaces it', () => {
    const db = new DatabaseSync(':memory:');
    saveUserAiCredential(db, OWNER, { vendor: 'openai', apiKey: KEY, model: 'model-a' }, SECRET);
    saveUserAiCredential(db, OWNER, { vendor: 'xai', apiKey: 'xai-FAKE-11111111111111111111abcd', model: 'model-b' }, SECRET);
    expect((db.prepare('SELECT COUNT(*) AS c FROM user_ai_credentials').get() as { c: number }).c).toBe(1);
    expect(loadUserAiCredential(db, OWNER, SECRET)?.vendor).toBe('xai');
  });

  it('refuses an unknown vendor, a key that is too short, and a model name with odd characters', () => {
    const db = new DatabaseSync(':memory:');
    expect(saveUserAiCredential(db, OWNER, { vendor: 'evil' as never, apiKey: KEY, model: 'model-a' }, SECRET).ok).toBe(false);
    expect(saveUserAiCredential(db, OWNER, { vendor: 'openai', apiKey: 'short', model: 'model-a' }, SECRET).ok).toBe(false);
    expect(saveUserAiCredential(db, OWNER, { vendor: 'openai', apiKey: KEY, model: 'x/../y z' }, SECRET).ok).toBe(false);
    expect(getUserAiCredentialSummary(db, OWNER)).toBeNull();
  });

  it('does not use a switched-off credential, and forgets a deleted one', () => {
    const db = new DatabaseSync(':memory:');
    saveUserAiCredential(db, OWNER, { vendor: 'gemini', apiKey: KEY, model: 'model-g' }, SECRET);
    setUserAiCredentialEnabled(db, OWNER, false);
    expect(loadUserAiCredential(db, OWNER, SECRET)).toBeNull();
    expect(getUserAiCredentialSummary(db, OWNER)?.enabled).toBe(false);
    setUserAiCredentialEnabled(db, OWNER, true);
    expect(loadUserAiCredential(db, OWNER, SECRET)?.apiKey).toBe(KEY);
    deleteUserAiCredential(db, OWNER);
    expect(getUserAiCredentialSummary(db, OWNER)).toBeNull();
  });

  it('cannot be read with another secret, or after its row is moved to another person', () => {
    const db = new DatabaseSync(':memory:');
    saveUserAiCredential(db, OWNER, { vendor: 'openai', apiKey: KEY, model: 'model-a' }, SECRET);
    expect(loadUserAiCredential(db, OWNER, 'a-different-secret-0123456789abcdef!!')).toBeNull();
    db.prepare("UPDATE user_ai_credentials SET user_id = 'u_2'").run();
    expect(loadUserAiCredential(db, { businessId: 'biz_1', userId: 'u_2' }, SECRET)).toBeNull();
  });

  it('saves nothing when the server has no secret to encrypt with', () => {
    const db = new DatabaseSync(':memory:');
    expect(saveUserAiCredential(db, OWNER, { vendor: 'openai', apiKey: KEY, model: 'model-a' }, null).ok).toBe(false);
  });
});
