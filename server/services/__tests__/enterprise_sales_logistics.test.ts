import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from '../../migrations.ts';
import {
  cancelSalesOrderTx,
  createSalesOrderTx,
  dispatchDeliveryOrderTx,
  getSalesLogisticsOverview,
  reserveSalesOrderInventoryTx,
  updateDeliveryStatusTx,
} from '../salesLogisticsService.ts';
import { createQuarantineReturnTx } from '../supportDocsService.ts';
import { confirmDraftInvoiceTx, createSalesOrderInvoiceDraftTx, HttpServiceError } from '../invoiceLifecycleService.ts';

const owner = { userId: 'usr_owner', businessId: 'biz_test', name: 'مدیر', role: 'owner' as const };
const seller = { userId: 'usr_sales', businessId: 'biz_test', name: 'فروشنده', role: 'salesperson' as const };

function makeDb() {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  const now = '2026-12-22T08:00:00.000Z';
  db.prepare(
    `INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
     VALUES ('biz_test', 'x', 'medical_supplies', 'x', ?, 1, ?)`
  ).run(JSON.stringify({ inventoryValuationMethod: 'fifo', enabledModules: [] }), now);
  for (const [id, assigned] of [
    ['pty_mine', 'usr_sales'],
    ['pty_other', 'usr_someone'],
  ]) {
    db.prepare(
      `INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at, assigned_salesperson_id)
       VALUES (?, 'biz_test', ?, 'customer', '', '', 0, ?, ?)`
    ).run(id, id, now, assigned);
  }
  db.prepare(
    `INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at)
     VALUES ('wh_main', 'biz_test', 'انبار', 'WH-01', '', 1, ?)`
  ).run(now);
  db.prepare(
    `INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
     VALUES ('prd_a', 'biz_test', 'A', 'کالا', 'عدد', 1000, 500, 50, 1, 1)`
  ).run();
  db.prepare(
    `INSERT INTO product_batches (id, business_id, product_id, warehouse_id, lot_number, mfg_date_iso, expiry_date_iso, qty_on_hand, cost_price_rial, recall_status, created_at)
     VALUES ('b1', 'biz_test', 'prd_a', 'wh_main', 'L1', '2026-01-01', '2999-01-01', 50, 500, 'active', ?)`
  ).run(now);
  return db;
}

function insertOrder(db: DatabaseSync, id: string, partyId: string, createdAt: string) {
  db.prepare(
    `INSERT INTO sales_orders (id, business_id, number, party_id, party_name, warehouse_id, status, lines_json, total_amount_rial, notes, created_by_user_id, created_at_iso, updated_at_iso)
     VALUES (?, 'biz_test', ?, ?, ?, 'wh_main', 'draft', '[]', 0, '', 'u', ?, ?)`
  ).run(id, id, partyId, partyId, createdAt, createdAt);
  db.prepare(
    `INSERT INTO inventory_reservations (id, business_id, sales_order_id, product_id, warehouse_id, reserved_qty, released_qty, status, created_at_iso, updated_at_iso)
     VALUES (?, 'biz_test', ?, 'prd_a', 'wh_main', 1, 0, 'active', ?, ?)`
  ).run(`res_${id}`, id, createdAt, createdAt);
  db.prepare(
    `INSERT INTO delivery_orders (id, business_id, number, sales_order_id, party_id, party_name, warehouse_id, status, lines_json, created_by_user_id, created_at_iso, updated_at_iso)
     VALUES (?, 'biz_test', ?, ?, ?, ?, 'wh_main', 'in_transit', '[]', 'u', ?, ?)`
  ).run(`dlv_${id}`, `dlv_${id}`, id, partyId, partyId, createdAt, createdAt);
}

