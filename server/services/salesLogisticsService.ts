import type { DatabaseSync } from 'node:sqlite';
import { type EffectivePermissionContext, isWarehouseAllowedFailClosed } from '../../src/engine/authorization.ts';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import { formatToman } from '../../src/engine/money.ts';
import { insertAuditLogRow } from '../db.ts';
import { assertActorHolds, seesWholeBusiness } from './actorAuthorization.ts';
import {
  consumeDispatchedInventoryTx,
  HttpServiceError,
  type LifecycleActor,
} from './invoiceLifecycleService.ts';
import { assertKeepsStock, SELL_BY_INVOICE_FA } from './catalogKindService.ts';
import { createQuarantineReturnTx } from './supportDocsService.ts';
import { runInTransaction } from './transaction.ts';

function getDefaultWarehouseId(db: DatabaseSync, businessId: string): string {
  const row = db
    .prepare('SELECT id FROM warehouses WHERE business_id = ? ORDER BY is_default DESC, created_at ASC LIMIT 1')
    .get(businessId) as { id: string } | undefined;
  return row?.id ?? 'wh_default';
}

function getWarehouseOnHandQtyTx(
  db: DatabaseSync,
  businessId: string,
  productId: string,
  warehouseId: string,
  knownDefaultWarehouseId?: string
): number {
  const product = db
    .prepare('SELECT track_batches FROM products WHERE id = ? AND business_id = ?')
    .get(productId, businessId) as { track_batches: number } | undefined;
  if (!product) throw new HttpServiceError(404, 'کالای انبار یافت نشد.');

  if (Number(product.track_batches) === 1) {
    const row = db.prepare(
      `SELECT COALESCE(SUM(qty_on_hand), 0) AS qty
       FROM product_batches
       WHERE business_id = ? AND product_id = ? AND warehouse_id = ?
         AND recall_status = 'active' AND expiry_date_iso >= ?`
    ).get(businessId, productId, warehouseId, todayIsoDate()) as { qty: number };
    return Math.max(0, Number(row.qty) || 0);
  }

  const defaultWarehouseId = knownDefaultWarehouseId ?? getDefaultWarehouseId(db, businessId);
  const row = db.prepare(
    `SELECT COALESCE(SUM(remaining_qty), 0) AS qty
     FROM stock_valuation_layers
     WHERE business_id = ? AND product_id = ?
       AND (warehouse_id = ? OR (warehouse_id IS NULL AND ? = ?))`
  ).get(businessId, productId, warehouseId, warehouseId, defaultWarehouseId) as { qty: number };
  return Math.max(0, Number(row.qty) || 0);
}

function getActiveWarehouseReservationsTx(
  db: DatabaseSync,
  businessId: string,
  productId: string,
  warehouseId: string,
  excludeSalesOrderId?: string
): number {
  const row = db.prepare(
    `SELECT COALESCE(SUM(MAX(0, reserved_qty - released_qty)), 0) AS qty
     FROM inventory_reservations
     WHERE business_id = ? AND product_id = ? AND warehouse_id = ? AND status = 'active'
       AND (? IS NULL OR sales_order_id <> ?)`
  ).get(businessId, productId, warehouseId, excludeSalesOrderId ?? null, excludeSalesOrderId ?? null) as { qty: number };
  return Math.max(0, Number(row.qty) || 0);
}

/**
 * An order or delivery belongs to a customer and leaves from a warehouse. Nobody works on one outside
 * their warehouses, and a salesperson only on those of their own customers; a warehouse keeper serves
 * every customer of the warehouse.
 */
function assertOrderInScope(
  db: DatabaseSync,
  actor: LifecycleActor,
  auth: EffectivePermissionContext,
  doc: { partyId: string; warehouseId: string }
): void {
  if (seesWholeBusiness(auth)) return;
  if (!isWarehouseAllowedFailClosed(auth.scopes.warehouseScope, auth.scopes.allowedWarehouseIds, doc.warehouseId)) {
    throw new HttpServiceError(403, 'انبار این سفارش خارج از محدوده دسترسی شماست.');
  }
  if (auth.permissions.includes('inventory.movement.create')) return;
  const party = db
    .prepare('SELECT assigned_salesperson_id FROM parties WHERE id = ? AND business_id = ?')
    .get(doc.partyId, actor.businessId) as { assigned_salesperson_id: string | null } | undefined;
  if (party?.assigned_salesperson_id !== actor.userId) {
    throw new HttpServiceError(403, 'این سفارش متعلق به مشتری تخصیص‌یافته به شما نیست.');
  }
}

export interface SalesOrderLine {
  productId: string;
  productName: string;
  qty: number;
  unitPriceRial: number;
  lineTotalRial: number;
  deliveredQty?: number;
}

function genId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function safeParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function nextDocNumber(db: DatabaseSync, table: string, prefix: string, businessId: string): string {
  const row = db
    .prepare(`SELECT COUNT(*) as c FROM ${table} WHERE business_id = ?`)
    .get(businessId) as { c: number };
  return `${prefix}-${1001 + Number(row.c ?? 0)}`;
}

