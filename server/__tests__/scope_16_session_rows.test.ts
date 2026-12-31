import { afterAll, beforeAll, expect, it } from 'vitest';
import { signSessionToken } from '../auth.ts';
import { BIZ } from './helpers/teamFixture.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

/** The secret the live server is started with (see helpers/liveServer.ts). */
const SERVER_SECRET = 'live-test-secret-0123456789';

let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }]);
}, 60_000);
afterAll(() => srv?.stop());

function signedWithoutSignIn(userId: string, jti?: string): string {
  const before = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = SERVER_SECRET;
  try {
    return signSessionToken({ userId, businessId: BIZ, role: 'owner', name: 'x', jti });
  } finally {
    if (before === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = before;
  }
}

it('finding 2.16: a signed token is refused unless its session was stored at sign-in', async () => {
  const real = await srv.login('u_owner');
  expect((await srv.call(real, 'GET', '/api/auth/sessions')).status).toBe(200);
  // Correctly signed, but nobody signed in: no row in user_sessions.
  expect((await srv.call(signedWithoutSignIn('u_owner'), 'GET', '/api/auth/sessions')).status).toBe(401);
  expect((await srv.call(signedWithoutSignIn('u_owner'), 'GET', '/api/workspace')).status).toBe(401);
});

it('finding 2.16: a token for a user who is not in the business is refused', async () => {
  expect((await srv.call(signedWithoutSignIn('u_ghost'), 'GET', '/api/auth/sessions')).status).toBe(401);
  expect((await srv.call(signedWithoutSignIn('u_ghost'), 'POST', '/api/ai/command', { text: 'فروش به مشتری من' })).status).toBe(401);
});

it('finding 2.16: a session whose row was removed stops working', async () => {
  const token = await srv.login('u_owner');
  srv.db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run('u_owner');
  expect((await srv.call(token, 'GET', '/api/auth/sessions')).status).toBe(401);
});
