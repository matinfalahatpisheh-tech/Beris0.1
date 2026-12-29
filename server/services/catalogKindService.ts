import type { DatabaseSync } from 'node:sqlite';
import type { ProductKind } from '../../src/engine/types.ts';
import { HttpServiceError } from './invoiceLifecycleService.ts';

/** Only the exact word makes a service; anything else is goods, as every item was before services existed. */
export function parseProductKind(value: unknown): ProductKind {
  return value === 'service' ? 'service' : 'goods';
}

export const NOT_IN_STOCK_FA = 'برای کار انبار، یک قلم از نوع کالا انتخاب کنید.';
export const BUY_BY_INVOICE_FA = 'خرید خدمت سفارش و رسید انبار لازم ندارد؛ آن را با فاکتور خرید ثبت کنید.';
export const SELL_BY_INVOICE_FA = 'فروش خدمت سفارش و حواله انبار لازم ندارد؛ آن را مستقیم در فاکتور فروش ثبت کنید.';
export const RETURN_BY_INVOICE_FA = 'خدمت به انبار برنمی‌گردد؛ برای آن فاکتور برگشت از فروش ثبت کنید.';

/** A service keeps no stock, so no stock operation may touch it. `nextStepFa` tells the user what to do instead. */
export function assertKeepsStock(item: { name: string; kind?: string | null }, nextStepFa: string = NOT_IN_STOCK_FA): void {
  if (parseProductKind(item.kind) !== 'service') return;
  throw new HttpServiceError(409, `«${item.name}» خدمت است و موجودی انبار ندارد. ${nextStepFa}`);
}

/**
 * Posted documents and stock were recorded for one kind of item, so the kind is settled by the first
 * of them. A reversed invoice counts: its entries are still in the books. Drafts do not count.
 */
export function assertKindChangeAllowed(db: DatabaseSync, businessId: string, productId: string, next: ProductKind): void {
  const product = db
    .prepare(
      `SELECT name, kind, stock_qty != 0 OR COALESCE(quarantined_qty, 0) != 0 OR COALESCE(damaged_qty, 0) != 0 OR COALESCE(reserved_qty, 0) != 0
         OR EXISTS (SELECT 1 FROM stock_valuation_layers WHERE business_id = products.business_id AND product_id = products.id)
         OR EXISTS (SELECT 1 FROM inventory_movements WHERE business_id = products.business_id AND product_id = products.id)
         OR EXISTS (SELECT 1 FROM product_batches WHERE business_id = products.business_id AND product_id = products.id) AS used
       FROM products WHERE id = ? AND business_id = ?`
    )
    .get(productId, businessId) as { name: string; kind: string; used: number } | undefined;
  if (!product) throw new HttpServiceError(404, 'کالای مورد نظر یافت نشد.');
  if (parseProductKind(product.kind) === next) return;
  const invoiced = db
    .prepare(
      `SELECT 1 FROM invoices i
       WHERE i.business_id = ? AND i.status IN ('confirmed', 'reversed') AND INSTR(i.data_json, ?) > 0
         AND EXISTS (
           SELECT 1 FROM json_each(CASE WHEN json_valid(i.data_json) THEN i.data_json ELSE '{}' END, '$.lines') line
           WHERE json_extract(line.value, '$.productId') = ?)
       LIMIT 1`
    )
    .get(businessId, productId, productId);
  if (!product.used && !invoiced) return;
  throw new HttpServiceError(
    409,
    `نوع «${product.name}» دیگر قابل تغییر نیست، چون برای آن موجودی، گردش انبار یا فاکتور ثبت شده است. یک قلم تازه از نوع «${
      next === 'service' ? 'خدمت' : 'کالا'
    }» بسازید و از این پس از آن استفاده کنید.`
  );
}
