import type { DatabaseSync } from 'node:sqlite';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import type { ProductKind } from '../../src/engine/types.ts';
import { insertAuditLogRow } from '../db.ts';
import { parseProductKind } from './catalogKindService.ts';
import { postStockValueJournalTx } from './inventoryAdjustmentService.ts';
import { HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { runInTransaction } from './transaction.ts';

/** Adds goods or a service to the catalogue. `imageDataUrl` must already be validated by the caller. */
export function createProductTx(
  db: DatabaseSync,
  s: LifecycleActor,
  body: Record<string, unknown>
): { id: string; sku: string; kind: ProductKind } {
  const {
    sku = '',
    barcode = '',
    name,
    unit = 'عدد',
    purchaseUnit = '',
    saleUnit = '',
    unitsPerBox,
    boxesPerCarton,
    packagingType = '',
    unitPriceRial = 0,
    wholesalePriceRial,
    institutionalPriceRial,
    vipPriceRial,
    costPriceRial = 0,
    stockQty = 0,
    minStockThreshold = 5,
    safetyStock,
    reorderPoint,
    leadTimeDays = 3,
    brand = '',
    model = '',
    sizeSpec = '',
    colorSpec = '',
    category = '',
    subCategory = '',
    technicalSpecs = [],
    storageCondition = '',
    storageLocation = '',
    imageDataUrl,
    variants = [],
    similarProductIds = [],
    substituteProductIds = [],
    trackBatches = false,
  } = body;

  if (!name || String(name).trim().length < 2) {
    throw new HttpServiceError(400, 'نام کالا الزامی است.');
  }

  // A service keeps no stock and has no cost of goods, whatever the form sent along.
  const kind = parseProductKind(body.kind);
  const isService = kind === 'service';
  const salePrice = Number(unitPriceRial);
  const costPrice = isService ? 0 : Number(costPriceRial);
  const qty = isService ? 0 : Number(stockQty);
  const minThr = isService ? 0 : Number(minStockThreshold);

  if (
    !Number.isSafeInteger(salePrice) ||
    salePrice < 0 ||
    !Number.isSafeInteger(costPrice) ||
    costPrice < 0 ||
    !Number.isSafeInteger(qty) ||
    qty < 0 ||
    !Number.isSafeInteger(minThr) ||
    minThr < 0
  ) {
    throw new HttpServiceError(400, 'قیمت و تعداد کالا باید عدد صحیح نامنفی باشد.');
  }

  const optInt = (v: unknown): number | null => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  };

  const id = `prd_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
  const providedSku = String(sku).trim();
  let finalSku = providedSku;
  const nowIso = new Date().toISOString();

  const cleanSpecs = Array.isArray(technicalSpecs)
    ? technicalSpecs
        .map((t) => {
          const o = (t ?? {}) as Record<string, unknown>;
          return { key: String(o.key ?? '').trim(), value: String(o.value ?? '').trim() };
        })
        .filter((t) => t.key && t.value)
    : [];

  const cleanVariants = Array.isArray(variants)
    ? variants
        .map((v, idx) => {
          const o = (v ?? {}) as Record<string, unknown>;
          return {
            id: String(o.id || `var_${idx + 1}`),
            label: String(o.label ?? '').trim(),
            sku: o.sku ? String(o.sku).trim() : undefined,
            size: o.size ? String(o.size).trim() : undefined,
            color: o.color ? String(o.color).trim() : undefined,
          };
        })
        .filter((v) => v.label)
    : [];

  const cleanSim = Array.isArray(similarProductIds) ? similarProductIds.map((x) => String(x)).filter(Boolean) : [];
  const cleanSub = Array.isArray(substituteProductIds)
    ? substituteProductIds.map((x) => String(x)).filter(Boolean)
    : [];

  runInTransaction(db, () => {
    if (!providedSku) {
      // Default SKU is derived inside the transaction and probed until unused (deletions break COUNT-based numbering).
      const countRow = db
        .prepare('SELECT COUNT(*) as c FROM products WHERE business_id = ?')
        .get(s.businessId) as { c: number };
      const skuTaken = db.prepare('SELECT 1 FROM products WHERE business_id = ? AND sku = ? LIMIT 1');
      let n = 101 + countRow.c;
      while (skuTaken.get(s.businessId, `K-${n}`)) n += 1;
      finalSku = `K-${n}`;
    }
    db.prepare(
      `INSERT INTO products (
        id, business_id, sku, barcode, name, unit, purchase_unit, sale_unit, units_per_box, boxes_per_carton, packaging_type,
        unit_price_rial, wholesale_price_rial, institutional_price_rial, vip_price_rial, cost_price_rial,
        stock_qty, min_stock_threshold, safety_stock, reorder_point, lead_time_days,
        brand, model, size_spec, color_spec, category, sub_category, technical_specs_json,
        storage_condition, storage_location, image_data_url, variants_json,
        similar_product_ids_json, substitute_product_ids_json, track_batches, kind, version, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    ).run(
      id,
      s.businessId,
      finalSku,
      String(barcode).trim() || null,
      String(name).trim(),
      String(unit).trim() || 'عدد',
      String(purchaseUnit).trim() || null,
      String(saleUnit).trim() || null,
      optInt(unitsPerBox),
      optInt(boxesPerCarton),
      String(packagingType).trim() || null,
      salePrice,
      optInt(wholesalePriceRial),
      optInt(institutionalPriceRial),
      optInt(vipPriceRial),
      costPrice,
      qty,
      minThr,
      isService ? null : optInt(safetyStock),
      isService ? null : (optInt(reorderPoint) ?? minThr),
      optInt(leadTimeDays) ?? 3,
      String(brand).trim() || null,
      String(model).trim() || null,
      String(sizeSpec).trim() || null,
      String(colorSpec).trim() || null,
      String(category).trim() || null,
      String(subCategory).trim() || null,
      cleanSpecs.length > 0 ? JSON.stringify(cleanSpecs) : null,
      String(storageCondition).trim() || null,
      String(storageLocation).trim() || null,
      imageDataUrl ? String(imageDataUrl) : null,
      cleanVariants.length > 0 ? JSON.stringify(cleanVariants) : null,
      cleanSim.length > 0 ? JSON.stringify(cleanSim) : null,
      cleanSub.length > 0 ? JSON.stringify(cleanSub) : null,
      trackBatches && !isService ? 1 : 0,
      kind,
      nowIso
    );

    if (qty > 0) {
      db.prepare(
        `INSERT INTO stock_valuation_layers (
          id, business_id, product_id, warehouse_id, batch_id, source_type, source_id,
          unit_cost_rial, initial_qty, remaining_qty, acquired_date_iso, created_at
        ) VALUES (?, ?, ?, NULL, NULL, 'opening', ?, ?, ?, ?, ?, ?)`
      ).run(`svl_open_${id}`, s.businessId, id, id, costPrice, qty, qty, todayIsoDate(), nowIso);
      postStockValueJournalTx(
        db,
        s,
        {
          valueDeltaRial: qty * costPrice,
          counterAccount: '3100',
          referenceType: 'opening',
          referenceId: id,
          description: `موجودی اولیه کالای «${String(name).trim()}»`,
          dateIso: todayIsoDate(),
        }
      );
    }

    insertAuditLogRow(db, {
      businessId: s.businessId,
      userId: s.userId,
      userName: s.name,
      userRole: s.role,
      action: isService ? 'تعریف خدمت جدید در کاتالوگ' : 'تعریف کالای جدید در کاتالوگ',
      targetType: 'product',
      targetId: id,
      summary: isService
        ? `خدمت «${String(name).trim()}» ثبت شد`
        : `کالای «${String(name).trim()}» با موجودی اولیه ${qty} ${String(unit).trim() || 'عدد'} ثبت شد`,
    });
  });

  return { id, sku: finalSku, kind };
}
