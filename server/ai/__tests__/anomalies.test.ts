import { beforeAll, describe, expect, it } from 'vitest';
import type { ReplySeriesPart, ReplyTablePart } from '../../../src/engine/assistantReply.ts';
import type { UserRole } from '../../../src/engine/types.ts';
import type { WorkspaceSnapshot } from '../../../src/types/workspace.ts';
import { toPersianDigits } from '../../../src/engine/persian.ts';
import { db, initDatabase } from '../../db.ts';
import { getUserScopedWorkspaceSnapshot } from '../../services/workspaceScopeService.ts';
import {
  anomalyRunSummary,
  generateMorningBriefing,
  runBusinessAgent,
  scanAllBusinessAnomalies,
  scanBusinessAnomalies,
} from '../agent.ts';

const BIZ = 'biz_bahar';
const TODAY = '2026-12-31';
const owner: { userId: string; role: UserRole; name: string } = { userId: 'usr_owner', role: 'owner', name: 'مالک' };
const sales: { userId: string; role: UserRole; name: string } = { userId: 'usr_sales', role: 'salesperson', name: 'فروشنده' };
const snapshotOf = (who: typeof owner) => getUserScopedWorkspaceSnapshot(db, { ...who, businessId: BIZ }, { includeWorkTasks: true });

/** The demo business with twenty more bounced cheques, each larger than any it has, ahead of everything else. */
function crowded(base: WorkspaceSnapshot): WorkspaceSnapshot {
  const cheque = base.checks[0];
  const bounced = Array.from({ length: 20 }, (_, index) => ({
    ...cheque,
    id: `chk_crowd_${index + 1}`,
    status: 'bounced' as const,
    amountRial: (index + 1) * 1_000_000_000,
  }));
  return { ...base, checks: [...bounced, ...base.checks] };
}

/**
 * The business with two stocked items under their reorder point, whatever its stock is today: the demo
 * database is a working copy, and a purchase posted there must not change what these tests prove.
 */
function understocked(base: WorkspaceSnapshot): WorkspaceSnapshot {
  const [first, second] = base.products.filter((product) => product.kind !== 'service');
  return {
    ...base,
    products: base.products.map((product) =>
      product.id === first.id
        ? { ...product, stockQty: 4, reorderPoint: 10 }
        : product.id === second.id
          ? { ...product, stockQty: 2, reorderPoint: 10 }
          : product
    ),
  };
}

beforeAll(() => initDatabase());

