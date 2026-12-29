import { describe, expect, it } from 'vitest';
import { addMember, BIZ, makeTeamDb, saleParams, statusOf } from '../../__tests__/helpers/teamFixture.ts';
import { runMigrations } from '../../migrations.ts';
import { createInvoiceTx } from '../invoiceLifecycleService.ts';

const allowed = (db: ReturnType<typeof makeTeamDb>, id: string) =>
  JSON.parse((db.prepare('SELECT allowed_warehouse_ids_json AS j FROM user_policies WHERE user_id = ?').get(id) as { j: string }).j);

describe('finding 1: the first warehouse must not lock the owner out', () => {
  it('lets the owner and the accountant record an invoice while their policy still names the placeholder warehouse', () => {
    const db = makeTeamDb();
    const owner = addMember(db, { id: 'u_owner', role: 'admin', warehouses: ['wh_default'] });
    const acc = addMember(db, { id: 'u_acc', role: 'accountant', warehouses: ['wh_default'] });
    expect(statusOf(() => createInvoiceTx(db, saleParams(owner, 1, true)))).toBe('ok');
    expect(statusOf(() => createInvoiceTx(db, saleParams(acc, 1, false)))).toBe('ok');
  });

  it('repairs existing policy rows once at startup, and running again changes nothing', () => {
    const db = makeTeamDb();
    addMember(db, { id: 'u_owner', role: 'admin', warehouses: ['wh_default'] });
    addMember(db, { id: 'u_wh', role: 'warehouse', warehouses: ['wh_default'] });
    addMember(db, { id: 'u_ok', role: 'warehouse', warehouses: ['wh_b'] });
    db.exec("DELETE FROM schema_migrations WHERE name LIKE '%placeholder_warehouse%'");
    runMigrations(db);
    expect(allowed(db, 'u_owner')).toEqual(['wh_a', 'wh_b']);
    // Two warehouses: which one a storekeeper gets is the owner's decision, so none is guessed.
    expect(allowed(db, 'u_wh')).toEqual([]);
    expect(allowed(db, 'u_ok')).toEqual(['wh_b']);
    const before = db.prepare('SELECT * FROM user_policies ORDER BY user_id').all();
    db.exec("DELETE FROM schema_migrations WHERE name LIKE '%placeholder_warehouse%'");
    runMigrations(db);
    expect(db.prepare('SELECT * FROM user_policies ORDER BY user_id').all()).toEqual(before);
  });

  it('gives a warehouse-scoped user the only warehouse the business has', () => {
    const db = makeTeamDb();
    db.prepare("DELETE FROM warehouses WHERE id = 'wh_b' AND business_id = ?").run(BIZ);
    addMember(db, { id: 'u_wh', role: 'warehouse', warehouses: ['wh_default'] });
    db.exec("DELETE FROM schema_migrations WHERE name LIKE '%placeholder_warehouse%'");
    runMigrations(db);
    expect(allowed(db, 'u_wh')).toEqual(['wh_a']);
  });
});
