import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { computeAnomalyAndCollusionRadar } from '../../../src/engine/governance.ts';
import type { UserPolicy } from '../../../src/engine/osContracts.ts';
import type { InvoiceRecord } from '../../../src/engine/types.ts';
import { addMember, makeTeamDb, saleParams, statusOf } from '../../__tests__/helpers/teamFixture.ts';
import { confirmDraftInvoiceTx, createInvoiceTx } from '../invoiceLifecycleService.ts';

const MILLION = 1_000_000;
const stored = (db: DatabaseSync, id: string) =>
  JSON.parse((db.prepare('SELECT data_json FROM invoices WHERE id = ?').get(id) as { data_json: string }).data_json) as InvoiceRecord;
const policy = (userId: string, role: string, approvalLimitRial: number) =>
  ({ userId, fullName: `کاربر ${userId}`, role, approvalLimitRial }) as unknown as UserPolicy;
const breaches = (invoices: InvoiceRecord[], policies: UserPolicy[]) =>
  computeAnomalyAndCollusionRadar(invoices, [], [], policies).filter((a) => a.category === 'limit_breach');

describe('the over-the-limit radar names whoever posted the document', () => {
  it('stays quiet when a salesperson prepared a large sale and the owner posted it', () => {
    const db = makeTeamDb();
    const owner = addMember(db, { id: 'u_owner', role: 'admin' });
    const sales = addMember(db, { id: 'u_sales', role: 'sales', limitRial: 5 * MILLION });
    const policies = [policy('u_owner', 'admin', 0), policy('u_sales', 'sales', 5 * MILLION)];

    // Ten million is above the salesperson's limit: they can prepare it, not post it.
    expect(statusOf(() => createInvoiceTx(db, saleParams(sales, 10, true)))).toBe(403);
    const draft = createInvoiceTx(db, saleParams(sales, 10, false)).invoice;
    expect(statusOf(() => confirmDraftInvoiceTx(db, { actor: sales, invoiceId: draft.id }))).toBe(403);
    confirmDraftInvoiceTx(db, { actor: owner, invoiceId: draft.id });

    const posted = stored(db, draft.id);
    expect([posted.status, posted.createdBy, posted.confirmedBy]).toEqual(['confirmed', 'u_sales', 'u_owner']);
    expect(breaches([posted], policies)).toEqual([]);

    // A sale somebody posts in one step carries their own name as the poster.
    const acc = addMember(db, { id: 'u_acc', role: 'accountant' });
    const direct = createInvoiceTx(db, saleParams(acc, 2, true, 'pty_other')).invoice;
    expect(stored(db, direct.id).confirmedBy).toBe('u_acc');
  });

  it('names the person who posted above their own limit, not the one who prepared it', () => {
    const inv = { id: 'inv_1', number: 'S-1', type: 'sale', status: 'confirmed', grandTotalRial: 10 * MILLION, createdBy: 'u_sales', confirmedBy: 'u_acc' } as unknown as InvoiceRecord;
    const alerts = breaches([inv], [policy('u_sales', 'sales', 50 * MILLION), policy('u_acc', 'accountant', 5 * MILLION)]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].detailFa).toContain('کاربر u_acc');
    expect(alerts[0].detailFa).not.toContain('کاربر u_sales');
  });

  it('accuses nobody for an older document that does not say who posted it', () => {
    const inv = { id: 'inv_old', number: 'S-0', type: 'sale', status: 'confirmed', grandTotalRial: 10 * MILLION, createdBy: 'u_sales' } as unknown as InvoiceRecord;
    expect(breaches([inv], [policy('u_sales', 'sales', 5 * MILLION)])).toEqual([]);
  });
});
