import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { isAiVendorId, isSafeModelName, type AiVendorId } from './vendors.ts';

/**
 * A person's own AI account key, kept per person and per business.
 *
 * The key is encrypted with AES-256-GCM before it is written and is bound to its owner: the
 * business, the person and the vendor are authenticated with it, so a row copied to someone
 * else cannot be opened. Nothing here ever returns the key to a caller that will send it to a
 * browser; `getUserAiCredentialSummary` is the only shape that leaves the server.
 */
export interface AiCredentialOwner {
  businessId: string;
  userId: string;
}

export interface UserAiCredentialSummary {
  vendor: AiVendorId;
  model: string;
  keyLast4: string;
  enabled: boolean;
  updatedAtIso: string;
}

export interface UserAiCredential {
  vendor: AiVendorId;
  model: string;
  apiKey: string;
}

export type SaveAiCredentialResult = { ok: true; summary: UserAiCredentialSummary } | { ok: false; message: string };

const ensured = new WeakSet<DatabaseSync>();

export function ensureUserAiCredentialSchema(db: DatabaseSync): void {
  if (ensured.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_ai_credentials (
      business_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      vendor TEXT NOT NULL,
      model TEXT NOT NULL,
      key_ciphertext TEXT NOT NULL,
      key_iv TEXT NOT NULL,
      key_tag TEXT NOT NULL,
      key_last4 TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at_iso TEXT NOT NULL,
      updated_at_iso TEXT NOT NULL,
      PRIMARY KEY (business_id, user_id)
    );
  `);
  ensured.add(db);
}

let persistedSecret: string | null | undefined;

/**
 * The secret that encrypts saved keys: `AI_KEYS_SECRET` when set, otherwise one generated once
 * and kept beside the database. Returns null when neither is possible; saving is then refused.
 */
export function getAiKeysSecret(env: NodeJS.ProcessEnv = process.env): string | null {
  const configured = env.AI_KEYS_SECRET?.trim();
  if (configured) return configured.length >= 32 ? configured : null;
  if (persistedSecret !== undefined) return persistedSecret;
  try {
    const dataDir = path.resolve(process.cwd(), 'data');
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    const file = path.join(dataDir, '.ai_keys_secret');
    if (fs.existsSync(file)) {
      const existing = fs.readFileSync(file, 'utf8').trim();
      if (existing.length >= 32) return (persistedSecret = existing);
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(file, generated, { mode: 0o600 });
    return (persistedSecret = generated);
  } catch {
    return (persistedSecret = null);
  }
}

function deriveKey(secret: string): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', secret, 'beris-ai-credentials-v1', 'user-ai-key', 32));
}

function ownerBinding(owner: AiCredentialOwner, vendor: string): Buffer {
  return Buffer.from(JSON.stringify([owner.businessId, owner.userId, vendor]), 'utf8');
}

interface Row {
  vendor: string;
  model: string;
  key_ciphertext: string;
  key_iv: string;
  key_tag: string;
  key_last4: string;
  enabled: number;
  updated_at_iso: string;
}

function readRow(db: DatabaseSync, owner: AiCredentialOwner): Row | null {
  ensureUserAiCredentialSchema(db);
  const row = db
    .prepare('SELECT * FROM user_ai_credentials WHERE business_id = ? AND user_id = ?')
    .get(owner.businessId, owner.userId) as Row | undefined;
  return row ?? null;
}

function toSummary(row: Row): UserAiCredentialSummary | null {
  if (!isAiVendorId(row.vendor)) return null;
  return {
    vendor: row.vendor,
    model: row.model,
    keyLast4: row.key_last4,
    enabled: row.enabled === 1,
    updatedAtIso: row.updated_at_iso,
  };
}

export function saveUserAiCredential(
  db: DatabaseSync,
  owner: AiCredentialOwner,
  input: { vendor: AiVendorId; apiKey: string; model: string },
  secret: string | null = getAiKeysSecret()
): SaveAiCredentialResult {
  if (!secret) {
    return { ok: false, message: 'ذخیره کلید شخصی روی این سرور فعال نیست (رمز نگهداری کلیدها تنظیم نشده است).' };
  }
  if (!isAiVendorId(input.vendor)) return { ok: false, message: 'سرویس هوش مصنوعی انتخاب‌شده پشتیبانی نمی‌شود.' };
  const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  if (apiKey.length < 16 || apiKey.length > 400 || /\s/.test(apiKey)) {
    return { ok: false, message: 'کلید واردشده معتبر به نظر نمی‌رسد.' };
  }
  if (!isSafeModelName(input.model)) return { ok: false, message: 'نام مدل معتبر نیست.' };

  ensureUserAiCredentialSchema(db);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(secret), iv);
  cipher.setAAD(ownerBinding(owner, input.vendor));
  const ciphertext = Buffer.concat([cipher.update(apiKey, 'utf8'), cipher.final()]);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO user_ai_credentials
       (business_id, user_id, vendor, model, key_ciphertext, key_iv, key_tag, key_last4, enabled, created_at_iso, updated_at_iso)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
     ON CONFLICT(business_id, user_id) DO UPDATE SET
       vendor = excluded.vendor, model = excluded.model, key_ciphertext = excluded.key_ciphertext,
       key_iv = excluded.key_iv, key_tag = excluded.key_tag, key_last4 = excluded.key_last4,
       enabled = 1, updated_at_iso = excluded.updated_at_iso`
  ).run(
    owner.businessId,
    owner.userId,
    input.vendor,
    input.model,
    ciphertext.toString('base64'),
    iv.toString('base64'),
    cipher.getAuthTag().toString('base64'),
    apiKey.slice(-4),
    now,
    now
  );
  return {
    ok: true,
    summary: { vendor: input.vendor, model: input.model, keyLast4: apiKey.slice(-4), enabled: true, updatedAtIso: now },
  };
}

