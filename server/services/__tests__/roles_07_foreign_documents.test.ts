import { describe, expect, it } from 'vitest';
import { addMember, makeTeamDb, saleParams, statusOf } from '../../__tests__/helpers/teamFixture.ts';
import { createInvoiceTx, discardDraftInvoiceTx, reverseConfirmedInvoiceTx } from '../invoiceLifecycleService.ts';
import { decideApprovalTx } from '../workCenterService.ts';

function team() {
  const db = makeTeamDb();
  return {
    db,
    owner: addMember(db, { id: 'u_owner', role: 'admin' }),
    acc: addMember(db, { id: 'u_acc', role: 'accountant', limitRial: 100_000_000 }),
    sales: addMember(db, { id: 'u_sales', role: 'sales' }),
    other: addMember(db, { id: 'u_other_sales', role: 'sales' }),
    buyer: addMember(db, { id: 'u_buyer', role: 'buyer' }),
    restricted: addMember(db, { id: 'u_restricted', role: 'restricted' }),
  };
}

describe('finding 7: nobody changes a document outside their own work', () => {
  it('lets only finance reverse a posted invoice, within the ceiling and with a reason', () => {
    const { db, owner, acc, sales, buyer } = team();
    const purchase = createInvoiceTx(db, { ...saleParams(owner, 50, true, 'pty_sup'), type: 'purchase' }).invoice;
    const reverse = (actor: typeof owner, invoiceId: string, reason?: string) =>
      statusOf(() => reverseConfirmedInvoiceTx(db, { actor, invoiceId, reason }));
    expect(reverse(sales, purchase.id, 'اشتباه در ثبت')).toBe(403);
    expect(reverse(buyer, purchase.id, 'اشتباه در ثبت')).toBe(403);
    expect(reverse(owner, purchase.id, '')).toBe(400);
    expect(reverse(owner, purchase.id, '  ')).toBe(400);
    expect(reverse(acc, purchase.id, 'اشتباه در ثبت')).toBe('ok');
    const big = createInvoiceTx(db, saleParams(owner, 200, true)).invoice;
    expect(reverse(sales, big.id, 'اشتباه در ثبت')).toBe(403);
    expect(reverse(acc, big.id, 'اشتباه در ثبت')).toBe(403);
    expect(reverse(owner, big.id, 'اشتباه در ثبت')).toBe('ok');
  });

  it('lets a salesperson discard their own or their customer\'s sale draft only', () => {
    const { db, acc, sales, other, buyer } = team();
    const mine = createInvoiceTx(db, saleParams(sales, 1, false, 'pty_other')).invoice;
    const forMyCustomer = createInvoiceTx(db, saleParams(other, 1, false, 'pty_mine')).invoice;
    const theirs = createInvoiceTx(db, saleParams(other, 1, false, 'pty_other')).invoice;
    const purchase = createInvoiceTx(db, { ...saleParams(buyer, 1, false, 'pty_sup'), type: 'purchase' }).invoice;
    const discard = (actor: typeof acc, id: string) => statusOf(() => discardDraftInvoiceTx(db, actor, id));
    expect(discard(sales, theirs.id)).toBe(403);
    expect(discard(sales, purchase.id)).toBe(403);
    expect(discard(buyer, theirs.id)).toBe(403);
    expect(discard(sales, mine.id)).toBe('ok');
    expect(discard(sales, forMyCustomer.id)).toBe('ok');
    expect(discard(acc, theirs.id)).toBe('ok');
    const posted = createInvoiceTx(db, saleParams(acc, 1, true)).invoice;
    expect(discard(acc, posted.id)).toBe(400);
  });

  it('refuses a buyer deciding on a sale draft in Work Center', () => {
    const { db, sales, buyer, restricted, acc } = team();
    const draft = createInvoiceTx(db, saleParams(sales, 1, false)).invoice;
    const decide = (actor: typeof acc, decision: 'approve' | 'reject') =>
      statusOf(() => decideApprovalTx(db, actor, { domainKind: 'draft_invoice', entityId: draft.id, decision, reason: 'مبلغ نادرست' }));
    expect(decide(buyer, 'approve')).toBe(403);
    expect(decide(buyer, 'reject')).toBe(403);
    expect(decide(restricted, 'reject')).toBe(403);
    expect(decide(acc, 'approve')).toBe('ok');
  });
});
