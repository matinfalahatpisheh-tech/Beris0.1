import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { computeCashFlowForecast, computeLiquiditySummary } from '../../src/engine/accounting.ts';
import type { InvoiceRecord } from '../../src/engine/types.ts';

// server/db.ts opens <cwd>/data/business.db at import time: import it from a throw-away folder.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beris-open-balance-'));
const prev = process.cwd();
process.chdir(dir);
const { db, getWorkspaceSnapshot, initDatabase } = await import('../db.ts').finally(() => process.chdir(prev));
const { runMigrations } = await import('../migrations.ts');
const { createInvoiceTx } = await import('../services/invoiceLifecycleService.ts');
const { computeInvoiceOutstandingRial, createMixedSettlementTx, recordPartySettlementTx, reverseSettlementPaymentTx } =
  await import('../services/settlementService.ts');

const NOW = '2026-06-01T08:00:00.000Z';
const DAY = '2026-06-01';
let seq = 0;

/** A fresh business per test, so the figures of one never reach another. */
function setup() {
  const businessId = `biz_open_${++seq}`;
  const actor = { userId: `usr_${seq}`, businessId, name: 'مدیر', role: 'owner' as const };
  db.prepare(`INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
    VALUES (?, 'تست', 'general', 'مدیر', ?, 1, ?)`).run(businessId, JSON.stringify({ lockedUntilIso: null, defaultTaxRateBps: 0, enabledModules: [] }), NOW);
  const partyId = `pty_open_${seq}`;
  db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
    VALUES (?, ?, 'مشتری', 'customer', '', '', 0, ?)`).run(partyId, businessId, NOW);
  const sell = (amountRial: number, issueDateIso = DAY) =>
    createInvoiceTx(db, {
      actor, type: 'sale', partyId, confirmNow: true, issueDateIso,
      lines: [{ description: 'خدمت', qty: 1, unit: 'عدد', unitPriceRial: amountRial }],
    }).invoice;
  const figures = () => {
    const snap = getWorkspaceSnapshot(businessId)!;
    return {
      due7: computeLiquiditySummary(snap.journalEntries, snap.invoices, snap.checks, DAY).receivablesDue7DaysRial,
      forecast: computeCashFlowForecast(snap.journalEntries, snap.invoices, snap.checks, [], DAY, 30).endingProjectedRial,
      open: snap.invoices.map((i: InvoiceRecord) => i.openBalanceRial ?? i.remainingCreditRial),
    };
  };
  const outstanding = (id: string) => computeInvoiceOutstandingRial(db, businessId, id).outstandingRial;
  return { businessId, actor, partyId, sell, figures, outstanding };
}

beforeAll(() => initDatabase());

describe('settled invoices are no longer expected money', () => {
  it('an allocated settlement lowers receivables and is not counted twice in the forecast', () => {
    const t = setup();
    const inv = t.sell(10_000);
    const pay = createMixedSettlementTx(db, t.actor, {
      direction: 'receive', partyId: t.partyId, dateIso: DAY,
      instruments: [{ kind: 'cash', amountRial: 10_000 }], allocations: [{ invoiceId: inv.id, amountRial: 10_000 }],
    });
    expect(t.figures()).toEqual({ due7: 0, forecast: 10_000, open: [0] });
    reverseSettlementPaymentTx(db, t.actor, { paymentId: pay.id, reason: 'اشتباه ثبت شد' });
    expect(t.figures().open).toEqual([10_000]);
  });

  it('the simple receipt form settles the oldest open invoices and can be reversed', () => {
    const t = setup();
    const older = t.sell(6_000, '2026-05-01');
    const newer = t.sell(4_000);
    const res = recordPartySettlementTx(db, t.actor, { partyId: t.partyId, direction: 'receive', channel: 'bank', amountRial: 7_000, dateIso: DAY });
    expect([t.outstanding(older.id), t.outstanding(newer.id)]).toEqual([0, 3_000]);
    expect(t.figures().due7).toBe(3_000);
    reverseSettlementPaymentTx(db, t.actor, { paymentId: res.id, reason: 'اشتباه ثبت شد' });
    expect([t.outstanding(older.id), t.outstanding(newer.id)]).toEqual([6_000, 4_000]);
  });

  it('keeps what is left over as credit of the party', () => {
    const t = setup();
    t.sell(5_000);
    const res = recordPartySettlementTx(db, t.actor, { partyId: t.partyId, direction: 'receive', channel: 'cash', amountRial: 8_000, dateIso: DAY });
    expect(res).toMatchObject({ allocatedAmountRial: 5_000, unallocatedAmountRial: 3_000 });
  });

  it('gives receipts recorded by an older version a settlement row, once, without touching the ledger', () => {
    const t = setup();
    const inv = t.sell(5_000);
    const later = t.sell(9_000, '2026-06-20');
    const insert = db.prepare(`INSERT INTO journal_entries (id, business_id, date_iso, reference_type, reference_id, description, lines_json, created_by, created_at, is_reversal, reverses_entry_id)
      VALUES (?, ?, ?, 'invoice', ?, 'دریافت وجه از مشتری', ?, 'u', ?, ?, ?)`);
    const lines = JSON.stringify([
      { accountCode: '1020', accountName: 'بانک', debitRial: 7_000, creditRial: 0 },
      { accountCode: '1100', accountName: 'دریافتنی', partyId: t.partyId, debitRial: 0, creditRial: 7_000 },
    ]);
    const live = `jrn_stl_stl_${seq}_a`;
    const undone = `jrn_stl_stl_${seq}_b`;
    insert.run(live, t.businessId, DAY, `stl_${seq}_a`, lines, NOW, 0, null);
    insert.run(undone, t.businessId, DAY, `stl_${seq}_b`, lines, NOW, 0, null);
    insert.run(`rev_${undone}`, t.businessId, DAY, undone, '[]', NOW, 1, undone);
    const journals = () => JSON.stringify(db.prepare('SELECT * FROM journal_entries WHERE business_id = ? ORDER BY id').all(t.businessId));
    const before = journals();

    for (let i = 0; i < 2; i++) {
      db.prepare("DELETE FROM schema_migrations WHERE name = '030_register_simple_settlements'").run();
      runMigrations(db);
    }
    const payments = db.prepare('SELECT * FROM settlement_payments WHERE business_id = ?').all(t.businessId);
    expect(payments).toMatchObject([{ journal_entry_id: live, total_amount_rial: 7_000, allocated_amount_rial: 5_000, unallocated_amount_rial: 2_000 }]);
    // An invoice issued after the money came in is left alone.
    expect([t.outstanding(inv.id), t.outstanding(later.id)]).toEqual([0, 9_000]);
    expect(journals()).toBe(before);
  });
});
