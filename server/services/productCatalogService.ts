import type { DatabaseSync } from 'node:sqlite';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import type { ProductKind, ProductTechnicalSpec, ProductVariant } from '../../src/engine/types.ts';
import { insertAuditLogRow } from '../db.ts';
import { parseProductKind } from './catalogKindService.ts';
import { postStockValueJournalTx } from './inventoryAdjustmentService.ts';
import { HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { runInTransaction } from './transaction.ts';

export function sanitizeStringArray(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return input
    .map((item) => String(item ?? '').trim())
    .filter((s) => s.length > 0)
    .slice(0, 40);
}

export function sanitizeTechnicalSpecs(input: unknown): ProductTechnicalSpec[] {
  if (!Array.isArray(input)) return [];
  return input
    .map((item) => {
      const obj = (item ?? {}) as Record<string, unknown>;
      return {
        key: String(obj.key ?? '').trim().slice(0, 80),
        value: String(obj.value ?? '').trim().slice(0, 180),
      };
    })
    .filter((s) => s.key.length > 0 && s.value.length > 0)
    .slice(0, 30);
}

export function sanitizeVariants(input: unknown): ProductVariant[] {
  if (!Array.isArray(input)) return [];
  return input
    .map((item, idx) => {
      const obj = (item ?? {}) as Record<string, unknown>;
      return {
        id: String(obj.id || `var_${idx + 1}`).trim(),
        label: String(obj.label ?? '').trim().slice(0, 100),
        sku: obj.sku ? String(obj.sku).trim().slice(0, 60) : undefined,
        size: obj.size ? String(obj.size).trim().slice(0, 40) : undefined,
        color: obj.color ? String(obj.color).trim().slice(0, 40) : undefined,
        priceRial:
          obj.priceRial !== undefined && Number.isSafeInteger(Number(obj.priceRial)) && Number(obj.priceRial) >= 0
            ? Number(obj.priceRial)
            : undefined,
      };
    })
    .filter((v) => v.label.length > 0)
    .slice(0, 40);
}

/** A product code names one product of the business, whatever the letter case. */
export function assertSkuFree(db: DatabaseSync, businessId: string, sku: string, exceptProductId = ''): void {
  const other = db
    .prepare('SELECT sku, name FROM products WHERE business_id = ? AND lower(sku) = lower(?) AND id != ? LIMIT 1')
    .get(businessId, sku, exceptProductId) as { sku: string; name: string } | undefined;
  if (other) throw new HttpServiceError(409, `کد کالای ${other.sku} برای «${other.name}» ثبت شده است؛ کد دیگری بدهید.`);
}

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

  // Same rule as editing: a figure that is sent has to be a whole number from zero up.
  const optInt = (v: unknown): number | null => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    if (!Number.isSafeInteger(n) || n < 0) {
      throw new HttpServiceError(400, 'مقادیر عددی قیمت، موجودی و ضرایب باید عدد صحیح نامنفی باشند.');
    }
    return n;
  };
  const optional = {
    unitsPerBox: optInt(unitsPerBox),
    boxesPerCarton: optInt(boxesPerCarton),
    wholesalePriceRial: optInt(wholesalePriceRial),
    institutionalPriceRial: optInt(institutionalPriceRial),
    vipPriceRial: optInt(vipPriceRial),
    safetyStock: optInt(safetyStock),
    reorderPoint: optInt(reorderPoint),
    leadTimeDays: optInt(leadTimeDays),
  };

  const id = `prd_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
  const providedSku = String(sku).trim();
  let finalSku = providedSku;
  const nowIso = new Date().toISOString();

  const cleanSpecs = sanitizeTechnicalSpecs(technicalSpecs);
  const cleanVariants = sanitizeVariants(variants);
  const cleanSim = sanitizeStringArray(similarProductIds);
  const cleanSub = sanitizeStringArray(substituteProductIds);

  runInTransaction(db, () => {
    if (providedSku) assertSkuFree(db, s.businessId, providedSku);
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
      optional.unitsPerBox,
      optional.boxesPerCarton,
      String(packagingType).trim() || null,
      salePrice,
      optional.wholesalePriceRial,
      optional.institutionalPriceRial,
      optional.vipPriceRial,
      costPrice,
      qty,
      minThr,
      isService ? null : optional.safetyStock,
      isService ? null : (optional.reorderPoint ?? minThr),
      optional.leadTimeDays ?? 3,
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