describe('sales overview scope is applied before LIMIT', () => {
  it('shows an assigned customer order even when 100+ newer orders belong to others', () => {
    const db = makeDb();
    insertOrder(db, 'so_mine', 'pty_mine', '2026-01-01T00:00:00.000Z');
    for (let i = 0; i < 105; i++) {
      insertOrder(db, `so_x${i}`, 'pty_other', `2026-06-01T00:00:${String(i % 60).padStart(2, '0')}.${String(i).padStart(3, '0')}Z`);
    }
    const out = getSalesLogisticsOverview(db, seller);
    expect(out.orders.map((o) => o.id)).toEqual(['so_mine']);
    expect(out.reservations.map((r) => r.salesOrderId)).toEqual(['so_mine']);
    expect(out.deliveries.map((d) => d.salesOrderId)).toEqual(['so_mine']);
  });

  it('still caps privileged users at 100 newest rows', () => {
    const db = makeDb();
    for (let i = 0; i < 105; i++) insertOrder(db, `so_${i}`, 'pty_other', `2026-06-01T00:00:00.${String(i).padStart(3, '0')}Z`);
    expect(getSalesLogisticsOverview(db, owner).orders).toHaveLength(100);
  });
});

describe('cancelSalesOrderTx', () => {
  function reservedOrder(db: DatabaseSync) {
    const so = createSalesOrderTx(db, owner, {
      partyId: 'pty_mine', warehouseId: 'wh_main', lines: [{ productId: 'prd_a', qty: 5 }],
    });
    reserveSalesOrderInventoryTx(db, owner, so.id);
    return so;
  }
  const reservedQty = (db: DatabaseSync) =>
    Number((db.prepare("SELECT reserved_qty AS q FROM products WHERE id='prd_a'").get() as { q: number }).q);

  it('releases reservations, keeps reserved_qty consistent and sets status', () => {
    const db = makeDb();
    const so = reservedOrder(db);
    expect(reservedQty(db)).toBe(5);
    const res = cancelSalesOrderTx(db, owner, so.id);
    expect(res.status).toBe('cancelled');
    expect(reservedQty(db)).toBe(0);
    const r = db.prepare('SELECT status, released_qty, reserved_qty FROM inventory_reservations WHERE sales_order_id = ?').get(so.id) as Record<string, unknown>;
    expect(r.status).toBe('released');
    expect(r.released_qty).toBe(5);
    expect((db.prepare('SELECT status FROM sales_orders WHERE id = ?').get(so.id) as { status: string }).status).toBe('cancelled');
    expect((db.prepare("SELECT COUNT(*) c FROM audit_logs WHERE target_id = ? AND target_type = 'sales_order'").get(so.id) as { c: number }).c).toBeGreaterThan(0);
  });

  it('cancels a draft order and rejects a second cancel', () => {
    const db = makeDb();
    const so = createSalesOrderTx(db, owner, { partyId: 'pty_mine', warehouseId: 'wh_main', lines: [{ productId: 'prd_a', qty: 1 }] });
    expect(cancelSalesOrderTx(db, owner, so.id).status).toBe('cancelled');
    expect(() => cancelSalesOrderTx(db, owner, so.id)).toThrow(HttpServiceError);
  });

  it('refuses to cancel once something was dispatched', () => {
    const db = makeDb();
    const so = reservedOrder(db);
    dispatchDeliveryOrderTx(db, owner, { salesOrderId: so.id, lines: [{ productId: 'prd_a', qty: 2 }] });
    expect(() => cancelSalesOrderTx(db, owner, so.id)).toThrow(/ارسال|لغو/);
    expect((db.prepare('SELECT status FROM sales_orders WHERE id = ?').get(so.id) as { status: string }).status).not.toBe('cancelled');
  });

  it('is tenant scoped', () => {
    const db = makeDb();
    const so = reservedOrder(db);
    expect(() => cancelSalesOrderTx(db, { ...owner, businessId: 'biz_other' }, so.id)).toThrow(HttpServiceError);
  });
});

describe('NaN / unsafe quantity guards', () => {
  it('createSalesOrderTx rejects NaN, fractional-to-zero and unsafe values', () => {
    const db = makeDb();
    for (const qty of [Number.NaN, 'abc' as unknown as number, 0, -1, 1e20]) {
      expect(() => createSalesOrderTx(db, owner, {
        partyId: 'pty_mine', warehouseId: 'wh_main', lines: [{ productId: 'prd_a', qty }],
      })).toThrow(HttpServiceError);
    }
    expect(() => createSalesOrderTx(db, owner, {
      partyId: 'pty_mine', warehouseId: 'wh_main', lines: [{ productId: 'prd_a', qty: 2, unitPriceRial: Number.MAX_SAFE_INTEGER }],
    })).toThrow(HttpServiceError);
    expect((db.prepare('SELECT COUNT(*) c FROM sales_orders').get() as { c: number }).c).toBe(0);
  });

  it('createQuarantineReturnTx rejects NaN qty', () => {
    const db = makeDb();
    expect(() => createQuarantineReturnTx(db, owner, {
      partyId: 'pty_mine', warehouseId: 'wh_main', reason: 'خراب', lines: [{ productId: 'prd_a', qty: Number.NaN }],
    })).toThrow(HttpServiceError);
    expect((db.prepare('SELECT COUNT(*) c FROM customer_returns').get() as { c: number }).c).toBe(0);
  });
});

