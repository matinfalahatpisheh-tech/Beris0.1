import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { computeInventoryCostAllocation, allocatePurchaseCostsToLines } from '../../../src/engine/inventory.ts';
import { roundHalfUp } from '../../../src/engine/money.ts';
import type { InvoiceRecord, StockValuationLayer } from '../../../src/engine/types.ts';
import { buildPersonalWorkspaceBundle } from '../../../src/services/homeAggregation.ts';
import type { WorkspaceSnapshot } from '../../../src/types/workspace.ts';
import { runMigrations } from '../../migrations.ts';
import { confirmDraftInvoiceTx, createInvoiceTx, reverseConfirmedInvoiceTx } from '../invoiceLifecycleService.ts';

const actor = { userId: 'usr_owner', businessId: 'biz_min', name: 'مدیر', role: 'owner' as const };
const NOW = '2026-12-22T08:00:00.000Z';

function makeDb() {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  db.prepare(`INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
    VALUES (?, 'تست', 'general', 'مدیر', ?, 1, ?)`).run(actor.businessId, JSON.stringify({ lockedUntilIso: null, defaultTaxRateBps: 0, inventoryValuationMethod: 'weighted_avg' }), NOW);
  db.prepare(`INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at)
    VALUES ('pty', ?, 'طرف', 'both', '', '', 0, ?)`).run(actor.businessId, NOW);
  db.prepare(`INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at) VALUES ('wh', ?, 'انبار', 'W', '', 1, ?)`).run(actor.businessId, NOW);
  db.prepare(`INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, track_batches)
    VALUES ('prd', ?, 'S', 'کالا', 'عدد', 3000000, 2000000, 0, 0, 0)`).run(actor.businessId);
  return db;
}
const count = (db: DatabaseSync, sql: string) => (db.prepare(sql).get() as { c: number }).c;

describe('large stock under weighted average', () => {
  it('sells half of 100,000 units costing 2,000,000 each', () => {
    const db = makeDb();
    const post = (type: 'purchase' | 'sale', qty: number, unitPriceRial: number) =>
      createInvoiceTx(db, { actor, type, partyId: 'pty', confirmNow: true, lines: [{ productId: 'prd', description: 'کالا', qty, unit: 'عدد', unitPriceRial }] }).invoice;
    post('purchase', 100_000, 2_000_000);
    expect(post('sale', 50_000, 3_000_000).cogsTotalRial).toBe(100_000_000_000);
  });

  it('keeps every rial when the exact product is beyond safe integers', () => {
    const layers = [{ id: 'l', businessId: 'b', productId: 'p', sourceType: 'purchase', sourceId: 's', unitCostRial: 2_000_001, initialQty: 99_999, remainingQty: 99_999, acquiredDateIso: '2026-01-01', createdAt: NOW }] as StockValuationLayer[];
    const r = computeInventoryCostAllocation(layers, 'p', 50_000, { method: 'weighted_avg', fallbackUnitCostRial: 0 });
    expect([r.cogsTotalRial, r.remainingTotalValueRial]).toEqual([50_000 * 2_000_001, 49_999 * 2_000_001]);
    const base = 300_000_000_001;
    const shares = allocatePurchaseCostsToLines([{ qty: 1, netRial: 100_000_000_001 }, { qty: 1, netRial: 100_000_000_003 }, { qty: 1, netRial: 100_000_000_003 }], base).map((a) => a.allocatedTotalRial);
    expect(shares.reduce((s, x) => s + x, 0)).toBe(base);
    // Exact shares: 99,999,999,999.0 / 100,000,000,001.0 / 100,000,000,001.0, up to one rial of rounding.
    expect(shares).toEqual([99_999_999_999, 100_000_000_001, 100_000_000_001]);
    expect(roundHalfUp(9_007_199_254_740_991, 2)).toBe(4_503_599_627_370_496);
  });
});