export function getSalesLogisticsOverview(db: DatabaseSync, actor: LifecycleActor) {
  const auth = assertActorHolds(
    db,
    actor,
    ['sales.customer.read', 'inventory.item.read'],
    'مجوز دسترسی به فروش و ارسال را ندارید.'
  );

  const isPrivileged = seesWholeBusiness(auth);
  const partyScoped = !isPrivileged && ['sales', 'medical_plugin'].includes(auth.effectiveRoleId);

  // Scope filters are applied in SQL (before LIMIT) so older in-scope rows are not
  // pushed out by newer rows the user may not see. Fail-closed: an empty scope yields no rows.
  const assignedPartySql =
    'party_id IN (SELECT id FROM parties WHERE business_id = ? AND assigned_salesperson_id = ?)';
  const allowedWarehouseIds = auth.scopes.allowedWarehouseIds;
  const warehouseScoped = !isPrivileged && !partyScoped;
  const warehouseAllowed = (wid: string) =>
    isWarehouseAllowedFailClosed('explicit_only', allowedWarehouseIds, wid);
  const warehouseSql = `warehouse_id IN (${allowedWarehouseIds.map(() => '?').join(',') || "''"})`;
  const noRows = warehouseScoped && !allowedWarehouseIds.some(warehouseAllowed);
  const idPlaceholders = (ids: string[]) => ids.map(() => '?').join(',');

  const visibleOrderRows = noRows
    ? []
    : (db
        .prepare(
          `SELECT * FROM sales_orders WHERE business_id = ?${
            partyScoped ? ` AND ${assignedPartySql}` : warehouseScoped ? ` AND ${warehouseSql}` : ''
          } ORDER BY created_at_iso DESC LIMIT 100`
        )
        .all(
          actor.businessId,
          ...(partyScoped ? [actor.businessId, actor.userId] : warehouseScoped ? allowedWarehouseIds : [])
        ) as Array<Record<string, unknown>>);
  const visibleOrderIdList = visibleOrderRows.map((row) => String(row.id));
  const linkedInvoices = visibleOrderIdList.length > 0
    ? (db
        .prepare(
          `SELECT id, number, sales_order_id FROM invoices
           WHERE business_id = ? AND sales_order_id IN (${idPlaceholders(visibleOrderIdList)})`
        )
        .all(actor.businessId, ...visibleOrderIdList) as Array<{ id: string; number: string; sales_order_id: string }>)
    : [];
  const invoiceByOrderId = new Map(linkedInvoices.map((invoice) => [invoice.sales_order_id, invoice]));
  const deliveryRowsForVisibleOrders = visibleOrderIdList.length > 0
    ? (db
        .prepare(
          `SELECT sales_order_id, status FROM delivery_orders
           WHERE business_id = ? AND sales_order_id IN (${idPlaceholders(visibleOrderIdList)})`
        )
        .all(actor.businessId, ...visibleOrderIdList) as Array<{ sales_order_id: string; status: string }>)
    : [];
  const deliveriesByOrderId = new Map<string, string[]>();
  for (const delivery of deliveryRowsForVisibleOrders) {
    const current = deliveriesByOrderId.get(delivery.sales_order_id) ?? [];
    current.push(delivery.status);
    deliveriesByOrderId.set(delivery.sales_order_id, current);
  }
  const orders = visibleOrderRows.map((r) => {
    const orderId = String(r.id);
    const deliveryStatuses = deliveriesByOrderId.get(orderId) ?? [];
    const linkedInvoice = invoiceByOrderId.get(orderId);
    return {
      id: orderId,
      number: String(r.number),
      partyId: String(r.party_id),
      partyName: String(r.party_name),
      warehouseId: String(r.warehouse_id),
      status: String(r.status),
      lines: safeParse<SalesOrderLine[]>(r.lines_json as string, []),
      totalAmountRial: Number(r.total_amount_rial ?? 0),
      expectedDeliveryIso: r.expected_delivery_iso ? String(r.expected_delivery_iso) : null,
      notes: String(r.notes ?? ''),
      createdAtIso: String(r.created_at_iso),
      invoiceId: linkedInvoice?.id ?? null,
      invoiceNumber: linkedInvoice?.number ?? null,
      invoiceReady:
        String(r.status) === 'delivered' &&
        deliveryStatuses.length > 0 &&
        deliveryStatuses.every((status) => status === 'delivered'),
    };
  });

  const reservationRows: Array<Record<string, unknown>> = (() => {
    if (partyScoped) {
      if (visibleOrderIdList.length === 0) return [];
      return db
        .prepare(
          `SELECT * FROM inventory_reservations
           WHERE business_id = ? AND sales_order_id IN (${idPlaceholders(visibleOrderIdList)})
           ORDER BY created_at_iso DESC LIMIT 100`
        )
        .all(actor.businessId, ...visibleOrderIdList) as Array<Record<string, unknown>>;
    }
    if (noRows) return [];
    return db
      .prepare(
        `SELECT * FROM inventory_reservations WHERE business_id = ?${warehouseScoped ? ` AND ${warehouseSql}` : ''}
         ORDER BY created_at_iso DESC LIMIT 100`
      )
      .all(actor.businessId, ...(warehouseScoped ? allowedWarehouseIds : [])) as Array<Record<string, unknown>>;
  })();
  const reservations = reservationRows.map((r) => ({
    id: String(r.id),
    salesOrderId: String(r.sales_order_id),
    productId: String(r.product_id),
    warehouseId: String(r.warehouse_id),
    reservedQty: Number(r.reserved_qty ?? 0),
    releasedQty: Number(r.released_qty ?? 0),
    status: String(r.status),
  }));

  const deliveryRows: Array<Record<string, unknown>> = (() => {
    if (partyScoped) {
      return db
        .prepare(
          `SELECT * FROM delivery_orders
           WHERE business_id = ? AND ${assignedPartySql}
             AND (COALESCE(sales_order_id, '') = ''${
               visibleOrderIdList.length > 0 ? ` OR sales_order_id IN (${idPlaceholders(visibleOrderIdList)})` : ''
             })
           ORDER BY created_at_iso DESC LIMIT 100`
        )
        .all(actor.businessId, actor.businessId, actor.userId, ...visibleOrderIdList) as Array<Record<string, unknown>>;
    }
    if (noRows) return [];
    return db
      .prepare(
        `SELECT * FROM delivery_orders WHERE business_id = ?${warehouseScoped ? ` AND ${warehouseSql}` : ''}
         ORDER BY created_at_iso DESC LIMIT 100`
      )
      .all(actor.businessId, ...(warehouseScoped ? allowedWarehouseIds : [])) as Array<Record<string, unknown>>;
  })();
  const deliveries = deliveryRows.map((r) => ({
    id: String(r.id),
    number: String(r.number),
    salesOrderId: r.sales_order_id ? String(r.sales_order_id) : null,
    partyId: String(r.party_id),
    partyName: String(r.party_name),
    warehouseId: String(r.warehouse_id),
    driverName: String(r.driver_name ?? ''),
    vehicleInfo: String(r.vehicle_info ?? ''),
    routeLabel: String(r.route_label ?? ''),
    status: String(r.status),
    lines: safeParse<Array<{ productId: string; productName: string; qty: number }>>(r.lines_json as string, []),
    transportCostRial: Number(r.transport_cost_rial ?? 0),
    dispatchedAtIso: r.dispatched_at_iso ? String(r.dispatched_at_iso) : null,
    deliveredAtIso: r.delivered_at_iso ? String(r.delivered_at_iso) : null,
    proofOfDeliveryNote: String(r.proof_of_delivery_note ?? ''),
    failureReason: String(r.failure_reason ?? ''),
    customerReturnId: r.customer_return_id ? String(r.customer_return_id) : null,
    createdAtIso: String(r.created_at_iso),
  }));

  return {
    orders,
    reservations,
    deliveries,
    permissions: {
      canCreateOrder: auth.permissions.includes('sales.order.manage'),
      canDispatch: auth.permissions.includes('sales.order.manage') || auth.permissions.includes('inventory.movement.create'),
      canReturnDelivery: auth.permissions.includes('sales.return.create'),
    },
  };
}