describe('partial and repeated deliveries', () => {
  const order = (db: DatabaseSync) =>
    createSalesOrderTx(db, owner, { partyId: 'pty_mine', warehouseId: 'wh_main', lines: [{ productId: 'prd_a', qty: 10 }] });
  const ship = (db: DatabaseSync, salesOrderId: string, qty: number) =>
    dispatchDeliveryOrderTx(db, owner, { salesOrderId, lines: [{ productId: 'prd_a', qty }] }).id;
  const statusOf = (db: DatabaseSync, id: string) =>
    (db.prepare('SELECT status FROM sales_orders WHERE id = ?').get(id) as { status: string }).status;

  it('an order stays open after a partial delivery, takes the rest and can then be invoiced', () => {
    const db = makeDb();
    const so = order(db);
    updateDeliveryStatusTx(db, owner, { deliveryId: ship(db, so.id, 4), status: 'delivered' });
    expect(statusOf(db, so.id)).toBe('partially_delivered');
    updateDeliveryStatusTx(db, owner, { deliveryId: ship(db, so.id, 6), status: 'delivered' });
    expect(statusOf(db, so.id)).toBe('delivered');
    const draft = createSalesOrderInvoiceDraftTx(db, owner, so.id).invoice;
    expect(confirmDraftInvoiceTx(db, { actor: owner, invoiceId: draft.id }).invoice.cogsTotalRial).toBe(5000);
  });

  it('a returned delivery does not block the order once the goods are delivered again', () => {
    const db = makeDb();
    const so = order(db);
    const first = ship(db, so.id, 10);
    updateDeliveryStatusTx(db, owner, { deliveryId: first, status: 'failed', failureReason: 'نبود مشتری' });
    updateDeliveryStatusTx(db, owner, { deliveryId: first, status: 'returned', failureReason: 'بازگشت به انبار' });
    updateDeliveryStatusTx(db, owner, { deliveryId: ship(db, so.id, 10), status: 'delivered' });
    expect(statusOf(db, so.id)).toBe('delivered');
    const draft = createSalesOrderInvoiceDraftTx(db, owner, so.id).invoice;
    expect(confirmDraftInvoiceTx(db, { actor: owner, invoiceId: draft.id }).invoice.cogsTotalRial).toBe(5000);
  });

  it('repairs the status of orders an older version locked', () => {
    const db = makeDb();
    const partial = order(db);
    updateDeliveryStatusTx(db, owner, { deliveryId: ship(db, partial.id, 4), status: 'delivered' });
    db.prepare("UPDATE sales_orders SET status = 'delivered' WHERE id = ?").run(partial.id);
    const again = order(db);
    const first = ship(db, again.id, 10);
    updateDeliveryStatusTx(db, owner, { deliveryId: first, status: 'failed', failureReason: 'نبود مشتری' });
    updateDeliveryStatusTx(db, owner, { deliveryId: first, status: 'returned', failureReason: 'بازگشت به انبار' });
    updateDeliveryStatusTx(db, owner, { deliveryId: ship(db, again.id, 10), status: 'delivered' });
    db.prepare("UPDATE sales_orders SET status = 'in_transit' WHERE id = ?").run(again.id);
    const open = order(db);
    ship(db, open.id, 2);

    db.prepare("DELETE FROM schema_migrations WHERE name = '029_unlock_sales_orders'").run();
    runMigrations(db);
    expect([partial, again, open].map((o) => statusOf(db, o.id))).toEqual(['partially_delivered', 'delivered', 'partially_delivered']);
    expect((db.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE id LIKE 'aud_mig029_%'").get() as { c: number }).c).toBe(2);
  });
});
