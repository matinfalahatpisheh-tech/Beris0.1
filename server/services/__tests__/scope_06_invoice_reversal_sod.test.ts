import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { addMember, lastAudit, makeTeamDb, saleParams, statusOf, type TeamActor } from '../../__tests__/helpers/teamFixture.ts';
import { confirmDraftInvoiceTx, createInvoiceTx, reverseConfirmedInvoiceTx } from '../invoiceLifecycleService.ts';

const HIGH = 1_000_000_000;

function team() {
  const db = makeTeamDb();
  return {
    db,
    owner: addMember(db, { id: 'u_owner', role: 'admin' }),
    acc: addMember(db, { id: 'u_acc', role: 'accountant', limitRial: HIGH }),
    acc2: addMember(db, { id: 'u_acc2', role: 'accountant', limitRial: HIGH }),
    sales: addMember(db, { id: 'u_sales', role: 'sales', limitRial: HIGH }),
  };
}
const reverse = (db: DatabaseSync, actor: TeamActor, invoiceId: string) =>
  statusOf(() => reverseConfirmedInvoiceTx(db, { actor, invoiceId, reason: 'اشتباه در ثبت' }));
/** A sale of `qty` million rial prepared by one person and posted by another. */
function posted(db: DatabaseSync, preparer: TeamActor, poster: TeamActor, qty: number): string {
  const draft = createInvoiceTx(db, saleParams(preparer, qty, false)).invoice;
  return confirmDraftInvoiceTx(db, { actor: poster, invoiceId: draft.id }).invoice.id;
}

describe('finding 2.6: a large invoice is not reversed by the person who prepared or posted it', () => {
  it('refuses the accountant who posted it and lets a second accountant do it', () => {
    const { db, acc, acc2, sales } = team();
    const big = posted(db, sales, acc, 60);
    expect(reverse(db, acc, big)).toBe(403);
    expect(reverse(db, acc2, big)).toBe('ok');
  });

  it('knows who posted an invoice of before this rule from the log', () => {
    const { db, acc, acc2, sales } = team();
    const old = posted(db, sales, acc, 60);
    const row = db.prepare('SELECT data_json AS j FROM invoices WHERE id = ?').get(old) as { j: string };
    const { confirmedBy: _dropped, ...asStoredBefore } = JSON.parse(row.j);
    db.prepare('UPDATE invoices SET data_json = ? WHERE id = ?').run(JSON.stringify(asStoredBefore), old);
    expect(reverse(db, acc, old)).toBe(403);
    expect(reverse(db, acc2, old)).toBe('ok');
  });

  it('refuses the accountant who prepared it', () => {
    const { db, acc, acc2, owner } = team();
    const big = posted(db, acc, owner, 60);
    expect(reverse(db, acc, big)).toBe(403);
    expect(reverse(db, acc2, big)).toBe('ok');
  });

  it('leaves small invoices alone', () => {
    const { db, acc, sales } = team();
    expect(reverse(db, acc, posted(db, sales, acc, 10))).toBe('ok');
  });

  it('lets the owner reverse their own and writes the exception in the log', () => {
    const { db, owner } = team();
    const own = createInvoiceTx(db, saleParams(owner, 60, true)).invoice;
    expect(reverse(db, owner, own.id)).toBe('ok');
    expect(JSON.parse(lastAudit(db).after_json ?? '{}').segregationOfDuties?.usedException).toBe(true);
  });
});