/**
 * Creates a Sales Order (draft/confirmed).
 * Draft orders NEVER reserve or deduct inventory (A5).
 */
export function createSalesOrderTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: {
    partyId: string;
    warehouseId: string;
    expectedDeliveryIso?: string;
    lines: Array<{ productId: string; qty: number; unitPriceRial?: number }>;
    notes?: string;
  }
) {
  const auth = assertActorHolds(db, actor, ['sales.order.manage'], 'مجوز ثبت سفارش فروش را ندارید.');
  if (!Array.isArray(params.lines) || params.lines.length === 0) {
    throw new HttpServiceError(400, 'حداقل یک قلم کالا برای سفارش فروش الزامی است.');
  }
  const requestedProductIds = params.lines.map((line) => String(line.productId ?? '').trim());
  if (requestedProductIds.some((id) => !id) || new Set(requestedProductIds).size !== requestedProductIds.length) {
    throw new HttpServiceError(400, 'هر کالا باید فقط یک ردیف در سفارش داشته باشد؛ تعداد را در همان ردیف جمع کنید.');
  }

  return runInTransaction(db, () => {
    const party = db
      .prepare('SELECT id, name, assigned_salesperson_id FROM parties WHERE id = ? AND business_id = ?')
      .get(String(params.partyId), actor.businessId) as
      | { id: string; name: string; assigned_salesperson_id: string | null }
      | undefined;
    if (!party) throw new HttpServiceError(404, 'مشتری یافت نشد.');

    if (
      !seesWholeBusiness(auth) &&
      party.assigned_salesperson_id !== actor.userId
    ) {
      throw new HttpServiceError(403, 'این مشتری به شما تخصیص داده نشده است و مجاز به ثبت سفارش برای آن نیستید.');
    }

    const wh = db
      .prepare('SELECT id FROM warehouses WHERE id = ? AND business_id = ?')
      .get(String(params.warehouseId), actor.businessId) as { id: string } | undefined;
    if (!wh) throw new HttpServiceError(404, 'انبار یافت نشد.');
    assertOrderInScope(db, actor, auth, { partyId: party.id, warehouseId: wh.id });

    const selectLineProduct = db.prepare(
      'SELECT id, name, unit_price_rial, kind FROM products WHERE id = ? AND business_id = ?'
    );
    const resolvedLines: SalesOrderLine[] = params.lines.map((l) => {
      const prod = selectLineProduct.get(String(l.productId), actor.businessId) as
        | { id: string; name: string; unit_price_rial: number; kind: string }
        | undefined;
      if (!prod) throw new HttpServiceError(404, 'کالا یافت نشد.');
      assertKeepsStock(prod, SELL_BY_INVOICE_FA);
      const qty = Math.trunc(Number(l.qty));
      const unitPriceRial =
        Number.isSafeInteger(Number(l.unitPriceRial)) && Number(l.unitPriceRial) >= 0
          ? Math.trunc(Number(l.unitPriceRial))
          : prod.unit_price_rial;
      if (!Number.isSafeInteger(qty) || qty <= 0) {
        throw new HttpServiceError(400, `تعداد کالا برای «${prod.name}» باید عدد صحیح مثبت باشد.`);
      }
      if (!Number.isSafeInteger(unitPriceRial) || unitPriceRial < 0) {
        throw new HttpServiceError(400, `قیمت واحد «${prod.name}» معتبر نیست.`);
      }
      const lineTotalRial = qty * unitPriceRial;
      if (!Number.isSafeInteger(lineTotalRial)) {
        throw new HttpServiceError(400, `مبلغ ردیف «${prod.name}» از محدوده مجاز بیشتر است.`);
      }
      return {
        productId: prod.id,
        productName: prod.name,
        qty,
        unitPriceRial,
        lineTotalRial,
        deliveredQty: 0,
      };
    });

    const totalAmountRial = resolvedLines.reduce((s, l) => s + l.lineTotalRial, 0);
    if (!Number.isSafeInteger(totalAmountRial)) {
      throw new HttpServiceError(400, 'مبلغ کل سفارش فروش از محدوده مجاز بیشتر است.');
    }
    const id = genId('so');
    const number = nextDocNumber(db, 'sales_orders', 'SO', actor.businessId);
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO sales_orders (
        id, business_id, number, party_id, party_name, warehouse_id, status,
        lines_json, total_amount_rial, expected_delivery_iso, notes,
        created_by_user_id, created_at_iso, updated_at_iso
      ) VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      actor.businessId,
      number,
      party.id,
      party.name,
      wh.id,
      JSON.stringify(resolvedLines),
      totalAmountRial,
      params.expectedDeliveryIso ?? null,
      String(params.notes ?? '').trim(),
      actor.userId,
      nowIso,
      nowIso
    );

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ثبت سفارش فروش (SO)',
      targetType: 'sales_order',
      targetId: id,
      summary: `سفارش فروش ${number} برای «${party.name}» به مبلغ ${formatToman(totalAmountRial)} (پیش‌نویس بدون رزرو موجودی)`,
    });

    return { id, number, status: 'draft', totalAmountRial, lines: resolvedLines };
  });
}

