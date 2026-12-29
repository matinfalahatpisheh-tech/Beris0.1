import type { DatabaseSync } from 'node:sqlite';
import { shareOfRial } from '../../src/engine/money.ts';
import type { InvoiceRecord } from '../../src/engine/types.ts';
import { HttpServiceError } from './invoiceLifecycleService.ts';

type ReturnInvoice = Pick<InvoiceRecord, 'id' | 'type' | 'partyId' | 'lines' | 'originalInvoiceId'>;

function qtyByProduct(lines: InvoiceRecord['lines']): Map<string, number> {
  const map = new Map<string, number>();
  for (const l of lines) if (l.productId) map.set(l.productId, (map.get(l.productId) ?? 0) + l.qty);
  return map;
}

/** Quantities confirmed returns already took back from a sale. */
function returnedQty(db: DatabaseSync, businessId: string, originalInvoiceId: string): Map<string, number> {
  const rows = db
    .prepare(
      `SELECT data_json FROM invoices WHERE business_id = ? AND type = 'sale_return' AND status = 'confirmed'
         AND json_valid(data_json) AND json_extract(data_json, '$.originalInvoiceId') = ?`
    )
    .all(businessId, originalInvoiceId) as Array<{ data_json: string }>;
  return qtyByProduct(rows.flatMap((r) => (JSON.parse(r.data_json) as InvoiceRecord).lines));
}

export function hasConfirmedReturns(db: DatabaseSync, businessId: string, invoiceId: string): boolean {
  return returnedQty(db, businessId, invoiceId).size > 0;
}

function loadSale(db: DatabaseSync, businessId: string, id: string): InvoiceRecord | undefined {
  const row = db
    .prepare("SELECT data_json FROM invoices WHERE id = ? AND business_id = ? AND type = 'sale' AND status = 'confirmed'")
    .get(id, businessId) as { data_json: string } | undefined;
  return row ? (JSON.parse(row.data_json) as InvoiceRecord) : undefined;
}

/** Throws when the invoice is not a confirmed sale to the same party. */
export function assertReturnSource(db: DatabaseSync, businessId: string, partyId: string, originalInvoiceId: string): InvoiceRecord {
  const sale = loadSale(db, businessId, originalInvoiceId);
  if (!sale || sale.partyId !== partyId) {
    throw new HttpServiceError(400, 'فاکتور فروش اصلی این برگشت پیدا نشد یا متعلق به این طرف‌حساب نیست.');
  }
  return sale;
}

export interface ReturnSource {
  originalInvoiceId: string;
  /** Cost and lots of `qty` units, continuing after the units returned so far. Null when the sale recorded no cost. */
  take(productId: string, qty: number): { valueRial: number | null; lots: Array<{ lotNumber: string; expiryDateIso: string; qty: number }> };
}

/**
 * Finds the sale a return belongs to. With one possible sale it is that one; with several, a person
 * has to say which. Returns null when no sale of these goods is known or the person said there is none.
 */
export function resolveReturnSource(
  db: DatabaseSync,
  businessId: string,
  invoice: ReturnInvoice,
  withoutOriginalInvoice?: boolean
): ReturnSource | null {
  const wanted = qtyByProduct(invoice.lines);
  if (invoice.type !== 'sale_return' || wanted.size === 0) return null;

  let sale: InvoiceRecord | undefined;
  if (invoice.originalInvoiceId) {
    sale = assertReturnSource(db, businessId, invoice.partyId, invoice.originalInvoiceId);
  } else {
    if (withoutOriginalInvoice) return null;
    const candidates = (
      db
        .prepare(
          `SELECT data_json FROM invoices WHERE business_id = ? AND party_id = ? AND type = 'sale' AND status = 'confirmed' AND json_valid(data_json)
           ORDER BY issue_date_iso DESC, created_at DESC, rowid DESC`
        )
        .all(businessId, invoice.partyId) as Array<{ data_json: string }>
    )
      .map((r) => JSON.parse(r.data_json) as InvoiceRecord)
      .filter((s) => s.lines.some((l) => l.productId && wanted.has(l.productId)))
      .filter((s) => {
        const returned = returnedQty(db, businessId, s.id);
        return [...qtyByProduct(s.lines)].some(([productId, qty]) => wanted.has(productId) && qty > (returned.get(productId) ?? 0));
      });
    if (candidates.length === 0) return null;
    if (candidates.length > 1) {
      throw new HttpServiceError(
        409,
        'این مشتری همین کالا را در چند فاکتور خریده است؛ برای اینکه بهای برگشت درست باشد، فاکتور فروش اصلی را مشخص کنید.',
        { originalInvoiceCandidates: candidates.slice(0, 50).map((s) => ({ id: s.id, number: s.number, issueDateIso: s.issueDateIso })) }
      );
    }
    sale = candidates[0];
  }

  const source = sale;
  const sold = qtyByProduct(source.lines);
  const returned = returnedQty(db, businessId, source.id);
  for (const [productId, qty] of wanted) {
    const left = (sold.get(productId) ?? 0) - (returned.get(productId) ?? 0);
    if (qty > left) {
      const name = invoice.lines.find((l) => l.productId === productId)?.description ?? '';
      throw new HttpServiceError(
        409,
        `از «${name}» در فاکتور ${source.number} فقط ${Math.max(0, left)} عدد قابل برگشت است.`,
        { originalInvoiceCandidates: [{ id: source.id, number: source.number, issueDateIso: source.issueDateIso }] }
      );
    }
  }

  return {
    originalInvoiceId: source.id,
    take(productId, qty) {
      const before = returned.get(productId) ?? 0;
      returned.set(productId, before + qty);
      const costs = (source.costAllocations ?? []).filter((c) => c.productId === productId);
      const costQty = costs.reduce((s, c) => s + c.qty, 0);
      const costTotal = costs.reduce((s, c) => s + c.totalCostRial, 0);
      // Shares are cut from the running total, so returning everything returns exactly the posted cost.
      const valueRial =
        costQty > 0 && before + qty <= costQty
          ? shareOfRial(costTotal, before + qty, costQty) - shareOfRial(costTotal, before, costQty)
          : null;
      const lots: ReturnType<ReturnSource['take']>['lots'] = [];
      let skip = before;
      let left = qty;
      for (const b of (source.batchAllocations ?? []).filter((x) => x.productId === productId)) {
        const open = Math.max(0, b.qty - skip);
        skip = Math.max(0, skip - b.qty);
        const part = Math.min(open, left);
        if (part > 0) lots.push({ lotNumber: b.lotNumber, expiryDateIso: b.expiryDateIso, qty: part });
        left -= part;
      }
      return { valueRial, lots: left === 0 ? lots : [] };
    },
  };
}
