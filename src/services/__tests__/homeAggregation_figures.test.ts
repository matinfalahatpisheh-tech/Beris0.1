import { describe, expect, it } from 'vitest';
import type { InvoiceRecord } from '../../engine/types.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { buildHomeDataBundle } from '../homeAggregation.ts';

const AS_OF = '2026-12-22';
const doc = (id: string, over: Partial<InvoiceRecord>): InvoiceRecord =>
  ({
    id, number: id, type: 'sale', status: 'confirmed', docKind: 'invoice', partyId: 'p', partyName: 'مشتری',
    issueDateIso: '2026-12-20', dueDateIso: '2026-12-30', grandTotalRial: 1000, remainingCreditRial: 0, lines: [], ...over,
  }) as InvoiceRecord;

const workspace = (over: Partial<WorkspaceSnapshot>) =>
  ({
    business: { id: 'b', settings: {} }, businesses: [], users: [], parties: [], products: [], warehouses: [], batches: [],
    inventoryMovements: [], contracts: [], invoices: [], checks: [], expenses: [], journalEntries: [], reviewQueue: [], auditLogs: [],
    messages: [], aiMemories: [], automations: [], paymentPromises: [], employees: [], fixedAssets: [], loans: [], userPolicies: [], workPods: [],
    ...over,
  }) as unknown as WorkspaceSnapshot;

const salesKpi = (id: string, invoices: InvoiceRecord[]) =>
  buildHomeDataBundle(workspace({ invoices }), 'sales', 'all', AS_OF).kpis.find((k) => k.id === id);

describe('open orders on the sales home', () => {
  it('counts sales documents only', () => {
    const kpi = salesKpi('kpi_open_orders', [
      doc('sale-order', { status: 'draft', docKind: 'order' }),
      doc('sale-quote', { status: 'draft', docKind: 'quote' }),
      doc('purchase-order', { type: 'purchase', status: 'draft', docKind: 'order' }),
      doc('purchase-draft', { type: 'purchase', status: 'draft' }),
      doc('return-draft', { type: 'sale_return', status: 'draft' }),
      doc('closed-quote', { status: 'converted', docKind: 'quote' }),
    ]);
    expect(kpi?.relatedRecords.map((r) => r.id)).toEqual(['sale-order', 'sale-quote']);
    expect(kpi?.value).toBe(2);
  });
});
