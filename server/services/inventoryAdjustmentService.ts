import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ACCOUNT_NAMES, assertJournalBalanced, assertPeriodNotLocked } from '../../src/engine/accounting.ts';
import { computeInventoryCostAllocation, nonStockPurchaseRial } from '../../src/engine/inventory.ts';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import { formatToman, roundHalfUp } from '../../src/engine/money.ts';
import type { InvoiceRecord, JournalLine, StockValuationLayer } from '../../src/engine/types.ts';
import { insertAuditLogRow } from '../db.ts';
import { warehouseStockQty } from './batchStockService.ts';
import { assertKeepsStock } from './catalogKindService.ts';
import {
  getBusinessRecord,
  getDefaultWarehouseId,
  getProductLayerTotals,
  HttpServiceError,
  insertExactIntegerLayers,
  insertJournalEntryRow,
  loadProductsMap,
  loadValuationLayers,
  selectEngineValuationPool,
  type LifecycleActor,
} from './invoiceLifecycleService.ts';
import { loadUninvoicedReceipts } from './receiptLinkService.ts';
import { resolveActionDateIso } from './periodLock.ts';
import { runInTransaction } from './transaction.ts';

/** 3100: opening balance or capital. 5300: stock shortage or surplus. */
export type StockCounterAccount = '3100' | '5300';

/**
 * Posts a change in the value of stock that no invoice explains: debit 1200 for an increase, credit
 * it for a decrease. Returns null when the value did not change (for example stock with no cost).
 */
export function postStockValueJournalTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  p: {
    valueDeltaRial: number;
    counterAccount: StockCounterAccount;
    referenceType: 'opening' | 'inventory';
    referenceId: string;
    description: string;
    dateIso: string;
  }
): string | null {
  if (p.valueDeltaRial === 0) return null;
  assertPeriodNotLocked(p.dateIso, getBusinessRecord(db, actor.businessId).settings.lockedUntilIso);
  const amount = Math.abs(p.valueDeltaRial);
  const line = (accountCode: '1200' | StockCounterAccount, debit: boolean): JournalLine => ({
    accountCode,
    accountName: ACCOUNT_NAMES[accountCode],
    debitRial: debit ? amount : 0,
    creditRial: debit ? 0 : amount,
  });
  const lines =
    p.valueDeltaRial > 0
      ? [line('1200', true), line(p.counterAccount, false)]
      : [line(p.counterAccount, true), line('1200', false)];
  assertJournalBalanced(lines);
  const id = `jrn_stk_${randomUUID()}`;
  insertJournalEntryRow(db, {
    id,
    businessId: actor.businessId,
    dateIso: p.dateIso,
    referenceType: p.referenceType,
    referenceId: p.referenceId,
    description: p.description,
    lines,
    createdBy: actor.userId,
    createdAt: new Date().toISOString(),
  });
  return id;
}