/**
 * Explicitly reserves available inventory (stock_qty - reserved_qty) for a Sales Order.
 * Does NOT deduct physical stock_qty until actual delivery dispatch!
 */
export function reserveSalesOrderInventoryTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  salesOrderId: string
) {
  const auth = assertActorHolds(db, actor, ['sales.order.manage', 'inventory.movement.create'], 'مجوز رزرو موجودی سفارش فروش را ندارید.');

  return runInTransaction(db, () => {
    const so = db
      .prepare('SELECT * FROM sales_orders WHERE id = ? AND business_id = ?')
      .get(salesOrderId, actor.businessId) as
      | { id: string; number: string; status: string; party_id: string; warehouse_id: string; lines_json: string }
      | undefined;
    if (!so) throw new HttpServiceError(404, 'سفارش فروش یافت نشد.');
    assertOrderInScope(db, actor, auth, { partyId: so.party_id, warehouseId: so.warehouse_id });
    if (so.status !== 'draft') {
      throw new HttpServiceError(400, 'رزرو فقط برای سفارش فروش در وضعیت پیش‌نویس مجاز است.');
    }

    const lines = safeParse<SalesOrderLine[]>(so.lines_json, []);
    const nowIso = new Date().toISOString();

    const selectProduct = db.prepare('SELECT id, name, kind FROM products WHERE id = ? AND business_id = ?');
    const addReservedQty = db.prepare(
      `UPDATE products SET reserved_qty = COALESCE(reserved_qty, 0) + ? WHERE id = ? AND business_id = ?`
    );
    const insertReservation = db.prepare(
      `INSERT INTO inventory_reservations (
        id, business_id, sales_order_id, product_id, warehouse_id,
        reserved_qty, released_qty, status, created_at_iso, updated_at_iso
      ) VALUES (?, ?, ?, ?, ?, ?, 0, 'active', ?, ?)`
    );
    const defaultWarehouseId = getDefaultWarehouseId(db, actor.businessId);

    for (const l of lines) {
      const prod = selectProduct.get(l.productId, actor.businessId) as { id: string; name: string; kind: string } | undefined;
      if (!prod) throw new HttpServiceError(404, 'کالا یافت نشد.');
      assertKeepsStock(prod, SELL_BY_INVOICE_FA);
      const warehouseOnHand = getWarehouseOnHandQtyTx(
        db, actor.businessId, l.productId, so.warehouse_id, defaultWarehouseId
      );
      const reservedInWarehouse = getActiveWarehouseReservationsTx(
        db, actor.businessId, l.productId, so.warehouse_id
      );
      const available = Math.max(0, warehouseOnHand - reservedInWarehouse);
      if (l.qty > available) {
        throw new HttpServiceError(
          409,
          `موجودی آزاد کالای «${prod.name}» در انبار انتخاب‌شده (${available}) برای رزرو ${l.qty} عدد کافی نیست.`
        );
      }

      addReservedQty.run(l.qty, prod.id, actor.businessId);
      insertReservation.run(genId('res'), actor.businessId, so.id, prod.id, so.warehouse_id, l.qty, nowIso, nowIso);
    }

    db.prepare(`UPDATE sales_orders SET status = 'reserved', updated_at_iso = ? WHERE id = ? AND business_id = ?`).run(
      nowIso,
      so.id,
      actor.businessId
    );

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'رزرو موجودی سفارش فروش',
      targetType: 'sales_order',
      targetId: so.id,
      summary: `رزرو موجودی برای سفارش ${so.number} انجام شد (موجودی فیزیکی بدون تغییر)`,
    });

    return { ok: true, id: so.id, status: 'reserved' };
  });
}

