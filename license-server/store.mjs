// Vendor side: the list of licences and the one computer each is bound to.
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { issueLicenseToken } from './issue.mjs';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I: keys are read aloud and typed by hand

export function newLicenseKey() {
  const bytes = randomBytes(12);
  const chars = [...bytes].map((byte) => ALPHABET[byte % ALPHABET.length]);
  return `BRS-${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}-${chars.slice(8, 12).join('')}`;
}

export const normalizeKey = (value) => String(value ?? '').trim().toUpperCase();
const MACHINE_ID_MAX = 128;

/** @param {string} file path of the SQLite file, or ':memory:' */
export function openStore(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS licenses (
      license_key TEXT PRIMARY KEY,
      customer TEXT NOT NULL,
      valid_until_iso TEXT,
      machine_id TEXT,
      revoked INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      activated_at TEXT,
      last_seen_at TEXT
    );
  `);
  const find = (key) => db.prepare('SELECT * FROM licenses WHERE license_key = ?').get(normalizeKey(key));

  return {
    /**
     * @param {{ customer: string, days?: number | null, nowIso?: string }} licence `days` left out: no end date
     * @returns {string} the new licence key
     */
    create({ customer, days = null, nowIso = new Date().toISOString() }) {
      if (!String(customer ?? '').trim()) throw new Error('customer is required');
      // A mistyped number must not quietly become a licence that never ends.
      if (days !== null && !(Number.isInteger(days) && days > 0)) {
        throw new Error('days must be a whole number above zero (leave it out for a licence without an end date)');
      }
      const key = newLicenseKey();
      const validUntil = days ? new Date(Date.parse(nowIso) + days * 86_400_000).toISOString() : null;
      db.prepare('INSERT INTO licenses (license_key, customer, valid_until_iso, created_at) VALUES (?, ?, ?, ?)').run(key, String(customer).trim(), validUntil, nowIso);
      return key;
    },
    /** First activation binds the licence to that computer; later calls from the same computer confirm it. */
    activate({ licenseKey, machineId, nowIso = new Date().toISOString() }, privateKeyPem) {
      // A computer id is a short piece of text. Anything else would bind the licence to a computer
      // that does not exist and lock the real one out until the licence is released.
      if (typeof machineId !== 'string' || !machineId.trim() || machineId.length > MACHINE_ID_MAX) return { ok: false, reason: 'bad_request' };
      const row = find(licenseKey);
      if (!row) return { ok: false, reason: 'unknown' };
      if (row.revoked) return { ok: false, reason: 'revoked' };
      if (row.valid_until_iso && Date.parse(nowIso) > Date.parse(row.valid_until_iso)) return { ok: false, reason: 'expired' };
      if (row.machine_id && row.machine_id !== machineId) return { ok: false, reason: 'other_machine' };
      db.prepare('UPDATE licenses SET machine_id = ?, activated_at = COALESCE(activated_at, ?), last_seen_at = ? WHERE license_key = ?').run(machineId, nowIso, nowIso, row.license_key);
      const token = issueLicenseToken(
        { licenseKey: row.license_key, machineId, customer: row.customer, validUntilIso: row.valid_until_iso ?? null, nowIso },
        privateKeyPem
      );
      return { ok: true, token, customer: row.customer };
    },
    revoke(licenseKey) {
      return db.prepare('UPDATE licenses SET revoked = 1 WHERE license_key = ?').run(normalizeKey(licenseKey)).changes > 0;
    },
    /** Frees the licence from its computer, so the customer can move to a new one. */
    release(licenseKey) {
      return db.prepare('UPDATE licenses SET machine_id = NULL WHERE license_key = ?').run(normalizeKey(licenseKey)).changes > 0;
    },
    list() {
      return db.prepare('SELECT license_key, customer, valid_until_iso, machine_id, revoked, activated_at, last_seen_at FROM licenses ORDER BY created_at').all();
    },
    close() {
      db.close();
    },
  };
}