/** Removes `qty` from the valuation layers of one warehouse; returns the value that left the layers. */
export function consumeLayersTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  p: {
    productId: string;
    warehouseId: string;
    qty: number;
    sourceId: string;
    dateIso: string;
    /** Take what the warehouse lacks from the oldest layers elsewhere (stock counted per business). */
    allowOtherWarehouses?: boolean;
  }
): number {
  const method = getBusinessRecord(db, actor.businessId).settings.inventoryValuationMethod ?? 'weighted_avg';
  const defaultWarehouseId = getDefaultWarehouseId(db, actor.businessId);
  const layers = loadValuationLayers(db, actor.businessId, [p.productId]);
  const before = getProductLayerTotals(layers, p.productId).totalValueRial;
  const setRemaining = db.prepare('UPDATE stock_valuation_layers SET remaining_qty = ? WHERE id = ? AND business_id = ?');
  const take = (layer: StockValuationLayer, qty: number) => {
    layer.remainingQty -= qty;
    setRemaining.run(layer.remainingQty, layer.id, actor.businessId);
  };

  const pool = selectEngineValuationPool(layers, p.productId, p.warehouseId, defaultWarehouseId);
  const poolQty = pool.reduce((sum, l) => sum + l.remainingQty, 0);
  const allocation = computeInventoryCostAllocation(layers, p.productId, p.qty, {
    method,
    warehouseId: p.warehouseId,
    defaultWarehouseId,
    fallbackUnitCostRial: 0,
  });
  if (method === 'fifo') {
    for (const c of allocation.consumptions) take(layers.find((l) => l.id === c.layerId)!, c.qty);
  } else {
    const keepWarehouse = pool.every((l) => l.warehouseId === p.warehouseId);
    for (const layer of pool) take(layer, layer.remainingQty);
    if (allocation.remainingTotalQty > 0) {
      insertExactIntegerLayers(db, layers, {
        idPrefix: `svl_wavg_${randomUUID()}`,
        businessId: actor.businessId,
        productId: p.productId,
        warehouseId: keepWarehouse ? p.warehouseId : undefined,
        sourceType: 'adjustment',
        sourceId: p.sourceId,
        qty: allocation.remainingTotalQty,
        totalValueRial: allocation.remainingTotalValueRial,
        acquiredDateIso: p.dateIso,
        nowIso: new Date().toISOString(),
      });
    }
  }
  let missing = Math.max(0, p.qty - poolQty);
  if (p.allowOtherWarehouses) {
    for (const layer of layers) {
      if (missing <= 0) break;
      if (layer.remainingQty <= 0) continue;
      const qty = Math.min(missing, layer.remainingQty);
      take(layer, qty);
      missing -= qty;
    }
  }
  return before - getProductLayerTotals(layers, p.productId).totalValueRial;
}

/** Moves the valuation layers of transferred goods to the other warehouse; the total value stays the same. */
export function moveLayersTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  p: { productId: string; fromWarehouseId: string; toWarehouseId: string; qty: number; sourceId: string }
): void {
  const method = getBusinessRecord(db, actor.businessId).settings.inventoryValuationMethod ?? 'weighted_avg';
  const layers = loadValuationLayers(db, actor.businessId, [p.productId]);
  const pool = selectEngineValuationPool(layers, p.productId, p.fromWarehouseId, getDefaultWarehouseId(db, actor.businessId));
  const qty = Math.min(p.qty, pool.reduce((sum, l) => sum + l.remainingQty, 0));
  if (qty <= 0) return;
  const nowIso = new Date().toISOString();
  const insert = (key: string, layerQty: number, totalValueRial: number, acquiredDateIso: string) =>
    insertExactIntegerLayers(db, [], {
      idPrefix: `svl_trf_${p.sourceId}_${key}`,
      businessId: actor.businessId,
      productId: p.productId,
      warehouseId: p.toWarehouseId,
      sourceType: 'adjustment',
      sourceId: p.sourceId,
      qty: layerQty,
      totalValueRial,
      acquiredDateIso,
      nowIso,
    });
  if (method === 'fifo') {
    // Each layer keeps its own cost and age.
    let left = qty;
    const setRemaining = db.prepare('UPDATE stock_valuation_layers SET remaining_qty = ? WHERE id = ? AND business_id = ?');
    pool.forEach((layer, index) => {
      const take = Math.min(left, layer.remainingQty);
      if (take <= 0) return;
      setRemaining.run(layer.remainingQty - take, layer.id, actor.businessId);
      insert(String(index), take, take * Math.max(0, layer.unitCostRial), layer.acquiredDateIso);
      left -= take;
    });
    return;
  }
  const dateIso = todayIsoDate();
  const value = consumeLayersTx(db, actor, { productId: p.productId, warehouseId: p.fromWarehouseId, qty, sourceId: p.sourceId, dateIso });
  insert('avg', qty, value, dateIso);
}

/** Sets the catalogue cost to the average of the remaining layers, when there are any. */
export function refreshProductCostTx(db: DatabaseSync, businessId: string, productId: string): void {
  const totals = getProductLayerTotals(loadValuationLayers(db, businessId, [productId]), productId);
  if (totals.totalQty <= 0) return;
  db.prepare('UPDATE products SET cost_price_rial = ? WHERE id = ? AND business_id = ?').run(
    totals.avgUnitCostRial,
    productId,
    businessId
  );
}

