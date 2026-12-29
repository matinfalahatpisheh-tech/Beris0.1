import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { WorkspaceSnapshot } from '../../../src/types/workspace.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beris-services-'));
const prev = process.cwd();
process.chdir(dir);
const { db, getWorkspaceSnapshot, initDatabase } = await import('../../db.ts').finally(() => process.chdir(prev));
initDatabase();
const { buildBusinessAdvisorContext } = await import('../../ai/advisorContext.ts');
const { generateMorningBriefing, scanBusinessAnomalies } = await import('../../ai/agent.ts');
const { buildLowStockPurchaseDraftLines } = await import('../../ai/commandCenter/toolRegistry.ts');

const { id: businessId } = db.prepare('SELECT id FROM businesses LIMIT 1').get() as { id: string };
const owner = db.prepare("SELECT id FROM users WHERE business_id = ? AND role = 'owner' LIMIT 1").get(businessId) as { id: string };
const actor = { userId: owner.id, businessId, name: 'مالک', role: 'owner' as const };
const lists = () => {
  const snapshot = getWorkspaceSnapshot(businessId)! as WorkspaceSnapshot;
  return {
    advisor: buildBusinessAdvisorContext(snapshot).lowStockNames,
    briefing: generateMorningBriefing(snapshot).metrics.lowStockCount,
    anomalies: scanBusinessAnomalies(snapshot).map((a) => a.id),
    draft: buildLowStockPurchaseDraftLines(actor, db).lines.map((l) => l.productId),
  };
};

describe('AI lists and summaries leave services out of stock', () => {
  it('adding a service changes no low-stock figure', () => {
    const before = lists();
    db.prepare(`INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, kind)
      VALUES ('srv_ai', ?, 'SRV', '!خدمت', 'عدد', 10, 0, 0, 0, 'service')`).run(businessId);
    expect(lists()).toEqual(before);
  });

  it('never suggests buying stock of a service, even as the sample line', () => {
    db.prepare("UPDATE products SET stock_qty = 1000000 WHERE business_id = ? AND kind = 'goods'").run(businessId);
    const { draft } = lists();
    expect(draft).toHaveLength(1);
    expect(draft).not.toContain('srv_ai');
  });
});
