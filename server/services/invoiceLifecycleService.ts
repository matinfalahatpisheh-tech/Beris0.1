import type { DatabaseSync } from 'node:sqlite';
import {
  assertPeriodNotLocked,
  computeInvoiceTotals,
  createReversalJournal,
  generateJournalForInvoice,
  validateMoadianReadiness,
} from '../../src/engine/accounting.ts';
import {
  allocateFefoBatches,
  allocatePurchaseCostsToLines,
  nonStockPurchaseRial,
  serviceSaleRial,
  computeInventoryCostAllocation,
} from '../../src/engine/inventory.ts';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import { formatToman, roundHalfUp } from '../../src/engine/money.ts';
import type {
  BatchAllocationRecord,
  Business,
  ChequeDetails,
  CostAllocationRecord,
  DocKind,
  InventoryValuationMethod,
  InvoiceLineInput,
  InvoiceRecord,
  InvoiceType,
  JournalEntry,
  OcrReviewItem,
  ProductBatch,
  StockValuationLayer,
  UserRole,
} from '../../src/engine/types.ts';
import { buildOcrDocumentDraft, ocrFieldsChangedByReviewer } from '../../src/engine/policies.ts';
import { insertAuditLogRow } from '../db.ts';
import {
  assertActorPermission,
  assertActorPolicy,
  assertCanPrepareInvoice,
  authorizeInvoicePosting,
  enforceSegregationOfDuties,
  seesWholeBusiness,
  sodAudit,
  type SodException,
} from './actorAuthorization.ts';
import { addToBatchTx, requireLot, takeFromBatchesTx, warehouseStockQty } from './batchStockService.ts';
import { assertKeepsStock, SELL_BY_INVOICE_FA } from './catalogKindService.ts';
import { consumeLayersTx } from './inventoryAdjustmentService.ts';
import { cancelLinkedChequesTx, insertPaymentChequeTx, requireChequeDetails } from './checkLedgerService.ts';
import { assertMatchesOwnReceipt, assertNoReceiptConflict } from './receiptLinkService.ts';
import {
  assertNoReturnConflict,
  assertReturnSource,
  creditOfWarehouseReturn,
  hasConfirmedReturns,
  resolveReturnSource,
} from './returnLinkService.ts';
import { runInTransaction } from './transaction.ts';
import { docKindLabelFa } from '../../src/engine/auditText.ts';

export interface LifecycleActor {
  userId: string;
  businessId: string;
  name: string;
  role: UserRole;
}

export class HttpServiceError extends Error {
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(statusCode: number, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'HttpServiceError';
    this.statusCode = statusCode;
    this.details = details;
  }
}

interface ProductRow {
  id: string;
  business_id: string;
  name: string;
  unit: string;
  cost_price_rial: number;
  stock_qty: number;
  track_batches?: number;
  kind: string;
}

export function getBusinessRecord(db: DatabaseSync, businessId: string): Business {
  const row = db
    .prepare('SELECT id, name, trade_segment, owner_name, settings_json, created_at FROM businesses WHERE id = ?')
    .get(businessId) as
    | {
        id: string;
        name: string;
        trade_segment: string;
        owner_name: string;
        settings_json: string;
        created_at: string;
      }
    | undefined;
  if (!row) {
    throw new HttpServiceError(404, 'کسب‌وکار یافت نشد.');
  }
  return {
    id: row.id,
    name: row.name,
    tradeSegment: row.trade_segment,
    ownerName: row.owner_name,
    settings: JSON.parse(row.settings_json),
    createdAt: row.created_at,
  };
}

export function getDefaultWarehouseId(db: DatabaseSync, businessId: string): string {
  const row = db
    .prepare('SELECT id FROM warehouses WHERE business_id = ? ORDER BY is_default DESC, created_at ASC LIMIT 1')
    .get(businessId) as { id: string } | undefined;
  return row?.id ?? 'wh_default';
}

function loadCustomerGroup(db: DatabaseSync, businessId: string, partyId: string): string | undefined {
  const row = db
    .prepare('SELECT customer_group FROM parties WHERE id = ? AND business_id = ?')
    .get(partyId, businessId) as { customer_group?: string | null } | undefined;
  return row?.customer_group || undefined;
}

/** Builds ` AND <column> IN (?, ?, ...)` for an optional product filter. */
function productFilterSql(column: string, productIds?: string[]): string {
  if (!productIds) return '';
  return ` AND ${column} IN (${productIds.length > 0 ? productIds.map(() => '?').join(', ') : 'NULL'})`;
}

function distinctProductIds(lines: Array<{ productId?: string }>): string[] {
  return [...new Set(lines.map((l) => l.productId).filter((id): id is string => Boolean(id)))];
}

/**
 * A line that names a product must name one of this business, or its goods would silently miss the
 * stock. The kind is read from the catalogue every time, so neither a client nor an old draft decides it.
 */
function resolveLineProducts<L extends InvoiceLineInput>(db: DatabaseSync, businessId: string, lines: L[]): L[] {
  const known = loadProductsMap(db, businessId, distinctProductIds(lines));
  return lines.map((line) => {
    const product = line.productId ? known.get(line.productId) : undefined;
    if (line.productId && !product) {
      throw new HttpServiceError(400, `کالای ردیف «${line.description}» در این کسب‌وکار یافت نشد.`);
    }
    const resolved = { ...line };
    delete resolved.productKind;
    if (product?.kind === 'service') resolved.productKind = 'service';
    return resolved;
  });
}

/** The stocked goods among the given products. Services never reach the stock steps of posting or reversing. */
function loadGoodsMap(db: DatabaseSync, businessId: string, productIds: string[]): Map<string, ProductRow> {
  return new Map([...loadProductsMap(db, businessId, productIds)].filter(([, p]) => p.kind !== 'service'));
}

export function loadProductsMap(db: DatabaseSync, businessId: string, productIds?: string[]): Map<string, ProductRow> {
  const rows = db
    .prepare(
      `SELECT id, business_id, name, unit, cost_price_rial, stock_qty, track_batches, kind FROM products WHERE business_id = ?${productFilterSql('id', productIds)}`
    )
    .all(businessId, ...(productIds ?? [])) as unknown as ProductRow[];
  return new Map(rows.map((r) => [r.id, r]));
}

function loadActiveBatches(db: DatabaseSync, businessId: string, productIds?: string[]): ProductBatch[] {
  // Empty batches can never be allocated by FEFO, so they are not loaded.
  const rows = db
    .prepare(
      `SELECT * FROM product_batches WHERE business_id = ? AND qty_on_hand > 0${productFilterSql('product_id', productIds)} ORDER BY expiry_date_iso ASC`
    )
    .all(businessId, ...(productIds ?? [])) as Array<{
    id: string;
    business_id: string;
    product_id: string;
    warehouse_id: string;
    lot_number: string;
    mfg_date_iso: string;
    expiry_date_iso: string;
    qty_on_hand: number;
    cost_price_rial: number;
    supplier_id: string | null;
    recall_status: 'active' | 'recalled' | 'quarantined';
    recall_notes: string | null;
    created_at: string;
  }>;
  return rows.map((r) => ({
    id: r.id,
    businessId: r.business_id,
    productId: r.product_id,
    warehouseId: r.warehouse_id,
    lotNumber: r.lot_number,
    mfgDateIso: r.mfg_date_iso,
    expiryDateIso: r.expiry_date_iso,
    qtyOnHand: r.qty_on_hand,
    costPriceRial: r.cost_price_rial,
    supplierId: r.supplier_id ?? undefined,
    recallStatus: r.recall_status,
    recallNotes: r.recall_notes ?? undefined,
    createdAt: r.created_at,
  }));
}

export function loadValuationLayers(db: DatabaseSync, businessId: string, productIds?: string[]): StockValuationLayer[] {
  const rows = db
    .prepare(
      `SELECT * FROM stock_valuation_layers WHERE business_id = ? AND remaining_qty > 0${productFilterSql('product_id', productIds)} ORDER BY acquired_date_iso ASC, created_at ASC, id ASC`
    )
    .all(businessId, ...(productIds ?? [])) as Array<{
    id: string;
    business_id: string;
    product_id: string;
    warehouse_id: string | null;
    batch_id: string | null;
    source_type: StockValuationLayer['sourceType'];
    source_id: string | null;
    unit_cost_rial: number;
    initial_qty: number;
    remaining_qty: number;
    acquired_date_iso: string;
    created_at: string;
  }>;
  return rows.map((r) => ({
    id: r.id,
    businessId: r.business_id,
    productId: r.product_id,
    warehouseId: r.warehouse_id ?? undefined,
    batchId: r.batch_id ?? undefined,
    sourceType: r.source_type,
    sourceId: r.source_id ?? undefined,
    unitCostRial: r.unit_cost_rial,
    initialQty: r.initial_qty,
    remainingQty: r.remaining_qty,
    acquiredDateIso: r.acquired_date_iso,
    createdAt: r.created_at,
  }));
}

export function insertExactIntegerLayers(
  db: DatabaseSync,
  layersList: StockValuationLayer[],
  params: {
    idPrefix: string;
    businessId: string;
    productId: string;
    warehouseId?: string;
    sourceType: StockValuationLayer['sourceType'];
    sourceId: string;
    qty: number;
    totalValueRial: number;
    acquiredDateIso: string;
    nowIso: string;
  }
): string[] {
  if (params.qty <= 0) return [];
  const totalVal = Math.max(0, Math.trunc(params.totalValueRial));
  const floorUnit = Math.floor(totalVal / params.qty);
  const remainderUnits = totalVal % params.qty;
  const mainQty = params.qty - remainderUnits;
  const createdIds: string[] = [];

  const insertStmt = db.prepare(
    `INSERT INTO stock_valuation_layers (
      id, business_id, product_id, warehouse_id, batch_id, source_type, source_id,
      unit_cost_rial, initial_qty, remaining_qty, acquired_date_iso, created_at
    ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`
  );

  if (mainQty > 0) {
    const id = `${params.idPrefix}_a`;
    insertStmt.run(
      id,
      params.businessId,
      params.productId,
      params.warehouseId ?? null,
      params.sourceType,
      params.sourceId,
      floorUnit,
      mainQty,
      mainQty,
      params.acquiredDateIso,
      params.nowIso
    );
    layersList.push({
      id,
      businessId: params.businessId,
      productId: params.productId,
      warehouseId: params.warehouseId,
      sourceType: params.sourceType,
      sourceId: params.sourceId,
      unitCostRial: floorUnit,
      initialQty: mainQty,
      remainingQty: mainQty,
      acquiredDateIso: params.acquiredDateIso,
      createdAt: params.nowIso,
    });
    createdIds.push(id);
  }

  if (remainderUnits > 0) {
    const id = `${params.idPrefix}_b`;
    const ceilUnit = floorUnit + 1;
    insertStmt.run(
      id,
      params.businessId,
      params.productId,
      params.warehouseId ?? null,
      params.sourceType,
      params.sourceId,
      ceilUnit,
      remainderUnits,
      remainderUnits,
      params.acquiredDateIso,
      params.nowIso
    );
    layersList.push({
      id,
      businessId: params.businessId,
      productId: params.productId,
      warehouseId: params.warehouseId,
      sourceType: params.sourceType,
      sourceId: params.sourceId,
      unitCostRial: ceilUnit,
      initialQty: remainderUnits,
      remainingQty: remainderUnits,
      acquiredDateIso: params.acquiredDateIso,
      createdAt: params.nowIso,
    });
    createdIds.push(id);
  }

  return createdIds;
}

export function getProductLayerTotals(
  layersList: StockValuationLayer[],
  productId: string
): { totalQty: number; totalValueRial: number; avgUnitCostRial: number } {
  const active = layersList.filter((l) => l.productId === productId && l.remainingQty > 0);
  const totalQty = active.reduce((s, l) => s + l.remainingQty, 0);
  const totalValueRial = active.reduce((s, l) => s + l.remainingQty * Math.max(0, l.unitCostRial), 0);
  return {
    totalQty,
    totalValueRial,
    avgUnitCostRial: totalQty > 0 ? roundHalfUp(totalValueRial, totalQty) : 0,
  };
}

/**
 * The exact layer pool computeInventoryCostAllocation (src/engine/inventory.ts) values against:
 * layers of the target warehouse, plus legacy NULL-warehouse layers only when the target is the
 * default warehouse. Weighted-average rebalancing must zero/rewrite only these layers, because the
 * engine's remainingTotalQty/Value are computed from this pool alone. Keep in sync with the engine.
 */
export function selectEngineValuationPool(
  layersList: StockValuationLayer[],
  productId: string,
  warehouseId: string | undefined,
  defaultWarehouseId: string
): StockValuationLayer[] {
  const productLayers = layersList.filter((l) => l.productId === productId && l.remainingQty > 0);
  if (!warehouseId) return productLayers;
  return productLayers.filter(
    (l) => l.warehouseId === warehouseId || (!l.warehouseId && defaultWarehouseId === warehouseId)
  );
}

/** Outbound stock movements (sale, purchase return) must never silently clamp stock at zero, nor push one warehouse below it. */
function assertStockAvailable(db: DatabaseSync, prod: ProductRow, qty: number, warehouseId: string, defaultWarehouseId: string): void {
  const inWarehouse = warehouseStockQty(db, prod.business_id, prod.id, warehouseId, defaultWarehouseId, prod.stock_qty);
  const available = Math.max(0, Math.min(prod.stock_qty, inWarehouse));
  if (available < qty) {
    const warehouse = db.prepare('SELECT name FROM warehouses WHERE id = ? AND business_id = ?').get(warehouseId, prod.business_id) as
      | { name: string }
      | undefined;
    const elsewhere = prod.stock_qty - available;
    throw new HttpServiceError(
      409,
      `موجودی کالای «${prod.name}» در ${warehouse ? `انبار «${warehouse.name}»` : 'انبار'} کافی نیست (موجود: ${available}، درخواستی: ${qty}). ${
        elsewhere > 0
          ? `${elsewhere} عدد در انبارهای دیگر است؛ انبار درست را انتخاب کنید یا ابتدا کالا را منتقل کنید.`
          : 'ابتدا موجودی را اصلاح یا مقدار را کم کنید.'
      }`,
      { productId: prod.id, availableQty: available, requestedQty: qty }
    );
  }
}

