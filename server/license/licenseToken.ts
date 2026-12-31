/**
 * Reading a licence. The vendor's licence server signs a small statement ("this licence, on this computer,
 * for this customer, confirmed at this time") with a private key only it holds; the installation checks
 * the signature with the public key it was built with. Nothing here talks to the network.
 */
import { createPublicKey, verify } from 'node:crypto';

/** Must match `RECHECK_DAYS` in license-server/issue.mjs: the token carries the date, this is for messages. */
export const LICENSE_RECHECK_DAYS = 14;
/** After this long the installation quietly asks the licence server for a fresh confirmation. */
const REFRESH_AFTER_MS = 24 * 60 * 60 * 1000;

/** `refused`: the licence server said no at an online confirmation (revoked, ended, or moved to another computer). */
export type LicenseState = 'active' | 'missing' | 'invalid' | 'wrong_machine' | 'expired' | 'recheck_required' | 'refused';

export interface LicenseStatus {
  state: LicenseState;
  customer?: string;
  validUntilIso?: string | null;
  recheckByIso?: string;
  /** Still valid, but old enough that an online confirmation should be tried now. */
  refreshDue: boolean;
}

interface LicensePayload {
  v: number;
  key: string;
  machine: string;
  customer: string;
  issuedAtIso: string;
  recheckByIso: string;
  validUntilIso: string | null;
}

export function evaluateLicense(
  token: string | null | undefined,
  context: { publicKeyPem: string; machineId: string; nowIso: string }
): LicenseStatus {
  if (!token || !token.trim()) return { state: 'missing', refreshDue: false };
  const invalid: LicenseStatus = { state: 'invalid', refreshDue: false };
  const [payloadPart, signaturePart, extra] = token.trim().split('.');
  if (!payloadPart || !signaturePart || extra !== undefined || !context.publicKeyPem.trim()) return invalid;

  let payload: LicensePayload;
  try {
    const signed = verify(null, Buffer.from(payloadPart), createPublicKey(context.publicKeyPem), Buffer.from(signaturePart, 'base64url'));
    if (!signed) return invalid;
    payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')) as LicensePayload;
  } catch {
    return invalid;
  }
  if (payload.v !== 1 || typeof payload.machine !== 'string' || typeof payload.recheckByIso !== 'string') return invalid;

  const about = { customer: payload.customer, validUntilIso: payload.validUntilIso, recheckByIso: payload.recheckByIso };
  const now = Date.parse(context.nowIso);
  if (payload.machine !== context.machineId) return { state: 'wrong_machine', ...about, refreshDue: false };
  if (payload.validUntilIso && now > Date.parse(payload.validUntilIso)) return { state: 'expired', ...about, refreshDue: false };
  if (now > Date.parse(payload.recheckByIso)) return { state: 'recheck_required', ...about, refreshDue: true };
  return { state: 'active', ...about, refreshDue: now - Date.parse(payload.issuedAtIso) > REFRESH_AFTER_MS };
}
