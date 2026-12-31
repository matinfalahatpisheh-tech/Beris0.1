import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { addMember, BIZ, type MemberOptions, seedTeamBusiness } from './teamFixture.ts';

const PASSWORD = 'team-pass-1';

export interface HttpResult {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

/**
 * The real server.ts on its own port, working on a throwaway database in a temp directory.
 * server.ts starts listening on import, so its route guards can only be tested as a process.
 */
export interface LiveServer {
  db: DatabaseSync;
  login: (userId: string, password?: string) => Promise<string>;
  call: (token: string | null, method: string, url: string, body?: unknown) => Promise<HttpResult>;
  stop: () => Promise<void>;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

export type BareServer = Omit<LiveServer, 'login'>;

/** The server on a database nobody has touched yet. `env` replaces the production defaults; undefined removes one. */
export async function startBareServer(env: Record<string, string | undefined> = {}): Promise<BareServer> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beris-live-'));
  const port = await freePort();
  const entry = path.resolve(process.cwd(), 'server.ts');
  let output = '';
  const child: ChildProcess = spawn(process.execPath, [entry], {
    cwd: dir,
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'production',
      SESSION_SECRET: 'live-test-secret-0123456789',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (c) => { output += String(c); });
  child.stderr?.on('data', (c) => { output += String(c); });
  const base = `http://127.0.0.1:${port}`;

  const call: LiveServer['call'] = async (token, method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    try {
      return { status: res.status, body: JSON.parse(text) };
    } catch {
      return { status: res.status, body: text };
    }
  };

  const deadline = Date.now() + 40_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`server.ts exited early:\n${output}`);
    try {
      if ((await call(null, 'GET', '/api/health')).status === 200) break;
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) {
      child.kill();
      throw new Error(`server.ts did not start:\n${output}`);
    }
    await new Promise((r) => setTimeout(r, 150));
  }

  const db = new DatabaseSync(path.join(dir, 'data', 'business.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  return {
    db,
    call,
    stop: async () => {
      db.close();
      const exited = new Promise((r) => child.once('exit', r));
      child.kill();
      await exited;
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

export async function startLiveServer(
  members: MemberOptions[],
  env: Record<string, string | undefined> = {}
): Promise<LiveServer> {
  const server = await startBareServer(env);
  const { db, call } = server;
  seedTeamBusiness(db);
  db.prepare('UPDATE businesses SET demo_unlocked = 0 WHERE id = ?').run(BIZ);
  for (const m of members) addMember(db, { ...m, password: PASSWORD });

  return {
    ...server,
    login: async (userId, password = PASSWORD) => {
      const res = await call(null, 'POST', '/api/auth/login', { businessId: BIZ, phoneOrEmail: `${userId}@t`, password });
      if (res.status !== 200) throw new Error(`login ${userId}: ${res.status} ${JSON.stringify(res.body)}`);
      return res.body.token as string;
    },
  };
}
