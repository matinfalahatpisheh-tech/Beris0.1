import { describe, expect, it } from 'vitest';
import { addMember, lastAudit, makeTeamDb, saleParams, statusOf } from '../../__tests__/helpers/teamFixture.ts';
import { confirmDraftInvoiceTx, convertDocumentToInvoiceTx, createInvoiceTx } from '../invoiceLifecycleService.ts';

function team() {
  const db = makeTeamDb();
  return {
    db,
    owner: addMember(db, { id: 'u_owner', role: 'admin', limitRial: 100_000_000_000 }),
    acc: addMember(db, { id: 'u_acc', role: 'accountant', limitRial: 50_000_000_000, secondApproverRial: 5_000_000_000 }),
    sales: addMember(db, { id: 'u_sales', role: 'sales', limitRial: 2_000_000_000 }),
    buyer: addMember(db, { id: 'u_buyer', role: 'buyer', limitRial: 3_000_000_000 }),
  };
}

describe('finding 4: nobody posts their own invoice around the approval step', () => {
  it('refuses a salesperson confirming their own draft or posting in one step', () => {
    const { db, sales } = team();
    const { invoice } = createInvoiceTx(db, saleParams(sales, 500, false));
    expect(statusOf(() => confirmDraftInvoiceTx(db, { actor: sales, invoiceId: invoice.id }))).toBe(403);
    expect(statusOf(() => createInvoiceTx(db, saleParams(sales, 1, true)))).toBe(403);
    expect((db.prepare('SELECT COUNT(*) c FROM journal_entries').get() as { c: number }).c).toBe(0);
  });

  it('refuses a buyer posting a purchase without an order, receipt or second person', () => {
    const { db, buyer } = team();
    const purchase = { ...saleParams(buyer, 2_900, true, 'pty_sup'), type: 'purchase' as const };
    expect(statusOf(() => createInvoiceTx(db, purchase))).toBe(403);
    expect(statusOf(() => createInvoiceTx(db, { ...purchase, confirmNow: false }))).toBe('ok');
  });

  it('keeps a document type inside the role that works with it', () => {
    const { db, sales, buyer } = team();
    expect(statusOf(() => createInvoiceTx(db, { ...saleParams(sales, 1, false, 'pty_sup'), type: 'purchase' }))).toBe(403);
    expect(statusOf(() => createInvoiceTx(db, saleParams(buyer, 1, false)))).toBe(403);
  });

  it('lets the accountant post a draft somebody else prepared, but not a large one of their own', () => {
    const { db, sales, acc } = team();
    const theirs = createInvoiceTx(db, saleParams(sales, 500, false)).invoice;
    expect(confirmDraftInvoiceTx(db, { actor: acc, invoiceId: theirs.id }).invoice.status).toBe('confirmed');
    const own = createInvoiceTx(db, saleParams(acc, 60, false)).invoice;
    expect(statusOf(() => confirmDraftInvoiceTx(db, { actor: acc, invoiceId: own.id }))).toBe(403);
    expect(statusOf(() => createInvoiceTx(db, saleParams(acc, 60, true)))).toBe(403);
    expect(statusOf(() => createInvoiceTx(db, saleParams(acc, 5, true)))).toBe('ok');
  });

  it('honours the personal second-approver threshold below the general one', () => {
    const { db } = team();
    const acc2 = addMember(db, { id: 'u_acc2', role: 'accountant', secondApproverRial: 3_000_000 });
    expect(statusOf(() => createInvoiceTx(db, saleParams(acc2, 4, true)))).toBe(403);
    expect(statusOf(() => createInvoiceTx(db, saleParams(acc2, 2, true)))).toBe('ok');
  });

  it('applies the same rule when a proforma is converted to a posted invoice', () => {
    const { db, sales, acc } = team();
    const proforma = createInvoiceTx(db, { ...saleParams(sales, 60, false), docKind: 'proforma' }).invoice;
    expect(statusOf(() => convertDocumentToInvoiceTx(db, { actor: sales, sourceInvoiceId: proforma.id }))).toBe(403);
    expect(statusOf(() => convertDocumentToInvoiceTx(db, { actor: acc, sourceInvoiceId: proforma.id }))).toBe('ok');
  });

  it('lets a one-person business post its own work of any size and says so in the audit log', () => {
    const db = makeTeamDb();
    const owner = addMember(db, { id: 'u_owner', role: 'admin', limitRial: 100_000_000 });
    const { invoice } = createInvoiceTx(db, saleParams(owner, 60, false));
    confirmDraftInvoiceTx(db, { actor: owner, invoiceId: invoice.id });
    const after = JSON.parse(lastAudit(db).after_json!);
    expect(after.segregationOfDuties).toEqual({
      action: 'sales.invoice.confirm', usedException: true, reasonFa: 'کسب‌وکار یک‌نفره؛ نفر دومی برای تأیید وجود ندارد.',
    });
    createInvoiceTx(db, saleParams(owner, 200, true));
    expect(JSON.parse(lastAudit(db).after_json!).segregationOfDuties.usedException).toBe(true);
    createInvoiceTx(db, saleParams(owner, 1, true));
    expect(JSON.parse(lastAudit(db).after_json!).segregationOfDuties).toBeUndefined();
  });

  it('records an owner override in a team as an override, not as a one-person business', () => {
    const { db, owner } = team();
    createInvoiceTx(db, saleParams(owner, 60, true));
    expect(JSON.parse(lastAudit(db).after_json!).segregationOfDuties.reasonFa).toBe('استثنای مالک کسب‌وکار');
  });
});
