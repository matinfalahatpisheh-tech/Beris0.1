import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from '../../migrations.ts';
import { createMixedSettlementTx, getSettlementOverview } from '../settlementService.ts';

const actor = { userId: 'usr_owner', businessId: 'biz_test', name: 'مدیر تست', role: 'owner' as const };

function makeDb() {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  const now = '2026-12-22T08:00:00.000Z';
  for (const [id, type] of [
    ['pty_a', 'customer'],
    ['pty_b', 'customer'],
    ['pty_s', 'supplier'],
  ]) {
    db.prepare(
      `INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
       VALUES (?, 'biz_test', ?, ?, '', '', 0, ?)`
    ).run(id, `طرف ${id}`, type, now);
  }
  return db;
}

function addInvoice(
  db: DatabaseSync,
  id: string,
  o: { type?: string; status?: string; party?: string; total?: number; date?: string; json?: string }
) {
  db.prepare(
    `INSERT INTO invoices (id, business_id, number, type, status, party_id, party_name, issue_date_iso, due_date_iso, data_json, created_by, created_at)
     VALUES (?, 'biz_test', ?, ?, ?, ?, 'x', ?, ?, ?, 'u', '2026-01-01')`
  ).run(
    id,
    `N-${id}`,
    o.type ?? 'sale',
    o.status ?? 'confirmed',
    o.party ?? 'pty_a',
    o.date ?? '2026-12-01',
    o.date ?? '2026-12-01',
    o.json ?? JSON.stringify({ grandTotalRial: o.total ?? 1000 })
  );
}

const receive = (db: DatabaseSync, invoiceId: string, amountRial = 500, partyId = 'pty_a') =>
  createMixedSettlementTx(db, actor, {
    direction: 'receive',
    partyId,
    instruments: [{ kind: 'cash', amountRial: 1000 }],
    allocations: [{ invoiceId, amountRial }],
  });

describe('settlement allocation validation', () => {
  it('rejects draft, reversed, other-party and wrong-direction invoices; accepts valid', () => {
    const db = makeDb();
    addInvoice(db, 'draft', { status: 'draft' });
    addInvoice(db, 'rev', { status: 'reversed' });
    addInvoice(db, 'other', { party: 'pty_b' });
    addInvoice(db, 'purch', { type: 'purchase' });
    addInvoice(db, 'ok', {});
    addInvoice(db, 'pret', { type: 'purchase_return', party: 'pty_s' });
    expect(() => receive(db, 'draft')).toThrow(/تأیید/);
    expect(() => receive(db, 'rev')).toThrow(/تأیید/);
    expect(() => receive(db, 'other')).toThrow(/طرف‌حساب/);
    expect(() => receive(db, 'purch')).toThrow(/سازگار/);
    expect(() => receive(db, 'ok', 5000)).toThrow(/بیشتر از مانده/);
    expect(receive(db, 'ok').allocatedAmountRial).toBe(500);
    expect(receive(db, 'pret', 500, 'pty_s').allocatedAmountRial).toBe(500);
  });
});

describe('an allocation the server cannot read', () => {
  it('stops the receipt instead of posting the money without its invoice', () => {
    const db = makeDb();
    addInvoice(db, 'ok', {});
    const post = (allocation: { invoiceId?: unknown; amountRial?: unknown }) =>
      createMixedSettlementTx(db, actor, {
        direction: 'receive',
        partyId: 'pty_a',
        instruments: [{ kind: 'cash', amountRial: 1000 }],
        allocations: [{ invoiceId: 'ok', amountRial: 300 }, allocation as { invoiceId: string; amountRial: number }],
      });
    for (const bad of [
      { invoiceId: 'ok2', amountRial: -5 },
      { invoiceId: 'ok2', amountRial: 'abc' },
      { invoiceId: 'ok2', amountRial: 0 },
      { invoiceId: 'ok2' },
      { invoiceId: '', amountRial: 500 },
      { amountRial: 500 },
    ]) {
      expect(() => post(bad), JSON.stringify(bad)).toThrow(/تخصیص/);
    }
    expect(() =>
      createMixedSettlementTx(db, actor, {
        direction: 'receive', partyId: 'pty_a', instruments: [{ kind: 'cash', amountRial: 1000 }], allocations: { invoiceId: 'ok', amountRial: 300 } as never,
      })
    ).toThrow(/تخصیص/);
    expect(db.prepare('SELECT COUNT(*) AS c FROM settlement_payments').get()).toEqual({ c: 0 });
    expect(db.prepare('SELECT COUNT(*) AS c FROM journal_entries').get()).toEqual({ c: 0 });
  });
});

describe('settlement overview', () => {
  it('lists old unpaid invoices beyond the 120 newest and skips settled ones', () => {
    const db = makeDb();
    addInvoice(db, 'old_unpaid', { date: '2020-01-01', total: 777 });
    for (let i = 0; i < 125; i++) {
      addInvoice(db, `paid_${i}`, {
        date: '2026-11-01',
        json: JSON.stringify({ grandTotalRial: 100, paidCashRial: 100 }),
      });
    }
    const ov = getSettlementOverview(db, actor);
    expect(ov.openInvoices.map((i) => i.invoiceId)).toEqual(['old_unpaid']);
    expect(ov.openInvoices[0]).toMatchObject({ outstandingRial: 777, allocatedRial: 0, partyId: 'pty_a' });
  });

  it('keeps allocation sums and payment allocations', () => {
    const db = makeDb();
    addInvoice(db, 'ok', { total: 1000 });
    receive(db, 'ok', 400);
    const ov = getSettlementOverview(db, actor);
    expect(ov.openInvoices[0]).toMatchObject({ allocatedRial: 400, outstandingRial: 600 });
    expect(ov.payments[0].allocations).toHaveLength(1);
  });
});
