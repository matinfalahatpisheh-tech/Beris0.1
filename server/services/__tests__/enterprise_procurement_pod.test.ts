import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from '../../migrations.ts';
import { createPurchaseOrderTx } from '../procurementService.ts';
import { getPodSlaClearingMetrics } from '../experienceOsService.ts';
import { HttpServiceError } from '../invoiceLifecycleService.ts';

const owner = { userId: 'usr_owner', businessId: 'biz_test', name: 'مدیر', role: 'owner' as const };

function makeDb() {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  const now = '2026-12-22T08:00:00.000Z';
  db.prepare(
    `INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
     VALUES ('biz_test', 'x', 'medical_supplies', 'x', '{}', 1, ?)`
  ).run(now);
  db.prepare(
    `INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
     VALUES ('pty_s', 'biz_test', 'تأمین‌کننده', 'supplier', '', '', 0, ?)`
  ).run(now);
  db.prepare(
    `INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at)
     VALUES ('wh', 'biz_test', 'انبار', 'W1', '', 1, ?)`
  ).run(now);
  db.prepare(
    `INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold)
     VALUES ('p1', 'biz_test', 'S1', 'کالا', 'عدد', 10, 5, 1, 1)`
  ).run();
  return db;
}

describe('createPurchaseOrderTx numeric guards', () => {
  it('rejects NaN / unsafe qty and price and unsafe totals', () => {
    const db = makeDb();
    const bad = [
      { qty: Number.NaN, unitPriceRial: 10 },
      { qty: 1, unitPriceRial: Number.NaN },
      { qty: 1e20, unitPriceRial: 10 },
      { qty: 2, unitPriceRial: Number.MAX_SAFE_INTEGER },
      { qty: 0, unitPriceRial: 10 },
      { qty: 1, unitPriceRial: -1 },
    ];
    for (const l of bad) {
      expect(() => createPurchaseOrderTx(db, owner, {
        supplierId: 'pty_s', warehouseId: 'wh', lines: [{ productId: 'p1', ...l }],
      })).toThrow(HttpServiceError);
    }
    expect((db.prepare('SELECT COUNT(*) c FROM purchase_orders').get() as { c: number }).c).toBe(0);
    expect(createPurchaseOrderTx(db, owner, {
      supplierId: 'pty_s', warehouseId: 'wh', lines: [{ productId: 'p1', qty: 3, unitPriceRial: 10 }],
    }).totalAmountRial).toBe(30);
  });
});

describe('getPodSlaClearingMetrics grouped pass', () => {
  it('counts open/overdue/completed per pod', () => {
    const db = makeDb();
    const now = '2026-12-22T08:00:00.000Z';
    for (const id of ['pod_a', 'pod_b']) {
      db.prepare(
        `INSERT INTO work_pods (id, business_id, name_fa, member_user_ids_json, allowed_kinds_json, created_at, updated_at)
         VALUES (?, 'biz_test', ?, '[]', '[]', ?, ?)`
      ).run(id, id, now, now);
    }
    const add = (id: string, pod: string, stage: string) =>
      db.prepare(
        `INSERT INTO pod_handoff_items (id, pod_id, business_id, kind, title_fa, stage, created_by_user_id, trace_json, created_at_jalali, updated_at_jalali, created_at, updated_at)
         VALUES (?, ?, 'biz_test', 'k', 't', ?, 'u', '{}', 'j', 'j', ?, ?)`
      ).run(id, pod, stage, now, now);
    add('h1', 'pod_a', 'handed_off');
    add('h2', 'pod_a', 'posted');
    add('h3', 'pod_b', 'handed_off');
    const out = getPodSlaClearingMetrics(db, owner);
    const a = out.pods.find((p) => p.podId === 'pod_a')!;
    const b = out.pods.find((p) => p.podId === 'pod_b')!;
    expect([a.openCount, a.completedCount, b.openCount, b.completedCount]).toEqual([1, 1, 1, 0]);
    expect(out.totalOpen).toBe(2);
  });
});
