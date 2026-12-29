import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations, type Migration } from '../migrations.ts';

function plan(db: DatabaseSync, sql: string, ...params: string[]): string {
  const rows = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>;
  return rows.map((r) => r.detail).join(' | ');
}

describe('runMigrations', () => {
  it('applies on a fresh DB and is a no-op the second time', () => {
    const db = new DatabaseSync(':memory:');
    const first = runMigrations(db);
    expect(first.length).toBeGreaterThanOrEqual(26);
    expect(runMigrations(db)).toEqual([]);
    const count = (db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get() as { c: number }).c;
    expect(count).toBe(first.length);
  });

  it('rolls back a failing migration completely and records nothing for it', () => {
    const db = new DatabaseSync(':memory:');
    runMigrations(db);
    const bad: Migration = {
      id: 9001,
      name: '9001_failing_test_migration',
      run: (d) => {
        d.exec('CREATE TABLE partial_schema_probe (id INTEGER)');
        throw new Error('boom');
      },
    };
    expect(() => runMigrations(db, [bad])).toThrow('boom');
    const table = db
      .prepare("SELECT name FROM sqlite_master WHERE name = 'partial_schema_probe'")
      .get();
    expect(table).toBeUndefined();
    const row = db.prepare('SELECT 1 FROM schema_migrations WHERE id = 9001').get();
    expect(row).toBeUndefined();
    // Connection must remain usable (no dangling transaction).
    expect(() => db.exec('BEGIN; COMMIT;')).not.toThrow();
  });

  it('puts the shifted columns of invoices converted by an older version back in place', () => {
    const db = new DatabaseSync(':memory:');
    runMigrations(db);
    db.prepare("DELETE FROM schema_migrations WHERE name = '027_repair_shifted_converted_invoices'").run();
    const doc = JSON.stringify({
      id: 'inv_c', businessId: 'b1', number: 'F-1', type: 'sale', status: 'confirmed', convertedFromId: 'inv_q',
      partyId: 'p1', partyName: 'P', issueDateIso: '2026-12-01', dueDateIso: '2026-12-02',
      createdBy: 'u1', createdAt: 't1', confirmedAt: 't1', updatedAt: 't1',
    });
    db.prepare(
      `INSERT INTO invoices (id, business_id, number, type, status, party_id, party_name, issue_date_iso, due_date_iso, data_json, created_by, created_at, confirmed_at, doc_kind)
       VALUES ('inv_c', 'b1', 'F-1', 'sale', 'p1', 'P', '2026-12-01', '2026-12-02', ?, 'u1', 't1', 't1', 't1', 'invoice')`
    ).run(doc);
    expect(runMigrations(db)).toEqual(['027_repair_shifted_converted_invoices']);
    expect(db.prepare('SELECT status, party_id, party_name, issue_date_iso, due_date_iso, data_json, created_by, created_at FROM invoices').get()).toEqual({
      status: 'confirmed', party_id: 'p1', party_name: 'P', issue_date_iso: '2026-12-01', due_date_iso: '2026-12-02',
      data_json: doc, created_by: 'u1', created_at: 't1',
    });
    expect((db.prepare('SELECT COUNT(*) AS c FROM audit_logs').get() as { c: number }).c).toBe(1);
  });

  it('creates document_sequences and uses indexes for tenant queries', () => {
    const db = new DatabaseSync(':memory:');
    runMigrations(db);
    const t = db.prepare("SELECT name FROM sqlite_master WHERE name = 'document_sequences'").get();
    expect(t).toBeDefined();
    const cols = (db.prepare('PRAGMA table_info(document_sequences)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toEqual(['business_id', 'prefix', 'next_value']);

    const p1 = plan(db, 'SELECT * FROM invoices WHERE business_id=? ORDER BY issue_date_iso DESC', 'b1');
    expect(p1).toMatch(/USING (COVERING )?INDEX/);
    expect(p1).not.toMatch(/SCAN invoices(?! USING)/);
    expect(p1).not.toMatch(/TEMP B-TREE/);

    const p2 = plan(db, 'SELECT * FROM journal_entries WHERE business_id=? AND reference_id=?', 'b1', 'r1');
    expect(p2).toMatch(/USING (COVERING )?INDEX/);
  });

  it('enforces unique invoice numbers per business when no duplicates existed', () => {
    const db = new DatabaseSync(':memory:');
    runMigrations(db);
    const ins = db.prepare(
      `INSERT INTO invoices (id, business_id, number, type, status, party_id, party_name, issue_date_iso, due_date_iso, data_json, created_by, created_at)
       VALUES (?, ?, ?, 'sale', 'draft', 'p', 'P', '2026-01-01', '2026-01-01', '{}', 'u', 't')`
    );
    ins.run('i1', 'b1', 'N-1');
    ins.run('i2', 'b2', 'N-1');
    expect(() => ins.run('i3', 'b1', 'N-1')).toThrow();
  });

  it('skips the unique invoice number index when duplicates already exist', () => {
    const db = new DatabaseSync(':memory:');
    const all: Migration[] = [];
    // Apply everything up to 024, insert duplicates, then run the rest.
    runMigrations(db, all);
    const before = runMigrations(db);
    expect(before.length).toBeGreaterThan(0);
    db.exec('DROP INDEX idx_invoices_unique_number');
    db.exec("DELETE FROM schema_migrations WHERE name LIKE '025_%'");
    const ins = db.prepare(
      `INSERT INTO invoices (id, business_id, number, type, status, party_id, party_name, issue_date_iso, due_date_iso, data_json, created_by, created_at)
       VALUES (?, 'b1', 'DUP', 'sale', 'draft', 'p', 'P', '2026-01-01', '2026-01-01', '{}', 'u', 't')`
    );
    ins.run('d1');
    ins.run('d2');
    expect(() => runMigrations(db)).not.toThrow();
    const idx = db.prepare("SELECT name FROM sqlite_master WHERE name = 'idx_invoices_unique_number'").get();
    expect(idx).toBeUndefined();
  });
});
