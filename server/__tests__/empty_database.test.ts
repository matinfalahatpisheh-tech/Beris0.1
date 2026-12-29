import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type BareServer, startBareServer } from './helpers/liveServer.ts';

const count = (server: BareServer, table: string) =>
  (server.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c;

describe('a fresh database', () => {
  let server: BareServer;
  beforeAll(async () => {
    // The way the Windows test build runs: not a production deployment, and nobody asked for test fixtures.
    server = await startBareServer({
      NODE_ENV: undefined,
      VITEST: undefined,
      BERIS_DEMO_FIXTURES: undefined,
      BERIS_SERVE_BUILT_CLIENT: '1',
    });
  }, 60_000);
  afterAll(async () => server?.stop());

  it('starts with no business, no user and no business data', async () => {
    for (const table of ['businesses', 'users', 'parties', 'products', 'invoices', 'work_pods', 'pod_handoff_items']) {
      expect({ table, rows: count(server, table) }).toEqual({ table, rows: 0 });
    }
    expect((await server.call(null, 'GET', '/api/auth/businesses')).body).toEqual({ businesses: [] });
  });

  it('gives a registered business its owner and policy, and no invented pods or handoffs', async () => {
    const res = await server.call(null, 'POST', '/api/auth/register-business', {
      businessName: 'فروشگاه نمونه آزمون', ownerName: 'مالک', phoneOrEmail: '09120000000', password: 'first-pass-1',
    });
    expect(res.status).toBe(200);
    expect(count(server, 'users')).toBe(1);
    expect(count(server, 'user_policies')).toBe(1);
    expect(count(server, 'work_pods')).toBe(0);
    expect(count(server, 'pod_handoff_items')).toBe(0);

    const demo = await server.call(null, 'POST', '/api/auth/demo-enter', { businessId: res.body.user.businessId });
    expect(demo.status).toBe(403);
  });
});
