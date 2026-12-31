import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openStore } from '../../../license-server/store.mjs';
import { activateLicense, currentLicense, licenseEnvironment, refreshLicense, type LicenseEnvironment } from '../licenseService.ts';

const pair = generateKeyPairSync('ed25519');
const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const privateKeyPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

let dir: string;
let store: ReturnType<typeof openStore>;
const REASON_STATUS: Record<string, number> = { unknown: 404, revoked: 403, expired: 403, other_machine: 409 };

/** The licence server, answered in-process: the same store the real server uses, without a socket. */
const serverFetch = (async (_url: string, init?: RequestInit) => {
  const result = store.activate(JSON.parse(String(init!.body)), privateKeyPem);
  return result.ok
    ? new Response(JSON.stringify({ token: result.token }), { status: 200 })
    : new Response(JSON.stringify({ error: `refused: ${result.reason}`, reason: result.reason }), { status: REASON_STATUS[String(result.reason)] });
}) as unknown as typeof fetch;

const machine = (machineId: string): LicenseEnvironment => ({
  required: true, publicKeyPem, serverUrl: 'https://licence.example', machineId, licenseFile: path.join(dir, machineId, 'license.json'),
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beris-licence-'));
  store = openStore(':memory:');
});
afterEach(() => {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('activating Beris online', () => {
  it('activates on the first computer and keeps working there', async () => {
    const key = store.create({ customer: 'پخش بهار' });
    expect(currentLicense(machine('pc-1')).state).toBe('missing');
    expect((await activateLicense(key, machine('pc-1'), serverFetch)).state).toBe('active');
    expect(currentLicense(machine('pc-1'))).toMatchObject({ state: 'active', customer: 'پخش بهار' });
    // Asking again from the same computer confirms it; it does not use up anything.
    expect((await activateLicense(key.toLowerCase(), machine('pc-1'), serverFetch)).state).toBe('active');
  });

  it('refuses a second computer, and copying the licence file there does not help', async () => {
    const key = store.create({ customer: 'پخش بهار' });
    await activateLicense(key, machine('pc-1'), serverFetch);
    await expect(activateLicense(key, machine('pc-2'), serverFetch)).rejects.toMatchObject({ statusCode: 409 });

    fs.mkdirSync(path.join(dir, 'pc-2'), { recursive: true });
    fs.copyFileSync(machine('pc-1').licenseFile, machine('pc-2').licenseFile);
    expect(currentLicense(machine('pc-2')).state).toBe('wrong_machine');
  });

  it('moves to a new computer once the vendor releases it', async () => {
    const key = store.create({ customer: 'پخش بهار' });
    await activateLicense(key, machine('pc-1'), serverFetch);
    store.release(key);
    expect((await activateLicense(key, machine('pc-2'), serverFetch)).state).toBe('active');
  });

  it('refuses an unknown or revoked key and stores nothing', async () => {
    await expect(activateLicense('BRS-NOPE-NOPE-NOPE', machine('pc-1'), serverFetch)).rejects.toMatchObject({ statusCode: 404 });
    const key = store.create({ customer: 'x' });
    store.revoke(key);
    await expect(activateLicense(key, machine('pc-1'), serverFetch)).rejects.toMatchObject({ statusCode: 403 });
    expect(currentLicense(machine('pc-1')).state).toBe('missing');
  });

  it('stops at the next online confirmation once the vendor has revoked it', async () => {
    const key = store.create({ customer: 'پخش بهار' });
    await activateLicense(key, machine('pc-1'), serverFetch);
    store.revoke(key);
    await refreshLicense(machine('pc-1'), serverFetch);
    expect(currentLicense(machine('pc-1')).state).toBe('refused');
    // The key is still remembered, so nothing is lost if the vendor restores the licence.
    expect(JSON.parse(fs.readFileSync(machine('pc-1').licenseFile, 'utf8')).licenseKey).toBe(key);
  });

  it('stops on the old computer once the licence has moved to a new one', async () => {
    const key = store.create({ customer: 'پخش بهار' });
    await activateLicense(key, machine('pc-1'), serverFetch);
    store.release(key);
    await activateLicense(key, machine('pc-2'), serverFetch);
    await refreshLicense(machine('pc-1'), serverFetch);
    expect(currentLicense(machine('pc-1')).state).toBe('refused');
    expect(currentLicense(machine('pc-2')).state).toBe('active');
  });

  it('keeps working when a confirmation fails for any reason other than the vendor saying no', async () => {
    const key = store.create({ customer: 'پخش بهار' });
    await activateLicense(key, machine('pc-1'), serverFetch);
    const offline = (async () => { throw new Error('network'); }) as unknown as typeof fetch;
    await refreshLicense(machine('pc-1'), offline);
    expect(currentLicense(machine('pc-1')).state).toBe('active');
    // A proxy's own error page, or a busy server, is not the vendor's decision.
    const blocked = (async () => new Response('<html>Forbidden</html>', { status: 403 })) as unknown as typeof fetch;
    await refreshLicense(machine('pc-1'), blocked);
    const busy = (async () => new Response(JSON.stringify({ error: 'busy' }), { status: 429 })) as unknown as typeof fetch;
    await refreshLicense(machine('pc-1'), busy);
    expect(currentLicense(machine('pc-1')).state).toBe('active');
  });

  it('does not turn a mistyped number of days into a licence without an end date', () => {
    for (const days of [Number('3o'), 0, -30, 1.5]) expect(() => store.create({ customer: 'پخش بهار', days })).toThrow();
    expect(store.list()).toHaveLength(0);
    store.create({ customer: 'پخش بهار', days: 365, nowIso: '2026-12-30T08:00:00.000Z' });
    store.create({ customer: 'پخش بهار' });
    expect(store.list().map((row) => row.valid_until_iso)).toEqual(['2027-12-30T08:00:00.000Z', null]);
  });

  it('does not bind a licence to something that is not a computer id', () => {
    const key = store.create({ customer: 'پخش بهار' });
    for (const machineId of [123, ['pc-1'], { id: 'pc-1' }, '   ', 'x'.repeat(500)]) {
      expect(store.activate({ licenseKey: key, machineId: machineId as never }, privateKeyPem)).toMatchObject({ ok: false });
    }
    expect(store.list()[0].machine_id).toBeNull();
    // The real computer can still take it.
    expect(store.activate({ licenseKey: key, machineId: 'pc-1' }, privateKeyPem).ok).toBe(true);
  });

  it('says so when the licence server cannot be reached', async () => {
    const offline = (async () => { throw new Error('network'); }) as unknown as typeof fetch;
    await expect(activateLicense('BRS-AAAA-BBBB-CCCC', machine('pc-1'), offline)).rejects.toMatchObject({ statusCode: 503 });
  });

  it('is not asked for in development: no key file and no setting means not required', () => {
    expect(licenseEnvironment(dir, {}).required).toBe(false);
    fs.writeFileSync(path.join(dir, 'license-public-key.pem'), publicKeyPem);
    expect(licenseEnvironment(dir, {}).required).toBe(true);
    expect(licenseEnvironment(dir, { BERIS_LICENSE_REQUIRED: '0' }).required).toBe(false);
  });
});
