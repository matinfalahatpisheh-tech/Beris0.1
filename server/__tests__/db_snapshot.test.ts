import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { UserRole } from '../../src/engine/types.ts';

/**
 * server/db.ts opens <cwd>/data/business.db at import time. These tests import it with the
 * working directory switched to a throw-away temp folder, so data/business.db is never touched.
 */
async function importWithTempCwd<T>(load: () => Promise<T>): Promise<{ mod: T; dir: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beris-db-snapshot-'));
  const prev = process.cwd();
  process.chdir(dir);
  try {
    return { mod: await load(), dir };
  } finally {
    process.chdir(prev);
  }
}

const { mod: dbMod, dir: tempDir } = await importWithTempCwd(() => import('../db.ts'));
const { getUserScopedWorkspaceSnapshot } = await import('../services/workspaceScopeService.ts');

dbMod.initDatabase();

const SNAPSHOT_KEYS = [
  'business', 'businesses', 'users', 'parties', 'partyActivities', 'products', 'productSuppliers',
  'warehouses', 'batches', 'stockValuationLayers', 'inventoryMovements', 'contracts', 'invoices',
  'checks', 'expenses', 'journalEntries', 'reviewQueue', 'auditLogs', 'messages', 'aiMemories',
  'automations', 'paymentPromises', 'employees', 'fixedAssets', 'loans', 'userPolicies',
  'activeUserPolicy', 'roleWorkspaceConfig', 'workPods', 'payrollRuns',
].sort();

const businessIds = (dbMod.db.prepare('SELECT id FROM businesses ORDER BY id').all() as Array<{ id: string }>).map((r) => r.id);
const allUsers = dbMod.db
  .prepare('SELECT id, business_id, name, role FROM users ORDER BY id')
  .all() as Array<{ id: string; business_id: string; name: string; role: UserRole }>;

function actorOf(u: { id: string; business_id: string; name: string; role: UserRole }) {
  return { userId: u.id, businessId: u.business_id, name: u.name, role: u.role };
}

describe('db.ts workspace snapshot (temp database, never data/business.db)', () => {
  it('runs against a temp database and seeds the three isolated demo businesses', () => {
    expect(path.resolve(process.cwd())).not.toBe(path.resolve(tempDir));
    expect(fs.existsSync(path.join(tempDir, 'data', 'business.db'))).toBe(true);
    expect(businessIds).toEqual(['biz_bahar', 'biz_medical', 'biz_new']);

    const counts = dbMod.db.prepare(
      `SELECT b.id,
        (SELECT COUNT(*) FROM users u WHERE u.business_id = b.id) AS users,
        (SELECT COUNT(*) FROM parties p WHERE p.business_id = b.id) AS parties,
        (SELECT COUNT(*) FROM products p WHERE p.business_id = b.id) AS products,
        (SELECT COUNT(*) FROM invoices i WHERE i.business_id = b.id) AS invoices,
        (SELECT COUNT(*) FROM warehouses w WHERE w.business_id = b.id) AS warehouses,
        (SELECT COUNT(*) FROM work_pods wp WHERE wp.business_id = b.id) AS pods
       FROM businesses b ORDER BY b.id`
    ).all() as Array<{ id: string; users: number; parties: number; products: number; invoices: number; warehouses: number; pods: number }>;
    const byId = new Map(counts.map((row) => [row.id, row]));

    expect(byId.get('biz_bahar')?.products).toBeGreaterThan(0);
    expect(byId.get('biz_bahar')?.invoices).toBeGreaterThan(0);
    expect(byId.get('biz_medical')?.products).toBeGreaterThan(0);
    expect(byId.get('biz_medical')?.parties).toBeGreaterThan(0);
    expect(byId.get('biz_new')?.users).toBe(1);
    expect(byId.get('biz_new')?.parties).toBe(0);
    expect(byId.get('biz_new')?.products).toBe(0);
    expect(byId.get('biz_new')?.invoices).toBe(0);
    expect(byId.get('biz_new')?.warehouses).toBe(0);
    expect(byId.get('biz_new')?.pods).toBe(0);
  });

  it('keeps the exact snapshot field set and the unscoped list of all businesses', () => {
    const snap = dbMod.getWorkspaceSnapshot(businessIds[0]!)!;
    expect(Object.keys(snap).sort()).toEqual(SNAPSHOT_KEYS);
    expect(snap.businesses.map((b) => b.id).sort()).toEqual([...businessIds].sort());
    expect(snap.activeUserPolicy).toBeNull();
  });

  it('includeAllBusinesses:false returns only the tenant business and identical other fields', () => {
    const full = dbMod.getWorkspaceSnapshot(businessIds[0]!)!;
    const own = dbMod.getWorkspaceSnapshot(businessIds[0]!, undefined, { includeAllBusinesses: false })!;
    expect(own.businesses).toEqual([own.business]);
    expect({ ...own, businesses: null }).toEqual({ ...full, businesses: null });
  });

  it('cached statements are not stale: later writes show up in the next snapshot', () => {
    const bid = businessIds[0]!;
    const before = dbMod.getWorkspaceSnapshot(bid)!.messages.length;
    dbMod.db
      .prepare(
        `INSERT INTO messages (id, business_id, party_id, channel, tone, body, created_at)
         VALUES ('msg_cache_probe', ?, 'p', 'sms', 'formal', 'x', '2026-01-01T00:00:00.000Z')`
      )
      .run(bid);
    expect(dbMod.getWorkspaceSnapshot(bid)!.messages.length).toBe(before + 1);
    dbMod.db.prepare("DELETE FROM messages WHERE id = 'msg_cache_probe'").run();
    expect(dbMod.getWorkspaceSnapshot(bid)!.messages.length).toBe(before);
  });

  it('groups pod handoff items per pod exactly like the old per-pod filter', () => {
    for (const bid of businessIds) {
      const snap = dbMod.getWorkspaceSnapshot(bid)!;
      const rows = dbMod.db
        .prepare('SELECT id, pod_id FROM pod_handoff_items WHERE business_id = ? ORDER BY updated_at DESC')
        .all(bid) as Array<{ id: string; pod_id: string }>;
      for (const pod of snap.workPods) {
        expect(pod.items.map((i) => i.id)).toEqual(rows.filter((r) => r.pod_id === pod.id).map((r) => r.id));
      }
    }
  });

  it('scoped snapshot only ever lists the own tenant, for every seeded user', () => {
    for (const u of allUsers) {
      const scoped = getUserScopedWorkspaceSnapshot(dbMod.db, actorOf(u), { includeWorkTasks: false });
      expect(scoped.businesses.map((b) => b.id)).toEqual([u.business_id]);
      expect(scoped.business.id).toBe(u.business_id);
      expect(scoped.authContext?.userId).toBe(u.id);
    }
  });

  it('scoped snapshot fails closed for a non-member and for a deactivated user', () => {
    const owner = allUsers[0]!;
    expect(() =>
      getUserScopedWorkspaceSnapshot(dbMod.db, { ...actorOf(owner), userId: 'usr_does_not_exist' })
    ).toThrow(/عضو این کسب/);
    expect(() =>
      getUserScopedWorkspaceSnapshot(dbMod.db, { ...actorOf(owner), businessId: businessIds.find((b) => b !== owner.business_id)! })
    ).toThrow(/عضو این کسب/);

    dbMod.db.prepare('UPDATE user_policies SET active = 0 WHERE user_id = ?').run(owner.id);
    try {
      expect(() => getUserScopedWorkspaceSnapshot(dbMod.db, actorOf(owner))).toThrow(/غیرفعال/);
    } finally {
      dbMod.db.prepare('UPDATE user_policies SET active = 1 WHERE user_id = ?').run(owner.id);
    }
  });
});

