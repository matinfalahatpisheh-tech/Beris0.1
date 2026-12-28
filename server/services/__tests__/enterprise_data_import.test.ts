import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from '../../migrations.ts';
import { commitOnboardingImportTx, stageOnboardingImportTx } from '../dataImportService.ts';

const owner = { userId: 'usr_owner', businessId: 'biz_test', name: 'مدیر', role: 'owner' as const };

function makeDb() {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  db.prepare(
    `INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
     VALUES ('biz_test', 'x', 'medical_supplies', 'x', '{}', 1, '2026-01-01T00:00:00.000Z')`
  ).run();
  return db;
}

describe('data import commit re-checks duplicates', () => {
  it('skips a party created between stage and commit instead of duplicating it', () => {
    const db = makeDb();
    const staged = stageOnboardingImportTx(db, owner, {
      kind: 'parties',
      rows: [
        { name: 'مشتری الف', type: 'customer', phone: '09121111111' },
        { name: 'مشتری ب', type: 'customer', phone: '09122222222' },
      ],
    });
    expect(staged.readyRows).toBe(2);
    db.prepare(
      `INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
       VALUES ('pty_late', 'biz_test', 'مشتری الف', 'customer', '', '', 0, '2026-01-01')`
    ).run();
    const res = commitOnboardingImportTx(db, owner, staged.batchId);
    expect(res.importedCount).toBe(1);
    expect(res.duplicatesSkipped).toBe(1);
    expect((db.prepare("SELECT COUNT(*) c FROM parties WHERE name = 'مشتری الف'").get() as { c: number }).c).toBe(1);
    const st = db.prepare("SELECT status FROM data_import_rows WHERE batch_id = ? AND row_index = 1").get(staged.batchId) as { status: string };
    expect(st.status).toBe('duplicate');
  });

  it('flags a bank statement duplicate only inside the input date range and rejects unknown accounts', () => {
    const db = makeDb();
    db.prepare(
      `INSERT INTO bank_accounts (id, business_id, label, active, created_at_iso)
       VALUES ('ba1', 'biz_test', 'a', 1, '2026-01-01')`
    ).run();
    db.prepare(
      `INSERT INTO bank_statements (id, business_id, bank_account_id, tx_date_iso, direction, amount_rial, reference_number, counterparty_name, description, status, created_at_iso)
       VALUES ('bs1', 'biz_test', 'ba1', '2026-03-01', 'in', 1000, 'R1', '', '', 'unmatched', '2026-03-01')`
    ).run();
    const staged = stageOnboardingImportTx(db, owner, {
      kind: 'bank_statements',
      rows: [
        { bankAccountId: 'ba1', txDateIso: '2026-03-01', direction: 'in', amountRial: 1000, referenceNumber: 'R1' },
        { bankAccountId: 'ba1', txDateIso: '2026-03-02', direction: 'in', amountRial: 1000, referenceNumber: 'R1' },
        { bankAccountId: 'nope', txDateIso: '2026-03-02', direction: 'in', amountRial: 5, referenceNumber: 'R2' },
      ],
    });
    expect(staged.previewRows.map((r) => r.status)).toEqual(['duplicate', 'ready', 'invalid']);
  });
});
