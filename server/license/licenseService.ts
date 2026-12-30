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

function readToken(file: string): string | null {
  try {
    return (JSON.parse(fs.readFileSync(file, 'utf8')) as { token?: string }).token ?? null;
  } catch {
    return null;
  }
}

export function currentLicense(environment: LicenseEnvironment = licenseEnvironment(), nowIso = new Date().toISOString()): LicenseStatus {
  return evaluateLicense(readToken(environment.licenseFile), { publicKeyPem: environment.publicKeyPem, machineId: environment.machineId, nowIso });
}

export class LicenseError extends Error {
  // A plain field, not a constructor parameter property: the server runs under Node's type stripping.
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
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
  const body = (await response.json().catch(() => ({}))) as { token?: string; error?: string };
  if (!response.ok || !body.token) throw new LicenseError(body.error || 'فعال‌سازی انجام نشد.', response.status >= 400 ? response.status : 400);

  const status = evaluateLicense(body.token, { publicKeyPem: environment.publicKeyPem, machineId: environment.machineId, nowIso: new Date().toISOString() });
  if (status.state !== 'active') throw new LicenseError('پاسخ سرور مجوز برای این کامپیوتر معتبر نیست.', 502);
  fs.mkdirSync(path.dirname(environment.licenseFile), { recursive: true });
  fs.writeFileSync(environment.licenseFile, JSON.stringify({ token: body.token, licenseKey: key }));
  return status;
}

/** A quiet online confirmation with the stored key. Being offline is not an error until the recheck date passes. */
export async function refreshLicense(environment: LicenseEnvironment = licenseEnvironment(), fetchFn: typeof fetch = fetch): Promise<void> {
  let key = '';
  try {
    key = (JSON.parse(fs.readFileSync(environment.licenseFile, 'utf8')) as { licenseKey?: string }).licenseKey ?? '';
  } catch {
    return;
  }
  if (!key || !environment.serverUrl) return;
  try {
    await activateLicense(key, environment, fetchFn);
  } catch {
    /* kept as it is; the stored licence says when it stops being accepted */
  }
}
