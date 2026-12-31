import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { isIsoDate, todayIsoDate } from '../../src/engine/jalali.ts';
import { insertAuditLogRow } from '../db.ts';
import { assertActorPermission, resolveActorAuth, seesWholeBusiness } from './actorAuthorization.ts';
import { assertKeepsStock } from './catalogKindService.ts';
import { getDefaultWarehouseId, HttpServiceError, loadProductsMap, type LifecycleActor } from './invoiceLifecycleService.ts';
import { runInTransaction } from './transaction.ts';

export interface Lot {
  lotNumber: string;
  expiryDateIso: string;
}

export interface BatchMove extends Lot {
  batchId: string;
  qty: number;
}

interface BatchRow {
  id: string;
  lot_number: string;
  mfg_date_iso: string;
  expiry_date_iso: string;
  qty_on_hand: number;
  cost_price_rial: number;
  supplier_id: string | null;
  recall_status: string;
}

/**
 * Stock of one warehouse from its movements. Quantities no movement explains (opening stock of older
 * versions) belong to the default warehouse.
 */
export function warehouseStockQty(
  db: DatabaseSync,
  businessId: string,
  productId: string,
  warehouseId: string,
  defaultWarehouseId: string,
  productStockQty: number
): number {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(qty_delta), 0) AS total,
              COALESCE(SUM(CASE WHEN warehouse_id = ? THEN qty_delta ELSE 0 END), 0) AS wh
       FROM inventory_movements WHERE business_id = ? AND product_id = ?`
    )
    .get(warehouseId, businessId, productId) as { total: number; wh: number };
  const residual = warehouseId === defaultWarehouseId ? productStockQty - row.total : 0;
  return row.wh + residual;
}

export function requireLot(source: { lotNumber?: unknown; expiryDateIso?: unknown }, productName: string): Lot {
  const lotNumber = String(source.lotNumber ?? '').trim();
  if (!lotNumber || !isIsoDate(source.expiryDateIso)) {
    throw new HttpServiceError(400, `کالای «${productName}» با بچ نگهداری می‌شود؛ شماره لات و تاریخ انقضای معتبر آن را وارد کنید.`);
  }
  return { lotNumber, expiryDateIso: source.expiryDateIso };
}

/** Adds goods to the warehouse's batch of that lot, creating it when the warehouse has none. */
export function addToBatchTx(
  db: DatabaseSync,
  p: Lot & {
    businessId: string;
    productId: string;
    warehouseId: string;
    qty: number;
    unitCostRial: number;
    mfgDateIso?: string;
    supplierId?: string | null;
  }
): BatchMove {
  const move = (batchId: string): BatchMove => ({ batchId, lotNumber: p.lotNumber, expiryDateIso: p.expiryDateIso, qty: p.qty });
  const sameLot = db
    .prepare(
      `SELECT id, warehouse_id, cost_price_rial, recall_status, recall_notes FROM product_batches
       WHERE business_id = ? AND product_id = ? AND lot_number = ? AND expiry_date_iso = ? ORDER BY created_at, id`
    )
    .all(p.businessId, p.productId, p.lotNumber, p.expiryDateIso) as Array<{
    id: string;
    warehouse_id: string;
    cost_price_rial: number;
    recall_status: string;
    recall_notes: string | null;
  }>;
  const own = sameLot.find((b) => b.warehouse_id === p.warehouseId && b.cost_price_rial === p.unitCostRial);
  if (own) {
    db.prepare('UPDATE product_batches SET qty_on_hand = qty_on_hand + ? WHERE id = ? AND business_id = ?').run(p.qty, own.id, p.businessId);
    return move(own.id);
  }
  // A recalled lot stays recalled, whichever door its goods come in through.
  const blocked = sameLot.find((b) => b.recall_status !== 'active');
  const id = `bat_${randomUUID()}`;
  db.prepare(
    `INSERT INTO product_batches (id, business_id, product_id, warehouse_id, lot_number, mfg_date_iso, expiry_date_iso, qty_on_hand, cost_price_rial, supplier_id, recall_status, recall_notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    p.businessId,
    p.productId,
    p.warehouseId,
    p.lotNumber,
    p.mfgDateIso ?? todayIsoDate(),
    p.expiryDateIso,
    p.qty,
    p.unitCostRial,
    p.supplierId ?? null,
    blocked?.recall_status ?? 'active',
    blocked?.recall_notes ?? null,
    new Date().toISOString()
  );
  return move(id);
}

