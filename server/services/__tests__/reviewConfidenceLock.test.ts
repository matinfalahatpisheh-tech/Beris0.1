import { afterEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type { OcrReviewItem } from '../../../src/engine/types.ts';
import { runMigrations } from '../../migrations.ts';
import { resolveReviewItemTx } from '../invoiceLifecycleService.ts';

const actor = { userId: 'usr_owner', businessId: 'biz_lock', name: 'مدیر تست', role: 'owner' as const };
const NOW = '2026-12-22T08:00:00.000Z';

function makeDatabase() {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  const settings = JSON.stringify({
    lockedUntilIso: null, enableMoadianPrep: false, defaultTaxRateBps: 0,
    language: 'fa', currencyDisplay: 'toman', enabledModules: [],
    uiMode: 'pro', inventoryValuationMethod: 'fifo',
  });
  db.prepare(`INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
    VALUES (?, ?, ?, ?, ?, 1, ?)`).run(actor.businessId, 'کسب‌وکار تست', 'retail', actor.name, settings, NOW);
  const addParty = db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
    VALUES (?, ?, ?, 'supplier', '', '', 0, ?)`);
  addParty.run('pty_read', actor.businessId, 'پخش البرز', NOW);
  addParty.run('pty_other', actor.businessId, 'پخش دماوند', NOW);
  db.prepare(`INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at)
    VALUES (?, ?, ?, ?, '', 1, ?)`).run('wh_main', actor.businessId, 'انبار مرکزی', 'WH-01', NOW);
  db.prepare(`INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
    VALUES (?, ?, ?, ?, 'بسته', 150000, 100000, 10, 2, 0)`).run('prd_tea', actor.businessId, 'TEA-01', 'چای');
  return db;
}

const readLines = [
  { description: 'چای', qty: 4, unit: 'بسته', unitPriceRial: 100_000, confidence: 0.6, productId: 'prd_tea' },
  { description: 'چای', qty: 2, unit: 'بسته', unitPriceRial: 120_000, confidence: 0.95, productId: 'prd_tea' },
];

/** A purchase photo read with doubt about the supplier, the date and the first row. */
function addDoubtfulReview(db: DatabaseSync) {
  const item: OcrReviewItem = {
    id: 'rev_1', businessId: actor.businessId, kind: 'invoice_photo',
    title: 'عکس فاکتور', invoiceType: 'purchase',
    partyName: 'پخش البرز', partyId: 'pty_read',
    issueDateIso: '2026-12-20', dueDateIso: '2026-12-20',
    lines: readLines,
    fields: [
      { key: 'partyName', label: 'نام طرف‌حساب', value: 'پخش البرز', confidence: 0.6, needsReview: true },
      { key: 'issueDateIso', label: 'تاریخ فاکتور', value: '2026-12-20', confidence: 0.6, needsReview: true },
    ],
    status: 'pending', createdAt: NOW, providerName: 'test',
  };
  db.prepare(`INSERT INTO review_queue (id, business_id, kind, title, image_data_url, data_json, status, created_at, provider_name)
    VALUES (?, ?, ?, ?, NULL, ?, 'pending', ?, ?)`)
    .run(item.id, item.businessId, item.kind, item.title, JSON.stringify(item), NOW, item.providerName);
}

const plain = (lines: typeof readLines) => lines.map(({ confidence: _confidence, ...line }) => line);
const invoiceCount = (db: DatabaseSync) => (db.prepare('SELECT COUNT(*) AS n FROM invoices').get() as { n: number }).n;

describe('a photographed invoice read with doubt', () => {
  let db: DatabaseSync | null = null;
  afterEach(() => { db?.close(); db = null; });

  it('is refused when the screen sends back what was read, untouched', () => {
    db = makeDatabase();
    addDoubtfulReview(db);
    expect(() =>
      resolveReviewItemTx(db!, {
        actor, reviewId: 'rev_1', decision: 'approve',
        editedPartyId: 'pty_read',
        editedIssueDateIso: '2026-12-20',
        editedLines: plain(readLines),
      })
    ).toThrow(/اطمینان کم/);
    expect(invoiceCount(db)).toBe(0);
  });

  it('is refused while a doubtful row still carries the numbers that were read', () => {
    db = makeDatabase();
    addDoubtfulReview(db);
    const lines = plain(readLines);
    // The supplier and the date are corrected, and a row that was read well is edited; the doubtful row is not.
    lines[1] = { ...lines[1], qty: 3 };
    expect(() =>
      resolveReviewItemTx(db!, {
        actor, reviewId: 'rev_1', decision: 'approve',
        editedPartyId: 'pty_other',
        editedIssueDateIso: '2026-12-21',
        editedLines: lines,
      })
    ).toThrow(/اطمینان کم/);
    expect(invoiceCount(db)).toBe(0);
  });

  it('is accepted once the person has corrected every doubtful part', () => {
    db = makeDatabase();
    addDoubtfulReview(db);
    const lines = plain(readLines);
    lines[0] = { ...lines[0], unitPriceRial: 110_000 };
    const result = resolveReviewItemTx(db, {
      actor, reviewId: 'rev_1', decision: 'approve',
      editedPartyId: 'pty_other',
      editedIssueDateIso: '2026-12-21',
      editedLines: lines,
    });
    expect(result.invoice).toMatchObject({ partyId: 'pty_other', issueDateIso: '2026-12-21', status: 'draft' });
  });

  it('is accepted untouched once the person has said each doubtful part is right', () => {
    db = makeDatabase();
    addDoubtfulReview(db);
    const result = resolveReviewItemTx(db, {
      actor, reviewId: 'rev_1', decision: 'approve',
      editedPartyId: 'pty_read',
      editedIssueDateIso: '2026-12-20',
      editedLines: plain(readLines),
      verifiedFieldKeys: ['partyName', 'issueDateIso', 'totalAmountRial'],
    });
    expect(result.invoice).toMatchObject({ partyId: 'pty_read', issueDateIso: '2026-12-20', status: 'draft' });
  });
});
