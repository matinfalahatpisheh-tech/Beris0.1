import { afterAll, beforeAll, expect, it } from 'vitest';
import { BIZ, DAY, NOW } from './helpers/teamFixture.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_acc', role: 'accountant' },
    { id: 'u_acc_pay', role: 'accountant', payroll: true },
    { id: 'u_buyer', role: 'buyer' },
    { id: 'u_keeper', role: 'warehouse' },
    { id: 'u_medical', role: 'medical_plugin' },
    { id: 'u_restricted', role: 'restricted' },
  ]);
  srv.db.prepare(`INSERT INTO product_batches (id, business_id, product_id, warehouse_id, lot_number, mfg_date_iso, expiry_date_iso, qty_on_hand, cost_price_rial, recall_status, created_at)
    VALUES ('bat_1', ?, 'prd_x', 'wh_a', 'L1', ?, '2030-01-01', 5, 700000, 'active', ?)`).run(BIZ, DAY, NOW);
  srv.db.prepare(`INSERT INTO inventory_movements (id, business_id, product_id, warehouse_id, movement_type, qty_delta, unit_cost_rial, created_by, created_at)
    VALUES ('mov_1', ?, 'prd_x', 'wh_a', 'purchase_receipt', 5, 700000, 'u_owner', ?)`).run(BIZ, NOW);
  srv.db.prepare(`INSERT INTO employees (id, business_id, full_name, role_title, phone, base_salary_rial, advances_rial, hire_date_iso, status, created_at)
    VALUES ('emp_1', ?, 'مریم', '', '', 450000000, 0, ?, 'active', ?)`).run(BIZ, DAY, NOW);
}, 60_000);
afterAll(() => srv?.stop());

it('finding 14: purchase cost reaches only roles allowed to see it', async () => {
  for (const [id, allowed] of [['u_restricted', false], ['u_medical', false], ['u_keeper', false], ['u_buyer', true], ['u_acc', true]] as const) {
    const { body } = await srv.call(await srv.login(id), 'GET', '/api/workspace');
    const costs = [
      ...body.products.map((p: { costPriceRial: number }) => p.costPriceRial),
      ...body.batches.map((b: { costPriceRial: number }) => b.costPriceRial),
      ...body.inventoryMovements.map((m: { unitCostRial: number }) => m.unitCostRial),
    ];
    expect([id, costs.includes(700_000)]).toEqual([id, allowed]);
  }
});

it('finding 14: a conflict answer hides the cost, and an edit by someone who cannot see it leaves it alone', async () => {
  const keeper = await srv.login('u_keeper');
  const conflict = await srv.call(keeper, 'PUT', '/api/products/prd_x', { name: 'کالا', expectedVersion: 99 });
  expect(conflict.status).toBe(409);
  expect(JSON.stringify(conflict.body)).not.toContain('700000');
  // The form sends back the zero it was shown.
  expect((await srv.call(keeper, 'PUT', '/api/products/prd_x', { name: 'کالای نو', costPriceRial: 0 })).status).toBe(200);
  expect(srv.db.prepare("SELECT name, cost_price_rial AS c FROM products WHERE id = 'prd_x'").get()).toEqual({ name: 'کالای نو', c: 700_000 });
});

it('finding 14: a payslip preview needs payroll access', async () => {
  const preview = async (id: string) => (await srv.call(await srv.login(id), 'POST', '/api/hr/payslip-preview', { employeeId: 'emp_1' })).status;
  expect([await preview('u_acc'), await preview('u_acc_pay'), await preview('u_owner')]).toEqual([403, 200, 200]);
});
