// Vendor side: makes the signed licence a Beris installation stores. Plain JavaScript with no
// dependencies, so the licence server can run by itself on any machine with Node 22.5 or newer.
import { createHash, createPrivateKey, sign } from 'node:crypto';

/** How long an installation may run before it must confirm its licence online again. */
export const RECHECK_DAYS = 14;

export function licenseKeyDigest(licenseKey) {
  return createHash('sha256').update(String(licenseKey).trim().toUpperCase()).digest('hex').slice(0, 24);
}

/**
 * @param {{ licenseKey: string, machineId: string, customer: string, validUntilIso: string | null, nowIso: string }} grant
 * @param {string} privateKeyPem Ed25519 private key (PKCS#8 PEM). It never leaves the licence server.
 * @returns {string} `payload.signature`, both base64url
 */
export function issueLicenseToken(grant, privateKeyPem) {
  const issuedAt = Date.parse(grant.nowIso);
  const payload = Buffer.from(
    JSON.stringify({
      v: 1,
      key: licenseKeyDigest(grant.licenseKey),
      machine: grant.machineId,
      customer: grant.customer,
      issuedAtIso: new Date(issuedAt).toISOString(),
      recheckByIso: new Date(issuedAt + RECHECK_DAYS * 86_400_000).toISOString(),
      validUntilIso: grant.validUntilIso ?? null,
    })
  ).toString('base64url');
  const signature = sign(null, Buffer.from(payload), createPrivateKey(privateKeyPem)).toString('base64url');
  return `${payload}.${signature}`;
}
