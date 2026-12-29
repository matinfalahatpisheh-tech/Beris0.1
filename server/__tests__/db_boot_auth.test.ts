import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../migrations.ts';
import { enrichMedicalMasterData, ensureMedicalDemoBusiness } from '../seedMedical.ts';

// server/db.ts opens <cwd>/data/business.db at import; import it from a temp cwd so the shared DB is untouched.
async function importWithTempCwd<T>(load: () => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beris-db-boot-'));
  const prev = process.cwd();
  process.chdir(dir);
  try {
    return await load();
  } finally {
    process.chdir(prev);
  }
}

const dbMod = await importWithTempCwd(() => import('../db.ts'));
const orgMod = await import('../services/organizationService.ts');
const authMod = await import('../services/authorizationService.ts');

const NOW = '2026-12-01T00:00:00.000Z';

function memDb(): DatabaseSync {
  const d = new DatabaseSync(':memory:');
  runMigrations(d);
  return d;
}

function seedBusiness(d: DatabaseSync) {
  d.prepare(
    `INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
     VALUES ('biz_t', 'T', 'x', 'o', '{"enabledModules":[]}', 1, ?)`
  ).run(NOW);
  const ins = d.prepare(
    `INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at)
     VALUES (?, 'biz_t', ?, ?, 'h', ?, ?)`
  );
  ins.run('u_owner', 'Owner', '0911', 'owner', NOW);
  ins.run('u_acc', 'Acc', '0912', 'accountant', NOW);
  ins.run('u_sales', 'Sales', '0913', 'salesperson', NOW);
  ins.run('u_none', 'NoPolicy', '0914', 'buyer', NOW);
  d.prepare(
    `INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at)
     VALUES ('wh1', 'biz_t', 'W', 'W1', '', 1, ?)`
  ).run(NOW);
}

describe('prepareCached', () => {
  it('returns the same statement per handle + SQL and separate ones per handle', () => {
    const a = new DatabaseSync(':memory:');
    const b = new DatabaseSync(':memory:');
    a.exec('CREATE TABLE t (x INTEGER)');
    b.exec('CREATE TABLE t (x INTEGER)');
    const s1 = dbMod.prepareCached(a, 'INSERT INTO t (x) VALUES (?)');
    expect(dbMod.prepareCached(a, 'INSERT INTO t (x) VALUES (?)')).toBe(s1);
    expect(dbMod.prepareCached(a, 'SELECT x FROM t')).not.toBe(s1);
    expect(dbMod.prepareCached(b, 'INSERT INTO t (x) VALUES (?)')).not.toBe(s1);
    s1.run(1);
    s1.run(2);
    expect(dbMod.prepareCached(a, 'SELECT x FROM t ORDER BY x').all()).toEqual([{ x: 1 }, { x: 2 }]);
    expect(dbMod.prepareCached(b, 'SELECT x FROM t').all()).toEqual([]);
  });
});

describe('boot helpers (in-memory database)', () => {
  it('ensureOpeningValuationLayers / ensureDefaultPoliciesAndPods are idempotent and leave no open transaction', () => {
    const d = memDb();
    seedBusiness(d);
    d.prepare(
      `INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold)
       VALUES ('p1', 'biz_t', 'S1', 'P', 'u', 200, 100, 7, 1)`
    ).run();

    dbMod.ensureOpeningValuationLayers(d);
    dbMod.ensureDefaultPoliciesAndPods(d);
    expect(d.isTransaction).toBe(false);
    const snapshot = () => ({
      layers: d.prepare('SELECT id, remaining_qty FROM stock_valuation_layers ORDER BY id').all(),
      policies: d.prepare('SELECT user_id FROM user_policies ORDER BY user_id').all(),
      pods: d.prepare('SELECT id FROM work_pods ORDER BY id').all(),
      handoffs: d.prepare('SELECT id FROM pod_handoff_items ORDER BY id').all(),
    });
    const first = snapshot();
    expect(first.layers).toEqual([{ id: 'svl_open_p1', remaining_qty: 7 }]);
    expect(first.policies).toHaveLength(4);
    // A real business starts without sample pods and handoffs.
    expect(first.pods).toHaveLength(0);
    expect(first.handoffs).toHaveLength(0);

    dbMod.ensureOpeningValuationLayers(d);
    dbMod.ensureDefaultPoliciesAndPods(d);
    expect(snapshot()).toEqual(first);
    d.close();
  });
});

