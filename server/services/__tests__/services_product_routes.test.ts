import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type LiveServer, startLiveServer } from '../../__tests__/helpers/liveServer.ts';

let srv: LiveServer;
let token: string;
beforeAll(async () => {
  srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }]);
  token = await srv.login('u_owner');
}, 60_000);
afterAll(() => srv?.stop());

const row = (id: string) =>
  srv.db
    .prepare('SELECT kind, stock_qty, min_stock_threshold, safety_stock, reorder_point, track_batches, cost_price_rial FROM products WHERE id = ?')
    .get(id);
const count = (table: string, id: string) =>
  (srv.db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE product_id = ?`).get(id) as { c: number }).c;
const create = async (body: Record<string, unknown>) => (await srv.call(token, 'POST', '/api/products', body)).body as { id: string; kind: string };
const inWorkspace = async (id: string) =>
  (await srv.call(token, 'GET', '/api/workspace')).body.products.find((p: { id: string }) => p.id === id);
const STOCKLESS = { kind: 'service', stock_qty: 0, min_stock_threshold: 0, safety_stock: null, reorder_point: null, track_batches: 0, cost_price_rial: 0 };
const STOCK_FIELDS = { stockQty: 12, minStockThreshold: 7, safetyStock: 3, reorderPoint: 9, trackBatches: true, costPriceRial: 500 };

describe('product routes carry the kind of an item', () => {
  it('creates a service without any stock, layer or opening entry', async () => {
    const res = await create({ name: 'تعمیر یخچال', kind: 'service', unitPriceRial: 1000, ...STOCK_FIELDS });
    expect(res.kind).toBe('service');
    expect(row(res.id)).toEqual(STOCKLESS);
    expect(count('stock_valuation_layers', res.id)).toBe(0);
    expect(srv.db.prepare('SELECT COUNT(*) AS c FROM journal_entries WHERE reference_id = ?').get(res.id)).toEqual({ c: 0 });
    expect(await inWorkspace(res.id)).toMatchObject({ kind: 'service', stockQty: 0, minStockThreshold: 0, trackBatches: false });
  });

  it('takes every other kind as goods, and older products are goods', async () => {
    const res = await create({ name: 'یخچال', kind: 'gift', unitPriceRial: 1000 });
    expect(res.kind).toBe('goods');
    expect(await inWorkspace(res.id)).toMatchObject({ kind: 'goods' });
    expect(await inWorkspace('prd_x')).toMatchObject({ kind: 'goods' });
  });

  it('changes the kind of an unused item both ways and keeps a service free of stock settings', async () => {
    const { id } = await create({ name: 'سرویس دوره‌ای', unitPriceRial: 1000 });
    const put = await srv.call(token, 'PUT', `/api/products/${id}`, { kind: 'service', ...STOCK_FIELDS });
    expect([put.status, put.body.kind]).toEqual([200, 'service']);
    expect(row(id)).toEqual(STOCKLESS);
    await srv.call(token, 'PUT', `/api/products/${id}`, { name: 'سرویس سالانه', ...STOCK_FIELDS });
    expect(row(id)).toEqual(STOCKLESS);
    expect((await srv.call(token, 'PUT', `/api/products/${id}`, { kind: 'goods' })).status).toBe(200);
    expect(row(id)).toMatchObject({ kind: 'goods' });
  });

  it('refuses to change the kind of an item with stock, but still saves its other fields', async () => {
    const res = await srv.call(token, 'PUT', '/api/products/prd_x', { kind: 'service', name: 'نام دیگر' });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('نوع');
    expect(srv.db.prepare("SELECT kind, name FROM products WHERE id = 'prd_x'").get()).toEqual({ kind: 'goods', name: 'کالا' });
    expect((await srv.call(token, 'PUT', '/api/products/prd_x', { kind: 'goods', name: 'کالا' })).status).toBe(200);
  });

  it('refuses manual adjustment and a new batch of a service', async () => {
    const { id } = await create({ name: 'مشاوره', kind: 'service', unitPriceRial: 1000 });
    for (const [mode, qty] of [['in', 3], ['set', 0]] as const) {
      const res = await srv.call(token, 'POST', `/api/products/${id}/adjust`, { mode, qty });
      expect([res.status, res.body.error]).toEqual([409, expect.stringContaining('خدمت است')]);
    }
    for (const existingStock of [true, false]) {
      const res = await srv.call(token, 'POST', '/api/inventory/batches', {
        productId: id, warehouseId: 'wh_a', lotNumber: 'L1', expiryDateIso: '2030-01-01', qty: 2, existingStock,
      });
      expect([res.status, res.body.error]).toEqual([409, expect.stringContaining('خدمت است')]);
    }
    expect(row(id)).toEqual(STOCKLESS);
    expect(count('inventory_movements', id) + count('product_batches', id) + count('stock_valuation_layers', id)).toBe(0);
  });
});
