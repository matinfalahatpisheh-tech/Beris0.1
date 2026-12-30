/**
 * Builds the Windows test build: build/exe/Beris.exe
 *
 *   npm run build:exe
 *
 * Steps: build the client (vite), bundle the server and desktop/entry.ts into one file (esbuild),
 * then let Node make a single executable that carries that file and the client inside it.
 * Needs Node 25.5 or newer (`node --build-sea`). Nothing from .env or data/ goes into the exe.
 */
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'build', 'exe');
const distDir = path.join(root, 'dist');
const bundlePath = path.join(outDir, 'server.cjs');
const configPath = path.join(outDir, 'sea-config.json');
const exePath = path.join(outDir, 'Beris.exe');

function gitShortHash() {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    return 'nogit';
  }
}

function filesUnder(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full) : [full];
  });
}

const buildId = `${gitShortHash()}-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`;

console.log('1/3 Building the client…');
execSync('npm run build', { cwd: root, stdio: 'inherit' });

console.log('2/3 Bundling the server…');
// The folder may hold a business's data from an earlier build ("data" beside the exe); a rebuild must not delete it.
fs.mkdirSync(outDir, { recursive: true });
for (const entry of fs.readdirSync(outDir)) {
  if (entry !== 'data') fs.rmSync(path.join(outDir, entry), { recursive: true, force: true });
}
await build({
  entryPoints: [path.join(root, 'desktop', 'entry.ts')],
  outfile: bundlePath,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  // Only the development server loads Vite; the exe always runs in production mode.
  external: ['vite'],
  define: { __BUILD_ID__: JSON.stringify(buildId) },
  logLevel: 'warning',
});

console.log('3/3 Making the executable…');
const assets = Object.fromEntries(
  filesUnder(distDir).map((file) => [path.relative(root, file).split(path.sep).join('/'), file])
);
// The AI setup files, unpacked into a folder beside the exe so they can be run from there.
for (const file of filesUnder(path.join(root, 'scripts', 'beris-ai')).filter((name) => !name.includes('__pycache__'))) {
  assets[`beris-ai/${path.basename(file)}`] = file;
}
fs.writeFileSync(
  configPath,
  JSON.stringify(
    { main: bundlePath, output: exePath, disableExperimentalSEAWarning: true, useCodeCache: false, assets },
    null,
    2
  )
);
execFileSync(process.execPath, [`--build-sea=${configPath}`], { cwd: root, stdio: 'inherit' });

// With the vendor's public key beside the exe, the build asks for a licence on first run.
const licenseKeyFile = path.join(root, 'license-public-key.pem');
if (fs.existsSync(licenseKeyFile)) fs.copyFileSync(licenseKeyFile, path.join(outDir, 'license-public-key.pem'));

const sizeMb = (fs.statSync(exePath).size / 1024 / 1024).toFixed(0);
console.log(`\nDone: ${exePath} (${sizeMb} MB, build ${buildId})`);
