import type { DatabaseSync } from 'node:sqlite';
import type { InventoryValuationMethod } from '../../src/engine/types.ts';
import { HttpServiceError } from './invoiceLifecycleService.ts';

/**
 * The valuation method decides the cost of every item that leaves stock. Changing it part-way
 * through a period would cost the same goods two ways inside one set of figures, so it may only
 * change when nothing has left stock in the open period: before the first sale, or right after the
 * period that holds the earlier sales has been locked.
 */
export function assertValuationMethodChange(
  db: DatabaseSync,
  businessId: string,
  next: InventoryValuationMethod
): void {
  const row = db.prepare('SELECT settings_json FROM businesses WHERE id = ?').get(businessId) as
    | { settings_json: string }
    | undefined;
  if (!row) return;
  const settings = JSON.parse(row.settings_json) as {
    lockedUntilIso?: string | null;
    inventoryValuationMethod?: InventoryValuationMethod;
  };
  if ((settings.inventoryValuationMethod ?? 'weighted_avg') === next) return;

  // Stock leaving at cost is a credit to the inventory account (1200) in the ledger.
  const used = db
    .prepare(
      `SELECT 1 AS hit
         FROM journal_entries je, json_each(je.lines_json) line
        WHERE je.business_id = ?
          AND je.date_iso > ?
          AND json_extract(line.value, '$.accountCode') = '1200'
          AND json_extract(line.value, '$.creditRial') > 0
        LIMIT 1`
    )
    .get(businessId, settings.lockedUntilIso ?? '') as { hit: number } | undefined;
  // Older and imported records can hold a confirmed sale of goods whose cost never reached the ledger.
  const sold = db
    .prepare(
      `SELECT 1 AS hit
         FROM invoices inv, json_each(inv.data_json, '$.lines') line
        WHERE inv.business_id = ?
          AND inv.type IN ('sale', 'sale_return', 'purchase_return')
          AND inv.status = 'confirmed'
          AND inv.issue_date_iso > ?
          AND json_valid(inv.data_json)
          AND COALESCE(json_extract(line.value, '$.productId'), '') <> ''
          AND COALESCE(json_extract(line.value, '$.productKind'), '') <> 'service'
        LIMIT 1`
    )
    .get(businessId, settings.lockedUntilIso ?? '') as { hit: number } | undefined;
  if (used || sold) {
    throw new HttpServiceError(
      409,
      'در دورهٔ باز، کالا با روش فعلی از انبار خارج شده است. روش ارزش‌گذاری فقط در شروع دوره عوض می‌شود: اول دوره را تا آخرین روزِ ثبت‌شده قفل کنید، بعد روش را تغییر دهید.'
    );
  }
}
