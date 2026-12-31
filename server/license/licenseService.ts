/**
 * The installation's side of licensing: what this computer is, where the licence is kept, and asking the
 * vendor's licence server to activate or confirm it.
 *
 * Licensing is on when BERIS_LICENSE_REQUIRED=1, or when a `license-public-key.pem` sits beside the
 * program (unless BERIS_LICENSE_REQUIRED=0). Development and tests have neither, so they are not asked.
 * A program on the customer's own computer can always be tampered with by someone determined; this
 * stops copying the folder to another computer and running it, which is what was asked for.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluateLicense, type LicenseStatus } from './licenseToken.ts';

const PUBLIC_KEY_FILE = 'license-public-key.pem';
const LICENSE_FILE = path.join('data', 'license.json');

export interface LicenseEnvironment {
  required: boolean;
  publicKeyPem: string;
  serverUrl: string;
  machineId: string;
  licenseFile: string;
}

let cachedMachineId: string | null = null;

/** A stable name for this computer: Windows' own machine id, or the host name and network card elsewhere. */
export function readMachineId(): string {
  if (cachedMachineId) return cachedMachineId;
  let raw = '';
  if (process.platform === 'win32') {
    try {
      const out = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], { encoding: 'utf8', windowsHide: true });
      raw = out.match(/MachineGuid\s+REG_SZ\s+(\S+)/)?.[1] ?? '';
    } catch {
      raw = '';
    }
  }
  if (!raw) {
    const mac = Object.values(os.networkInterfaces()).flat().find((net) => net && !net.internal && net.mac !== '00:00:00:00:00:00')?.mac ?? '';
    raw = `${os.hostname()}|${mac}`;
  }
  cachedMachineId = createHash('sha256').update(`beris:${raw}`).digest('hex').slice(0, 32);
  return cachedMachineId;
}

export function licenseEnvironment(cwd: string = process.cwd(), env: NodeJS.ProcessEnv = process.env): LicenseEnvironment {
  const keyPath = path.join(cwd, PUBLIC_KEY_FILE);
  const publicKeyPem = env.BERIS_LICENSE_PUBLIC_KEY?.trim() || (fs.existsSync(keyPath) ? fs.readFileSync(keyPath, 'utf8') : '');
  const required = env.BERIS_LICENSE_REQUIRED === '1' || (env.BERIS_LICENSE_REQUIRED !== '0' && fs.existsSync(keyPath));
  return {
    required,
    publicKeyPem,
    serverUrl: (env.BERIS_LICENSE_SERVER ?? '').replace(/\/+$/, ''),
    machineId: readMachineId(),
    licenseFile: path.join(cwd, LICENSE_FILE),
  };
}

interface StoredLicense { token?: string; licenseKey?: string; refused?: string }

function readStored(file: string): StoredLicense {
  try {
    const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as StoredLicense | null;
    return stored && typeof stored === 'object' ? stored : {};
  } catch {
    return {};
  }
}

export function currentLicense(environment: LicenseEnvironment = licenseEnvironment(), nowIso = new Date().toISOString()): LicenseStatus {
  const stored = readStored(environment.licenseFile);
  // The vendor's server said no at the last confirmation: the signed licence was put away then.
  if (!stored.token && stored.refused) return { state: 'refused', refreshDue: false };
  return evaluateLicense(typeof stored.token === 'string' ? stored.token : null, { publicKeyPem: environment.publicKeyPem, machineId: environment.machineId, nowIso });
}

/** The licence server's own decisions. Anything else (no network, a proxy's error page, a busy server) is not a refusal. */
const VENDOR_REFUSALS: ReadonlySet<string> = new Set(['revoked', 'expired', 'other_machine']);

export class LicenseError extends Error {
  // Plain fields, not constructor parameter properties: the server runs under Node's type stripping.
  readonly statusCode: number;
  /** The licence server's reason, when it gave one. */
  readonly reason: string | undefined;
  constructor(message: string, statusCode = 400, reason?: string) {
    super(message);
    this.statusCode = statusCode;
    this.reason = reason;
  }
}

/** Asks the licence server to bind (or confirm) the licence for this computer and stores what it signs. */
export async function activateLicense(
  licenseKey: string,
  environment: LicenseEnvironment = licenseEnvironment(),
  fetchFn: typeof fetch = fetch
): Promise<LicenseStatus> {
  const key = licenseKey.trim();
  if (!key) throw new LicenseError('کلید مجوز را وارد کنید.');
  if (!environment.serverUrl) throw new LicenseError('نشانی سرور مجوز تنظیم نشده است. با پشتیبانی تماس بگیرید.', 503);
  let response: Response;
  try {
    response = await fetchFn(`${environment.serverUrl}/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ licenseKey: key, machineId: environment.machineId }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new LicenseError('به سرور مجوز دسترسی نیست. اتصال اینترنت را بررسی کنید و دوباره تلاش کنید.', 503);
  }
  const body = (await response.json().catch(() => ({}))) as { token?: string; error?: string; reason?: string };
  if (!response.ok || !body.token) {
    throw new LicenseError(
      body.error || 'فعال‌سازی انجام نشد.',
      response.status >= 400 ? response.status : 400,
      typeof body.reason === 'string' ? body.reason : undefined
    );
  }

  const status = evaluateLicense(body.token, { publicKeyPem: environment.publicKeyPem, machineId: environment.machineId, nowIso: new Date().toISOString() });
  if (status.state !== 'active') throw new LicenseError('پاسخ سرور مجوز برای این کامپیوتر معتبر نیست.', 502);
  fs.mkdirSync(path.dirname(environment.licenseFile), { recursive: true });
  fs.writeFileSync(environment.licenseFile, JSON.stringify({ token: body.token, licenseKey: key }));
  return status;
}

/**
 * A quiet online confirmation with the stored key. Being offline is not an error until the recheck date
 * passes. When the licence server itself says no (revoked, ended, or now on another computer), the stored
 * licence is put away at once; the key is kept so the same computer can be activated again.
 */
export async function refreshLicense(environment: LicenseEnvironment = licenseEnvironment(), fetchFn: typeof fetch = fetch): Promise<void> {
  const stored = readStored(environment.licenseFile);
  const key = typeof stored.licenseKey === 'string' ? stored.licenseKey : '';
  if (!key || !stored.token || !environment.serverUrl) return;
  try {
    await activateLicense(key, environment, fetchFn);
  } catch (err) {
    if (err instanceof LicenseError && err.reason && VENDOR_REFUSALS.has(err.reason)) {
      fs.writeFileSync(environment.licenseFile, JSON.stringify({ licenseKey: key, refused: err.reason }));
    }
    /* otherwise kept as it is; the stored licence says when it stops being accepted */
  }
}