/**
 * Before/after proof: the untouched original sources (read-only backup copy) are loaded against the
 * SAME temp database and their output must be deep-equal to the new code for every business/user.
 * Skipped automatically when the backup folder or its imports are unavailable.
 */
const BACKUP_DB = 'D:/Beris0.1-backup-2026-12-28/server/db.ts';
const BACKUP_SCOPE = 'D:/Beris0.1-backup-2026-12-28/server/services/workspaceScopeService.ts';
let legacy: { db: typeof import('../db.ts'); scope: typeof import('../services/workspaceScopeService.ts') } | null = null;
if (fs.existsSync(BACKUP_DB)) {
  try {
    const prev = process.cwd();
    process.chdir(tempDir);
    try {
      legacy = {
        db: (await import(/* @vite-ignore */ pathToFileURL(BACKUP_DB).href)) as typeof import('../db.ts'),
        scope: (await import(/* @vite-ignore */ pathToFileURL(BACKUP_SCOPE).href)) as typeof import('../services/workspaceScopeService.ts'),
      };
    } finally {
      process.chdir(prev);
    }
  } catch {
    legacy = null;
  }
}

describe.skipIf(!legacy)('snapshot output is identical to the original implementation', () => {
  it('getWorkspaceSnapshot matches for every business and user', () => {
    for (const u of allUsers) {
      const cu = { id: u.id, role: u.role };
      expect(dbMod.getWorkspaceSnapshot(u.business_id, cu)).toEqual(legacy!.db.getWorkspaceSnapshot(u.business_id, cu));
    }
    for (const bid of businessIds) {
      expect(dbMod.getWorkspaceSnapshot(bid)).toEqual(legacy!.db.getWorkspaceSnapshot(bid));
    }
    expect(dbMod.getWorkspaceSnapshot('biz_missing')).toBeNull();
  });

  it('getUserScopedWorkspaceSnapshot matches for every seeded user', () => {
    for (const u of allUsers) {
      const a = actorOf(u);
      const next = getUserScopedWorkspaceSnapshot(dbMod.db, a, { includeWorkTasks: false });
      const old = legacy!.scope.getUserScopedWorkspaceSnapshot(legacy!.db.db, a, { includeWorkTasks: false });
      // resolvedAtIso is a wall-clock timestamp taken at resolution time; everything else must match.
      const strip = <T extends { authContext?: object }>(s: T) => ({
        ...s,
        authContext: { ...s.authContext, resolvedAtIso: '<time>' },
      });
      expect(strip(next)).toEqual(strip(old));
    }
  });
});