/**
 * Dispatches a Delivery Order (supports partial fulfillment).
 * Authoritatively releases reservation (if active) and deducts physical stock_qty + logs inventory_movements.
 */
export function dispatchDeliveryOrderTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: {
    salesOrderId: string;
    driverName?: string;
    vehicleInfo?: string;
    routeLabel?: string;
    transportCostRial?: number;
    lines: Array<{ productId: string; qty: number }>;
  }
) {
  const auth = assertActorHolds(db, actor, ['sales.order.manage', 'inventory.movement.create'], 'مجوز ارسال حواله و تحویل کالا را ندارید.');
  if (!Array.isArray(params.lines) || params.lines.length === 0) {
    throw new HttpServiceError(400, 'حداقل یک قلم کالا برای ارسال الزامی است.');
  }
  const requestedProductIds = params.lines.map((line) => String(line.productId ?? '').trim());
  if (requestedProductIds.some((id) => !id) || new Set(requestedProductIds).size !== requestedProductIds.length) {
    throw new HttpServiceError(400, 'هر کالا باید فقط یک بار در هر حواله درج شود.');
  }

  return runInTransaction(db, () => {
    const so = db
      .prepare('SELECT * FROM sales_orders WHERE id = ? AND business_id = ?')
      .get(params.salesOrderId, actor.businessId) as
      | {
          id: string;
          number: string;
          status: string;
          party_id: string;
          party_name: string;
          warehouse_id: string;
          lines_json: string;
        }
      | undefined;
    if (!so) throw new HttpServiceError(404, 'سفارش فروش یافت نشد.');
    assertOrderInScope(db, actor, auth, { partyId: so.party_id, warehouseId: so.warehouse_id });
    if (so.status === 'cancelled' || so.status === 'delivered') {
      throw new HttpServiceError(400, `سفارش فروش در وضعیت «${so.status}» قابل ارسال نیست.`);
    }

    const soLines = safeParse<SalesOrderLine[]>(so.lines_json, []);
    const nowIso = new Date().toISOString();
    const deliveryId = genId('dlv');
    const number = nextDocNumber(db, 'delivery_orders', 'DLV', actor.businessId);
    type DispatchLine = {
      productId: string;
      productName: string;
      qty: number;
      unitPriceRial: number;
      costAllocations: ReturnType<typeof consumeDispatchedInventoryTx>['costAllocations'];
      batchAllocations: ReturnType<typeof consumeDispatchedInventoryTx>['batchAllocations'];
      cogsTotalRial: number;
      unitCostRial: number;
      valuationMethod: ReturnType<typeof consumeDispatchedInventoryTx>['valuationMethod'];
    };
    const dispatchedLines: DispatchLine[] = [];

    const selectStock = db.prepare('SELECT stock_qty FROM products WHERE id = ? AND business_id = ?');
    const selectActiveReservation = db.prepare(
      `SELECT id, reserved_qty, released_qty FROM inventory_reservations
       WHERE business_id = ? AND sales_order_id = ? AND product_id = ? AND status = 'active' LIMIT 1`
    );
    const updateReservation = db.prepare(
      `UPDATE inventory_reservations SET released_qty = ?, status = ?, updated_at_iso = ? WHERE id = ?`
    );
    const updateStock = db.prepare(
      `UPDATE products
       SET stock_qty = stock_qty - ?,
           reserved_qty = MAX(0, COALESCE(reserved_qty, 0) - ?),
           cost_price_rial = ?
       WHERE id = ? AND business_id = ? AND stock_qty >= ?`
    );
    const insertMovement = db.prepare(
      `INSERT INTO inventory_movements (
        id, business_id, product_id, warehouse_id, batch_id, movement_type,
        qty_delta, unit_cost_rial, reference_type, reference_id, notes, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, 'delivery_dispatch', ?, ?, 'delivery_order', ?, ?, ?, ?)`
    );
    const defaultWarehouseId = getDefaultWarehouseId(db, actor.businessId);

    for (const l of params.lines) {
      const qty = Number(l.qty);
      if (!Number.isSafeInteger(qty) || qty <= 0) {
        throw new HttpServiceError(400, 'تعداد ارسالی باید عدد صحیح مثبت باشد.');
      }
      const soLine = soLines.find((sl) => sl.productId === l.productId);
      if (!soLine) throw new HttpServiceError(400, 'کالای ارسالی در سفارش فروش وجود ندارد.');
      const remaining = soLine.qty - (soLine.deliveredQty ?? 0);
      if (qty > remaining) {
        throw new HttpServiceError(400, `مقدار ارسالی برای «${soLine.productName}» از مانده سفارش (${remaining}) بیشتر است.`);
      }

      const prod = selectStock.get(l.productId, actor.businessId) as { stock_qty: number } | undefined;
      if (!prod) throw new HttpServiceError(404, 'کالای سفارش در کسب‌وکار یافت نشد.');
      const warehouseOnHand = getWarehouseOnHandQtyTx(
        db, actor.businessId, l.productId, so.warehouse_id, defaultWarehouseId
      );
      const otherReservations = getActiveWarehouseReservationsTx(
        db, actor.businessId, l.productId, so.warehouse_id, so.id
      );
      const availableForThisOrder = Math.max(0, warehouseOnHand - otherReservations);
      if (qty > availableForThisOrder || qty > Number(prod.stock_qty)) {
        throw new HttpServiceError(
          409,
          `موجودی آزاد کالا در انبار سفارش کافی نیست؛ موجودی قابل تخصیص ${availableForThisOrder} عدد است.`
        );
      }

      // Capture FEFO batches and exact COGS layers when physical stock leaves the warehouse.
      const inventoryCost = consumeDispatchedInventoryTx(db, actor, {
        productId: l.productId,
        qty,
        warehouseId: so.warehouse_id,
        deliveryId,
        issueDateIso: todayIsoDate(),
      });

      const resRow = selectActiveReservation.get(actor.businessId, so.id, l.productId) as
        | { id: string; reserved_qty: number; released_qty: number }
        | undefined;
      let releaseAmt = 0;
      if (resRow) {
        const openRes = Math.max(0, resRow.reserved_qty - resRow.released_qty);
        releaseAmt = Math.min(openRes, qty);
        const nextReleased = resRow.released_qty + releaseAmt;
        const nextResStatus = nextReleased >= resRow.reserved_qty ? 'released' : 'active';
        updateReservation.run(nextReleased, nextResStatus, nowIso, resRow.id);
      }

      const stockUpdate = updateStock.run(
        qty, releaseAmt, inventoryCost.nextCostPriceRial, l.productId, actor.businessId, qty
      );
      if (Number(stockUpdate.changes ?? 0) !== 1) {
        throw new HttpServiceError(409, 'موجودی کالا همزمان تغییر کرده است؛ حواله را دوباره بررسی کنید.');
      }

      const movementRows = inventoryCost.batchAllocations.length > 0
        ? inventoryCost.batchAllocations
        : [{ batchId: undefined, qty }];
      for (const batch of movementRows) {
        insertMovement.run(
          genId('mov'),
          actor.businessId,
          l.productId,
          so.warehouse_id,
          batch.batchId ?? null,
          -batch.qty,
          inventoryCost.unitCostRial,
          deliveryId,
          `ارسال حواله ${number} برای ${so.number}`,
          actor.userId,
          nowIso
        );
      }

      soLine.deliveredQty = (soLine.deliveredQty ?? 0) + qty;
      dispatchedLines.push({
        productId: l.productId,
        productName: soLine.productName,
        qty,
        unitPriceRial: soLine.unitPriceRial,
        ...inventoryCost,
      });
    }

    if (dispatchedLines.length === 0) {
      throw new HttpServiceError(400, 'هیچ قلمی برای ارسال مشخص نشده است.');
    }

    const allDispatched = soLines.every((line) => (line.deliveredQty ?? 0) >= line.qty);
    const nextSoStatus = allDispatched ? 'in_transit' : 'partially_delivered';

    db.prepare(
      `UPDATE sales_orders SET status = ?, lines_json = ?, updated_at_iso = ? WHERE id = ? AND business_id = ?`
    ).run(nextSoStatus, JSON.stringify(soLines), nowIso, so.id, actor.businessId);

    db.prepare(
      `INSERT INTO delivery_orders (
        id, business_id, number, sales_order_id, party_id, party_name, warehouse_id,
        driver_name, vehicle_info, route_label, status, lines_json, transport_cost_rial,
        dispatched_at_iso, created_by_user_id, created_at_iso, updated_at_iso
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'in_transit', ?, ?, ?, ?, ?, ?)`
    ).run(
      deliveryId,
      actor.businessId,
      number,
      so.id,
      so.party_id,
      so.party_name,
      so.warehouse_id,
      String(params.driverName ?? '').trim(),
      String(params.vehicleInfo ?? '').trim(),
      String(params.routeLabel ?? '').trim(),
      JSON.stringify(dispatchedLines),
      Math.max(0, Math.trunc(Number(params.transportCostRial) || 0)),
      nowIso,
      actor.userId,
      nowIso,
      nowIso
    );

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ارسال حواله تحویل (Dispatch)',
      targetType: 'delivery_order',
      targetId: deliveryId,
      summary: `حواله ${number} برای سفارش ${so.number} ارسال شد (${allDispatched ? 'ارسال کامل' : 'ارسال جزئی'})`,
    });

    return { id: deliveryId, number, status: 'in_transit', salesOrderStatus: nextSoStatus, lines: dispatchedLines };
  });
}

