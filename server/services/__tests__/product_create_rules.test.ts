import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type LiveServer, startLiveServer } from '../../__tests__/helpers/liveServer.ts';

let srv: LiveServer;
let token: string;
beforeAll(async () => {
  srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }]);
  token = await srv.login('u_owner');
}, 60_000);
afterAll(() => srv?.stop());

const create = (body: Record<string, unknown>) => srv.call(token, 'POST', '/api/products', body);
const edit = (id: string, body: Record<string, unknown>) => srv.call(token, 'PUT', `/api/products/${id}`, body);
const stored = (id: string) =>
  srv.db.prepare('SELECT sku, variants_json, technical_specs_json, similar_product_ids_json, wholesale_price_rial FROM products WHERE id = ?').get(id) as {
    sku: string; variants_json: string | null; technical_specs_json: string | null; similar_product_ids_json: string | null; wholesale_price_rial: number | null;
  };

describe('a new product is checked like an edited one', () => {
  it('keeps the price of each variant', async () => {
    const res = await create({ name: 'پنیر', unitPriceRial: 1000, variants: [{ label: '۴۰۰ گرمی', priceRial: 1500 }, { label: '۸۰۰ گرمی', priceRial: -1 }] });
    expect(res.status).toBe(200);
    expect(JSON.parse(stored(res.body.id).variants_json!)).toMatchObject([{ label: '۴۰۰ گرمی', priceRial: 1500 }, { label: '۸۰۰ گرمی' }]);
    expect(JSON.parse(stored(res.body.id).variants_json!)[1].priceRial).toBeUndefined();
  });

  it('refuses a price or a pack size that is not a whole number from zero up, instead of dropping it', async () => {
    for (const bad of [{ wholesalePriceRial: -5 }, { vipPriceRial: 1.5 }, { institutionalPriceRial: 'گران' }, { unitsPerBox: -1 }, { leadTimeDays: 2.5 }]) {
      const res = await create({ name: 'ماست', unitPriceRial: 1000, ...bad });
      expect([res.status, JSON.stringify(bad)]).toEqual([400, JSON.stringify(bad)]);
    }
    const ok = await create({ name: 'ماست', unitPriceRial: 1000, wholesalePriceRial: 900, vipPriceRial: '' });
    expect(ok.status).toBe(200);
    expect(stored(ok.body.id).wholesale_price_rial).toBe(900);
  });

  it('cuts over-long details to the same lengths', async () => {
    const res = await create({
      name: 'دوغ', unitPriceRial: 1000,
      technicalSpecs: [{ key: 'ک'.repeat(200), value: 'م'.repeat(400) }],
      variants: Array.from({ length: 60 }, (_, i) => ({ label: `گونه ${i}` })),
      similarProductIds: Array.from({ length: 60 }, (_, i) => `prd_${i}`),
    });
    expect(res.status).toBe(200);
    const row = stored(res.body.id);
    const spec = JSON.parse(row.technical_specs_json!)[0];
    expect([spec.key.length, spec.value.length]).toEqual([80, 180]);
    expect(JSON.parse(row.variants_json!)).toHaveLength(40);
    expect(JSON.parse(row.similar_product_ids_json!)).toHaveLength(40);
  });
});

describe('a product code belongs to one product', () => {
  it('refuses a code another product already has, when creating and when editing', async () => {
    const first = await create({ name: 'کره', sku: 'KR-1', unitPriceRial: 1000 });
    expect(first.status).toBe(200);
    const again = await create({ name: 'کره محلی', sku: ' kr-1 ', unitPriceRial: 1000 });
    expect(again.status).toBe(409);
    expect(again.body.error).toContain('KR-1');

    const other = await create({ name: 'خامه', unitPriceRial: 1000 });
    expect((await edit(other.body.id, { sku: 'KR-1' })).status).toBe(409);
    expect(stored(other.body.id).sku).toBe(other.body.sku);

    // Saving a product with its own code, or a free one, still works.
    expect((await edit(first.body.id, { sku: 'KR-1', name: 'کره حیوانی' })).status).toBe(200);
    expect((await edit(other.body.id, { sku: 'KH-1' })).status).toBe(200);
  });

  it('leaves two old products that already share a code editable', async () => {
    const a = await create({ name: 'شیر', unitPriceRial: 1000 });
    const b = await create({ name: 'شیر کم‌چرب', unitPriceRial: 1000 });
    srv.db.prepare("UPDATE products SET sku = 'OLD-1' WHERE id IN (?, ?)").run(a.body.id, b.body.id);
    expect((await edit(a.body.id, { name: 'شیر پرچرب' })).status).toBe(200);
    expect((await edit(b.body.id, { sku: 'OLD-1', name: 'شیر کم‌چرب تازه' })).status).toBe(200);
  });
});