/**
 * Returns the next document number `${prefix}-${n}` for a business, inside the caller's transaction.
 * The counter lives in document_sequences; on first use it is seeded from the highest numeric suffix
 * already used with this prefix in invoices (never below startAt), so existing data keeps counting up.
 */
function allocateInvoiceNumber(db: DatabaseSync, businessId: string, prefix: string, startAt = 1001): string {
  const seqRow = db
    .prepare('SELECT next_value FROM document_sequences WHERE business_id = ? AND prefix = ?')
    .get(businessId, prefix) as { next_value: number } | undefined;
  let value: number;
  if (seqRow) {
    value = Math.max(startAt, Number(seqRow.next_value));
  } else {
    const existing = db
      .prepare('SELECT number FROM invoices WHERE business_id = ? AND number LIKE ?')
      .all(businessId, `${prefix}-%`) as Array<{ number: string }>;
    let maxSuffix = 0;
    for (const r of existing) {
      if (!r.number.startsWith(`${prefix}-`)) continue;
      const suffix = r.number.slice(prefix.length + 1);
      if (/^\d+$/.test(suffix)) maxSuffix = Math.max(maxSuffix, Number(suffix));
    }
    value = Math.max(startAt, maxSuffix + 1);
  }
  // Defensive: skip numbers already taken by rows written outside this helper (e.g. seed data).
  const taken = db.prepare('SELECT 1 FROM invoices WHERE business_id = ? AND number = ?');
  while (taken.get(businessId, `${prefix}-${value}`)) value += 1;
  db.prepare(
    `INSERT INTO document_sequences (business_id, prefix, next_value) VALUES (?, ?, ?)
     ON CONFLICT(business_id, prefix) DO UPDATE SET next_value = excluded.next_value`
  ).run(businessId, prefix, value + 1);
  return `${prefix}-${value}`;
}

export interface DispatchedInventoryCostResult {
  costAllocations: CostAllocationRecord[];
  batchAllocations: BatchAllocationRecord[];
  cogsTotalRial: number;
  unitCostRial: number;
  nextCostPriceRial: number;
  valuationMethod: InventoryValuationMethod;
}

/**
 * Consumes valuation layers and FEFO batches at physical dispatch time.
 * The caller owns the surrounding SQLite transaction and decrements stock_qty.
 */
export function consumeDispatchedInventoryTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: {
    productId: string;
    qty: number;
    warehouseId: string;
    deliveryId: string;
    issueDateIso?: string;
  }
): DispatchedInventoryCostResult {
  const qty = Math.trunc(Number(params.qty));
  if (!Number.isSafeInteger(qty) || qty <= 0) {
    throw new HttpServiceError(400, 'تعداد خروج کالا باید عدد صحیح مثبت باشد.');
  }

  const biz = getBusinessRecord(db, actor.businessId);
  const productScope = [params.productId];
  const product = loadProductsMap(db, actor.businessId, productScope).get(params.productId);
  if (!product) throw new HttpServiceError(404, 'کالای حواله در کسب‌وکار یافت نشد.');
  assertKeepsStock(product, SELL_BY_INVOICE_FA);

  const issueDateIso = params.issueDateIso ?? todayIsoDate();
  const nowIso = new Date().toISOString();
  const valuationMethod: InventoryValuationMethod = biz.settings.inventoryValuationMethod ?? 'weighted_avg';
  const layers = loadValuationLayers(db, actor.businessId, productScope);
  const defaultWarehouseId = getDefaultWarehouseId(db, actor.businessId);
  const batchAllocations: BatchAllocationRecord[] = [];
  const costAllocations: CostAllocationRecord[] = [];

  if (product.track_batches === 1) {
    const batches = loadActiveBatches(db, actor.businessId, productScope);
    const batchUpdateStmt = db.prepare(
      'UPDATE product_batches SET qty_on_hand = qty_on_hand - ? WHERE id = ? AND business_id = ? AND qty_on_hand >= ?'
    );
    let allocated: ReturnType<typeof allocateFefoBatches>;
    try {
      allocated = allocateFefoBatches(batches, product.id, qty, {
        warehouseId: params.warehouseId,
        asOfIso: issueDateIso,
      });
    } catch (error) {
      throw new HttpServiceError(
        409,
        error instanceof Error ? error.message : 'بچ فعال و قابل فروش برای این مقدار کافی نیست.'
      );
    }
    if (allocated.totalAllocatedQty !== qty) {
      throw new HttpServiceError(409, 'تخصیص FEFO با مقدار حواله تطابق ندارد.');
    }
    for (const batch of allocated.allocations) {
      batchAllocations.push({
        lineIndex: 0,
        productId: product.id,
        batchId: batch.batchId,
        lotNumber: batch.lotNumber,
        expiryDateIso: batch.expiryDateIso,
        qty: batch.qty,
      });
      const batchUpdate = batchUpdateStmt.run(batch.qty, batch.batchId, actor.businessId, batch.qty);
      if (Number(batchUpdate.changes ?? 0) !== 1) {
        throw new HttpServiceError(409, 'موجودی بچ همزمان تغییر کرده یا کافی نیست؛ حواله را دوباره بررسی کنید.');
      }
      const memBatch = batches.find((item) => item.id === batch.batchId);
      if (memBatch) memBatch.qtyOnHand = Math.max(0, memBatch.qtyOnHand - batch.qty);
    }
  }

  const allocation = computeInventoryCostAllocation(layers, product.id, qty, {
    method: valuationMethod,
    warehouseId: params.warehouseId,
    defaultWarehouseId,
    fallbackUnitCostRial: product.cost_price_rial,
  });

  if (valuationMethod === 'fifo') {
    const consumeLayerStmt = db.prepare(
      'UPDATE stock_valuation_layers SET remaining_qty = MAX(0, remaining_qty - ?) WHERE id = ? AND business_id = ?'
    );
    for (const consumed of allocation.consumptions) {
      consumeLayerStmt.run(consumed.qty, consumed.layerId, actor.businessId);
      const layer = layers.find((item) => item.id === consumed.layerId);
      if (layer) layer.remainingQty = Math.max(0, layer.remainingQty - consumed.qty);
      costAllocations.push({
        lineIndex: 0,
        productId: product.id,
        layerId: consumed.layerId,
        qty: consumed.qty,
        unitCostRial: consumed.unitCostRial,
        totalCostRial: consumed.totalCostRial,
      });
    }
    const coveredQty = allocation.consumptions.reduce((sum, item) => sum + item.qty, 0);
    const uncoveredQty = qty - coveredQty;
    if (uncoveredQty > 0) {
      const coveredValue = allocation.consumptions.reduce((sum, item) => sum + item.totalCostRial, 0);
      const uncoveredValue = allocation.cogsTotalRial - coveredValue;
      costAllocations.push({
        lineIndex: 0,
        productId: product.id,
        qty: uncoveredQty,
        unitCostRial: roundHalfUp(uncoveredValue, uncoveredQty),
        totalCostRial: uncoveredValue,
      });
    }
  } else {
    // Only the layers the engine pooled are rebalanced; other warehouses stay untouched.
    const pool = selectEngineValuationPool(layers, product.id, params.warehouseId, defaultWarehouseId);
    const zeroLayerStmt = db.prepare('UPDATE stock_valuation_layers SET remaining_qty = 0 WHERE id = ? AND business_id = ?');
    for (const layer of pool) {
      zeroLayerStmt.run(layer.id, actor.businessId);
      layer.remainingQty = 0;
    }
    if (allocation.remainingTotalQty > 0) {
      insertExactIntegerLayers(db, layers, {
        idPrefix: `svl_wavg_dlv_${params.deliveryId}_${product.id}`,
        businessId: actor.businessId,
        productId: product.id,
        warehouseId: pool.every((item) => item.warehouseId === params.warehouseId) ? params.warehouseId : undefined,
        sourceType: 'adjustment',
        sourceId: params.deliveryId,
        qty: allocation.remainingTotalQty,
        totalValueRial: allocation.remainingTotalValueRial,
        acquiredDateIso: issueDateIso,
        nowIso,
      });
    }
    costAllocations.push({
      lineIndex: 0,
      productId: product.id,
      qty,
      unitCostRial: allocation.averageUnitCostRial,
      totalCostRial: allocation.cogsTotalRial,
    });
  }

  const totalsAfter = getProductLayerTotals(layers, product.id);
  const nextCostPriceRial =
    totalsAfter.totalQty > 0
      ? totalsAfter.avgUnitCostRial
      : allocation.remainingAverageUnitCostRial || product.cost_price_rial;
  db.prepare('UPDATE products SET cost_price_rial = ?, updated_at = ? WHERE id = ? AND business_id = ?')
    .run(nextCostPriceRial, nowIso, product.id, actor.businessId);

  return {
    costAllocations,
    batchAllocations,
    cogsTotalRial: allocation.cogsTotalRial,
    unitCostRial: allocation.averageUnitCostRial,
    nextCostPriceRial,
    valuationMethod,
  };
}

interface SalesOrderInvoiceSource {
  order: {
    id: string;
    number: string;
    status: string;
    party_id: string;
    warehouse_id: string;
    lines_json: string;
  };
  deliveries: Array<{ id: string; status: string; lines_json: string }>;
  orderLines: Array<{
    productId: string;
    productName: string;
    qty: number;
    unitPriceRial: number;
    lineTotalRial: number;
    deliveredQty?: number;
  }>;
  deliveryLines: Array<Record<string, unknown>>;
}

function loadSalesOrderInvoiceSource(
  db: DatabaseSync,
  businessId: string,
  salesOrderId: string
): SalesOrderInvoiceSource {
  const order = db.prepare(
    'SELECT id, number, status, party_id, warehouse_id, lines_json FROM sales_orders WHERE id = ? AND business_id = ?'
  ).get(salesOrderId, businessId) as SalesOrderInvoiceSource['order'] | undefined;
  if (!order) throw new HttpServiceError(404, 'سفارش فروش متصل به فاکتور یافت نشد.');
  if (order.status !== 'delivered') {
    throw new HttpServiceError(409, 'تا زمانی که تمام مقدار سفارش ارسال نشده باشد، صدور فاکتور از سفارش ممکن نیست.');
  }

  let orderLines: SalesOrderInvoiceSource['orderLines'];
  try {
    orderLines = JSON.parse(order.lines_json) as SalesOrderInvoiceSource['orderLines'];
  } catch {
    throw new HttpServiceError(409, 'ساختار اقلام سفارش فروش معتبر نیست.');
  }
  if (!Array.isArray(orderLines) || orderLines.length === 0) {
    throw new HttpServiceError(409, 'سفارش فروش فاقد اقلام معتبر است.');
  }
  const orderProductIds = orderLines.map((line) => line.productId);
  if (new Set(orderProductIds).size !== orderProductIds.length) {
    throw new HttpServiceError(409, 'سفارش دارای کالای تکراری است؛ صدور فاکتور خودکار ممکن نیست.');
  }
  if (orderLines.some((line) => !Number.isSafeInteger(line.qty) || line.qty <= 0 || (line.deliveredQty ?? 0) !== line.qty)) {
    throw new HttpServiceError(409, 'مقدار تحویل‌شده با مقدار سفارش یکسان نیست.');
  }

  // A returned delivery is back in the warehouse; its replacement is the one that counts.
  const deliveries = db.prepare(
    "SELECT id, status, lines_json FROM delivery_orders WHERE business_id = ? AND sales_order_id = ? AND status != 'returned' ORDER BY created_at_iso ASC, id ASC"
  ).all(businessId, salesOrderId) as SalesOrderInvoiceSource['deliveries'];
  if (deliveries.length === 0 || deliveries.some((delivery) => delivery.status !== 'delivered')) {
    throw new HttpServiceError(409, 'تمام حواله‌های سفارش باید دارای رسید تحویل قطعی باشند.');
  }

  const deliveryLines: Array<Record<string, unknown>> = [];
  const dispatchedQtyByProduct = new Map<string, number>();
  const valuationMethods = new Set<string>();
  for (const delivery of deliveries) {
    let lines: Array<Record<string, unknown>>;
    try {
      lines = JSON.parse(delivery.lines_json) as Array<Record<string, unknown>>;
    } catch {
      throw new HttpServiceError(409, 'ساختار اقلام حواله تحویل معتبر نیست.');
    }
    if (!Array.isArray(lines)) throw new HttpServiceError(409, 'اقلام یک حواله معتبر نیست.');
    for (const line of lines) {
      const productId = String(line.productId ?? '');
      const qty = Number(line.qty);
      const costs = Array.isArray(line.costAllocations) ? line.costAllocations as Array<Record<string, unknown>> : [];
      const batches = Array.isArray(line.batchAllocations) ? line.batchAllocations as Array<Record<string, unknown>> : [];
      const costQty = costs.reduce((sum, item) => sum + Number(item.qty ?? 0), 0);
      const costValue = costs.reduce((sum, item) => sum + Number(item.totalCostRial ?? 0), 0);
      const valuationMethod = line.valuationMethod;
      if (
        !productId ||
        !Number.isSafeInteger(qty) ||
        qty <= 0 ||
        costQty !== qty ||
        costValue !== Number(line.cogsTotalRial) ||
        !Number.isSafeInteger(Number(line.cogsTotalRial)) ||
        !['fifo', 'weighted_avg'].includes(String(valuationMethod)) ||
        costs.some((item) =>
          !Number.isSafeInteger(Number(item.qty)) ||
          Number(item.qty) <= 0 ||
          !Number.isSafeInteger(Number(item.totalCostRial)) ||
          Number(item.totalCostRial) < 0 ||
          !Number.isSafeInteger(Number(item.unitCostRial)) ||
          Number(item.unitCostRial) < 0
        )
      ) {
        throw new HttpServiceError(409, 'بهای تمام‌شده یا روش ارزش‌گذاری حواله ناقص است؛ فاکتور متصل قابل صدور نیست.');
      }
      const batchQty = batches.reduce((sum, item) => sum + Number(item.qty ?? 0), 0);
      if (batches.length > 0 && batchQty !== qty) {
        throw new HttpServiceError(409, 'تخصیص لات‌های حواله ناقص است؛ فاکتور متصل قابل صدور نیست.');
      }
      valuationMethods.add(String(line.valuationMethod));
      dispatchedQtyByProduct.set(productId, (dispatchedQtyByProduct.get(productId) ?? 0) + qty);
      deliveryLines.push(line);
    }
  }

  for (const line of orderLines) {
    if (dispatchedQtyByProduct.get(line.productId) !== line.qty) {
      throw new HttpServiceError(409, `مقدار ارسال‌شده کالای «${line.productName}» با سفارش تطابق ندارد.`);
    }
  }
  if (dispatchedQtyByProduct.size !== orderLines.length) {
    throw new HttpServiceError(409, 'اقلام حواله با اقلام سفارش فروش تطابق ندارند.');
  }
  if (valuationMethods.size !== 1) {
    throw new HttpServiceError(409, 'روش ارزش‌گذاری حواله‌ها یکسان نیست؛ فاکتور متصل قابل صدور نیست.');
  }

  return { order, deliveries, orderLines, deliveryLines };
}

