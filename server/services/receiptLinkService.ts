import type { DatabaseSync } from 'node:sqlite';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import type { InvoiceRecord } from '../../src/engine/types.ts';
import { createInvoiceTx, HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { runInTransaction } from './transaction.ts';

export interface ReceiptLine {
  productId: string;
  productName: string;
  acceptedQty: number;
  quarantinedQty: number;
  damagedQty: number;
  unitCostRial: number;
}

export interface UninvoicedReceipt {
  id: string;
  number: string;
  poId: string | null;
  supplierId: string;
  warehouseId: string;
  receivedDateIso: string;
  status: string;
  lines: ReceiptLine[];
}

const physicalQty = (l: ReceiptLine) => Number(l.acceptedQty ?? 0) + Number(l.quarantinedQty ?? 0) + Number(l.damagedQty ?? 0);

/** Goods receipts no confirmed purchase invoice has been matched with, or made from, yet. */
export function loadUninvoicedReceipts(db: DatabaseSync, businessId: string, supplierId?: string): UninvoicedReceipt[] {
  return (
    db
      .prepare(
        `SELECT g.id, g.number, g.po_id, g.supplier_id, g.warehouse_id, g.received_date_iso, g.status, g.lines_json
         FROM goods_receipt_notes g
         WHERE g.business_id = ? ${supplierId === undefined ? '' : 'AND g.supplier_id = ?'}
           AND NOT EXISTS (
             SELECT 1 FROM three_way_match_records m JOIN invoices i ON i.id = m.invoice_id AND i.business_id = m.business_id
             WHERE m.business_id = g.business_id AND m.grn_id = g.id AND i.status = 'confirmed')
           AND NOT EXISTS (
             SELECT 1 FROM invoices i
             WHERE i.business_id = g.business_id AND i.type = 'purchase' AND i.status = 'confirmed'
               AND json_valid(i.data_json) AND json_extract(i.data_json, '$.goodsReceiptId') = g.id)
         ORDER BY g.created_at_iso ASC`
      )
      .all(...(supplierId === undefined ? [businessId] : [businessId, supplierId])) as Array<Record<string, string | null>>
  ).map((r) => ({
    id: String(r.id),
    number: String(r.number),
    poId: r.po_id,
    supplierId: String(r.supplier_id),
    warehouseId: String(r.warehouse_id),
    receivedDateIso: String(r.received_date_iso),
    status: String(r.status),
    lines: JSON.parse(String(r.lines_json)) as ReceiptLine[],
  }));
}

export function findReceiptConflicts(
  db: DatabaseSync,
  businessId: string,
  invoice: Pick<InvoiceRecord, 'type' | 'partyId' | 'lines' | 'inventoryReceiptManaged'>
): Array<{ id: string; number: string }> {
  if (invoice.type !== 'purchase' || invoice.inventoryReceiptManaged) return [];
  const productIds = new Set(invoice.lines.map((l) => l.productId).filter(Boolean));
  return loadUninvoicedReceipts(db, businessId, invoice.partyId)
    .filter((r) => r.lines.some((l) => productIds.has(l.productId)))
    .map((r) => ({ id: r.id, number: r.number }));
}

/** A purchase invoice adds its goods to stock, so it must not repeat goods a receipt already added. */
export function assertNoReceiptConflict(
  db: DatabaseSync,
  businessId: string,
  invoice: Pick<InvoiceRecord, 'type' | 'partyId' | 'lines' | 'inventoryReceiptManaged'>,
  separateFromReceipts?: boolean
): void {
  if (separateFromReceipts === true) return;
  const receipts = findReceiptConflicts(db, businessId, invoice);
  if (receipts.length === 0) return;
  throw new HttpServiceError(
    409,
    `رسید ${receipts.map((r) => r.number).join('، ')} همین کالاها را از این تأمین‌کننده وارد انبار کرده و هنوز فاکتور ندارد. اگر فاکتور همان رسید است، در بخش تدارکات از خود رسید فاکتور بسازید یا پیش‌نویس را با آن تطبیق دهید؛ اگر خرید دیگری است، جداگانه بودن آن را تأیید کنید.`,
    { uninvoicedReceipts: receipts }
  );
}

/** Draft purchase invoices that cannot be confirmed until someone says what they are. */
export function listReceiptConflicts(db: DatabaseSync, businessId: string) {
  const drafts = db
    .prepare(
      `SELECT data_json FROM invoices i
       WHERE business_id = ? AND type = 'purchase' AND status = 'draft' AND COALESCE(doc_kind, 'invoice') = 'invoice' AND json_valid(data_json)
         AND EXISTS (SELECT 1 FROM goods_receipt_notes g WHERE g.business_id = i.business_id AND g.supplier_id = i.party_id)
         AND NOT EXISTS (SELECT 1 FROM three_way_match_records m WHERE m.business_id = i.business_id AND m.invoice_id = i.id)
       ORDER BY created_at DESC LIMIT 100`
    )
    .all(businessId) as Array<{ data_json: string }>;
  return drafts
    .map((row) => JSON.parse(row.data_json) as InvoiceRecord)
    .map((inv) => ({
      invoiceId: inv.id,
      invoiceNumber: inv.number,
      supplierName: inv.partyName,
      grandTotalRial: inv.grandTotalRial,
      receipts: findReceiptConflicts(db, businessId, inv),
    }))
    .filter((c) => c.receipts.length > 0);
}

/**
 * The invoice of a receipt that has no purchase order is checked against the receipt itself.
 * Returns false when the receipt has an order, so the three-way match has to decide.
 */
export function assertMatchesOwnReceipt(db: DatabaseSync, businessId: string, invoice: InvoiceRecord): boolean {
  if (!invoice.goodsReceiptId) return false;
  const receipt = loadUninvoicedReceipts(db, businessId, invoice.partyId).find((r) => r.id === invoice.goodsReceiptId);
  if (!receipt) throw new HttpServiceError(409, 'رسید این فاکتور پیدا نشد یا قبلاً فاکتور شده است.');
  if (receipt.poId) return false;
  if (receipt.status === 'qc_pending') {
    throw new HttpServiceError(409, 'تا تعیین تکلیف اقلام قرنطینه، فاکتور این رسید قابل تأیید نیست.');
  }
  const same =
    invoice.lines.length === receipt.lines.length &&
    receipt.lines.every((r) =>
      invoice.lines.some((l) => l.productId === r.productId && l.qty === physicalQty(r) && l.unitPriceRial === r.unitCostRial)
    );
  if (!same) throw new HttpServiceError(409, 'اقلام فاکتور با رسید کالا یکسان نیست.');
  return true;
}

export function createReceiptInvoiceDraftTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  receiptId: string
): { invoice: InvoiceRecord } {
  return runInTransaction(db, () => {
    const receipt = loadUninvoicedReceipts(db, actor.businessId).find((r) => r.id === receiptId);
    if (!receipt) throw new HttpServiceError(404, 'رسیدی که هنوز فاکتور نشده باشد با این شناسه یافت نشد.');
    if (receipt.status === 'qc_pending') {
      throw new HttpServiceError(409, 'ابتدا کنترل کیفیت اقلام قرنطینه این رسید را تعیین تکلیف کنید.');
    }
    const openDraft = db
      .prepare(
        `SELECT i.number FROM invoices i
         WHERE i.business_id = ? AND i.type = 'purchase' AND i.status = 'draft' AND json_valid(i.data_json)
           AND (json_extract(i.data_json, '$.goodsReceiptId') = ?
             OR EXISTS (SELECT 1 FROM three_way_match_records m WHERE m.business_id = i.business_id AND m.invoice_id = i.id AND m.grn_id = ?))
         LIMIT 1`
      )
      .get(actor.businessId, receipt.id, receipt.id) as { number: string } | undefined;
    if (openDraft) throw new HttpServiceError(409, `برای این رسید پیش‌نویس ${openDraft.number} وجود دارد.`);

    return createInvoiceTx(db, {
      actor,
      type: 'purchase',
      partyId: receipt.supplierId,
      warehouseId: receipt.warehouseId,
      issueDateIso: todayIsoDate(),
      goodsReceiptId: receipt.id,
      notes: `فاکتور رسید ${receipt.number}`,
      lines: receipt.lines.map((l) => ({
        productId: l.productId,
        description: l.productName,
        qty: physicalQty(l),
        unit: productUnit(db, actor.businessId, l.productId),
        unitPriceRial: l.unitCostRial,
      })),
    });
  });
}

function productUnit(db: DatabaseSync, businessId: string, productId: string): string {
  const row = db.prepare('SELECT unit FROM products WHERE id = ? AND business_id = ?').get(productId, businessId) as
    | { unit: string }
    | undefined;
  return row?.unit ?? 'عدد';
}