/** Applies a counted or manual quantity change to the batches of a tracked product. */
function adjustBatchesTx(db: DatabaseSync, businessId: string, productId: string, warehouseId: string, delta: number): void {
  const batches = db
    .prepare(
      `SELECT id, qty_on_hand FROM product_batches
       WHERE business_id = ? AND product_id = ? AND warehouse_id = ? AND recall_status = 'active'
       ORDER BY expiry_date_iso ${delta < 0 ? 'ASC' : 'DESC'}, id`
    )
    .all(businessId, productId, warehouseId) as Array<{ id: string; qty_on_hand: number }>;
  const change = db.prepare('UPDATE product_batches SET qty_on_hand = qty_on_hand + ? WHERE id = ? AND business_id = ?');
  if (delta > 0) {
    if (batches.length === 0) {
      throw new HttpServiceError(409, 'این کالا با بچ نگهداری می‌شود؛ برای ورود موجودی، بچ جدید با شماره لات و تاریخ انقضا ثبت کنید.');
    }
    change.run(delta, batches[0].id, businessId);
    return;
  }
  let missing = -delta;
  for (const b of batches) {
    if (missing <= 0) break;
    const qty = Math.min(missing, Math.max(0, b.qty_on_hand));
    if (qty > 0) change.run(-qty, b.id, businessId);
    missing -= qty;
  }
}

/**
 * Changes stock outside an invoice (count, manual in or out): catalogue quantity, valuation layers,
 * batches, movement and the ledger entry against 5300, together in one transaction.
 */
