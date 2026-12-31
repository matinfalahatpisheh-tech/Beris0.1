import { generateKeyPairSync } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueLicenseToken } from '../../license-server/issue.mjs';
import { startBareServer, type BareServer } from './helpers/liveServer.ts';

const pair = generateKeyPairSync('ed25519');
const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const privateKeyPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

describe('an installation that needs a licence', () => {
  let server: BareServer;
  beforeAll(async () => {
    server = await startBareServer({ BERIS_LICENSE_REQUIRED: '1', BERIS_LICENSE_PUBLIC_KEY: publicKeyPem, BERIS_LICENSE_SERVER: undefined });
  }, 60_000);
  afterAll(async () => {
    await server?.stop();
  });

  it('says it is not activated, and why', async () => {
    const { status, body } = await server.call(null, 'GET', '/api/license/status');
    expect(status).toBe(200);
    expect(body).toMatchObject({ required: true, active: false, state: 'missing' });
  });

  it('answers nothing else until it is activated, except the health check', async () => {
    expect((await server.call(null, 'GET', '/api/health')).status).toBe(200);
    const businesses = await server.call(null, 'GET', '/api/auth/businesses');
    expect(businesses.status).toBe(402);
    expect(businesses.body).toMatchObject({ code: 'license_required' });
    const register = await server.call(null, 'POST', '/api/auth/register-business', {
      businessName: 'x', ownerName: 'y', phoneOrEmail: '0912', password: 'secret-1',
    });
    expect(register.status).toBe(402);
  });

  it('is not opened by writing the address in capital letters', async () => {
    // The server matches addresses without regard to case, so the lock must too.
    expect((await server.call(null, 'GET', '/API/auth/businesses')).status).toBe(402);
    expect((await server.call(null, 'GET', '/Api/Auth/Businesses')).status).toBe(402);
    expect((await server.call(null, 'GET', '/API/HEALTH')).status).toBe(200);
    expect((await server.call(null, 'GET', '/API/LICENSE/status')).status).toBe(200);
  });

  it('cannot be activated without a licence server address, and says so', async () => {
    const { status, body } = await server.call(null, 'POST', '/api/license/activate', { licenseKey: 'BRS-AAAA-BBBB-CCCC' });
    expect(status).toBe(503);
    expect(String((body as { error: string }).error)).toContain('سرور مجوز');
  });
});

describe('an activated installation whose licence server has stopped answering', () => {
  let server: BareServer;
  let vendor: http.Server;
  let silent = false;
  beforeAll(async () => {
    // A stand-in for the vendor's server: it signs a licence confirmed two days ago, then goes silent.
    vendor = http.createServer((req, res) => {
      if (silent) return;
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        const { licenseKey, machineId } = JSON.parse(raw);
        const nowIso = new Date(Date.now() - 2 * 86_400_000).toISOString();
        const token = issueLicenseToken({ licenseKey, machineId, customer: 'پخش بهار', validUntilIso: null, nowIso }, privateKeyPem);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ token }));
      });
    });
    await new Promise<void>((resolve) => vendor.listen(0, '127.0.0.1', resolve));
    server = await startBareServer({
      BERIS_LICENSE_REQUIRED: '1',
      BERIS_LICENSE_PUBLIC_KEY: publicKeyPem,
      BERIS_LICENSE_SERVER: `http://127.0.0.1:${(vendor.address() as AddressInfo).port}`,
    });
  }, 60_000);
  afterAll(async () => {
    await server?.stop();
    vendor?.closeAllConnections();
    await new Promise((resolve) => vendor.close(resolve));
  });

  it('opens at once while the licence is still good, and confirms it in the background', async () => {
    expect((await server.call(null, 'POST', '/api/license/activate', { licenseKey: 'BRS-AAAA-BBBB-CCCC' })).status).toBe(200);
    silent = true;
    const started = Date.now();
    const { body } = await server.call(null, 'GET', '/api/license/status');
    expect(body).toMatchObject({ required: true, active: true });
    expect(Date.now() - started).toBeLessThan(3000);
    expect((await server.call(null, 'GET', '/api/auth/businesses')).status).toBe(200);
  }, 40_000);
});

describe('an installation without licensing (development, tests)', () => {
  let server: BareServer;
  beforeAll(async () => {
    server = await startBareServer({ BERIS_LICENSE_REQUIRED: undefined, BERIS_LICENSE_PUBLIC_KEY: undefined });
  }, 60_000);
  afterAll(async () => {
    await server?.stop();
  });

  it('is open as before', async () => {
    expect((await server.call(null, 'GET', '/api/license/status')).body).toMatchObject({ required: false, active: true });
    expect((await server.call(null, 'GET', '/api/auth/businesses')).status).toBe(200);
  });
});