function buildSalesOrderInvoiceInventoryEffects(
  db: DatabaseSync,
  inv: InvoiceRecord
): Pick<InvoiceRecord, 'batchAllocations' | 'costAllocations' | 'cogsTotalRial' | 'valuationMethod'> {
  if (!inv.salesOrderId) throw new HttpServiceError(400, 'شناسه سفارش فروش برای این فاکتور ثبت نشده است.');
  const source = loadSalesOrderInvoiceSource(db, inv.businessId, inv.salesOrderId);
  const costAllocations: CostAllocationRecord[] = [];
  const batchAllocations: BatchAllocationRecord[] = [];
  let cogsTotalRial = 0;
  if (inv.lines.length !== source.orderLines.length) {
    throw new HttpServiceError(409, 'تعداد ردیف‌های فاکتور با سفارش فروش مطابقت ندارد.');
  }
  const invoiceProductIds = inv.lines.map((line) => line.productId ?? '');
  if (invoiceProductIds.some((id) => !id) || new Set(invoiceProductIds).size !== invoiceProductIds.length) {
    throw new HttpServiceError(409, 'فاکتور سفارش دارای کالای تکراری یا ردیف غیرکالایی است.');
  }

  inv.lines.forEach((invoiceLine, lineIndex) => {
    if (!invoiceLine.productId) throw new HttpServiceError(409, 'فاکتور سفارش باید فقط شامل کالاهای همان سفارش باشد.');
    const orderLine = source.orderLines.find((line) => line.productId === invoiceLine.productId);
    if (!orderLine || orderLine.qty !== invoiceLine.qty || orderLine.unitPriceRial !== invoiceLine.unitPriceRial) {
      throw new HttpServiceError(409, 'تعداد یا قیمت فاکتور با سفارش فروش تطابق ندارد.');
    }
    const matching = source.deliveryLines.filter((line) => String(line.productId) === invoiceLine.productId);
    const deliveredQty = matching.reduce((sum, line) => sum + Number(line.qty ?? 0), 0);
    if (deliveredQty !== invoiceLine.qty) {
      throw new HttpServiceError(409, 'تعداد فاکتور با حواله‌های تحویل‌شده سفارش تطابق ندارد.');
    }
    for (const line of matching) {
      const costs = line.costAllocations as Array<Record<string, unknown>>;
      for (const cost of costs) {
        costAllocations.push({
          lineIndex,
          productId: invoiceLine.productId,
          layerId: typeof cost.layerId === 'string' ? cost.layerId : undefined,
          qty: Number(cost.qty),
          unitCostRial: Number(cost.unitCostRial),
          totalCostRial: Number(cost.totalCostRial),
        });
      }
      const batches = line.batchAllocations as Array<Record<string, unknown>>;
      for (const batch of batches) {
        batchAllocations.push({
          lineIndex,
          productId: invoiceLine.productId,
          batchId: String(batch.batchId),
          lotNumber: String(batch.lotNumber),
          expiryDateIso: String(batch.expiryDateIso),
          qty: Number(batch.qty),
        });
      }
      cogsTotalRial += Number(line.cogsTotalRial);
    }
  });

  if (costAllocations.reduce((sum, item) => sum + item.totalCostRial, 0) !== cogsTotalRial) {
    throw new HttpServiceError(409, 'جمع بهای تمام‌شده حواله‌ها با تخصیص لایه‌ها تطابق ندارد.');
  }

  return {
    batchAllocations,
    costAllocations,
    cogsTotalRial,
    valuationMethod: String(source.deliveryLines[0]?.valuationMethod) as InventoryValuationMethod,
  };
}