export function adjustStockTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  p: {
    productId: string;
    warehouseId: string;
    delta: number;
    movementType: string;
    referenceType: string;
    referenceId: string;
    notes: string;
    allowOtherWarehouses?: boolean;
    /** The day it was counted, when history is entered later; today otherwise. */
    dateIso?: string;
  }
): { valueDeltaRial: number } {
  if (!Number.isSafeInteger(p.delta)) throw new HttpServiceError(400, 'تعداد باید عدد صحیح باشد.');
  if (p.delta === 0) return { valueDeltaRial: 0 };
  return runInTransaction(db, () => {
    const dateIso = resolveActionDateIso(p.dateIso);
    assertPeriodNotLocked(dateIso, getBusinessRecord(db, actor.businessId).settings.lockedUntilIso);
    const product = loadProductsMap(db, actor.businessId, [p.productId]).get(p.productId);
    if (!product) throw new HttpServiceError(404, 'کالای انتخاب‌شده یافت نشد.');
    assertKeepsStock(product);
    const nowIso = new Date().toISOString();
    if (p.delta < 0 && p.allowOtherWarehouses) {
      const inWarehouse = warehouseStockQty(
        db,
        actor.businessId,
        product.id,
        p.warehouseId,
        getDefaultWarehouseId(db, actor.businessId),
        product.stock_qty
      );
      if (inWarehouse + p.delta < 0) {
        throw new HttpServiceError(
          409,
          `انبار پیش‌فرض فقط ${Math.max(0, inWarehouse)} عدد «${product.name}» دارد؛ برای کم‌کردن موجودی انبارهای دیگر، انبارگردانی همان انبار را ثبت کنید.`
        );
      }
    }

    if (product.track_batches === 1) adjustBatchesTx(db, actor.businessId, product.id, p.warehouseId, p.delta);

    let valueDeltaRial: number;
    if (p.delta > 0) {
      valueDeltaRial = p.delta * Math.max(0, product.cost_price_rial);
      insertExactIntegerLayers(db, [], {
        idPrefix: `svl_adj_${randomUUID()}`,
        businessId: actor.businessId,
        productId: product.id,
        warehouseId: p.warehouseId,
        sourceType: 'adjustment',
        sourceId: p.referenceId,
        qty: p.delta,
        totalValueRial: valueDeltaRial,
        acquiredDateIso: dateIso,
        nowIso,
      });
    } else {
      valueDeltaRial = -consumeLayersTx(db, actor, {
        productId: product.id,
        warehouseId: p.warehouseId,
        qty: -p.delta,
        sourceId: p.referenceId,
        dateIso,
        allowOtherWarehouses: p.allowOtherWarehouses,
      });
    }

    db.prepare('UPDATE products SET stock_qty = stock_qty + ?, updated_at = ? WHERE id = ? AND business_id = ?').run(
      p.delta,
      nowIso,
      product.id,
      actor.businessId
    );
    refreshProductCostTx(db, actor.businessId, product.id);
    db.prepare(
      `INSERT INTO inventory_movements (id, business_id, product_id, warehouse_id, batch_id, movement_type, qty_delta, unit_cost_rial, reference_type, reference_id, notes, created_by, created_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `mov_adj_${randomUUID()}`,
      actor.businessId,
      product.id,
      p.warehouseId,
      p.movementType,
      p.delta,
      roundHalfUp(Math.abs(valueDeltaRial), Math.abs(p.delta)),
      p.referenceType,
      p.referenceId,
      p.notes,
      actor.userId,
      nowIso
    );
    postStockValueJournalTx(db, actor, {
      valueDeltaRial,
      counterAccount: '5300',
      referenceType: 'inventory',
      referenceId: p.referenceId,
      description: `${p.delta > 0 ? 'اضافی' : 'کسری'} انبار: ${Math.abs(p.delta)} ${product.unit} ${product.name}`,
      dateIso,
    });
    return { valueDeltaRial };
  });
}

export interface InventoryLedgerPosition {
  /** Value of the valuation layers after matching them to the recorded stock quantities. */
  layerValueRial: number;
  ledgerInventoryRial: number;
  /** Received goods whose supplier invoice is not posted yet: in the layers, not yet due in 1200. */
  pendingReceiptsRial: number;
  /** Goods that left on a delivery whose sales invoice is not posted yet: still in 1200, not in the layers. */
  pendingDeliveriesRial: number;
  /** Customer returns released from quarantine: in the layers, but no entry has brought them back to 1200. */
  pendingReturnsRial: number;
  /** What 1200 lacks (positive) or carries too much (negative). */
  gapRial: number;
  /** Services and other lines without a product that an older version booked to 1200; part of the gap. */
  servicesInStockRial: number;
  quantityMismatches: Array<{ productId: string; name: string; stockQty: number; layerQty: number }>;
}

/** Compares the stock value with account 1200. Reads only. */
export function computeInventoryLedgerPosition(db: DatabaseSync, businessId: string): InventoryLedgerPosition {
  const products = [...loadProductsMap(db, businessId).values()];
  const layersByProduct = new Map<string, StockValuationLayer[]>();
  for (const layer of loadValuationLayers(db, businessId)) {
    const list = layersByProduct.get(layer.productId);
    if (list) list.push(layer);
    else layersByProduct.set(layer.productId, [layer]);
  }
  const quantityMismatches: InventoryLedgerPosition['quantityMismatches'] = [];
  let layerValueRial = 0;
  for (const product of products) {
    const layers = layersByProduct.get(product.id) ?? [];
    const totals = getProductLayerTotals(layers, product.id);
    const stockQty = Math.max(0, product.stock_qty);
    if (totals.totalQty !== stockQty) {
      quantityMismatches.push({ productId: product.id, name: product.name, stockQty, layerQty: totals.totalQty });
    }
    if (totals.totalQty <= stockQty) {
      layerValueRial += totals.totalValueRial + (stockQty - totals.totalQty) * Math.max(0, product.cost_price_rial);
    } else {
      // Oldest layers go first, exactly as the correction trims them.
      let excess = totals.totalQty - stockQty;
      for (const layer of layers) {
        const drop = Math.min(excess, layer.remainingQty);
        excess -= drop;
        layerValueRial += (layer.remainingQty - drop) * Math.max(0, layer.unitCostRial);
      }
    }
  }

  let ledgerInventoryRial = 0;
  for (const row of db
    .prepare(`SELECT lines_json FROM journal_entries WHERE business_id = ? AND lines_json LIKE '%"1200"%'`)
    .all(businessId) as Array<{ lines_json: string }>) {
    for (const l of JSON.parse(row.lines_json) as JournalLine[]) {
      if (l.accountCode === '1200') ledgerInventoryRial += l.debitRial - l.creditRial;
    }
  }

  let pendingReceiptsRial = 0;
  const uninvoicedReceipts = loadUninvoicedReceipts(db, businessId);
  const released = db.prepare(
    `SELECT product_id, SUM(accepted_qty) AS qty FROM quality_inspections
     WHERE business_id = ? AND source_type = 'grn' AND source_id = ? GROUP BY product_id`
  );
  for (const grn of uninvoicedReceipts) {
    const releasedQty = new Map(
      (released.all(businessId, grn.id) as Array<{ product_id: string; qty: number }>).map((r) => [r.product_id, Number(r.qty)])
    );
    for (const l of grn.lines) {
      pendingReceiptsRial += (Number(l.acceptedQty) + (releasedQty.get(l.productId) ?? 0)) * Number(l.unitCostRial);
    }
  }

  let pendingDeliveriesRial = 0;
  const uninvoicedDeliveries = db
    .prepare(
      `SELECT d.lines_json, d.customer_return_id FROM delivery_orders d
       WHERE d.business_id = ? AND d.status IN ('in_transit', 'delivered', 'failed', 'returned')
         AND (d.status = 'returned' OR NOT EXISTS (
           SELECT 1 FROM invoices i WHERE i.business_id = d.business_id AND i.sales_order_id = d.sales_order_id AND i.status = 'confirmed'))`
    )
    .all(businessId) as Array<{ lines_json: string; customer_return_id: string | null }>;
  // Goods that came back leave this figure once quality control released or wrote them off.
  const inspected = db.prepare(
    `SELECT 1 FROM quality_inspections WHERE business_id = ? AND source_type = 'sale_return' AND source_id = ? AND product_id = ? AND status != 'pending'`
  );
  for (const d of uninvoicedDeliveries) {
    for (const l of JSON.parse(d.lines_json) as Array<{ productId?: string; cogsTotalRial?: number }>) {
      if (d.customer_return_id && inspected.get(businessId, d.customer_return_id, String(l.productId ?? ''))) continue;
      pendingDeliveriesRial += Number(l.cogsTotalRial ?? 0) || 0;
    }
  }

  const pendingReturnsRial = Number(
    (
      db
        .prepare(
          `SELECT COALESCE(SUM(l.initial_qty * l.unit_cost_rial), 0) AS total
           FROM stock_valuation_layers l JOIN quality_inspections q ON q.id = l.source_id AND q.business_id = l.business_id
           WHERE l.business_id = ? AND l.source_type = 'sale_return' AND q.source_type = 'sale_return'
             AND NOT EXISTS (SELECT 1 FROM delivery_orders d WHERE d.business_id = q.business_id AND d.customer_return_id = q.source_id)
             AND NOT EXISTS (
               SELECT 1 FROM invoices i
               WHERE i.business_id = q.business_id AND i.type = 'sale_return' AND i.status = 'confirmed'
                 AND json_valid(i.data_json) AND json_extract(i.data_json, '$.customerReturnId') = q.source_id)`
        )
        .get(businessId) as { total: number }
    ).total
  );

  let servicesInStockRial = 0;
  for (const row of db
    .prepare(
      `SELECT i.data_json FROM invoices i JOIN journal_entries j ON j.business_id = i.business_id AND j.reference_id = i.id AND j.is_reversal = 0
       WHERE i.business_id = ? AND i.status = 'confirmed' AND i.type IN ('purchase', 'purchase_return') AND json_valid(i.data_json)
         AND j.lines_json LIKE '%"1200"%' AND j.lines_json NOT LIKE '%"6100"%'`
    )
    .all(businessId) as Array<{ data_json: string }>) {
    const invoice = JSON.parse(row.data_json) as InvoiceRecord;
    if (!Array.isArray(invoice.lines)) continue;
    servicesInStockRial += (invoice.type === 'purchase' ? 1 : -1) * nonStockPurchaseRial(invoice);
  }

  return {
    servicesInStockRial,
    layerValueRial,
    ledgerInventoryRial,
    pendingReceiptsRial,
    pendingDeliveriesRial,
    pendingReturnsRial,
    gapRial: layerValueRial - pendingReceiptsRial - pendingReturnsRial + pendingDeliveriesRial - ledgerInventoryRial,
    quantityMismatches,
  };
}

/**
 * Closes the gap between stock and account 1200 left by versions that did not post opening stock,
 * counts and adjustments. Runs only when a person asks for it and repeats the amount they saw, so
 * nothing is posted for figures that changed in the meantime. Earlier entries stay as they are; the
 * correction is one entry against 3100, dated today. A second run finds no gap and is refused.
 */
export function postInventoryLedgerCorrectionTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  p: { expectedGapRial: number }
): { journalId: string | null; gapRial: number } {
  return runInTransaction(db, () => {
    const position = computeInventoryLedgerPosition(db, actor.businessId);
    if (position.gapRial === 0 && position.quantityMismatches.length === 0) {
      throw new HttpServiceError(409, 'ارزش انبار و دفتر کل یکی است؛ سند اصلاحی لازم نیست.');
    }
    if (position.gapRial !== p.expectedGapRial) {
      throw new HttpServiceError(409, `اختلاف انبار و دفتر کل اکنون ${formatToman(position.gapRial)} است؛ مبلغ را دوباره بررسی و تأیید کنید.`);
    }
    const dateIso = todayIsoDate();
    assertPeriodNotLocked(dateIso, getBusinessRecord(db, actor.businessId).settings.lockedUntilIso);
    const correctionId = `invcorr_${randomUUID()}`;
    const setRemaining = db.prepare('UPDATE stock_valuation_layers SET remaining_qty = ? WHERE id = ? AND business_id = ?');
    for (const m of position.quantityMismatches) {
      if (m.layerQty > m.stockQty) {
        let excess = m.layerQty - m.stockQty;
        for (const layer of loadValuationLayers(db, actor.businessId, [m.productId])) {
          const drop = Math.min(excess, layer.remainingQty);
          if (drop <= 0) break;
          setRemaining.run(layer.remainingQty - drop, layer.id, actor.businessId);
          excess -= drop;
        }
      } else {
        const qty = m.stockQty - m.layerQty;
        const cost = Math.max(0, loadProductsMap(db, actor.businessId, [m.productId]).get(m.productId)!.cost_price_rial);
        insertExactIntegerLayers(db, [], {
          idPrefix: `svl_${correctionId}_${m.productId}`,
          businessId: actor.businessId,
          productId: m.productId,
          sourceType: 'opening',
          sourceId: correctionId,
          qty,
          totalValueRial: qty * cost,
          acquiredDateIso: dateIso,
          nowIso: new Date().toISOString(),
        });
      }
    }
    const journalId = postStockValueJournalTx(db, actor, {
      valueDeltaRial: position.gapRial,
      counterAccount: '3100',
      referenceType: 'opening',
      referenceId: correctionId,
      description: 'سند اصلاحی افتتاحیه: برابر کردن حساب موجودی کالا با ارزش انبار',
      dateIso,
    });
    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'سند اصلاحی افتتاحیه موجودی',
      targetType: 'journal',
      targetId: journalId ?? correctionId,
      summary: `اصلاح ${formatToman(position.gapRial)} اختلاف انبار با دفتر کل؛ ${position.quantityMismatches.length} کالا با لایه نامنطبق`,
      beforeJson: JSON.stringify(position),
    });
    return { journalId, gapRial: position.gapRial };
  });
}
