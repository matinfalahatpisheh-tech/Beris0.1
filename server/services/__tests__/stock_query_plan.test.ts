import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../../migrations.ts';
import { loadValuationLayers } from '../invoiceLifecycleService.ts';
import { warehouseStockQty } from '../batchStockService.ts';

/** Every sale line asks these two questions; with years of history they must not read the whole business. */
describe('stock of one product', () => {
  it('is found by product, not by reading every movement and layer of the business', () => {
    const db = new DatabaseSync(':memory:');
    runMigrations(db);
    const asked: string[] = [];
    const watched = new Proxy(db, {
      get: (target, key) => (key === 'prepare' ? (sql: string) => (asked.push(sql), target.prepare(sql)) : Reflect.get(target, key)),
    });
    loadValuationLayers(watched, 'biz', ['p1']);
    warehouseStockQty(watched, 'biz', 'p1', 'wh', 'wh', 0);
    expect(asked).toHaveLength(2);
    for (const sql of asked) {
      const params = Array.from({ length: sql.split('?').length - 1 }, () => 'x');
      const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>).map((p) => p.detail).join(' ');
      expect(plan).toContain('product_id=?');
    }
    db.close();
  });
});