function applyConfirmedInventoryEffects(
  db: DatabaseSync,
  actor: LifecycleActor,
  biz: Business,
  inv: InvoiceRecord,
  nowIso: string,
  options: { withoutOriginalInvoice?: boolean; separateFromReturns?: boolean } = {}
): InvoiceRecord {
  const valuationMethod: InventoryValuationMethod = biz.settings.inventoryValuationMethod ?? 'weighted_avg';
  const defaultWh = getDefaultWarehouseId(db, actor.businessId);
  const targetWhId = inv.warehouseId ?? defaultWh;

  if (inv.type === 'sale_return' && inv.inventoryReturnManaged) {
    return { ...inv, ...creditOfWarehouseReturn(db, inv) };
  }
  assertNoReturnConflict(db, actor.businessId, inv, options.separateFromReturns);

  if (inv.type === 'sale' && inv.salesOrderId) {
    return {
      ...inv,
      ...buildSalesOrderInvoiceInventoryEffects(db, inv),
    };
  }

  inv = { ...inv, lines: resolveLineProducts(db, actor.businessId, inv.lines) };
  const productScope = distinctProductIds(inv.lines);
  const productsMap = loadGoodsMap(db, actor.businessId, productScope);
  const batches = loadActiveBatches(db, actor.businessId, productScope);
  const layers = loadValuationLayers(db, actor.businessId, productScope);

  const batchAllocations: BatchAllocationRecord[] = [];
  const costAllocations: CostAllocationRecord[] = [];
  let cogsTotalRial = 0;
  let stockCostRial: number | undefined;
  const returnSource = resolveReturnSource(db, actor.businessId, inv, options.withoutOriginalInvoice);

  const insertMovement = db.prepare(
    `INSERT INTO inventory_movements (
      id, business_id, product_id, warehouse_id, batch_id, movement_type,
      qty_delta, unit_cost_rial, reference_type, reference_id, notes, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'invoice', ?, ?, ?, ?)`
  );
  const consumeLayerStmt = db.prepare(
    'UPDATE stock_valuation_layers SET remaining_qty = MAX(0, remaining_qty - ?) WHERE id = ? AND business_id = ?'
  );
  const zeroLayerStmt = db.prepare('UPDATE stock_valuation_layers SET remaining_qty = 0 WHERE id = ? AND business_id = ?');
  const updateProductStmt = db.prepare(
    'UPDATE products SET stock_qty = ?, cost_price_rial = ?, updated_at = ? WHERE id = ? AND business_id = ?'
  );

  if (inv.type === 'sale') {
    const consumeBatchStmt = db.prepare(
      'UPDATE product_batches SET qty_on_hand = MAX(0, qty_on_hand - ?) WHERE id = ? AND business_id = ?'
    );
    inv.lines.forEach((line, lineIndex) => {
      if (!line.productId) return;
      const prod = productsMap.get(line.productId);
      if (!prod) return;
      assertStockAvailable(db, prod, line.qty, targetWhId, defaultWh);

      const lineBatchAllocs: BatchAllocationRecord[] = [];
      if (prod.track_batches === 1) {
        const resAlloc = allocateFefoBatches(batches, prod.id, line.qty, {
          warehouseId: targetWhId,
          asOfIso: inv.issueDateIso,
          preferredBatchId: line.preferredBatchId,
        });
        for (const a of resAlloc.allocations) {
          const rec: BatchAllocationRecord = {
            lineIndex,
            productId: prod.id,
            batchId: a.batchId,
            lotNumber: a.lotNumber,
            expiryDateIso: a.expiryDateIso,
            qty: a.qty,
          };
          batchAllocations.push(rec);
          lineBatchAllocs.push(rec);

          consumeBatchStmt.run(a.qty, a.batchId, actor.businessId);
          const memBatch = batches.find((b) => b.id === a.batchId);
          if (memBatch) memBatch.qtyOnHand = Math.max(0, memBatch.qtyOnHand - a.qty);
        }
      }

      const costRes = computeInventoryCostAllocation(layers, prod.id, line.qty, {
        method: valuationMethod,
        warehouseId: targetWhId,
        defaultWarehouseId: defaultWh,
        fallbackUnitCostRial: prod.cost_price_rial,
      });
      cogsTotalRial += costRes.cogsTotalRial;

      if (valuationMethod === 'fifo') {
        for (const c of costRes.consumptions) {
          consumeLayerStmt.run(c.qty, c.layerId, actor.businessId);
          const memLayer = layers.find((l) => l.id === c.layerId);
          if (memLayer) memLayer.remainingQty = Math.max(0, memLayer.remainingQty - c.qty);
          costAllocations.push({
            lineIndex,
            productId: prod.id,
            layerId: c.layerId,
            qty: c.qty,
            unitCostRial: c.unitCostRial,
            totalCostRial: c.totalCostRial,
          });
        }
        const coveredQty = costRes.consumptions.reduce((s, c) => s + c.qty, 0);
        const uncoveredQty = line.qty - coveredQty;
        if (uncoveredQty > 0) {
          const uncoveredVal = costRes.cogsTotalRial - costRes.consumptions.reduce((s, c) => s + c.totalCostRial, 0);
          costAllocations.push({
            lineIndex,
            productId: prod.id,
            qty: uncoveredQty,
            unitCostRial: uncoveredQty > 0 ? roundHalfUp(uncoveredVal, uncoveredQty) : prod.cost_price_rial,
            totalCostRial: uncoveredVal,
          });
        }
      } else {
        // weighted_avg: rebalance exactly the layers the engine pooled (target warehouse only)
        // to conserve exact integer Rial value; other warehouses' layers stay untouched.
        const pool = selectEngineValuationPool(layers, prod.id, targetWhId, defaultWh);
        for (const l of pool) {
          zeroLayerStmt.run(l.id, actor.businessId);
          l.remainingQty = 0;
        }
        if (costRes.remainingTotalQty > 0) {
          insertExactIntegerLayers(db, layers, {
            idPrefix: `svl_wavg_${inv.id}_${lineIndex}_${Math.random().toString(36).slice(2, 5)}`,
            businessId: actor.businessId,
            productId: prod.id,
            warehouseId: pool.every((p) => p.warehouseId === targetWhId) ? targetWhId : undefined,
            sourceType: 'adjustment',
            sourceId: inv.id,
            qty: costRes.remainingTotalQty,
            totalValueRial: costRes.remainingTotalValueRial,
            acquiredDateIso: inv.issueDateIso,
            nowIso,
          });
        }
        costAllocations.push({
          lineIndex,
          productId: prod.id,
          qty: line.qty,
          unitCostRial: costRes.averageUnitCostRial,
          totalCostRial: costRes.cogsTotalRial,
        });
      }

      const totalsAfter = getProductLayerTotals(layers, prod.id);
      const nextCostPrice =
        totalsAfter.totalQty > 0 ? totalsAfter.avgUnitCostRial : costRes.remainingAverageUnitCostRial || prod.cost_price_rial;
      // assertStockAvailable guarantees no clamping, so the reversal can add back exactly line.qty.
      const nextStockQty = prod.stock_qty - line.qty;
      prod.stock_qty = nextStockQty;
      prod.cost_price_rial = nextCostPrice;

      updateProductStmt.run(nextStockQty, nextCostPrice, nowIso, prod.id, actor.businessId);

      if (lineBatchAllocs.length > 0) {
        for (const ba of lineBatchAllocs) {
          insertMovement.run(
            `mov_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            actor.businessId,
            prod.id,
            targetWhId,
            ba.batchId,
            'sale_deduction',
            -ba.qty,
            costRes.averageUnitCostRial,
            inv.id,
            `سند ${inv.number} (لات ${ba.lotNumber})`,
            actor.userId,
            nowIso
          );
        }
      } else {
        insertMovement.run(
          `mov_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          actor.businessId,
          prod.id,
          targetWhId,
          null,
          'sale_deduction',
          -line.qty,
          costRes.averageUnitCostRial,
          inv.id,
          `سند ${inv.number}`,
          actor.userId,
          nowIso
        );
      }
    });
  } else if (inv.type === 'purchase') {
    const lineCostAllocations = allocatePurchaseCostsToLines(
      inv.lines.map((l) => ({ productId: l.productId, qty: l.qty, netRial: l.netRial })),
      inv.taxableBaseRial
    );

    inv.lines.forEach((line, lineIndex) => {
      if (!line.productId) return;
      const prod = productsMap.get(line.productId);
      if (!prod) return;

      const totalLineCost = lineCostAllocations[lineIndex]?.allocatedTotalRial ?? line.netRial;
      const unitCost = roundHalfUp(totalLineCost, line.qty);
      if (prod.track_batches === 1) {
        const batch = addToBatchTx(db, {
          ...requireLot(line, prod.name),
          businessId: actor.businessId,
          productId: prod.id,
          warehouseId: targetWhId,
          qty: line.qty,
          unitCostRial: unitCost,
          supplierId: inv.partyId,
        });
        batchAllocations.push({ lineIndex, productId: prod.id, ...batch });
      }
      const createdIds = insertExactIntegerLayers(db, layers, {
        idPrefix: `svl_pur_${inv.id}_${lineIndex}_${Math.random().toString(36).slice(2, 5)}`,
        businessId: actor.businessId,
        productId: prod.id,
        warehouseId: targetWhId,
        sourceType: 'purchase',
        sourceId: inv.id,
        qty: line.qty,
        totalValueRial: totalLineCost,
        acquiredDateIso: inv.issueDateIso,
        nowIso,
      });

      costAllocations.push({
        lineIndex,
        productId: prod.id,
        layerId: createdIds[0],
        qty: line.qty,
        unitCostRial: unitCost,
        totalCostRial: totalLineCost,
      });

      const totalsAfter = getProductLayerTotals(layers, prod.id);
      const nextStockQty = prod.stock_qty + line.qty;
      const nextCostPrice = totalsAfter.totalQty > 0 ? totalsAfter.avgUnitCostRial : unitCost;
      prod.stock_qty = nextStockQty;
      prod.cost_price_rial = nextCostPrice;

      updateProductStmt.run(nextStockQty, nextCostPrice, nowIso, prod.id, actor.businessId);

      insertMovement.run(
        `mov_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        actor.businessId,
        prod.id,
        targetWhId,
        null,
        'purchase_receipt',
        line.qty,
        unitCost,
        inv.id,
        `ثبت خرید ${inv.number}`,
        actor.userId,
        nowIso
      );
    });
  } else if (inv.type === 'sale_return') {
    inv.lines.forEach((line, lineIndex) => {
      if (!line.productId) return;
      const prod = productsMap.get(line.productId);
      if (!prod) return;

      const fromSale = returnSource?.take(prod.id, line.qty);
      const currentTotals = getProductLayerTotals(layers, prod.id);
      const averageCost = currentTotals.totalQty > 0 ? currentTotals.avgUnitCostRial : prod.cost_price_rial || line.unitPriceRial;
      const totalRestored = fromSale?.valueRial ?? line.qty * Math.max(0, averageCost);
      const unitCost = roundHalfUp(totalRestored, line.qty);
      cogsTotalRial += totalRestored;
      if (prod.track_batches === 1) {
        const lots = fromSale && fromSale.lots.length > 0 ? fromSale.lots : [{ ...requireLot(line, prod.name), qty: line.qty }];
        for (const lot of lots) {
          const batch = addToBatchTx(db, {
            lotNumber: lot.lotNumber,
            expiryDateIso: lot.expiryDateIso,
            businessId: actor.businessId,
            productId: prod.id,
            warehouseId: targetWhId,
            qty: lot.qty,
            unitCostRial: unitCost,
          });
          batchAllocations.push({ lineIndex, productId: prod.id, ...batch });
        }
      }

      const createdIds = insertExactIntegerLayers(db, layers, {
        idPrefix: `svl_ret_${inv.id}_${lineIndex}_${Math.random().toString(36).slice(2, 5)}`,
        businessId: actor.businessId,
        productId: prod.id,
        warehouseId: targetWhId,
        sourceType: 'sale_return',
        sourceId: inv.id,
        qty: line.qty,
        totalValueRial: totalRestored,
        acquiredDateIso: inv.issueDateIso,
        nowIso,
      });

      costAllocations.push({
        lineIndex,
        productId: prod.id,
        layerId: createdIds[0],
        qty: line.qty,
        unitCostRial: unitCost,
        totalCostRial: totalRestored,
      });

      const totalsAfter = getProductLayerTotals(layers, prod.id);
      const nextStockQty = prod.stock_qty + line.qty;
      const nextCostPrice = totalsAfter.totalQty > 0 ? totalsAfter.avgUnitCostRial : unitCost;
      prod.stock_qty = nextStockQty;
      prod.cost_price_rial = nextCostPrice;

      updateProductStmt.run(nextStockQty, nextCostPrice, nowIso, prod.id, actor.businessId);

      insertMovement.run(
        `mov_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        actor.businessId,
        prod.id,
        targetWhId,
        null,
        'return',
        line.qty,
        unitCost,
        inv.id,
        `برگشت از فروش ${inv.number}`,
        actor.userId,
        nowIso
      );
    });
  } else {
    // purchase_return
    inv.lines.forEach((line, lineIndex) => {
      if (!line.productId) return;
      const prod = productsMap.get(line.productId);
      if (!prod) return;
      assertStockAvailable(db, prod, line.qty, targetWhId, defaultWh);
      if (prod.track_batches === 1) {
        for (const { batchId, lotNumber, expiryDateIso, qty } of takeFromBatchesTx(db, {
          businessId: actor.businessId,
          productId: prod.id,
          productName: prod.name,
          warehouseId: targetWhId,
          qty: line.qty,
          preferredBatchId: line.preferredBatchId,
        })) {
          batchAllocations.push({ lineIndex, productId: prod.id, batchId, lotNumber, expiryDateIso, qty });
        }
      }
      const costRes = computeInventoryCostAllocation(layers, prod.id, line.qty, {
        method: valuationMethod,
        warehouseId: targetWhId,
        defaultWarehouseId: defaultWh,
        fallbackUnitCostRial: prod.cost_price_rial,
      });
      consumeLayersTx(db, actor, {
        productId: prod.id,
        warehouseId: targetWhId,
        qty: line.qty,
        sourceId: inv.id,
        dateIso: inv.issueDateIso,
      });
      stockCostRial = (stockCostRial ?? 0) + costRes.cogsTotalRial;
      if (valuationMethod === 'fifo') {
        for (const c of costRes.consumptions) {
          costAllocations.push({ lineIndex, productId: prod.id, layerId: c.layerId, qty: c.qty, unitCostRial: c.unitCostRial, totalCostRial: c.totalCostRial });
        }
      }
      // Without a layer of its own (pooled average, or stock that had no layer) the reversal builds one from this cost.
      const restQty = line.qty - (valuationMethod === 'fifo' ? costRes.consumptions.reduce((s, c) => s + c.qty, 0) : 0);
      if (restQty > 0) {
        const restRial = costRes.cogsTotalRial - (valuationMethod === 'fifo' ? costRes.consumptions.reduce((s, c) => s + c.totalCostRial, 0) : 0);
        costAllocations.push({ lineIndex, productId: prod.id, qty: restQty, unitCostRial: roundHalfUp(restRial, restQty), totalCostRial: restRial });
      }
      const remainingLayers = loadValuationLayers(db, actor.businessId, productScope);
      layers.splice(0, layers.length, ...remainingLayers);
      const totalsAfter = getProductLayerTotals(layers, prod.id);
      // assertStockAvailable guarantees no clamping, so the reversal can add back exactly line.qty.
      const nextStockQty = prod.stock_qty - line.qty;
      prod.stock_qty = nextStockQty;
      if (totalsAfter.totalQty > 0) prod.cost_price_rial = totalsAfter.avgUnitCostRial;
      updateProductStmt.run(nextStockQty, prod.cost_price_rial, nowIso, prod.id, actor.businessId);
      insertMovement.run(
        `mov_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        actor.businessId,
        prod.id,
        targetWhId,
        null,
        'return',
        -line.qty,
        costRes.averageUnitCostRial,
        inv.id,
        `برگشت از خرید ${inv.number}`,
        actor.userId,
        nowIso
      );
    });
  }

  return {
    ...inv,
    warehouseId: targetWhId,
    batchAllocations: batchAllocations.length > 0 ? batchAllocations : inv.batchAllocations,
    costAllocations: costAllocations.length > 0 ? costAllocations : undefined,
    cogsTotalRial: cogsTotalRial > 0 ? cogsTotalRial : undefined,
    ...(returnSource ? { originalInvoiceId: returnSource.originalInvoiceId } : {}),
    ...(stockCostRial !== undefined ? { stockCostRial } : {}),
    valuationMethod,
  };
}

/** Posts the entry of a confirmed invoice. One that moves no money and no cost (100% discount) has none; the audit log says so. */
function postInvoiceJournalTx(db: DatabaseSync, inv: InvoiceRecord, nowIso: string): void {
  if (!movesNoValue(inv)) insertJournalEntryRow(db, buildInvoiceJournal(inv, nowIso));
}

function movesNoValue(inv: InvoiceRecord): boolean {
  return [inv.grandTotalRial, inv.taxableBaseRial, inv.taxTotalRial, inv.cogsTotalRial, inv.stockCostRial].every((v) => !v);
}

function noEntryNote(inv: InvoiceRecord): string {
  return inv.status === 'confirmed' && movesNoValue(inv) ? ' — مبلغ صفر، بدون سند حسابداری' : '';
}

function buildInvoiceJournal(inv: InvoiceRecord, nowIso: string): JournalEntry {
  return generateJournalForInvoice(inv, nowIso, {
    trackInventoryInLedger: true,
    nonStockRial: nonStockPurchaseRial(inv),
    serviceSaleRial: serviceSaleRial(inv),
  });
}

export function insertJournalEntryRow(db: DatabaseSync, journal: ReturnType<typeof generateJournalForInvoice>): void {
  db.prepare(
    `INSERT INTO journal_entries (
      id, business_id, date_iso, reference_type, reference_id, description,
      lines_json, created_by, created_at, is_reversal, reverses_entry_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    journal.id,
    journal.businessId,
    journal.dateIso,
    journal.referenceType,
    journal.referenceId,
    journal.description,
    JSON.stringify(journal.lines),
    journal.createdBy,
    journal.createdAt,
    journal.isReversal ? 1 : 0,
    journal.reversesEntryId ?? null
  );
}

/** The cheque behind `paidCheckRial` is recorded in the same transaction that posts it to 1120/2120. */
function recordInvoiceChequeTx(db: DatabaseSync, actor: LifecycleActor, inv: InvoiceRecord): void {
  if (inv.paidCheckRial <= 0) return;
  if (inv.type !== 'sale' && inv.type !== 'purchase') {
    throw new HttpServiceError(400, 'مبلغ سند برگشت با چک تسویه نمی‌شود؛ سند را نسیه ثبت کنید و چک را جداگانه وارد کنید.');
  }
  insertPaymentChequeTx(db, actor, {
    direction: inv.type === 'sale' ? 'receivable' : 'payable',
    partyId: inv.partyId,
    partyName: inv.partyName,
    amountRial: inv.paidCheckRial,
    issueDateIso: inv.issueDateIso,
    cheque: inv.cheque,
    invoiceId: inv.id,
    documentLabel: `فاکتور ${inv.number}`,
  });
}

export interface CreateInvoiceTxParams {
  actor: LifecycleActor;
  type?: InvoiceType;
  partyId: string;
  issueDateIso?: string;
  dueDateIso?: string;
  lines: InvoiceLineInput[];
  invoiceDiscountRial?: number;
  taxRateBps?: number;
  paidCashRial?: number;
  paidBankRial?: number;
  paidCheckRial?: number;
  /** Required to post an invoice with `paidCheckRial`. */
  cheque?: Partial<ChequeDetails>;
  notes?: string;
  confirmNow?: boolean;
  docKind?: DocKind;
  warehouseId?: string;
  salesOrderId?: string;
  /** Draft of an existing goods receipt: stock stays with the receipt. */
  goodsReceiptId?: string;
  /** A person confirmed that these goods are not the ones on an uninvoiced receipt. */
  separateFromReceipts?: boolean;
  /** Sale return: the sale the goods come back from. */
  originalInvoiceId?: string;
  /** Sale return: a person confirmed that no invoice of these goods exists here. */
  withoutOriginalInvoice?: boolean;
  /** Sale return: the credit of an existing warehouse return; stock stays with that return. */
  customerReturnId?: string;
  /** Sale return: a person confirmed that these goods are not the ones a warehouse return already took back. */
  separateFromReturns?: boolean;
}

export function createInvoiceTx(db: DatabaseSync, params: CreateInvoiceTxParams): { invoice: InvoiceRecord } {
  return runInTransaction(db, () => {
    const { actor } = params;
    const biz = getBusinessRecord(db, actor.businessId);
    const cleanDocKind: DocKind =
      params.docKind === 'quote' || params.docKind === 'proforma' || params.docKind === 'order'
        ? params.docKind
        : 'invoice';
    const type: InvoiceType = params.type ?? 'sale';
    const actorAuth = assertCanPrepareInvoice(db, actor, type, cleanDocKind);
    const finalConfirmNow = cleanDocKind === 'invoice' ? Boolean(params.confirmNow) : false;
    const issueDateIso = String(params.issueDateIso || todayIsoDate());
    const dueDateIso = String(params.dueDateIso || issueDateIso);

    const originalInvoiceId = type === 'sale_return' && params.originalInvoiceId ? String(params.originalInvoiceId) : undefined;
    if (originalInvoiceId) assertReturnSource(db, actor.businessId, String(params.partyId), originalInvoiceId);

    let linkedSalesOrder: SalesOrderInvoiceSource | undefined;
    if (params.salesOrderId) {
      if (type !== 'sale' || cleanDocKind !== 'invoice' || finalConfirmNow) {
        throw new HttpServiceError(400, 'سفارش فروش فقط به‌صورت پیش‌نویس فاکتور فروش قابل تبدیل است.');
      }
      linkedSalesOrder = loadSalesOrderInvoiceSource(db, actor.businessId, params.salesOrderId);
      if (linkedSalesOrder.order.party_id !== String(params.partyId)) {
        throw new HttpServiceError(400, 'مشتری فاکتور با مشتری سفارش فروش تطابق ندارد.');
      }
      if (params.warehouseId && linkedSalesOrder.order.warehouse_id !== String(params.warehouseId)) {
        throw new HttpServiceError(400, 'انبار فاکتور با انبار سفارش فروش تطابق ندارد.');
      }
      const existingLinkedInvoice = db.prepare(
        'SELECT id FROM invoices WHERE business_id = ? AND sales_order_id = ? LIMIT 1'
      ).get(actor.businessId, params.salesOrderId);
      if (existingLinkedInvoice) {
        throw new HttpServiceError(409, 'برای این سفارش قبلاً فاکتور ایجاد شده است.');
      }
      const inputLines = params.lines;
      if (inputLines.length !== linkedSalesOrder.orderLines.length) {
        throw new HttpServiceError(400, 'اقلام فاکتور با اقلام سفارش فروش تطابق ندارند.');
      }
      for (const orderLine of linkedSalesOrder.orderLines) {
        const invoiceLine = inputLines.find((line) => line.productId === orderLine.productId);
        if (
          !invoiceLine ||
          invoiceLine.qty !== orderLine.qty ||
          invoiceLine.unitPriceRial !== orderLine.unitPriceRial
        ) {
          throw new HttpServiceError(400, 'تعداد یا قیمت یکی از اقلام فاکتور با سفارش فروش تطابق ندارد.');
        }
      }
    }

    const party = db
      .prepare('SELECT id, name, national_or_economic_id, customer_group FROM parties WHERE id = ? AND business_id = ?')
      .get(String(params.partyId), actor.businessId) as
      | { id: string; name: string; national_or_economic_id: string; customer_group?: string | null }
      | undefined;

    if (!party) {
      throw new HttpServiceError(400, 'طرف‌حساب انتخاب‌شده در این کسب‌وکار یافت نشد.');
    }

    const lines = resolveLineProducts(db, actor.businessId, params.lines);
    assertPeriodNotLocked(issueDateIso, biz.settings.lockedUntilIso);
    const id = `inv_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    const effectiveTaxBps =
      typeof params.taxRateBps === 'number' ? params.taxRateBps : biz.settings.defaultTaxRateBps;

    const computed = computeInvoiceTotals(
      {
        type,
        docKind: cleanDocKind,
        partyId: party.id,
        issueDateIso,
        dueDateIso,
        lines,
        invoiceDiscountRial: Number(params.invoiceDiscountRial) || 0,
        taxRateBps: effectiveTaxBps,
        paidCashRial: Number(params.paidCashRial) || 0,
        paidBankRial: Number(params.paidBankRial) || 0,
        paidCheckRial: Number(params.paidCheckRial) || 0,
        warehouseId: params.warehouseId ? String(params.warehouseId) : undefined,
        notes: String(params.notes ?? ''),
      },
      id
    );

    const defaultWh = getDefaultWarehouseId(db, actor.businessId);
    const targetWhId = params.warehouseId ? String(params.warehouseId) : defaultWh;
    if (
      targetWhId !== defaultWh &&
      !db.prepare('SELECT 1 FROM warehouses WHERE id = ? AND business_id = ?').get(targetWhId, actor.businessId)
    ) {
      throw new HttpServiceError(400, 'انبار انتخاب‌شده در این کسب‌وکار یافت نشد.');
    }

    const customerGroupId = type === 'sale' && party.customer_group ? party.customer_group : undefined;
    let sodException: SodException | null = null;
    if (finalConfirmNow) {
      sodException = authorizeInvoicePosting(db, actor, {
        type, amountRial: computed.grandTotalRial, warehouseId: targetWhId, customerGroupId, creatorUserId: actor.userId,
      });
    } else {
      assertActorPolicy(db, actor, actorAuth, { warehouseId: targetWhId, customerGroupId, action: 'create_draft' });
    }
    const prefix =
      cleanDocKind === 'quote'
        ? 'Q'
        : cleanDocKind === 'proforma'
          ? 'PF'
          : cleanDocKind === 'order'
            ? 'ORD'
            : type === 'purchase'
              ? 'P'
              : type === 'sale_return'
                ? 'SR'
                : 'F';
    const number =
      finalConfirmNow || cleanDocKind !== 'invoice'
        ? allocateInvoiceNumber(db, actor.businessId, prefix, 1001)
        : allocateInvoiceNumber(db, actor.businessId, 'DRAFT', 101);
    const nowIso = new Date().toISOString();

    let record: InvoiceRecord = {
      id,
      businessId: actor.businessId,
      number,
      type,
      docKind: cleanDocKind,
      warehouseId: targetWhId,
      status: finalConfirmNow ? 'confirmed' : 'draft',
      partyId: party.id,
      partyName: party.name,
      issueDateIso,
      dueDateIso,
      notes: String(params.notes ?? ''),
      createdBy: actor.userId,
      createdAt: nowIso,
      confirmedAt: finalConfirmNow ? nowIso : undefined,
      confirmedBy: finalConfirmNow ? actor.userId : undefined,
      version: 1,
      updatedAt: nowIso,
      salesOrderId: params.salesOrderId,
      ...(originalInvoiceId ? { originalInvoiceId } : {}),
      ...(params.goodsReceiptId ? { goodsReceiptId: params.goodsReceiptId, inventoryReceiptManaged: true } : {}),
      ...(type === 'sale_return' && params.customerReturnId
        ? { customerReturnId: params.customerReturnId, inventoryReturnManaged: true }
        : {}),
      cheque: computed.paidCheckRial > 0 && params.cheque ? requireChequeDetails(params.cheque) : undefined,
      moadianStatus: biz.settings.enableMoadianPrep
        ? validateMoadianReadiness(
            { type, taxRateBps: effectiveTaxBps, grandTotalRial: computed.grandTotalRial },
            { name: party.name, nationalOrEconomicId: party.national_or_economic_id }
          )
        : undefined,
      ...computed,
    };

    if (finalConfirmNow) {
      assertNoReceiptConflict(db, actor.businessId, record, params.separateFromReceipts);
      record = applyConfirmedInventoryEffects(db, actor, biz, record, nowIso, params);
      postInvoiceJournalTx(db, record, nowIso);
      recordInvoiceChequeTx(db, actor, record);
    }

    db.prepare(
      `INSERT INTO invoices (
        id, business_id, number, type, status, party_id, party_name,
        issue_date_iso, due_date_iso, data_json, created_by, created_at, confirmed_at, doc_kind, sales_order_id, version, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    ).run(
      record.id,
      record.businessId,
      record.number,
      record.type,
      record.status,
      record.partyId,
      record.partyName,
      record.issueDateIso,
      record.dueDateIso,
      JSON.stringify(record),
      record.createdBy,
      record.createdAt,
      record.confirmedAt ?? null,
      cleanDocKind,
      record.salesOrderId ?? null,
      nowIso
    );

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: finalConfirmNow ? 'ثبت قطعی فاکتور' : `ایجاد پیش‌نویس ${docKindLabelFa(cleanDocKind)}`,
      targetType: 'invoice',
      targetId: record.id,
      summary: `${record.number} برای ${record.partyName} به مبلغ ${formatToman(record.grandTotalRial)}${noEntryNote(record)}`,
      afterJson: JSON.stringify({
        id: record.id,
        number: record.number,
        status: record.status,
        grandTotalRial: record.grandTotalRial,
        cogsTotalRial: record.cogsTotalRial ?? 0,
        ...sodAudit(sodException),
      }),
    });

    return { invoice: record };
  });
}

export function createSalesOrderInvoiceDraftTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  salesOrderId: string
): { invoice: InvoiceRecord } {
  const source = loadSalesOrderInvoiceSource(db, actor.businessId, salesOrderId);
  const party = db.prepare(
    'SELECT assigned_salesperson_id FROM parties WHERE id = ? AND business_id = ?'
  ).get(source.order.party_id, actor.businessId) as { assigned_salesperson_id: string | null } | undefined;
  if (!party) throw new HttpServiceError(404, 'مشتری سفارش یافت نشد.');
  const auth = assertActorPermission(db, actor, ['sales.order.manage', 'finance.journal.create']);
  if (!seesWholeBusiness(auth) && party.assigned_salesperson_id !== actor.userId) {
    throw new HttpServiceError(403, 'این سفارش به مشتری تخصیص‌یافته به شما تعلق ندارد.');
  }

  const lines: InvoiceLineInput[] = source.orderLines.map((line) => {
    const product = db.prepare(
      'SELECT unit FROM products WHERE id = ? AND business_id = ?'
    ).get(line.productId, actor.businessId) as { unit: string } | undefined;
    if (!product) throw new HttpServiceError(404, 'کالای سفارش فروش یافت نشد.');
    return {
      productId: line.productId,
      description: line.productName,
      qty: line.qty,
      unit: product.unit,
      unitPriceRial: line.unitPriceRial,
    };
  });

  return createInvoiceTx(db, {
    actor,
    type: 'sale',
    docKind: 'invoice',
    partyId: source.order.party_id,
    warehouseId: source.order.warehouse_id,
    issueDateIso: todayIsoDate(),
    dueDateIso: todayIsoDate(),
    lines,
    notes: `پیش‌نویس فاکتور از سفارش فروش ${source.order.number}`,
    salesOrderId,
    confirmNow: false,
  });
}

function buildPurchaseMatchFingerprint(invoice: Pick<InvoiceRecord, 'lines'>): string {
  const byProduct = new Map<string, { qty: number; value: number }>();
  for (const line of invoice.lines ?? []) {
    const productId = String(line.productId ?? '').trim();
    // Services have no order or receipt to be matched with.
    if (!productId || line.productKind === 'service') continue;
    const qty = Number(line.qty);
    const unitPriceRial = Number(line.unitPriceRial);
    const current = byProduct.get(productId) ?? { qty: 0, value: 0 };
    current.qty += qty;
    current.value += qty * unitPriceRial;
    byProduct.set(productId, current);
  }
  return JSON.stringify(
    [...byProduct.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([productId, line]) => [productId, line.qty, line.value])
  );
}

export function confirmDraftInvoiceTx(
  db: DatabaseSync,
  params: {
    actor: LifecycleActor;
    invoiceId: string;
    separateFromReceipts?: boolean;
    originalInvoiceId?: string;
    withoutOriginalInvoice?: boolean;
    separateFromReturns?: boolean;
  }
): { invoice: InvoiceRecord } {
  return runInTransaction(db, () => {
    const { actor, invoiceId } = params;
    const biz = getBusinessRecord(db, actor.businessId);
    const row = db
      .prepare('SELECT data_json, version FROM invoices WHERE id = ? AND business_id = ?')
      .get(invoiceId, actor.businessId) as { data_json: string; version?: number } | undefined;

    if (!row) {
      throw new HttpServiceError(404, 'فاکتور یافت نشد.');
    }
    const inv = JSON.parse(row.data_json) as InvoiceRecord;
    if (inv.status !== 'draft') {
      throw new HttpServiceError(400, 'فقط فاکتورهای پیش‌نویس قابل تأیید هستند.');
    }
    if (inv.docKind && inv.docKind !== 'invoice') {
      throw new HttpServiceError(
        409,
        'پیش‌فاکتور، پروفرما و سفارش ثبت قطعی نمی‌شوند؛ ابتدا آن را به فاکتور تبدیل کنید.'
      );
    }

    // A draft someone matched with a receipt gets its goods from that receipt, however it was typed in.
    if (
      inv.type === 'purchase' &&
      !inv.inventoryReceiptManaged &&
      db.prepare('SELECT 1 FROM three_way_match_records WHERE business_id = ? AND invoice_id = ?').get(actor.businessId, inv.id)
    ) {
      inv.inventoryReceiptManaged = true;
    }
    inv.lines = resolveLineProducts(db, actor.businessId, inv.lines);
    // The items may have been turned into services since the draft was made; then no receipt will ever come.
    if (inv.lines.every((line) => line.productKind === 'service')) delete inv.inventoryReceiptManaged;
    assertNoReceiptConflict(db, actor.businessId, inv, params.separateFromReceipts);

    if (inv.type === 'purchase' && inv.inventoryReceiptManaged && !assertMatchesOwnReceipt(db, actor.businessId, inv)) {
      const match = db
        .prepare(
          `SELECT m.status, m.discrepancy_json, m.summary_json,
                  po.updated_at_iso AS po_updated_at_iso,
                  grn.updated_at_iso AS grn_updated_at_iso
           FROM three_way_match_records m
           JOIN purchase_orders po ON po.id = m.po_id AND po.business_id = m.business_id
           JOIN goods_receipt_notes grn ON grn.id = m.grn_id AND grn.business_id = m.business_id
           WHERE m.business_id = ? AND m.invoice_id = ?`
        )
        .get(actor.businessId, inv.id) as
        | {
            status: string;
            discrepancy_json: string;
            summary_json: string;
            po_updated_at_iso: string;
            grn_updated_at_iso: string;
          }
        | undefined;
      if (!match) {
        throw new HttpServiceError(409, 'پیش از تأیید مالی فاکتور خرید، کنترل سه‌طرفه PO/GRN/فاکتور را اجرا کنید.');
      }
      if (match.status !== 'matched') {
        let discrepancyCount = 0;
        try {
          discrepancyCount = (JSON.parse(match.discrepancy_json) as unknown[]).length;
        } catch {
          discrepancyCount = 0;
        }
        throw new HttpServiceError(409, 'فاکتور خرید دارای مغایرت است و تا رفع مغایرت یا ثبت استثنای مجاز قابل تأیید نیست.', {
          discrepancyCount,
        });
      }

      let summary: Record<string, unknown> = {};
      try {
        summary = JSON.parse(match.summary_json) as Record<string, unknown>;
      } catch {
        summary = {};
      }
      const currentFingerprint = buildPurchaseMatchFingerprint(inv);
      const snapshotIsCurrent =
        summary.invoiceFingerprint === currentFingerprint &&
        summary.invoicePartyId === inv.partyId &&
        summary.poUpdatedAtIso === match.po_updated_at_iso &&
        summary.grnUpdatedAtIso === match.grn_updated_at_iso;
      if (!snapshotIsCurrent) {
        throw new HttpServiceError(409, 'اسناد پس از آخرین تطبیق تغییر کرده‌اند؛ برای تأیید مالی، کنترل سه‌طرفه را دوباره اجرا کنید.');
      }
    }

    assertPeriodNotLocked(inv.issueDateIso, biz.settings.lockedUntilIso);
    if (inv.salesOrderId) loadSalesOrderInvoiceSource(db, actor.businessId, inv.salesOrderId);

    const sodException = authorizeInvoicePosting(db, actor, {
      type: inv.type,
      amountRial: inv.grandTotalRial,
      warehouseId: inv.warehouseId,
      customerGroupId: loadCustomerGroup(db, actor.businessId, inv.partyId),
      creatorUserId: inv.createdBy,
    });

    const nowIso = new Date().toISOString();
    // A draft gets a fresh number from the confirmed-document sequence: reusing the draft's numeric
    // suffix (DRAFT-105 -> F-105) could collide with directly confirmed numbers.
    const prefix = inv.type === 'purchase' ? 'P' : inv.type === 'sale_return' ? 'SR' : 'F';
    const confirmedNumber = inv.number.startsWith('DRAFT-')
      ? allocateInvoiceNumber(db, actor.businessId, prefix, 1001)
      : inv.number;

    const beforeSnap = { id: inv.id, number: inv.number, status: inv.status, version: row.version ?? inv.version ?? 1 };
    const nextVersion = (row.version ?? inv.version ?? 1) + 1;

    let updated: InvoiceRecord = {
      ...inv,
      ...(inv.type === 'sale_return' && params.originalInvoiceId ? { originalInvoiceId: params.originalInvoiceId } : {}),
      status: 'confirmed',
      number: confirmedNumber,
      confirmedAt: nowIso,
      confirmedBy: actor.userId,
      updatedAt: nowIso,
      version: nextVersion,
    };

    // OCR supplier bills are financially posted after confirmation, but physical stock
    // and valuation layers are managed only by the GRN workflow.
    if (!(updated.type === 'purchase' && updated.inventoryReceiptManaged)) {
      updated = applyConfirmedInventoryEffects(db, actor, biz, updated, nowIso, params);
    }
    postInvoiceJournalTx(db, updated, nowIso);
    recordInvoiceChequeTx(db, actor, updated);

    db.prepare(
      `UPDATE invoices
       SET status = 'confirmed', number = ?, data_json = ?, confirmed_at = ?, version = ?, updated_at = ?
       WHERE id = ? AND business_id = ?`
    ).run(updated.number, JSON.stringify(updated), nowIso, nextVersion, nowIso, updated.id, actor.businessId);

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'تأیید و ثبت فاکتور',
      targetType: 'invoice',
      targetId: updated.id,
      summary: `تأیید پیش‌نویس و ثبت سند ${updated.number} (${formatToman(updated.grandTotalRial)})${noEntryNote(updated)}`,
      beforeJson: JSON.stringify(beforeSnap),
      afterJson: JSON.stringify({
        id: updated.id,
        number: updated.number,
        status: updated.status,
        cogsTotalRial: updated.cogsTotalRial ?? 0,
        version: nextVersion,
        ...sodAudit(sodException),
      }),
    });

    return { invoice: updated };
  });
}

