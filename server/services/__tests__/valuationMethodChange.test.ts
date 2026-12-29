import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { todayIsoDate } from '../../../src/engine/jalali.ts';
import { runMigrations } from '../../migrations.ts';
import { createInvoiceTx, HttpServiceError } from '../invoiceLifecycleService.ts';
import { assertValuationMethodChange } from '../valuationMethodService.ts';

const actor = { userId: 'usr_owner', businessId: 'biz_val', name: 'مدیر', role: 'owner' as const };
const NOW = '2026-12-22T08:00:00.000Z';

function makeDb(lockedUntilIso: string | null = null) {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  db.prepare(`INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
    VALUES (?, 'تست', 'general', 'مدیر', ?, 1, ?)`).run(
    actor.businessId,
    JSON.stringify({ lockedUntilIso, defaultTaxRateBps: 0, inventoryValuationMethod: 'weighted_avg' }),
    NOW
  );
  db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
    VALUES ('pty', ?, 'طرف', 'both', '', '', 0, ?)`).run(actor.businessId, NOW);
  db.prepare(`INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at) VALUES ('wh', ?, 'انبار', 'W', '', 1, ?)`).run(actor.businessId, NOW);
  db.prepare(`INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
    VALUES ('prd', ?, 'S', 'کالا', 'عدد', 500, 100, 0, 0, 0)`).run(actor.businessId);
  return db;
}
const line = (qty: number, unitPriceRial: number) => ({ productId: 'prd', description: 'کالا', qty, unit: 'عدد', unitPriceRial });
const post = (db: DatabaseSync, type: 'sale' | 'purchase', qty: number, price: number) =>
  createInvoiceTx(db, { actor, type, partyId: 'pty', confirmNow: true, lines: [line(qty, price)] });
const setLock = (db: DatabaseSync, lockedUntilIso: string | null) =>
  db.prepare('UPDATE businesses SET settings_json = ? WHERE id = ?').run(
    JSON.stringify({ lockedUntilIso, defaultTaxRateBps: 0, inventoryValuationMethod: 'weighted_avg' }),
    actor.businessId
  );
const refusal = (run: () => void): number | null => {
  try {
    run();
    return null;
  } catch (err) {
    if (err instanceof HttpServiceError) return err.statusCode;
    throw err;
  }
};

describe('changing how stock is valued', () => {
  it('is allowed before anything has left the warehouse', () => {
    const db = makeDb();
    post(db, 'purchase', 10, 100);
    expect(refusal(() => assertValuationMethodChange(db, actor.businessId, 'fifo'))).toBeNull();
  });

  it('is refused once goods have been sold in the open period', () => {
    const db = makeDb();
    post(db, 'purchase', 10, 100);
    post(db, 'sale', 2, 500);
    expect(refusal(() => assertValuationMethodChange(db, actor.businessId, 'fifo'))).toBe(409);
  });

  it('asks for nothing when the method stays the same', () => {
    const db = makeDb();
    post(db, 'purchase', 10, 100);
    post(db, 'sale', 2, 500);
    expect(refusal(() => assertValuationMethodChange(db, actor.businessId, 'weighted_avg'))).toBeNull();
  });

  it('is allowed again once the period with those sales is locked', () => {
    const db = makeDb();
    post(db, 'purchase', 10, 100);
    post(db, 'sale', 2, 500);
    setLock(db, todayIsoDate());
    expect(refusal(() => assertValuationMethodChange(db, actor.businessId, 'fifo'))).toBeNull();
  });

  it('is refused for a confirmed sale of goods even when its cost never reached the ledger', () => {
    const db = makeDb();
    const insert = (id: string, status: string, lines: unknown[]) =>
      db.prepare(`INSERT INTO invoices (id, business_id, number, type, status, party_id, party_name, issue_date_iso, due_date_iso, data_json, created_by, created_at)
        VALUES (?, ?, ?, 'sale', ?, 'pty', 'طرف', ?, ?, ?, 'usr_owner', ?)`).run(id, actor.businessId, id, status, todayIsoDate(), todayIsoDate(), JSON.stringify({ lines }), NOW);
    insert('old_draft', 'draft', [line(1, 500)]);
    insert('old_service', 'confirmed', [{ description: 'اجرت', qty: 1, unit: 'عدد', unitPriceRial: 500 }]);
    expect(refusal(() => assertValuationMethodChange(db, actor.businessId, 'fifo'))).toBeNull();
    insert('old_goods', 'confirmed', [line(1, 500)]);
    expect(refusal(() => assertValuationMethodChange(db, actor.businessId, 'fifo'))).toBe(409);
    setLock(db, todayIsoDate());
    expect(refusal(() => assertValuationMethodChange(db, actor.businessId, 'fifo'))).toBeNull();
  });

  it('looks only at this business', () => {
    const db = makeDb();
    post(db, 'purchase', 10, 100);
    post(db, 'sale', 2, 500);
    expect(refusal(() => assertValuationMethodChange(db, 'biz_other', 'fifo'))).toBeNull();
  });
});