describe('scanning the business for anomalies', () => {
  it('finds problems of more than one kind and counts each of them once', () => {
    const scan = scanAllBusinessAnomalies(crowded(understocked(snapshotOf(owner))), TODAY);
    expect(scan.total).toBe(scan.all.length);
    expect(scan.byCategory.length).toBeGreaterThan(1);
    expect(scan.byCategory.reduce((sum, kind) => sum + kind.count, 0)).toBe(scan.total);
  });

  it('reports the true number found, however many the short list holds', () => {
    const base = snapshotOf(owner);
    const before = scanAllBusinessAnomalies(base, TODAY);
    const scan = scanAllBusinessAnomalies(crowded(base), TODAY);
    expect(scan.total).toBe(before.total + 20);
    expect(scan.total).toBeGreaterThan(12);
    const cheques = (of: typeof scan) => of.byCategory.find((kind) => kind.category === 'check')?.count ?? 0;
    expect(cheques(scan)).toBe(cheques(before) + 20);
    expect(scanBusinessAnomalies(crowded(base), TODAY)).toHaveLength(12);
  });

  it('keeps the worst of each kind when it cuts to a short list', () => {
    const base = snapshotOf(owner);
    const kindsFound = scanAllBusinessAnomalies(base, TODAY).byCategory.map((kind) => kind.category).sort();
    const short = scanBusinessAnomalies(crowded(base), TODAY);
    // Twenty cheques did not push any other kind out.
    expect([...new Set(short.map((alert) => alert.category))].sort()).toEqual(kindsFound);
    const cheques = short.filter((alert) => alert.category === 'check').map((alert) => alert.id);
    expect(cheques[0]).toBe('anom_chk_bounced_chk_crowd_20');
    expect(cheques).not.toContain('anom_chk_bounced_chk_crowd_1');
    // The first of every kind comes before the second of any kind.
    const firstOfEach = kindsFound.length;
    expect(new Set(short.slice(0, firstOfEach).map((alert) => alert.category)).size).toBe(firstOfEach);
  });

  it('puts the worst first inside a kind: the larger bounced cheque, the item that has run out', () => {
    const base = understocked(snapshotOf(owner));
    const scan = scanAllBusinessAnomalies(crowded(base), TODAY);
    const bounced = scan.all.filter((alert) => alert.id.startsWith('anom_chk_bounced_chk_crowd_')).map((alert) => alert.id);
    expect(bounced.slice(0, 3)).toEqual(['anom_chk_bounced_chk_crowd_20', 'anom_chk_bounced_chk_crowd_19', 'anom_chk_bounced_chk_crowd_18']);

    const low = base.products.filter((product) => scanAllBusinessAnomalies(base, TODAY).all.some((alert) => alert.id === `anom_stock_${product.id}`));
    expect(low.length).toBeGreaterThan(1);
    const emptied = low[low.length - 1];
    const withEmpty = { ...base, products: base.products.map((product) => (product.id === emptied.id ? { ...product, stockQty: 0 } : product)) };
    const stock = scanAllBusinessAnomalies(withEmpty, TODAY).all.filter((alert) => alert.category === 'stock');
    expect(stock[0]).toMatchObject({ id: `anom_stock_${emptied.id}`, severity: 'high' });
  });

  it('leads the morning briefing with the worst of each kind, not with the first four cheques', () => {
    const briefing = generateMorningBriefing(crowded(understocked(snapshotOf(owner))), TODAY);
    const kinds = new Set(briefing.anomalies.slice(0, 4).map((alert) => alert.category));
    expect(kinds.size).toBeGreaterThan(1);
    expect(briefing.anomalies[0].severity).toBe('high');
  });

  it('says the true number when an automation reports its run', () => {
    const scan = scanAllBusinessAnomalies(crowded(snapshotOf(owner)), TODAY);
    expect(scan.total).toBeGreaterThan(20);
    const summary = anomalyRunSummary(scan);
    expect(summary).toContain(`${toPersianDigits(scan.total)} مورد`);
    expect(summary).toContain(scan.all[0].title);
    expect(anomalyRunSummary({ total: 0, all: [], byCategory: [] })).toBe('همه شاخص‌ها در وضعیت عادی هستند.');
  });
});

describe('the assistant answers a question about anomalies', () => {
  it('routes «ناهنجاری» to the scan, says how many there are of each kind and shows the worst in a table', async () => {
    const snapshot = crowded(understocked(snapshotOf(owner)));
    const scan = scanAllBusinessAnomalies(snapshot);
    const res = await runBusinessAgent({ question: 'ناهنجاری‌ها را بررسی کن', snapshot, session: owner, ai: null });
    expect(res.toolsUsed).toEqual(['detect_anomalies']);
    expect(res.reply).toContain(`${toPersianDigits(scan.total)} مورد`);
    const table = (res.evidence ?? []).find((part) => part.kind === 'table') as ReplyTablePart;
    expect(table.totalRows).toBe(scan.total);
    expect(table.rows.length).toBe(Math.min(scan.total, 8));
    expect(table.rows[0].title).toBe(scan.all[0].title);
    // No internal code reaches the screen: the kind and the importance are words.
    expect(JSON.stringify(table.rows)).not.toMatch(/"(?:high|medium|info|check|overdue|stock|expiry|discount|expense|supplier_price)"/);
    const byKind = (res.evidence ?? []).find((part) => part.kind === 'series') as ReplySeriesPart;
    expect(byKind.unit).toBe('count');
    expect(byKind.points.reduce((sum, point) => sum + point.value, 0)).toBe(scan.total);
  });

  it('still refuses a person who may not see the finances', async () => {
    const res = await runBusinessAgent({ question: 'ناهنجاری‌ها را بررسی کن', snapshot: snapshotOf(sales), session: sales, ai: null });
    expect(res.reply).toContain('مجاز نیست');
    expect(res.evidence ?? []).toEqual([]);
  });
});