export function convertDocumentToInvoiceTx(
  db: DatabaseSync,
  params: { actor: LifecycleActor; sourceInvoiceId: string }
): { invoice: InvoiceRecord; moduleEnabled: Business['settings']['enabledModules'] } {
  return runInTransaction(db, () => {
    const { actor, sourceInvoiceId } = params;
    const biz = getBusinessRecord(db, actor.businessId);
    const row = db
      .prepare('SELECT data_json, version FROM invoices WHERE id = ? AND business_id = ?')
      .get(sourceInvoiceId, actor.businessId) as { data_json: string; version?: number } | undefined;
    if (!row) {
      throw new HttpServiceError(404, 'پیش‌فاکتور یا سفارش یافت نشد.');
    }

    const sourceDoc = JSON.parse(row.data_json) as InvoiceRecord;
    if (!sourceDoc.docKind || sourceDoc.docKind === 'invoice') {
      throw new HttpServiceError(409, 'فقط پیش‌فاکتور، پروفرما یا سفارش قابل تبدیل به فاکتور است.');
    }
    // Looks at the resulting invoices as well as the mark on the source: conversions made before
    // the mark existed must not be repeated either. A reversed invoice frees its source.
    const alreadyConverted = db
      .prepare(
        `SELECT number FROM invoices
         WHERE business_id = ? AND status != 'reversed' AND json_valid(data_json)
           AND json_extract(data_json, '$.convertedFromId') = ?
         LIMIT 1`
      )
      .get(actor.businessId, sourceDoc.id) as { number: string } | undefined;
    if (alreadyConverted) {
      throw new HttpServiceError(409, `این سند قبلاً به فاکتور ${alreadyConverted.number} تبدیل شده است.`);
    }
    if (sourceDoc.status !== 'draft' && sourceDoc.status !== 'converted') {
      throw new HttpServiceError(409, 'این سند دیگر باز نیست و قابل تبدیل به فاکتور نیست.');
    }
    const sodException = authorizeInvoicePosting(db, actor, {
      type: sourceDoc.type,
      amountRial: sourceDoc.grandTotalRial,
      warehouseId: sourceDoc.warehouseId ?? getDefaultWarehouseId(db, actor.businessId),
      customerGroupId: loadCustomerGroup(db, actor.businessId, sourceDoc.partyId),
      creatorUserId: sourceDoc.createdBy,
    });
    const nowIso = new Date().toISOString();
    const today = todayIsoDate();
    assertPeriodNotLocked(today, biz.settings.lockedUntilIso);

    const invId = `inv_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    const prefix = sourceDoc.type === 'purchase' ? 'P' : sourceDoc.type === 'sale_return' ? 'SR' : 'F';
    const number = allocateInvoiceNumber(db, actor.businessId, prefix, 1001);

    const computed = computeInvoiceTotals(
      {
        type: sourceDoc.type,
        docKind: 'invoice',
        partyId: sourceDoc.partyId,
        issueDateIso: today,
        dueDateIso: sourceDoc.dueDateIso >= today ? sourceDoc.dueDateIso : today,
        lines: sourceDoc.lines,
        invoiceDiscountRial: sourceDoc.invoiceDiscountRial,
        taxRateBps: sourceDoc.taxRateBps,
        paidCashRial: sourceDoc.paidCashRial,
        paidBankRial: sourceDoc.paidBankRial,
        paidCheckRial: sourceDoc.paidCheckRial,
        warehouseId: sourceDoc.warehouseId,
      },
      invId
    );
    const targetWarehouseId = sourceDoc.warehouseId ?? getDefaultWarehouseId(db, actor.businessId);

    let newInv: InvoiceRecord = {
      id: invId,
      businessId: actor.businessId,
      number,
      type: sourceDoc.type,
      docKind: 'invoice',
      convertedFromId: sourceDoc.id,
      cheque: sourceDoc.cheque,
      warehouseId: targetWarehouseId,
      status: 'confirmed',
      partyId: sourceDoc.partyId,
      partyName: sourceDoc.partyName,
      issueDateIso: today,
      dueDateIso: sourceDoc.dueDateIso >= today ? sourceDoc.dueDateIso : today,
      notes: `تبدیل‌شده از ${sourceDoc.number}`,
      createdBy: actor.userId,
      createdAt: nowIso,
      confirmedAt: nowIso,
      confirmedBy: actor.userId,
      updatedAt: nowIso,
      version: 1,
      ...computed,
    };

    assertNoReceiptConflict(db, actor.businessId, newInv);
    newInv = applyConfirmedInventoryEffects(db, actor, biz, newInv, nowIso);
    postInvoiceJournalTx(db, newInv, nowIso);
    recordInvoiceChequeTx(db, actor, newInv);

    db.prepare(
      `INSERT INTO invoices (
        id, business_id, number, type, status, party_id, party_name,
        issue_date_iso, due_date_iso, data_json, created_by, created_at, confirmed_at, doc_kind, version, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'invoice', 1, ?)`
    ).run(
      newInv.id,
      newInv.businessId,
      newInv.number,
      newInv.type,
      newInv.status,
      newInv.partyId,
      newInv.partyName,
      newInv.issueDateIso,
      newInv.dueDateIso,
      JSON.stringify(newInv),
      newInv.createdBy,
      newInv.createdAt,
      nowIso,
      nowIso
    );

    const sourceVersion = (row.version ?? sourceDoc.version ?? 1) + 1;
    const convertedSource: InvoiceRecord = {
      ...sourceDoc,
      status: 'converted',
      convertedToInvoiceId: newInv.id,
      version: sourceVersion,
      updatedAt: nowIso,
    };
    db.prepare(
      `UPDATE invoices SET status = 'converted', data_json = ?, version = ?, updated_at = ? WHERE id = ? AND business_id = ?`
    ).run(
      JSON.stringify(convertedSource),
      sourceVersion,
      nowIso,
      sourceDoc.id,
      actor.businessId
    );

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'تبدیل پیش‌فاکتور/سفارش به فاکتور قطعی',
      targetType: 'invoice',
      targetId: newInv.id,
      summary: `تبدیل ${sourceDoc.number} به فاکتور ${newInv.number} (${formatToman(newInv.grandTotalRial)})${noEntryNote(newInv)}`,
      beforeJson: JSON.stringify({ sourceId: sourceDoc.id, sourceNumber: sourceDoc.number }),
      afterJson: JSON.stringify({ id: newInv.id, number: newInv.number, cogsTotalRial: newInv.cogsTotalRial ?? 0, ...sodAudit(sodException) }),
    });

    return { invoice: newInv, moduleEnabled: biz.settings.enabledModules ?? [] };
  });
}

/** Payments applied to an invoice that no longer exists become credit of the party again. */
function releaseInvoiceAllocationsTx(db: DatabaseSync, businessId: string, invoiceId: string, nowIso: string): number {
  const active = db
    .prepare("SELECT id, payment_id, allocated_amount_rial AS amount FROM settlement_allocations WHERE business_id = ? AND invoice_id = ? AND status = 'active'")
    .all(businessId, invoiceId) as Array<{ id: string; payment_id: string; amount: number }>;
  const close = db.prepare("UPDATE settlement_allocations SET status = 'reversed' WHERE id = ? AND business_id = ?");
  const free = db.prepare(
    `UPDATE settlement_payments SET allocated_amount_rial = allocated_amount_rial - ?,
       unallocated_amount_rial = unallocated_amount_rial + ?, updated_at_iso = ? WHERE id = ? AND business_id = ?`
  );
  for (const a of active) {
    close.run(a.id, businessId);
    free.run(a.amount, a.amount, nowIso, a.payment_id, businessId);
  }
  return active.reduce((s, a) => s + a.amount, 0);
}

export function reverseConfirmedInvoiceTx(
  db: DatabaseSync,
  params: { actor: LifecycleActor; invoiceId: string; reason?: string }
): { invoice: InvoiceRecord } {
  return runInTransaction(db, () => {
    const { actor, invoiceId, reason } = params;
    const biz = getBusinessRecord(db, actor.businessId);
    const row = db
      .prepare('SELECT data_json, version FROM invoices WHERE id = ? AND business_id = ?')
      .get(invoiceId, actor.businessId) as { data_json: string; version?: number } | undefined;

    if (!row) {
      throw new HttpServiceError(404, 'فاکتور یافت نشد.');
    }
    const inv = JSON.parse(row.data_json) as InvoiceRecord;
    const auth = assertActorPermission(
      db, actor, 'finance.journal.reverse', {}, 'برگردان سند ثبت‌شده فقط با مالک یا حسابدار است.'
    );
    assertActorPolicy(db, actor, auth, {
      amountRial: inv.grandTotalRial, warehouseId: inv.warehouseId, action: 'approve_posting',
    });
    if (reason !== undefined && String(reason).trim().length < 3) {
      throw new HttpServiceError(400, 'ثبت دلیل برگردان فاکتور الزامی است.');
    }
    if (inv.status !== 'confirmed') {
      throw new HttpServiceError(400, 'این فاکتور قابل برگردان نیست.');
    }
    if (inv.salesOrderId) {
      throw new HttpServiceError(
        409,
        'این فاکتور به سفارش تحویل‌شده متصل است و برگردان ندارد. برای اصلاح فروش، مرجوعی واقعی کالا را در قرنطینه و کنترل کیفیت ثبت کنید و سپس از همان مرجوعی فاکتور برگشت بسازید تا حساب مشتری بستانکار شود.'
      );
    }

    if (inv.type === 'sale' && hasConfirmedReturns(db, actor.businessId, inv.id)) {
      throw new HttpServiceError(409, 'برای این فروش برگشت ثبت شده است؛ ابتدا فاکتور برگشت آن را برگردانید.');
    }
    assertPeriodNotLocked(inv.issueDateIso, biz.settings.lockedUntilIso);
    assertPeriodNotLocked(todayIsoDate(), biz.settings.lockedUntilIso);
    const origRow = db
      .prepare('SELECT * FROM journal_entries WHERE reference_id = ? AND business_id = ? AND is_reversal = 0 LIMIT 1')
      .get(inv.id, actor.businessId) as
      | {
          id: string;
          business_id: string;
          date_iso: string;
          reference_type: 'invoice';
          reference_id: string;
          description: string;
          lines_json: string;
          created_by: string;
          created_at: string;
        }
      | undefined;

    // Like a settlement: whoever prepared or posted a large invoice does not also take it back alone.
    const postedBy =
      inv.confirmedBy ??
      (
        db
          .prepare(
            `SELECT user_id FROM audit_logs
             WHERE business_id = ? AND target_type = 'invoice' AND target_id = ? AND action = 'تأیید و ثبت فاکتور'
             ORDER BY rowid DESC LIMIT 1`
          )
          .get(actor.businessId, inv.id) as { user_id: string } | undefined
      )?.user_id;
    const sodException = enforceSegregationOfDuties(db, actor, auth, {
      action: 'sales.invoice.confirm',
      creatorUserId: postedBy === actor.userId ? postedBy : inv.createdBy,
      amountRial: inv.grandTotalRial,
      refusalFa: 'برگردان فاکتوری با این مبلغ با کسی است که آن را تهیه یا ثبت نکرده باشد؛ از حسابدار دیگر یا مالک بخواهید.',
    });

    const nowIso = new Date().toISOString();
    cancelLinkedChequesTx(db, actor, { invoiceId: inv.id }, todayIsoDate());
    let reversalId: string | undefined;
    if (origRow) {
      const rev = createReversalJournal(
        {
          id: origRow.id,
          businessId: origRow.business_id,
          dateIso: origRow.date_iso,
          referenceType: origRow.reference_type,
          referenceId: origRow.reference_id,
          description: origRow.description,
          lines: JSON.parse(origRow.lines_json),
          createdBy: origRow.created_by,
          createdAt: origRow.created_at,
        },
        String(reason || 'برگردان کاربر'),
        actor.userId,
        todayIsoDate(),
        nowIso
      );
      reversalId = rev.id;
      insertJournalEntryRow(db, rev);
    }

    const defaultWh = getDefaultWarehouseId(db, actor.businessId);
    const targetWhId = inv.warehouseId ?? defaultWh;

    // Undo the batch quantities: goods that went out come back, goods that came in leave again.
    const batchSign = inv.type === 'purchase' || inv.type === 'sale_return' ? -1 : 1;
    for (const alloc of inv.batchAllocations ?? []) {
      const changed = db
        .prepare('UPDATE product_batches SET qty_on_hand = qty_on_hand + ? WHERE id = ? AND business_id = ? AND qty_on_hand + ? >= 0')
        .run(batchSign * alloc.qty, alloc.batchId, actor.businessId, batchSign * alloc.qty);
      if (batchSign < 0 && Number(changed.changes) !== 1) {
        throw new HttpServiceError(409, `بخشی از لات ${alloc.lotNumber} این سند قبلاً از انبار خارج شده است؛ برگردان آن ممکن نیست.`);
      }
    }

    // Reverse stock_valuation_layers, products.stock_qty + cost_price_rial, and log inventory_movements
    const productScope = distinctProductIds(inv.lines);
    const layers = loadValuationLayers(db, actor.businessId, productScope);
    const productsMap = loadGoodsMap(db, actor.businessId, productScope);
    const insertMovement = db.prepare(
      `INSERT INTO inventory_movements (
        id, business_id, product_id, warehouse_id, batch_id, movement_type,
        qty_delta, unit_cost_rial, reference_type, reference_id, notes, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'invoice_reversal', ?, ?, ?, ?)`
    );

    if (inv.type === 'sale') {
      inv.lines.forEach((line, lineIndex) => {
        if (!line.productId) return;
        const prod = productsMap.get(line.productId);
        if (!prod) return;
        const lineCosts = (inv.costAllocations ?? []).filter((c) => c.lineIndex === lineIndex && c.productId === prod.id);
        const restoredValue = lineCosts.reduce((s, c) => s + c.totalCostRial, 0);

        if (inv.valuationMethod === 'fifo' && lineCosts.some((c) => c.layerId)) {
          for (const c of lineCosts) {
            if (c.layerId) {
              const existingLayer = db
                .prepare('SELECT id FROM stock_valuation_layers WHERE id = ? AND business_id = ?')
                .get(c.layerId, actor.businessId);
              if (existingLayer) {
                db.prepare(
                  'UPDATE stock_valuation_layers SET remaining_qty = remaining_qty + ? WHERE id = ? AND business_id = ?'
                ).run(c.qty, c.layerId, actor.businessId);
                const mem = layers.find((l) => l.id === c.layerId);
                if (mem) mem.remainingQty += c.qty;
                else {
                  layers.push({
                    id: c.layerId,
                    businessId: actor.businessId,
                    productId: prod.id,
                    warehouseId: targetWhId,
                    sourceType: 'adjustment',
                    sourceId: inv.id,
                    unitCostRial: c.unitCostRial,
                    initialQty: c.qty,
                    remainingQty: c.qty,
                    acquiredDateIso: inv.issueDateIso,
                    createdAt: nowIso,
                  });
                }
              } else {
                insertExactIntegerLayers(db, layers, {
                  idPrefix: `svl_rev_${inv.id}_${lineIndex}_${Math.random().toString(36).slice(2, 5)}`,
                  businessId: actor.businessId,
                  productId: prod.id,
                  warehouseId: targetWhId,
                  sourceType: 'adjustment',
                  sourceId: inv.id,
                  qty: c.qty,
                  totalValueRial: c.totalCostRial,
                  acquiredDateIso: inv.issueDateIso,
                  nowIso,
                });
              }
            } else if (c.qty > 0) {
              // Quantity sold without a valuation layer (costed at the fallback price) comes back
              // as a layer carrying exactly the COGS that was posted for it.
              insertExactIntegerLayers(db, layers, {
                idPrefix: `svl_rev_${inv.id}_${lineIndex}_u_${Math.random().toString(36).slice(2, 5)}`,
                businessId: actor.businessId,
                productId: prod.id,
                warehouseId: targetWhId,
                sourceType: 'adjustment',
                sourceId: inv.id,
                qty: c.qty,
                totalValueRial: c.totalCostRial,
                acquiredDateIso: inv.issueDateIso,
                nowIso,
              });
            }
          }
        } else if (restoredValue > 0 || line.qty > 0) {
          insertExactIntegerLayers(db, layers, {
            idPrefix: `svl_rev_${inv.id}_${lineIndex}_${Math.random().toString(36).slice(2, 5)}`,
            businessId: actor.businessId,
            productId: prod.id,
            warehouseId: targetWhId,
            sourceType: 'adjustment',
            sourceId: inv.id,
            qty: line.qty,
            totalValueRial: restoredValue > 0 ? restoredValue : line.qty * prod.cost_price_rial,
            acquiredDateIso: inv.issueDateIso,
            nowIso,
          });
        }

        const totalsAfter = getProductLayerTotals(layers, prod.id);
        const nextStock = prod.stock_qty + line.qty;
        const nextCost = totalsAfter.totalQty > 0 ? totalsAfter.avgUnitCostRial : prod.cost_price_rial;
        prod.stock_qty = nextStock;
        prod.cost_price_rial = nextCost;
        db.prepare('UPDATE products SET stock_qty = ?, cost_price_rial = ?, updated_at = ? WHERE id = ? AND business_id = ?').run(
          nextStock,
          nextCost,
          nowIso,
          prod.id,
          actor.businessId
        );

        const lineBatches = (inv.batchAllocations ?? []).filter((b) => b.lineIndex === lineIndex && b.productId === prod.id);
        const unitCostForMov = line.qty > 0 ? roundHalfUp(restoredValue || line.qty * prod.cost_price_rial, line.qty) : prod.cost_price_rial;
        if (lineBatches.length > 0) {
          for (const b of lineBatches) {
            insertMovement.run(
              `mov_rev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              actor.businessId,
              prod.id,
              targetWhId,
              b.batchId,
              'return',
              b.qty,
              unitCostForMov,
              inv.id,
              `برگردان ${inv.number} (لات ${b.lotNumber})`,
              actor.userId,
              nowIso
            );
          }
        } else {
          insertMovement.run(
            `mov_rev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            actor.businessId,
            prod.id,
            targetWhId,
            null,
            'return',
            line.qty,
            unitCostForMov,
            inv.id,
            `برگردان ${inv.number}`,
            actor.userId,
            nowIso
          );
        }
      });
    } else if (inv.type === 'purchase' && inv.inventoryReceiptManaged) {
      // GRNs own the physical stock; reversing this bill reverses only its journal.
    } else if (inv.type === 'sale_return' && inv.inventoryReturnManaged) {
      // The warehouse return owns the goods; reversing its credit reverses only the journal.
    } else if (inv.type === 'purchase' || inv.type === 'sale_return') {
      // Remove the layers added by this purchase or sale_return. Reversal is allowed only while
      // those goods are still fully on hand; otherwise stock, layers and ledger would diverge.
      const createdLayers = db
        .prepare(
          'SELECT id, product_id, initial_qty, remaining_qty, unit_cost_rial FROM stock_valuation_layers WHERE business_id = ? AND source_id = ? AND source_type = ?'
        )
        .all(actor.businessId, inv.id, inv.type) as Array<{ id: string; product_id: string; initial_qty: number; remaining_qty: number; unit_cost_rial: number }>;
      const consumedError =
        inv.type === 'purchase'
          ? 'بخشی از کالاهای این فاکتور خرید قبلاً فروخته، مرجوع یا مصرف شده است؛ برگردان آن ممکن نیست. ابتدا اسناد خروج بعدی را برگردانید یا برگشت از خرید ثبت کنید.'
          : 'بخشی از کالاهای این برگشت از فروش دوباره فروخته یا مصرف شده است؛ برگردان آن ممکن نیست. ابتدا اسناد خروج بعدی را برگردانید.';
      // Weighted average merges layers at every sale, so there the goods are looked for in the pool of
      // their warehouse. FIFO keeps layers apart and needs these very ones untouched.
      const pooledProducts = new Set(
        createdLayers.filter((cl) => cl.remaining_qty < cl.initial_qty).map((cl) => cl.product_id)
      );
      if (pooledProducts.size > 0 && (biz.settings.inventoryValuationMethod ?? 'weighted_avg') !== 'weighted_avg') {
        throw new HttpServiceError(409, consumedError);
      }
      const qtyByProduct = new Map<string, number>();
      for (const line of inv.lines) {
        if (!line.productId || !productsMap.has(line.productId)) continue;
        qtyByProduct.set(line.productId, (qtyByProduct.get(line.productId) ?? 0) + line.qty);
      }
      for (const [productId, qty] of qtyByProduct) {
        if (productsMap.get(productId)!.stock_qty < qty) throw new HttpServiceError(409, consumedError);
      }

      const zeroLayerStmt = db.prepare('UPDATE stock_valuation_layers SET remaining_qty = 0 WHERE id = ? AND business_id = ?');
      for (const productId of pooledProducts) {
        const own = createdLayers.filter((cl) => cl.product_id === productId);
        const qty = own.reduce((s, cl) => s + cl.initial_qty, 0);
        const valueRial = own.reduce((s, cl) => s + cl.initial_qty * cl.unit_cost_rial, 0);
        const pool = selectEngineValuationPool(layers, productId, targetWhId, defaultWh);
        const totals = getProductLayerTotals(pool, productId);
        const leftQty = totals.totalQty - qty;
        const leftRial = totals.totalValueRial - valueRial;
        if (leftQty < 0) throw new HttpServiceError(409, consumedError);
        if (leftRial < 0 || (leftQty === 0 && leftRial !== 0)) {
          throw new HttpServiceError(
            409,
            'بهای میانگین کالا پس از این سند تغییر کرده و ارزش باقی‌مانده انبار با بهای آن نمی‌خواند؛ به‌جای برگردان، برگشت کالا ثبت کنید.'
          );
        }
        for (const l of pool) {
          zeroLayerStmt.run(l.id, actor.businessId);
          l.remainingQty = 0;
        }
        if (leftQty > 0) {
          insertExactIntegerLayers(db, layers, {
            idPrefix: `svl_wavg_rev_${inv.id}_${Math.random().toString(36).slice(2, 7)}`,
            businessId: actor.businessId,
            productId,
            warehouseId: targetWhId,
            sourceType: 'adjustment',
            sourceId: inv.id,
            qty: leftQty,
            totalValueRial: leftRial,
            acquiredDateIso: inv.issueDateIso,
            nowIso,
          });
        }
      }
      for (const cl of createdLayers) {
        if (pooledProducts.has(cl.product_id)) continue;
        zeroLayerStmt.run(cl.id, actor.businessId);
        const mem = layers.find((l) => l.id === cl.id);
        if (mem) mem.remainingQty = 0;
      }

      for (const line of inv.lines) {
        if (!line.productId) continue;
        const prod = productsMap.get(line.productId);
        if (!prod) continue;
        const nextStock = prod.stock_qty - line.qty;
        const totalsAfter = getProductLayerTotals(layers, prod.id);
        const nextCost = totalsAfter.totalQty > 0 ? totalsAfter.avgUnitCostRial : prod.cost_price_rial;
        prod.stock_qty = nextStock;
        prod.cost_price_rial = nextCost;
        db.prepare('UPDATE products SET stock_qty = ?, cost_price_rial = ?, updated_at = ? WHERE id = ? AND business_id = ?').run(
          nextStock,
          nextCost,
          nowIso,
          prod.id,
          actor.businessId
        );
        insertMovement.run(
          `mov_rev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          actor.businessId,
          prod.id,
          targetWhId,
          null,
          'adjustment',
          -line.qty,
          nextCost,
          inv.id,
          `برگردان ${inv.number}`,
          actor.userId,
          nowIso
        );
      }
    } else {
      // purchase_return reversal adds stock back and restores exactly the layer quantities it consumed
      const restoreLayerStmt = db.prepare(
        'UPDATE stock_valuation_layers SET remaining_qty = remaining_qty + ? WHERE id = ? AND business_id = ?'
      );
      for (const c of inv.costAllocations ?? []) {
        if (c.layerId && c.qty > 0) restoreLayerStmt.run(c.qty, c.layerId, actor.businessId);
        else if (c.qty > 0) {
          insertExactIntegerLayers(db, layers, {
            idPrefix: `svl_rev_${inv.id}_${c.lineIndex}_${Math.random().toString(36).slice(2, 7)}`,
            businessId: actor.businessId,
            productId: c.productId,
            warehouseId: targetWhId,
            sourceType: 'adjustment',
            sourceId: inv.id,
            qty: c.qty,
            totalValueRial: c.totalCostRial,
            acquiredDateIso: inv.issueDateIso,
            nowIso,
          });
        }
      }
      const restoredLayers = loadValuationLayers(db, actor.businessId, productScope);
      for (const line of inv.lines) {
        if (!line.productId) continue;
        const prod = productsMap.get(line.productId);
        if (!prod) continue;
        const nextStock = prod.stock_qty + line.qty;
        prod.stock_qty = nextStock;
        const totalsAfter = getProductLayerTotals(restoredLayers, prod.id);
        if (totalsAfter.totalQty > 0) prod.cost_price_rial = totalsAfter.avgUnitCostRial;
        db.prepare('UPDATE products SET stock_qty = ?, cost_price_rial = ?, updated_at = ? WHERE id = ? AND business_id = ?').run(
          nextStock,
          prod.cost_price_rial,
          nowIso,
          prod.id,
          actor.businessId
        );
        insertMovement.run(
          `mov_rev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          actor.businessId,
          prod.id,
          targetWhId,
          null,
          'adjustment',
          line.qty,
          prod.cost_price_rial,
          inv.id,
          `برگردان ${inv.number}`,
          actor.userId,
          nowIso
        );
      }
    }

    const freedRial = releaseInvoiceAllocationsTx(db, actor.businessId, inv.id, nowIso);

    const beforeSnap = { id: inv.id, number: inv.number, status: inv.status, version: row.version ?? inv.version ?? 1 };
    const nextVersion = (row.version ?? inv.version ?? 1) + 1;
    const reversedInv: InvoiceRecord = {
      ...inv,
      status: 'reversed',
      reversedByEntryId: reversalId,
      version: nextVersion,
      updatedAt: nowIso,
    };

    db.prepare(
      `UPDATE invoices
       SET status = 'reversed', data_json = ?, reversed_by_entry_id = ?, version = ?, updated_at = ?
       WHERE id = ? AND business_id = ?`
    ).run(JSON.stringify(reversedInv), reversalId ?? null, nextVersion, nowIso, inv.id, actor.businessId);

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'برگردان سند فاکتور',
      targetType: 'invoice',
      targetId: inv.id,
      summary: `برگردان ${inv.number}${reversalId ? ' با ثبت سند معکوس در دفتر روزنامه' : ' (سند حسابداری نداشت)'}${freedRial > 0 ? `؛ ${formatToman(freedRial)} تسویه به اعتبار آزاد طرف‌حساب برگشت` : ''}`,
      beforeJson: JSON.stringify(beforeSnap),
      afterJson: JSON.stringify({
        id: reversedInv.id,
        number: reversedInv.number,
        status: reversedInv.status,
        reversedByEntryId: reversalId,
        version: nextVersion,
        ...sodAudit(sodException),
      }),
    });

    return { invoice: reversedInv };
  });
}

/** Who put the item in the queue. When that was never recorded, the approver counts as its maker. */
function findReviewItemSubmitter(db: DatabaseSync, businessId: string, reviewId: string): string | undefined {
  const row = db
    .prepare(
      `SELECT user_id FROM audit_logs
       WHERE business_id = ? AND target_type = 'review_queue' AND target_id = ? AND action = 'ارسال تصویر به صف بررسی'
       ORDER BY timestamp_iso ASC LIMIT 1`
    )
    .get(businessId, reviewId) as { user_id: string } | undefined;
  return row?.user_id;
}

export function resolveReviewItemTx(
  db: DatabaseSync,
  params: {
    actor: LifecycleActor;
    reviewId: string;
    decision?: string;
    editedLines?: InvoiceLineInput[];
    editedPartyId?: string;
    editedIssueDateIso?: string;
    verifiedFieldKeys?: string[];
  }
): { ok: true; status?: 'rejected' | 'draft' | 'confirmed'; invoice?: InvoiceRecord } {
  return runInTransaction(db, () => {
    const { actor, reviewId, decision, editedLines, editedPartyId, editedIssueDateIso, verifiedFieldKeys } = params;
    const biz = getBusinessRecord(db, actor.businessId);
    const row = db
      .prepare('SELECT data_json, status, verified_fields_json FROM review_queue WHERE id = ? AND business_id = ?')
      .get(reviewId, actor.businessId) as
      | { data_json: string; status: string; verified_fields_json?: string | null }
      | undefined;

    if (!row) {
      throw new HttpServiceError(404, 'آیتم صف بررسی یافت نشد.');
    }
    if (row.status !== 'pending') {
      throw new HttpServiceError(409, 'این آیتم صف بررسی قبلاً تعیین تکلیف شده است.');
    }

    const item = JSON.parse(row.data_json) as OcrReviewItem;
    // Approving or rejecting is part of preparing this kind of document, so the role has to match it.
    const actorAuth = assertCanPrepareInvoice(db, actor, item.invoiceType);
    if (decision === 'reject') {
      db.prepare("UPDATE review_queue SET status = 'rejected' WHERE id = ? AND business_id = ?").run(
        item.id,
        actor.businessId
      );
      insertAuditLogRow(db, {
        businessId: actor.businessId,
        userId: actor.userId,
        userName: actor.name,
        userRole: actor.role,
        action: 'رد مورد صف بررسی',
        targetType: 'review_queue',
        targetId: item.id,
        summary: `رد «${item.title}»`,
        beforeJson: JSON.stringify({ status: row.status }),
        afterJson: JSON.stringify({ status: 'rejected' }),
      });
      return { ok: true, status: 'rejected' };
    }

    let persistedVerified: string[] = Array.isArray(item.verifiedFields) ? [...item.verifiedFields] : [];
    if (row.verified_fields_json) {
      try {
        const parsedVf = JSON.parse(row.verified_fields_json);
        if (Array.isArray(parsedVf)) {
          persistedVerified = [...persistedVerified, ...parsedVf.map(String)];
        }
      } catch {
        // ignore
      }
    }
    if (Array.isArray(verifiedFieldKeys)) {
      persistedVerified.push(...verifiedFieldKeys.map(String));
    }
    // The screen sends the party, the date and the rows every time; only what differs from the photo is a review.
    persistedVerified.push(
      ...ocrFieldsChangedByReviewer(item, { partyId: editedPartyId, issueDateIso: editedIssueDateIso, lines: editedLines })
    );

    const ocrDraft = buildOcrDocumentDraft(item, persistedVerified);
    if (ocrDraft.requiresManualLock) {
      throw new HttpServiceError(
        400,
        'بخشی از این سند با اطمینان کم خوانده شده است. پیش از ثبت، آن را اصلاح کنید یا تیک «تأیید دستی» همان بخش را بزنید.'
      );
    }

    const finalPartyId = String(editedPartyId || item.partyId || '');
    const party = db
      .prepare('SELECT id, name, type FROM parties WHERE id = ? AND business_id = ?')
      .get(finalPartyId, actor.businessId) as { id: string; name: string; type: string } | undefined;
    if (!party) {
      throw new HttpServiceError(400, 'لطفاً طرف‌حساب معتبر را قبل از تأیید انتخاب کنید.');
    }

    if (item.kind === 'invoice_photo') {
      const expectedType = item.invoiceType === 'purchase' || item.invoiceType === 'purchase_return'
        ? 'supplier'
        : 'customer';
      if (party.type !== expectedType && party.type !== 'both') {
        throw new HttpServiceError(
          400,
          expectedType === 'supplier'
            ? 'برای فاکتور خرید باید یک تأمین‌کننده انتخاب کنید.'
            : 'برای فاکتور فروش باید یک مشتری انتخاب کنید.'
        );
      }
    }

    const finalIssueDate = String(editedIssueDateIso || item.issueDateIso || todayIsoDate());
    const finalLines = Array.isArray(editedLines) && editedLines.length > 0 ? editedLines : item.lines;
    const isOcrPurchaseDraft = item.kind === 'invoice_photo' && item.invoiceType === 'purchase';
    if (isOcrPurchaseDraft) {
      if (finalLines.some((line) => !line.productId)) {
        throw new HttpServiceError(400, 'برای هر ردیف فاکتور خرید، کالا را از فهرست بریس انتخاب کنید تا پیش‌نویس قابل تطبیق با سفارش و رسید انبار باشد.');
      }
      for (const line of finalLines) {
        const catalogProduct = db
          .prepare('SELECT id FROM products WHERE id = ? AND business_id = ?')
          .get(String(line.productId), actor.businessId);
        if (!catalogProduct) {
          throw new HttpServiceError(400, 'یکی از کالاهای انتخاب‌شده در کاتالوگ این کسب‌وکار وجود ندارد.');
        }
      }
    }
    assertPeriodNotLocked(finalIssueDate, biz.settings.lockedUntilIso);
    const resolvedLines = resolveLineProducts(db, actor.businessId, finalLines);
    // A bill of services only brings in no goods, so there is no receipt it could wait for.
    const waitsForReceipt = isOcrPurchaseDraft && resolvedLines.some((line) => line.productKind !== 'service');

    const invId = `inv_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    const computed = computeInvoiceTotals(
      {
        type: item.invoiceType,
        partyId: party.id,
        issueDateIso: finalIssueDate,
        dueDateIso: item.dueDateIso || finalIssueDate,
        lines: resolvedLines,
      },
      invId
    );
    const targetWhId = getDefaultWarehouseId(db, actor.businessId);
    const customerGroupId = item.invoiceType === 'sale' ? loadCustomerGroup(db, actor.businessId, party.id) : undefined;
    let sodException: SodException | null = null;
    if (isOcrPurchaseDraft) {
      assertActorPolicy(db, actor, actorAuth, { warehouseId: targetWhId, action: 'create_draft' });
    } else {
      sodException = authorizeInvoicePosting(db, actor, {
        type: item.invoiceType,
        amountRial: computed.grandTotalRial,
        warehouseId: targetWhId,
        customerGroupId,
        creatorUserId: findReviewItemSubmitter(db, actor.businessId, item.id) ?? actor.userId,
      });
    }
    const nowIso = new Date().toISOString();
    const prefix = item.invoiceType === 'purchase' ? 'P' : 'F';

    let inv: InvoiceRecord = {
      id: invId,
      businessId: actor.businessId,
      number: allocateInvoiceNumber(db, actor.businessId, isOcrPurchaseDraft ? 'DRAFT' : prefix, 1001),
      type: item.invoiceType,
      docKind: 'invoice',
      warehouseId: getDefaultWarehouseId(db, actor.businessId),
      status: isOcrPurchaseDraft ? 'draft' : 'confirmed',
      partyId: party.id,
      partyName: party.name,
      issueDateIso: finalIssueDate,
      dueDateIso: item.dueDateIso || finalIssueDate,
      notes: waitsForReceipt
        ? `پیش‌نویس OCR خرید؛ موجودی فقط از مسیر رسید کالا (GRN) تغییر می‌کند. منبع: ${item.title}`
        : isOcrPurchaseDraft
          ? `پیش‌نویس خرید خدمت از تصویر. منبع: ${item.title}`
          : `ثبت‌شده از صف بررسی تصویر (${item.title})`,
      createdBy: actor.userId,
      createdAt: nowIso,
      confirmedAt: isOcrPurchaseDraft ? undefined : nowIso,
      confirmedBy: isOcrPurchaseDraft ? undefined : actor.userId,
      updatedAt: nowIso,
      version: 1,
      ...(waitsForReceipt ? { inventoryReceiptManaged: true } : {}),
      ...computed,
    };

    if (!isOcrPurchaseDraft) {
      inv = applyConfirmedInventoryEffects(db, actor, biz, inv, nowIso);
      postInvoiceJournalTx(db, inv, nowIso);
    }

    db.prepare(
      `INSERT INTO invoices (
        id, business_id, number, type, status, party_id, party_name,
        issue_date_iso, due_date_iso, data_json, created_by, created_at, confirmed_at, doc_kind, version, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'invoice', 1, ?)`
    ).run(
      inv.id,
      inv.businessId,
      inv.number,
      inv.type,
      inv.status,
      inv.partyId,
      inv.partyName,
      inv.issueDateIso,
      inv.dueDateIso,
      JSON.stringify(inv),
      inv.createdBy,
      inv.createdAt,
      inv.confirmedAt ?? null,
      nowIso
    );

    db.prepare("UPDATE review_queue SET status = 'approved' WHERE id = ? AND business_id = ?").run(
      item.id,
      actor.businessId
    );

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: isOcrPurchaseDraft ? 'ایجاد پیش‌نویس فاکتور خرید از تصویر' : 'تأیید و ثبت فاکتور از عکس',
      targetType: 'invoice',
      targetId: inv.id,
      summary: isOcrPurchaseDraft
        ? `پیش‌نویس خرید ${inv.number} برای «${party.name}» ایجاد شد؛ موجودی تغییر نکرد.`
        : `تأیید «${item.title}» و صدور سند ${inv.number} به مبلغ ${formatToman(inv.grandTotalRial)}${noEntryNote(inv)}`,
      beforeJson: JSON.stringify({ reviewId: item.id, status: row.status }),
      afterJson: JSON.stringify({ invoiceId: inv.id, number: inv.number, cogsTotalRial: inv.cogsTotalRial ?? 0, ...sodAudit(sodException) }),
    });

    return { ok: true, status: isOcrPurchaseDraft ? 'draft' : 'confirmed', invoice: inv };
  });
}