describe('enrichMedicalMasterData runs once per database', () => {
  it('does not re-populate a field the user cleared to NULL on later runs', () => {
    const d = memDb();
    ensureMedicalDemoBusiness(d); // creates the demo business and runs the enrichment once
    const hospital = () =>
      d.prepare("SELECT assigned_salesperson_id AS sp, follow_up_note AS note FROM parties WHERE id = 'pty_med_hospital'").get() as {
        sp: string | null;
        note: string | null;
      };
    expect(hospital().sp).toBe('usr_med_sales');

    d.prepare("UPDATE parties SET assigned_salesperson_id = NULL, assigned_salesperson_name = NULL, follow_up_note = NULL WHERE id = 'pty_med_hospital'").run();
    d.prepare("UPDATE products SET barcode = NULL WHERE id = 'prd_med_glove'").run();

    enrichMedicalMasterData(d); // what every restart used to do
    ensureMedicalDemoBusiness(d);

    expect(hospital()).toEqual({ sp: null, note: null });
    expect((d.prepare("SELECT barcode FROM products WHERE id = 'prd_med_glove'").get() as { barcode: string | null }).barcode).toBeNull();
    expect(d.isTransaction).toBe(false);
    d.close();
  });

  it('runs once for an existing database that has no marker yet, then never again', () => {
    const d = memDb();
    ensureMedicalDemoBusiness(d);
    d.prepare("DELETE FROM document_sequences WHERE business_id = 'biz_medical' AND prefix LIKE '__seed_%'").run();
    d.prepare("UPDATE parties SET assigned_salesperson_id = NULL WHERE id = 'pty_med_hospital'").run();

    enrichMedicalMasterData(d); // legacy database: first run after upgrade backfills
    const sp = () => (d.prepare("SELECT assigned_salesperson_id AS sp FROM parties WHERE id = 'pty_med_hospital'").get() as { sp: string | null }).sp;
    expect(sp()).toBe('usr_med_sales');

    d.prepare("UPDATE parties SET assigned_salesperson_id = NULL WHERE id = 'pty_med_hospital'").run();
    enrichMedicalMasterData(d);
    expect(sp()).toBeNull();
    expect((d.prepare("SELECT COUNT(*) AS c FROM document_sequences WHERE prefix LIKE '__seed_%'").get() as { c: number }).c).toBe(1);
    d.close();
  });
});

describe('resolveEffectiveUserAuthorities / resolveEffectiveAuthContext', () => {
  function withDelegations() {
    const d = memDb();
    seedBusiness(d);
    dbMod.ensureDefaultPoliciesAndPods(d);
    const ins = d.prepare(
      `INSERT INTO permission_delegations
         (id, business_id, from_user_id, to_user_id, scope_role, max_amount_rial, reason, starts_at_iso, ends_at_iso, active, created_at_iso)
       VALUES (?, 'biz_t', ?, 'u_sales', ?, ?, 'r', '2000-01-01', '2999-12-31', 1, ?)`
    );
    ins.run('d_acc', 'u_acc', 'accountant', 500, NOW); // delegator active
    ins.run('d_none', 'u_none', 'buyer', 900, NOW); // delegator without policy row -> honored
    return d;
  }

  it('honors delegations from active/policy-less delegators and skips deactivated delegators', () => {
    const d = withDelegations();
    d.prepare("DELETE FROM user_policies WHERE user_id = 'u_none'").run();
    const all = orgMod.resolveEffectiveUserAuthorities(d, 'biz_t', 'u_sales');
    expect(all.activeRoles.sort()).toEqual(['accountant', 'buyer']);
    expect(all.maxApprovalLimitRial).toBe(900);

    d.prepare("UPDATE user_policies SET active = 0 WHERE user_id = 'u_acc'").run();
    const afterDeactivate = orgMod.resolveEffectiveUserAuthorities(d, 'biz_t', 'u_sales');
    expect(afterDeactivate.activeRoles).toEqual(['buyer']);
    expect(afterDeactivate.maxApprovalLimitRial).toBe(900);

    d.prepare(
      "INSERT INTO user_policies (user_id, business_id, full_name, role, active, shift_json, updated_at) VALUES ('u_none','biz_t','n','buyer',0,'{}',?)"
    ).run(NOW);
    expect(orgMod.resolveEffectiveUserAuthorities(d, 'biz_t', 'u_sales').activeRoles).toEqual([]);
    d.close();
  });

  it('does not query user_policies once per delegation', () => {
    const d = withDelegations();
    const prepared: string[] = [];
    const realPrepare = d.prepare.bind(d);
    (d as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
      prepared.push(sql);
      return realPrepare(sql);
    };
    orgMod.resolveEffectiveUserAuthorities(d, 'biz_t', 'u_sales');
    orgMod.resolveEffectiveUserAuthorities(d, 'biz_t', 'u_sales');
    // 2 statements prepared in total (positions + delegations), cached for the second call.
    expect(prepared.length).toBe(2);
    expect(prepared.filter((s) => /FROM user_policies/.test(s))).toHaveLength(0);
    d.close();
  });

  it('only swallows the "table does not exist yet" case when building the auth context', () => {
    const actor = { userId: 'u_sales', businessId: 'biz_t', role: 'salesperson' as const };
    const missing = memDb();
    seedBusiness(missing);
    dbMod.ensureDefaultPoliciesAndPods(missing);
    missing.exec('DROP TABLE position_assignments; DROP TABLE permission_delegations;');
    expect(authMod.resolveEffectiveAuthContext(missing, actor).userId).toBe('u_sales');
    missing.close();

    const broken = memDb();
    seedBusiness(broken);
    dbMod.ensureDefaultPoliciesAndPods(broken);
    broken.exec('DROP TABLE permission_delegations; CREATE TABLE permission_delegations (id TEXT);');
    expect(() => authMod.resolveEffectiveAuthContext(broken, actor)).toThrow(/no such column/i);
    broken.close();
  });

  it('resolveEffectiveAuthContext with pre-resolved inputs equals the self-resolved context', () => {
    const d = withDelegations();
    const actor = { userId: 'u_sales', businessId: 'biz_t', role: 'salesperson' as const };
    const policy = dbMod.loadUserPolicyRow(d, 'biz_t', 'u_sales');
    const self = authMod.resolveEffectiveAuthContext(d, actor);
    const pre = authMod.resolveEffectiveAuthContext(d, actor, { userRole: 'salesperson', policy, enabledModules: [] });
    expect({ ...pre, resolvedAtIso: '' }).toEqual({ ...self, resolvedAtIso: '' });
    d.close();
  });
});