export function getUserAiCredentialSummary(db: DatabaseSync, owner: AiCredentialOwner): UserAiCredentialSummary | null {
  const row = readRow(db, owner);
  return row ? toSummary(row) : null;
}

/** The usable credential, or null when there is none, it is switched off, or it cannot be opened. */
export function loadUserAiCredential(
  db: DatabaseSync,
  owner: AiCredentialOwner,
  secret: string | null = getAiKeysSecret()
): UserAiCredential | null {
  if (!secret) return null;
  const row = readRow(db, owner);
  if (!row || row.enabled !== 1 || !isAiVendorId(row.vendor) || !isSafeModelName(row.model)) return null;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(secret), Buffer.from(row.key_iv, 'base64'));
    decipher.setAAD(ownerBinding(owner, row.vendor));
    decipher.setAuthTag(Buffer.from(row.key_tag, 'base64'));
    const apiKey = Buffer.concat([decipher.update(Buffer.from(row.key_ciphertext, 'base64')), decipher.final()]).toString('utf8');
    return { vendor: row.vendor, model: row.model, apiKey };
  } catch {
    return null;
  }
}

export function setUserAiCredentialEnabled(db: DatabaseSync, owner: AiCredentialOwner, enabled: boolean): boolean {
  ensureUserAiCredentialSchema(db);
  const result = db
    .prepare('UPDATE user_ai_credentials SET enabled = ?, updated_at_iso = ? WHERE business_id = ? AND user_id = ?')
    .run(enabled ? 1 : 0, new Date().toISOString(), owner.businessId, owner.userId);
  return Number(result.changes) > 0;
}

export function setUserAiCredentialModel(db: DatabaseSync, owner: AiCredentialOwner, model: string): boolean {
  if (!isSafeModelName(model)) return false;
  ensureUserAiCredentialSchema(db);
  const result = db
    .prepare('UPDATE user_ai_credentials SET model = ?, updated_at_iso = ? WHERE business_id = ? AND user_id = ?')
    .run(model, new Date().toISOString(), owner.businessId, owner.userId);
  return Number(result.changes) > 0;
}

export function deleteUserAiCredential(db: DatabaseSync, owner: AiCredentialOwner): boolean {
  ensureUserAiCredentialSchema(db);
  const result = db
    .prepare('DELETE FROM user_ai_credentials WHERE business_id = ? AND user_id = ?')
    .run(owner.businessId, owner.userId);
  return Number(result.changes) > 0;
}