describe('an invoice with a 100% discount and no cost', () => {
  const free = (db: DatabaseSync, confirmNow: boolean) =>
    createInvoiceTx(db, { actor, type: 'sale', partyId: 'pty', confirmNow, invoiceDiscountRial: 1_000, lines: [{ description: 'خدمت', qty: 1, unit: 'عدد', unitPriceRial: 1_000 }] }).invoice;

  it('is posted without a journal entry, is audited, and can be reversed', () => {
    const db = makeDb();
    const direct = free(db, true);
    const draft = free(db, false);
    expect(confirmDraftInvoiceTx(db, { actor, invoiceId: draft.id }).invoice.status).toBe('confirmed');
    expect(direct.status).toBe('confirmed');
    expect(count(db, 'SELECT COUNT(*) AS c FROM journal_entries')).toBe(0);
    expect(count(db, "SELECT COUNT(*) AS c FROM audit_logs WHERE summary LIKE '%بدون سند حسابداری%'")).toBe(2);
    expect(reverseConfirmedInvoiceTx(db, { actor, invoiceId: direct.id }).invoice.status).toBe('reversed');
    expect(count(db, 'SELECT COUNT(*) AS c FROM journal_entries')).toBe(0);
  });
});

describe('sales target and commission', () => {
  it('count only this Jalali month, less returns', () => {
    const inv = (id: string, type: string, issueDateIso: string, grandTotalRial: number, status = 'confirmed', createdBy = 'u', originalInvoiceId?: string) =>
      ({ id, type, status, issueDateIso, dueDateIso: issueDateIso, grandTotalRial, remainingCreditRial: 0, createdBy, originalInvoiceId, partyId: 'p', partyName: 'پ', number: id, lines: [] }) as unknown as InvoiceRecord;
    const workspace = {
      business: { id: 'b', name: 'ب', settings: { lockedUntilIso: null } },
      invoices: [
        inv('a', 'sale', '2026-11-21', 9_000), // last day of Aban
        inv('b', 'sale', '2026-11-22', 1_000), // first day of Azar
        inv('c', 'sale', '2026-12-10', 2_000),
        inv('d', 'sale_return', '2026-12-11', 500),
        inv('e', 'sale', '2026-12-11', 7_000, 'draft'),
        inv('f', 'sale', '2026-12-22', 8_000), // first day of Dey
        // A colleague's sale to this person's customer is the colleague's, as in payroll and on the home page.
        inv('g', 'sale', '2026-12-12', 40_000, 'confirmed', 'u_colleague'),
        inv('h', 'sale_return', '2026-12-13', 1_000, 'confirmed', 'u_colleague', 'g'),
      ],
      userPolicies: [], activeUserPolicy: {
        userId: 'u', monthlyTargetRial: 10_000, commissionRatePct: 10, allowedWarehouseIds: [], approvalLimitRial: 0,
        allowedCustomerGroupIds: [], canOverrideAfterHours: false, active: true, role: 'sales', fullName: 'ع',
        shift: { startTime: '00:00', endTime: '23:59', daysOfWeek: [0, 1, 2, 3, 4, 5, 6], timezone: 'Asia/Tehran' },
      },
      parties: [], checks: [], products: [], warehouses: [], journalEntries: [], expenses: [], reviewQueue: [], auditLogs: [], users: [], workTasks: [], automations: [], podHandoffs: [], workPods: [], aiMissions: [], paymentPromises: [], partyActivities: [], batches: [], messages: [], payrollRuns: [], employees: [],
    } as unknown as WorkspaceSnapshot;
    const p = buildPersonalWorkspaceBundle({ workspace, currentUserId: 'u', currentUserName: 'ع', activeRoleId: 'sales', asOfIso: '2026-12-15' }).performance;
    expect([p.confirmedSalesRial, p.targetPct, p.estimatedCommissionRial]).toEqual([2_500, 25, 250]);
  });
});