/**
 * Cancels a Sales Order that has not dispatched anything yet.
 * Releases the order's active reservations and keeps products.reserved_qty consistent.
 */
export function cancelSalesOrderTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  salesOrderId: string
) {
  const auth = assertActorHolds(db, actor, ['sales.order.manage', 'inventory.movement.create'], 'مجوز لغو سفارش فروش را ندارید.');

  return runInTransaction(db, () => {
    const so = db
      .prepare('SELECT id, number, status, party_id, lines_json FROM sales_orders WHERE id = ? AND business_id = ?')
      .get(salesOrderId, actor.businessId) as
      | { id: string; number: string; status: string; party_id: string; lines_json: string }
      | undefined;
    if (!so) throw new HttpServiceError(404, 'سفارش فروش یافت نشد.');

    if (!seesWholeBusiness(auth) && !auth.permissions.includes('inventory.movement.create')) {
      const party = db
        .prepare('SELECT assigned_salesperson_id FROM parties WHERE id = ? AND business_id = ?')
        .get(so.party_id, actor.businessId) as { assigned_salesperson_id: string | null } | undefined;
      if (party?.assigned_salesperson_id !== actor.userId) {
        throw new HttpServiceError(403, 'این سفارش متعلق به مشتری تخصیص‌یافته به شما نیست.');
      }
    }

    if (so.status === 'cancelled') {
      throw new HttpServiceError(409, 'این سفارش فروش قبلاً لغو شده است.');
    }
    const soLines = safeParse<SalesOrderLine[]>(so.lines_json, []);
    const anyDispatched = soLines.some((line) => (line.deliveredQty ?? 0) > 0);
    if ((so.status !== 'draft' && so.status !== 'reserved') || anyDispatched) {
      throw new HttpServiceError(409, 'سفارشی که حواله ارسال شده دارد قابل لغو نیست.');
    }

    const nowIso = new Date().toISOString();
    const active = db
      .prepare(
        `SELECT id, product_id, reserved_qty, released_qty FROM inventory_reservations
         WHERE business_id = ? AND sales_order_id = ? AND status = 'active'`
      )
      .all(actor.businessId, so.id) as Array<{
        id: string;
        product_id: string;
        reserved_qty: number;
        released_qty: number;
      }>;
    const releaseReservation = db.prepare(
      `UPDATE inventory_reservations SET released_qty = reserved_qty, status = 'released', updated_at_iso = ?
       WHERE id = ? AND business_id = ?`
    );
    const decrementReserved = db.prepare(
      `UPDATE products SET reserved_qty = MAX(0, COALESCE(reserved_qty, 0) - ?) WHERE id = ? AND business_id = ?`
    );
    let releasedTotal = 0;
    for (const r of active) {
      const open = Math.max(0, r.reserved_qty - r.released_qty);
      releaseReservation.run(nowIso, r.id, actor.businessId);
      decrementReserved.run(open, r.product_id, actor.businessId);
      releasedTotal += open;
    }

    db.prepare(`UPDATE sales_orders SET status = 'cancelled', updated_at_iso = ? WHERE id = ? AND business_id = ?`).run(
      nowIso,
      so.id,
      actor.businessId
    );

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'لغو سفارش فروش',
      targetType: 'sales_order',
      targetId: so.id,
      summary: `سفارش ${so.number} لغو شد؛ ${releasedTotal} عدد رزرو آزاد شد`,
    });

    return { ok: true, id: so.id, status: 'cancelled', releasedQty: releasedTotal };
  });
}