/** Quantity of a tracked product that is in the warehouse but in none of its batches. */
export function unbatchedQty(db: DatabaseSync, businessId: string, productId: string, warehouseId: string): number {
  const product = loadProductsMap(db, businessId, [productId]).get(productId);
  if (!product) throw new HttpServiceError(404, 'کالا یافت نشد.');
  const inWarehouse = warehouseStockQty(db, businessId, productId, warehouseId, getDefaultWarehouseId(db, businessId), product.stock_qty);
  const inBatches = db
    .prepare('SELECT COALESCE(SUM(qty_on_hand), 0) AS qty FROM product_batches WHERE business_id = ? AND product_id = ? AND warehouse_id = ?')
    .get(businessId, productId, warehouseId) as { qty: number };
  return Math.max(0, inWarehouse - Number(inBatches.qty));
}

/**
 * Takes goods out of the warehouse's batches, first to expire first, for a move that is not a sale.
 * A batch named by the user may be a recalled one (that is how it goes back to the supplier).
 * What the batches lack may only come from stock that never had a batch.
 */
export function takeFromBatchesTx(
  db: DatabaseSync,
  p: { businessId: string; productId: string; productName: string; warehouseId: string; qty: number; preferredBatchId?: string }
): Array<BatchMove & { row: BatchRow }> {
  const rows = db
    .prepare(
      `SELECT id, lot_number, mfg_date_iso, expiry_date_iso, qty_on_hand, cost_price_rial, supplier_id, recall_status FROM product_batches
       WHERE business_id = ? AND product_id = ? AND warehouse_id = ? AND qty_on_hand > 0 AND (recall_status = 'active' OR id = ?)
       ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, expiry_date_iso ASC, created_at ASC, id ASC`
    )
    .all(p.businessId, p.productId, p.warehouseId, p.preferredBatchId ?? '', p.preferredBatchId ?? '') as unknown as BatchRow[];
  const loose = unbatchedQty(db, p.businessId, p.productId, p.warehouseId);
  const take = db.prepare('UPDATE product_batches SET qty_on_hand = qty_on_hand - ? WHERE id = ? AND business_id = ?');
  const moves: Array<BatchMove & { row: BatchRow }> = [];
  let missing = p.qty;
  for (const row of rows) {
    if (missing <= 0) break;
    const qty = Math.min(missing, row.qty_on_hand);
    take.run(qty, row.id, p.businessId);
    moves.push({ batchId: row.id, lotNumber: row.lot_number, expiryDateIso: row.expiry_date_iso, qty, row });
    missing -= qty;
  }
  if (missing > loose) {
    throw new HttpServiceError(409, `موجودی بچ‌های فعال «${p.productName}» در این انبار برای ${p.qty} عدد کافی نیست.`);
  }
  return moves;
}

/** Gives stock that is already in the warehouse a lot and expiry. Quantity, value and ledger stay as they are. */
export function assignExistingStockToBatchTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  p: { productId: string; warehouseId: string; qty: number; lotNumber: string; expiryDateIso: string; mfgDateIso?: string }
): BatchMove {
  return runInTransaction(db, () => {
    // Finance and the owner label stock anywhere; anybody else only in a warehouse they move goods in.
    if (!seesWholeBusiness(resolveActorAuth(db, actor))) {
      assertActorPermission(db, actor, 'inventory.movement.create', { warehouseId: p.warehouseId });
    }
    const product = loadProductsMap(db, actor.businessId, [p.productId]).get(p.productId);
    if (!product) throw new HttpServiceError(404, 'کالا یافت نشد.');
    assertKeepsStock(product);
    const lot = requireLot(p, product.name);
    const available = unbatchedQty(db, actor.businessId, p.productId, p.warehouseId);
    if (!Number.isSafeInteger(p.qty) || p.qty <= 0 || p.qty > available) {
      throw new HttpServiceError(409, `موجودی بدون بچ «${product.name}» در این انبار ${available} عدد است.`);
    }
    const batch = addToBatchTx(db, {
      ...lot,
      businessId: actor.businessId,
      productId: product.id,
      warehouseId: p.warehouseId,
      qty: p.qty,
      unitCostRial: product.cost_price_rial,
      mfgDateIso: p.mfgDateIso,
    });
    db.prepare('UPDATE products SET track_batches = 1 WHERE id = ? AND business_id = ?').run(product.id, actor.businessId);
    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'تخصیص بچ به موجودی انبار',
      targetType: 'batch',
      targetId: batch.batchId,
      summary: `${p.qty} ${product.unit} از موجودی ${product.name} در لات ${batch.lotNumber} قرار گرفت؛ مقدار و ارزش انبار تغییری نکرد`,
    });
    return batch;
  });
}
