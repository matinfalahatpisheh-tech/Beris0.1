import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startBareServer, type BareServer } from './helpers/liveServer.ts';

const publicKeyPem = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();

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