export function updateDeliveryStatusTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: {
    deliveryId: string;
    status: 'delivered' | 'failed' | 'returned';
    proofOfDeliveryNote?: string;
    failureReason?: string;
  }
) {
  const auth = assertActorHolds(db, actor, ['sales.order.manage', 'inventory.movement.create'], 'مجوز ثبت نتیجه تحویل ندارید.');

  return runInTransaction(db, () => {
    const dlv = db
      .prepare(
        'SELECT id, number, status, party_id, warehouse_id, sales_order_id, lines_json, customer_return_id FROM delivery_orders WHERE id = ? AND business_id = ?'
      )
      .get(params.deliveryId, actor.businessId) as
      | {
          id: string;
          number: string;
          status: string;
          party_id: string;
          warehouse_id: string;
          sales_order_id: string | null;
          lines_json: string;
          customer_return_id: string | null;
        }
      | undefined;
    if (!dlv) throw new HttpServiceError(404, 'حواله تحویل یافت نشد.');
    assertOrderInScope(db, actor, auth, { partyId: dlv.party_id, warehouseId: dlv.warehouse_id });

    const nowIso = new Date().toISOString();
    const podNote = String(params.proofOfDeliveryNote ?? '').trim();
    const failureReason = String(params.failureReason ?? '').trim();

    if (params.status === 'failed' && dlv.status !== 'in_transit') {
      throw new HttpServiceError(409, 'فقط حواله در حال ارسال را می‌توان ناموفق ثبت کرد.');
    }
    if (params.status === 'delivered' && dlv.status !== 'in_transit') {
      throw new HttpServiceError(409, 'فقط حواله در حال ارسال را می‌توان تحویل‌شده ثبت کرد.');
    }
    if (params.status === 'returned') {
      if (dlv.status !== 'failed' || dlv.customer_return_id) {
        throw new HttpServiceError(409, 'برای ثبت بازگشت، حواله باید ناموفق شده و هنوز مرجوعی انبار نداشته باشد.');
      }
      if (failureReason.length < 3) {
        throw new HttpServiceError(400, 'برای ثبت بازگشت کالا به انبار، دلیل یا شرح رسید الزامی است.');
      }
      const deliveryLines = safeParse<Array<{ productId: string; qty: number; unitPriceRial?: number }>>(dlv.lines_json, []);
      if (deliveryLines.length === 0) throw new HttpServiceError(409, 'اقلام حواله برای ثبت مرجوعی معتبر نیستند.');
      const returned = createQuarantineReturnTx(db, actor, {
        partyId: dlv.party_id,
        warehouseId: dlv.warehouse_id,
        reason: failureReason,
        lines: deliveryLines.map((line) => ({
          productId: line.productId,
          qty: line.qty,
          unitPriceRial: line.unitPriceRial,
        })),
      });

      if (dlv.sales_order_id) {
        const order = db.prepare(
          'SELECT id, lines_json FROM sales_orders WHERE id = ? AND business_id = ?'
        ).get(dlv.sales_order_id, actor.businessId) as { id: string; lines_json: string } | undefined;
        if (!order) throw new HttpServiceError(409, 'سفارش مرتبط با حواله یافت نشد.');
        const orderLines = safeParse<SalesOrderLine[]>(order.lines_json, []);
        for (const deliveryLine of deliveryLines) {
          const orderLine = orderLines.find((line) => line.productId === deliveryLine.productId);
          if (!orderLine || (orderLine.deliveredQty ?? 0) < deliveryLine.qty) {
            throw new HttpServiceError(409, 'مقدار مرجوعی از مقدار ارسال‌شده در سفارش بیشتر است.');
          }
          orderLine.deliveredQty = (orderLine.deliveredQty ?? 0) - deliveryLine.qty;
        }
        const hasDispatchedQty = orderLines.some((line) => (line.deliveredQty ?? 0) > 0);
        db.prepare(
          'UPDATE sales_orders SET status = ?, lines_json = ?, updated_at_iso = ? WHERE id = ? AND business_id = ?'
        ).run(
          hasDispatchedQty ? 'partially_delivered' : 'draft',
          JSON.stringify(orderLines),
          nowIso,
          order.id,
          actor.businessId
        );
      }

      db.prepare(
        `UPDATE delivery_orders
         SET status = 'returned', customer_return_id = ?, failure_reason = ?, delivered_at_iso = NULL, updated_at_iso = ?
         WHERE id = ? AND business_id = ? AND status = 'failed' AND customer_return_id IS NULL`
      ).run(returned.id, failureReason, nowIso, dlv.id, actor.businessId);
      insertAuditLogRow(db, {
        businessId: actor.businessId,
        userId: actor.userId,
        userName: actor.name,
        userRole: actor.role,
        action: 'بازگشت حواله به قرنطینه کنترل کیفیت',
        targetType: 'delivery_order',
        targetId: dlv.id,
        summary: `حواله ${dlv.number} به مرجوعی ${returned.number} متصل و وارد قرنطینه شد`,
      });
      return { ok: true, id: dlv.id, status: 'returned', customerReturnId: returned.id };
    }

    if (params.status === 'failed' && failureReason.length < 2) {
      throw new HttpServiceError(400, 'برای ثبت عدم تحویل، ذکر دلیل الزامی است.');
    }

    db.prepare(
      `UPDATE delivery_orders
       SET status = ?, delivered_at_iso = ?, proof_of_delivery_note = ?, failure_reason = ?, updated_at_iso = ?
       WHERE id = ? AND business_id = ? AND status = 'in_transit'`
    ).run(
      params.status,
      params.status === 'delivered' ? nowIso : null,
      podNote,
      failureReason,
      nowIso,
      dlv.id,
      actor.businessId
    );

    if (params.status === 'delivered' && dlv.sales_order_id) {
      // Delivered means the whole ordered quantity arrived; a returned delivery carried nothing in the end.
      const openDeliveries = db
        .prepare(
          `SELECT COUNT(*) AS count FROM delivery_orders
           WHERE business_id = ? AND sales_order_id = ? AND status NOT IN ('delivered', 'returned')`
        )
        .get(actor.businessId, dlv.sales_order_id) as { count: number };
      const orderRow = db
        .prepare('SELECT lines_json FROM sales_orders WHERE id = ? AND business_id = ?')
        .get(dlv.sales_order_id, actor.businessId) as { lines_json: string } | undefined;
      const orderLines = safeParse<SalesOrderLine[]>(orderRow?.lines_json ?? '[]', []);
      const fullyDispatched = orderLines.length > 0 && orderLines.every((line) => (line.deliveredQty ?? 0) === line.qty);
      if (Number(openDeliveries.count) === 0 && fullyDispatched) {
        db.prepare(
          "UPDATE sales_orders SET status = 'delivered', updated_at_iso = ? WHERE id = ? AND business_id = ?"
        ).run(nowIso, dlv.sales_order_id, actor.businessId);
      }
    }

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'به‌روزرسانی وضعیت تحویل',
      targetType: 'delivery_order',
      targetId: dlv.id,
      summary: `حواله ${dlv.number} -> ${params.status} (${todayIsoDate()})`,
    });

    return { ok: true, id: dlv.id, status: params.status };
  });
}

