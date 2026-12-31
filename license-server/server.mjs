// The Beris licence server (vendor side). No dependencies: Node 22.5 or newer.
//
//   node license-server/server.mjs init                       make the key pair (once)
//   node license-server/server.mjs create "customer" [days]   make a licence key
//   node license-server/server.mjs list | revoke KEY | release KEY
//   node license-server/server.mjs serve                      answer activations (PORT, default 4400)
//
// Files are kept in LICENSE_DATA_DIR (default: license-server/data, git-ignored). `private-key.pem` must
// never leave this machine. `public-key.pem` goes beside each Beris installation as
// `license-public-key.pem`. Put this server behind HTTPS: the address is what installations are told
// in BERIS_LICENSE_SERVER.
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from './store.mjs';

const dataDir = process.env.LICENSE_DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), 'data');
const privatePath = path.join(dataDir, 'private-key.pem');
const publicPath = path.join(dataDir, 'public-key.pem');
const [command, ...args] = process.argv.slice(2);

const privateKey = () => {
  if (!fs.existsSync(privatePath)) throw new Error('No key pair yet. Run: node license-server/server.mjs init');
  return fs.readFileSync(privatePath, 'utf8');
};
const store = () => {
  fs.mkdirSync(dataDir, { recursive: true });
  return openStore(path.join(dataDir, 'licenses.db'));
};

const REASONS = {
  bad_request: [400, 'درخواست نامعتبر است.'],
  unknown: [404, 'این کلید مجوز شناخته نشد.'],
  revoked: [403, 'این مجوز باطل شده است.'],
  expired: [403, 'مدت این مجوز تمام شده است.'],
  other_machine: [409, 'این مجوز روی کامپیوتر دیگری فعال است. برای جابه‌جایی با پشتیبانی تماس بگیرید.'],
};

function serve() {
  const licences = store();
  const key = privateKey();
  const hits = new Map(); // address -> [count, windowStart]: a small brake on guessing keys
  const server = http.createServer((req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && req.url === '/health') return reply(200, { ok: true });
    if (req.method !== 'POST' || req.url !== '/activate') return reply(404, { error: 'not found' });

    const address = req.socket.remoteAddress ?? '';
    const now = Date.now();
    const [count, since] = hits.get(address) ?? [0, now];
    const fresh = now - since > 60_000;
    hits.set(address, [fresh ? 1 : count + 1, fresh ? now : since]);
    if (!fresh && count >= 20) return reply(429, { error: 'تعداد درخواست زیاد است. کمی بعد دوباره تلاش کنید.' });

    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 4096) req.destroy();
    });
    req.on('end', () => {
      try {
        const { licenseKey, machineId } = JSON.parse(raw || '{}');
        const result = licences.activate({ licenseKey, machineId }, key);
        if (result.ok) return reply(200, { token: result.token, customer: result.customer });
        const [status, error] = REASONS[result.reason];
        reply(status, { error, reason: result.reason });
      } catch {
        reply(400, { error: 'درخواست نامعتبر است.' });
      }
    });
  });
  const port = Number(process.env.PORT) || 4400;
  server.listen(port, process.env.HOST || '0.0.0.0', () => console.log(`Beris licence server on port ${port}`));
}

try {
  if (command === 'init') {
    fs.mkdirSync(dataDir, { recursive: true });
    if (fs.existsSync(privatePath)) throw new Error(`A key pair already exists in ${dataDir}. Replacing it would end every licence issued so far.`);
    const pair = generateKeyPairSync('ed25519');
    fs.writeFileSync(privatePath, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    fs.writeFileSync(publicPath, pair.publicKey.export({ type: 'spki', format: 'pem' }));
    console.log(`Key pair written to ${dataDir}\nCopy public-key.pem beside Beris as license-public-key.pem. Keep private-key.pem here only.`);
  } else if (command === 'create') {
    const key = store().create({ customer: args[0], days: args[1] ? Number(args[1]) : null });
    console.log(key);
  } else if (command === 'list') {
    console.table(store().list());
  } else if (command === 'revoke' || command === 'release') {
    console.log(store()[command](args[0]) ? 'done' : 'no such licence');
  } else if (command === 'serve') {
    serve();
  } else {
    console.log('Usage: node license-server/server.mjs init | create "customer" [days] | list | revoke KEY | release KEY | serve');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
