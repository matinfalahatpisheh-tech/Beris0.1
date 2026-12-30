import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { issueLicenseToken } from '../../../license-server/issue.mjs';
import { evaluateLicense, LICENSE_RECHECK_DAYS } from '../licenseToken.ts';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

const issue = (over: Record<string, unknown> = {}) =>
  issueLicenseToken(
    { licenseKey: 'BRS-AAAA-BBBB-CCCC', machineId: 'machine-1', customer: 'پخش بهار', validUntilIso: null, nowIso: '2026-12-30T08:00:00.000Z', ...over },
    privateKeyPem
  );
const check = (token: string | null, over: Record<string, unknown> = {}) =>
  evaluateLicense(token, { publicKeyPem, machineId: 'machine-1', nowIso: '2026-12-31T08:00:00.000Z', ...over });

describe('licence: this program belongs to one business on one computer', () => {
  it('accepts a licence issued for this computer', () => {
    const status = check(issue());
    expect(status.state).toBe('active');
    expect(status.customer).toBe('پخش بهار');
  });

  it('has no licence until one is activated', () => {
    expect(check(null).state).toBe('missing');
    expect(check('').state).toBe('missing');
  });

  it('refuses a licence copied to another computer', () => {
    expect(check(issue(), { machineId: 'machine-2' }).state).toBe('wrong_machine');
  });

  it('refuses a licence that was edited or signed by someone else', () => {
    const [payload, signature] = issue().split('.');
    const edited = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url').toString()), machine: 'machine-2' })).toString('base64url');
    expect(check(`${edited}.${signature}`, { machineId: 'machine-2' }).state).toBe('invalid');

    const other = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const forged = issueLicenseToken({ licenseKey: 'X', machineId: 'machine-1', customer: 'x', validUntilIso: null, nowIso: '2026-12-30T08:00:00.000Z' }, other);
    expect(check(forged).state).toBe('invalid');
    expect(check('not-a-token').state).toBe('invalid');
  });

  it('ends when the licence period ends', () => {
    const token = issue({ validUntilIso: '2027-01-10T00:00:00.000Z' });
    expect(check(token, { nowIso: '2027-01-09T00:00:00.000Z' }).state).toBe('active');
    expect(check(token, { nowIso: '2027-01-11T00:00:00.000Z' }).state).toBe('expired');
  });

  it('must be confirmed online again within the recheck period, and says when it is getting close', () => {
    const token = issue();
    const day = (n: number) => new Date(Date.parse('2026-12-30T08:00:00.000Z') + n * 86_400_000).toISOString();
    expect(check(token, { nowIso: day(0.5) }).refreshDue).toBe(false);
    expect(check(token, { nowIso: day(2) })).toMatchObject({ state: 'active', refreshDue: true });
    expect(check(token, { nowIso: day(LICENSE_RECHECK_DAYS + 1) }).state).toBe('recheck_required');
  });

  it('cannot be judged without the vendor\'s public key', () => {
    expect(evaluateLicense(issue(), { publicKeyPem: '', machineId: 'machine-1', nowIso: '2026-12-31T08:00:00.000Z' }).state).toBe('invalid');
  });
});
