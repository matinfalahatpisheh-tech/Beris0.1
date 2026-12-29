import { afterEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type { OcrReviewItem } from '../../../src/engine/types.ts';
import { runMigrations } from '../../migrations.ts';
import {
  confirmDraftInvoiceTx,
  convertDocumentToInvoiceTx,
  createInvoiceTx,
  HttpServiceError,
  resolveReviewItemTx,
} from '../invoiceLifecycleService.ts';

const actor = { userId: 'usr_owner', businessId: 'biz_docs', name: 'مدیر تست', role: 'owner' as const };
const NOW = '2026-12-22T08:00:00.000Z';
const DAY = '2026-12-22';

function makeDatabase() {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  const settings = JSON.stringify({
    lockedUntilIso: null, enableMoadianPrep: false, defaultTaxRateBps: 0,
    language: 'fa', currencyDisplay: 'toman', enabledModules: [], uiMode: 'pro',
    inventoryValuationMethod: 'fifo',
  });
  db.prepare(`INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
    VALUES (?, 'کسب‌وکار تست', 'general', ?, ?, 1, ?)`).run(actor.businessId, actor.name, settings, NOW);
  for (const [id, type] of [['pty_cust', 'customer'], ['pty_sup', 'supplier']]) {
    db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
      VALUES (?, ?, ?, ?, '', '', 0, ?)`).run(id, actor.businessId, `طرف ${id}`, type, NOW);
  }
  db.prepare(`INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at)
    VALUES ('wh_a', ?, 'انبار الف', 'WH-A', '', 1, ?)`).run(actor.businessId, NOW);
  db.prepare(`INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
    VALUES ('prd_x', ?, 'SKU-X', 'کالا', 'عدد', 500, 100, 1000, 0, 0)`).run(actor.businessId);
  return db;
}

function draft(db: DatabaseSync, docKind?: 'quote') {
  return createInvoiceTx(db, {
    actor, type: 'sale', partyId: 'pty_cust', issueDateIso: DAY, confirmNow: false, docKind,
    lines: [{ productId: 'prd_x', description: 'کالا', qty: 1, unit: 'عدد', unitPriceRial: 500 }],
  }).invoice;
}

function confirmed(db: DatabaseSync) {
  return createInvoiceTx(db, {
    actor, type: 'sale', partyId: 'pty_cust', issueDateIso: DAY, confirmNow: true,
    lines: [{ productId: 'prd_x', description: 'کالا', qty: 1, unit: 'عدد', unitPriceRial: 500 }],
  }).invoice;
}

function rawInvoice(db: DatabaseSync, id: string, number: string) {
  db.prepare(`INSERT INTO invoices (id, business_id, number, type, status, party_id, party_name, issue_date_iso, due_date_iso, data_json, created_by, created_at)
    VALUES (?, ?, ?, 'sale', 'confirmed', 'pty_cust', 'x', ?, ?, '{}', 'usr_owner', ?)`).run(id, actor.businessId, number, DAY, DAY, NOW);
}

function addReview(db: DatabaseSync) {
  const item: OcrReviewItem = {
    id: 'rev_1', businessId: actor.businessId, kind: 'invoice_photo', title: 'bill.pdf', invoiceType: 'purchase',
    partyName: 'طرف pty_sup', partyId: 'pty_sup', issueDateIso: DAY, dueDateIso: DAY,
    lines: [{ description: 'کالا', qty: 2, unit: 'عدد', unitPriceRial: 100, confidence: 0.99, productId: 'prd_x' }],
    fields: [], status: 'pending', createdAt: NOW, providerName: 'test',
  };
  db.prepare(`INSERT INTO review_queue (id, business_id, kind, title, image_data_url, data_json, status, created_at, provider_name)
    VALUES (?, ?, ?, ?, NULL, ?, 'pending', ?, 'test')`).run(item.id, item.businessId, item.kind, item.title, JSON.stringify(item), NOW);
}

describe('invoice lifecycle: review queue items resolve only once', () => {
  let db: DatabaseSync | null = null;
  afterEach(() => { db?.close(); db = null; });

  it('rejects a second approval of the same review item with a 409 conflict', () => {
    db = makeDatabase();
    addReview(db);
    resolveReviewItemTx(db, { actor, reviewId: 'rev_1', decision: 'approve' });
    let error: unknown;
    try {
      resolveReviewItemTx(db, { actor, reviewId: 'rev_1', decision: 'approve' });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(HttpServiceError);
    expect((error as HttpServiceError).statusCode).toBe(409);
    const count = db.prepare('SELECT COUNT(*) AS c FROM invoices').get() as { c: number };
    expect(count.c).toBe(1);
  });

  it('does not let an approved item be rejected afterwards', () => {
    db = makeDatabase();
    addReview(db);
    resolveReviewItemTx(db, { actor, reviewId: 'rev_1', decision: 'approve' });
    expect(() => resolveReviewItemTx(db!, { actor, reviewId: 'rev_1', decision: 'reject' })).toThrow(HttpServiceError);
    const row = db.prepare('SELECT status FROM review_queue WHERE id = ?').get('rev_1') as { status: string };
    expect(row.status).toBe('approved');
  });
});

describe('invoice lifecycle: document numbering uses document_sequences', () => {
  let db: DatabaseSync | null = null;
  afterEach(() => { db?.close(); db = null; });

  it('never reuses a draft number after a draft is deleted', () => {
    db = makeDatabase();
    const a = draft(db);
    const b = draft(db);
    db.prepare('DELETE FROM invoices WHERE id = ?').run(a.id);
    const c = draft(db);
    expect(new Set([a.number, b.number, c.number]).size).toBe(3);
    expect(a.number).toBe('DRAFT-101');
    expect(c.number).toBe('DRAFT-103');
  });

  it('gives a confirmed draft a fresh number that cannot collide with existing confirmed numbers', () => {
    db = makeDatabase();
    rawInvoice(db, 'inv_legacy', 'F-102');
    const d = draft(db);
    const result = confirmDraftInvoiceTx(db, { actor, invoiceId: d.id }).invoice;
    expect(result.number).toMatch(/^F-\d+$/);
    expect(result.number).not.toBe('F-102');
    const direct = confirmed(db);
    expect(direct.number).not.toBe(result.number);
  });

  it('seeds the sequence from the highest existing suffix so numbering keeps counting upward', () => {
    db = makeDatabase();
    rawInvoice(db, 'inv_old_1', 'F-1001');
    rawInvoice(db, 'inv_old_2', 'F-1500');
    expect(confirmed(db).number).toBe('F-1501');
    expect(confirmed(db).number).toBe('F-1502');
  });

  it('starts at 1001 for confirmed invoices and quotes, and converts with a fresh number', () => {
    db = makeDatabase();
    expect(confirmed(db).number).toBe('F-1001');
    const q = draft(db, 'quote');
    expect(q.number).toBe('Q-1001');
    const converted = convertDocumentToInvoiceTx(db, { actor, sourceInvoiceId: q.id }).invoice;
    expect(converted.number).toBe('F-1002');
  });

  it('keeps sequences per business', () => {
    db = makeDatabase();
    confirmed(db);
    const row = db.prepare('SELECT business_id, prefix, next_value FROM document_sequences').all();
    expect(row).toEqual([{ business_id: actor.businessId, prefix: 'F', next_value: 1002 }]);
  });
});

describe('invoice lifecycle: quotes, proformas and orders are not postable documents', () => {
  let db: DatabaseSync | null = null;
  afterEach(() => { db?.close(); db = null; });

  const journalCount = (d: DatabaseSync) =>
    (d.prepare('SELECT COUNT(*) AS c FROM journal_entries').get() as { c: number }).c;
  const status = (fn: () => unknown): number | undefined => {
    try { fn(); } catch (e) { return (e as HttpServiceError).statusCode; }
    return undefined;
  };

  it('refuses to confirm a quote, so it cannot reach the ledger or stock', () => {
    db = makeDatabase();
    const q = draft(db, 'quote');
    expect(status(() => confirmDraftInvoiceTx(db!, { actor, invoiceId: q.id }))).toBe(409);
    expect(journalCount(db)).toBe(0);
  });

  it('converts a quote once and marks the quote with the invoice it became', () => {
    db = makeDatabase();
    const q = draft(db, 'quote');
    const inv = convertDocumentToInvoiceTx(db, { actor, sourceInvoiceId: q.id }).invoice;
    const source = JSON.parse((db.prepare('SELECT data_json FROM invoices WHERE id = ?').get(q.id) as { data_json: string }).data_json);
    expect(source.convertedToInvoiceId).toBe(inv.id);
    expect(source.status).toBe('converted');
    // The new row used to be written with every column after `type` shifted by one.
    expect(db.prepare('SELECT status, party_id, doc_kind, created_by, updated_at FROM invoices WHERE id = ?').get(inv.id)).toEqual({
      status: 'confirmed', party_id: 'pty_cust', doc_kind: 'invoice', created_by: actor.userId, updated_at: inv.updatedAt,
    });
    expect(status(() => convertDocumentToInvoiceTx(db!, { actor, sourceInvoiceId: q.id }))).toBe(409);
    expect(journalCount(db)).toBe(1);
  });

  it('refuses to convert a quote an older version already converted without marking it', () => {
    db = makeDatabase();
    const q = draft(db, 'quote');
    convertDocumentToInvoiceTx(db, { actor, sourceInvoiceId: q.id });
    db.prepare("UPDATE invoices SET status = 'draft', data_json = json_set(json_remove(data_json, '$.convertedToInvoiceId'), '$.status', 'draft') WHERE id = ?").run(q.id);
    expect(status(() => convertDocumentToInvoiceTx(db!, { actor, sourceInvoiceId: q.id }))).toBe(409);
  });

  it('refuses to convert something that is already an invoice', () => {
    db = makeDatabase();
    const inv = confirmed(db);
    const d = draft(db);
    expect(status(() => convertDocumentToInvoiceTx(db!, { actor, sourceInvoiceId: inv.id }))).toBe(409);
    expect(status(() => convertDocumentToInvoiceTx(db!, { actor, sourceInvoiceId: d.id }))).toBe(409);
    expect(journalCount(db)).toBe(1);
  });

  it('applies the personal approval limit to a conversion', () => {
    db = makeDatabase();
    const q = draft(db, 'quote');
    db.prepare(`INSERT INTO user_policies (user_id, business_id, full_name, role, shift_json, approval_limit_rial, allowed_warehouse_ids_json, can_override_after_hours, updated_at)
      VALUES ('usr_sales', ?, 'فروش', 'sales', '{"startHour":0,"endHour":24,"days":[0,1,2,3,4,5,6]}', 100, '["wh_a"]', 1, ?)`).run(actor.businessId, NOW);
    const sales = { userId: 'usr_sales', businessId: actor.businessId, name: 'فروش', role: 'salesperson' as const };
    expect(status(() => convertDocumentToInvoiceTx(db!, { actor: sales, sourceInvoiceId: q.id }))).toBe(403);
    expect(journalCount(db)).toBe(0);
  });
});
