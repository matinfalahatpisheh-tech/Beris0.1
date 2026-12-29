/**
 * Start-up of the Windows test build (Beris.exe).
 *
 * The exe is Node with this file and the server bundled inside it (a "single executable application").
 * The server finds `dist/` and `data/` in the working directory, so this file first makes the folder
 * of the exe the working directory, puts the built client there, picks a free port, starts the server
 * and opens the browser.
 */
import { exec } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

declare const __BUILD_ID__: string;

const FIRST_PORT = 3000;
const PORTS_TO_TRY = 20;

/** Something already answers on this port (Windows may still let a second program bind it). */
function portAnswers(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.setTimeout(500, () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

async function portIsFree(port: number): Promise<boolean> {
  if (await portAnswers(port)) return false;
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, process.env.HOST || '127.0.0.1');
  });
}

async function firstFreePort(from: number): Promise<number> {
  for (let port = from; port < from + PORTS_TO_TRY; port += 1) {
    if (await portIsFree(port)) return port;
  }
  throw new Error(`No free port between ${from} and ${from + PORTS_TO_TRY - 1}.`);
}

/** Writes the files carried inside the exe (the client to `dist/`, the AI setup to `beris-ai/`), once per build. */
async function unpackClient(homeDir: string): Promise<void> {
  const sea = await import('node:sea');
  if (!sea.isSea()) return;
  const distDir = path.join(homeDir, 'dist');
  const marker = path.join(distDir, '.build-id');
  if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === __BUILD_ID__) return;
  fs.rmSync(distDir, { recursive: true, force: true });
  for (const key of sea.getAssetKeys()) {
    const target = path.join(homeDir, key);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, new Uint8Array(sea.getAsset(key)));
  }
  fs.writeFileSync(marker, __BUILD_ID__);
}

function waitUntilListening(port: number, triesLeft = 100): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      socket.destroy();
      if (triesLeft <= 0) resolve(false);
      else setTimeout(() => waitUntilListening(port, triesLeft - 1).then(resolve), 200);
    });
  });
}

async function main(): Promise<void> {
  const homeDir = path.dirname(process.execPath);
  process.chdir(homeDir);
  // A test build: the built client is served, but the demo businesses and instant demo entry stay available,
  // so it is not marked as a production deployment. It answers this computer only unless HOST says otherwise.
  process.env.BERIS_SERVE_BUILT_CLIENT = '1';
  process.env.HOST ||= '127.0.0.1';
  await unpackClient(homeDir);

  const port = await firstFreePort(Number(process.env.PORT) || FIRST_PORT);
  process.env.PORT = String(port);
  await import('../server.ts');

  const url = `http://localhost:${port}`;
  if (await waitUntilListening(port)) {
    console.log('');
    console.log(`  Beris is running (build ${__BUILD_ID__}).`);
    console.log(`  Open ${url} in your browser. Your data is kept in the "data" folder beside this program.`);
    console.log('  Keep this window open while you work; close it to stop Beris.');
    console.log('');
    if (process.env.BERIS_NO_BROWSER !== '1') exec(`start "" "${url}"`);
  }
}

main().catch((error) => {
  console.error('Beris could not start:', error instanceof Error ? error.message : error);
  console.error('Press Ctrl+C to close this window.');
  setInterval(() => {}, 1 << 30);
});
