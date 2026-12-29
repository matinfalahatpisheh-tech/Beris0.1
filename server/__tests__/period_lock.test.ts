import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import * as accounting from '../../src/engine/accounting.ts';
import { todayIsoDate } from '../../src/engine/jalali.ts';

// server/db.ts opens <cwd>/data/business.db at import time: import it from a throw-away folder.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beris-period-lock-'));
const prev = process.cwd();
process.chdir(dir);
const { db, getWorkspaceSnapshot, initDatabase } = await import('../db.ts').finally(() => process.chdir(prev));
const { mergePartiesTx } = await import('../routes/extensions.ts');
const { createInvoiceTx, reverseConfirmedInvoiceTx } = await import('../services/invoiceLifecycleService.ts');
const { createMixedSettlementTx, reverseSettlementPaymentTx } = await import('../services/settlementService.ts');
const { transitionPayrollRunTx } = await import('../services/osOperationsService.ts');

const NOW = '2026-06-01T08:00:00.000Z';
let seq = 0;

function setup() {
  const businessId = `biz_lock_${++seq}`;
  const actor = { userId: `usr_lock_${seq}`, businessId, name: 'مدیر', role: 'owner' as const };
  const lock = (lockedUntilIso: string | null) =>
    db.prepare('UPDATE businesses SET settings_json = ? WHERE id = ?').run(JSON.stringify({ lockedUntilIso, defaultTaxRateBps: 0, enabledModules: [] }), businessId);
  db.prepare(`INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
    VALUES (?, 'تست', 'general', 'مدیر', '{}', 1, ?)`).run(businessId, NOW);
  lock(null);
  const [a, dup] = [`pty_a_${seq}`, `pty_dup_${seq}`];
  for (const id of [a, dup]) {
    db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
      VALUES (?, ?, ?, 'both', '', '', 0, ?)`).run(id, businessId, id, NOW);
  }
  const sell = (partyId: string, amountRial: number, issueDateIso = '2026-06-01') =>
    createInvoiceTx(db, {
      actor, type: 'sale', partyId, confirmNow: true, issueDateIso,
      lines: [{ description: 'خدمت', qty: 1, unit: 'عدد', unitPriceRial: amountRial }],
    }).invoice;
  const receive = (partyId: string, amountRial: number, dateIso?: string) =>
    createMixedSettlementTx(db, actor, { direction: 'receive', partyId, dateIso, instruments: [{ kind: 'cash', amountRial }] });
  const journals = () =>
    db.prepare('SELECT id, lines_json FROM journal_entries WHERE business_id = ? ORDER BY id').all(businessId) as Array<{ id: string; lines_json: string }>;
  const balances = () => {
    const s = getWorkspaceSnapshot(businessId)!;
    return Object.fromEntries(
      accounting.computePartyBalances(s.parties, s.invoices, s.checks, s.journalEntries, todayIsoDate()).map((b) => [b.partyId, b.netReceivableRial])
    );
  };
  return { businessId, actor, lock, a, dup, sell, receive, journals, balances };
}

beforeAll(() => initDatabase());

describe('a locked period takes no new entry', () => {
  it('refuses to reverse a settlement when today is locked', () => {
    const t = setup();
    const pay = t.receive(t.a, 1_000);
    t.lock(todayIsoDate());
    expect(() => reverseSettlementPaymentTx(db, t.actor, { paymentId: pay.id, reason: 'اشتباه ثبت شد' })).toThrow(/قفل/);
    expect(t.journals()).toHaveLength(1);
  });

  it('refuses to post payroll when today is locked', () => {
    const t = setup();
    db.prepare(`INSERT INTO payroll_runs (id, business_id, period_jalali, status, policy_disclaimer_fa, lines_json, created_by, created_at, updated_at)
      VALUES (?, ?, '1405/03', 'batch_paid', '', ?, 'usr_x', ?, ?)`).run(`pr_${t.businessId}`, t.businessId, JSON.stringify([
      { baseSalaryRial: 1000, overtimePayRial: 0, commissionRial: 0, taxAndInsuranceEstimateRial: 0, advanceDeductionRial: 0, loanDeductionRial: 0, netPayableRial: 1000 },
    ]), NOW, NOW);
    t.lock(todayIsoDate());
    expect(() => transitionPayrollRunTx(db, t.actor, { runId: `pr_${t.businessId}`, nextStatus: 'posted' })).toThrow(/قفل/);
    expect(t.journals()).toHaveLength(0);
  });

  it('refuses an invoice reversal, which is dated today, when today is locked', () => {
    const t = setup();
    const inv = t.sell(t.a, 1_000, '2099-01-01');
    t.lock(todayIsoDate());
    expect(() => reverseConfirmedInvoiceTx(db, { actor: t.actor, invoiceId: inv.id })).toThrow(/قفل/);
  });

  it('accepts only real YYYY-MM-DD dates', () => {
    for (const bad of ['2026-03-20T10:00', '2026-13-01', '2026-02-30', '1405/01/01', '']) {
      expect(() => accounting.assertPeriodNotLocked(bad, '2026-03-20'), bad).toThrow();
      expect(() => accounting.assertPeriodNotLocked(bad, null), bad).toThrow();
    }
    expect(() => accounting.assertPeriodNotLocked('2026-03-21', '2026-03-20')).not.toThrow();
    // A lock that cannot be read must not count as no lock.
    expect(() => accounting.assertPeriodNotLocked('2026-03-21', '1405/01/01')).toThrow();
    const t = setup();
    expect(() => t.receive(t.a, 1_000, '1405/01/01')).toThrow(/تاریخ/);
    expect(t.journals()).toHaveLength(0);
  });

  it('a period lock setting must be a real date or null', () => {
    expect(accounting.parsePeriodLock(null)).toBeNull();
    expect(accounting.parsePeriodLock('2026-03-20')).toBe('2026-03-20');
    for (const bad of ['1405/01/01', '2026-03-20T10:00', '']) expect(() => accounting.parsePeriodLock(bad), bad).toThrow(/تاریخ/);
  });
});

describe('merging two parties', () => {
  it('leaves posted entries alone and still shows one balance', () => {
    const t = setup();
    t.sell(t.a, 1_000);
    const inv = t.sell(t.dup, 5_000);
    const pay = t.receive(t.dup, 2_000);
    t.lock('2026-06-30');
    const before = t.journals();
    mergePartiesTx(db, t.actor, { id: t.a, name: t.a }, { id: t.dup, name: t.dup });
    expect(t.journals()).toEqual(before);
    expect(t.balances()).toEqual({ [t.a]: 4_000 });
    // The payment followed its party, so it can still be allocated and reversed.
    expect(db.prepare('SELECT party_id AS p FROM settlement_payments WHERE id = ?').get(pay.id)).toEqual({ p: t.a });
    reverseSettlementPaymentTx(db, t.actor, { paymentId: pay.id, reason: 'اشتباه ثبت شد' });
    expect(t.balances()).toEqual({ [t.a]: 6_000 });
    t.lock(null);
    reverseConfirmedInvoiceTx(db, { actor: t.actor, invoiceId: inv.id });
    expect(t.balances()).toEqual({ [t.a]: 1_000 });
  });

  it('moves every document of the duplicate, also through a second merge', () => {
    const t = setup();
    const third = `pty_c_${t.businessId}`;
    db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
      VALUES (?, ?, 'ج', 'both', '', '', 0, ?)`).run(third, t.businessId, NOW);
    t.sell(t.dup, 5_000);
    const refs = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('party_merges')").all() as Array<{ name: string }>)
      .flatMap(({ name }) => (db.prepare(`PRAGMA table_info(${name})`).all() as Array<{ name: string; notnull: number; dflt_value: unknown; type: string; pk: number }>)
        .filter((c) => c.name === 'party_id' || c.name === 'supplier_id').map((c) => ({ table: name, column: c.name })));
    expect(refs.length).toBeGreaterThan(12);
    // One row of the duplicate in every table that points at a party.
    for (const { table, column } of refs) {
      if (table === 'invoices') continue;
      const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string; notnull: number; dflt_value: unknown; type: string; pk: number }>)
        .filter((c) => c.pk || (c.notnull && c.dflt_value === null) || c.name === column);
      db.exec('PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON');
      db.prepare(`INSERT INTO ${table} (${cols.map((c) => c.name).join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(
        ...cols.map((c) => (c.name === column ? t.dup : c.name === 'business_id' ? t.businessId : c.name === 'id' ? `x_${table}_${t.businessId}` : c.type === 'INTEGER' ? 1 : c.name.endsWith('_json') ? '[]' : `x_${c.name}_${t.businessId}`))
      );
      db.exec('PRAGMA foreign_keys = ON; PRAGMA ignore_check_constraints = OFF');
    }
    mergePartiesTx(db, t.actor, { id: t.a, name: t.a }, { id: t.dup, name: t.dup });
    mergePartiesTx(db, t.actor, { id: third, name: 'ج' }, { id: t.a, name: t.a });
    for (const { table, column } of refs) {
      const row = db.prepare(`SELECT DISTINCT ${column} AS p FROM ${table} WHERE business_id = ?`).all(t.businessId);
      expect([table, row]).toEqual([table, [{ p: third }]]);
      db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(`x_${table}_${t.businessId}`);
    }
    expect(t.balances()).toEqual({ [third]: 5_000 });
  });
});