/** Drops a draft. Posted documents are never deleted; they are reversed. */
export function discardDraftInvoiceTx(db: DatabaseSync, actor: LifecycleActor, invoiceId: string): { ok: true } {
  return runInTransaction(db, () => {
    const row = db
      .prepare(
        `SELECT i.status, i.number, i.type, i.created_by, p.assigned_salesperson_id AS seller
         FROM invoices i LEFT JOIN parties p ON p.id = i.party_id AND p.business_id = i.business_id
         WHERE i.id = ? AND i.business_id = ?`
      )
      .get(invoiceId, actor.businessId) as
      | { status: string; number: string; type: InvoiceType; created_by: string; seller: string | null }
      | undefined;
    if (!row) throw new HttpServiceError(404, 'فاکتور یافت نشد.');
    const auth = assertActorPermission(
      db, actor, ['finance.journal.create', 'sales.invoice.create'], {}, 'نقش شما مجوز لغو پیش‌نویس را ندارد.'
    );
    const isOwnSale =
      (row.type === 'sale' || row.type === 'sale_return') &&
      (row.created_by === actor.userId || row.seller === actor.userId);
    if (!auth.permissions.includes('finance.journal.create') && !isOwnSale) {
      throw new HttpServiceError(403, 'فقط پیش‌نویس فروش خودتان یا مشتری تخصیص‌یافته به شما قابل لغو است.');
    }
    if (row.status !== 'draft') {
      throw new HttpServiceError(400, 'اسناد ثبت‌قطعی را نمی‌توان حذف کرد؛ از گزینه «برگردان» استفاده کنید.');
    }
    db.prepare('DELETE FROM invoices WHERE id = ? AND business_id = ?').run(invoiceId, actor.businessId);
    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'لغو پیش‌نویس',
      targetType: 'invoice',
      targetId: invoiceId,
      summary: `لغو پیش‌نویس ${row.number}`,
    });
    return { ok: true };
  });
}
