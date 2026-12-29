import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { RoleId } from '../../../src/engine/osContracts.ts';
import { addMember, BIZ, makeTeamDb, saleParams } from '../../__tests__/helpers/teamFixture.ts';
import { insertAuditLogRow } from '../../db.ts';
import { createInvoiceTx } from '../invoiceLifecycleService.ts';
import { listWorkActivity, listWorkApprovals } from '../workCenterService.ts';

const log = (db: DatabaseSync, targetType: string, summary: string, userId = 'u_owner', action = 'ثبت') =>
  insertAuditLogRow(db, { businessId: BIZ, userId, userName: 'مالک', userRole: 'owner', action, targetType, targetId: `t_${targetType}`, summary });

function setup(payroll = false) {
  const db = makeTeamDb();
  const owner = addMember(db, { id: 'u_owner', role: 'admin' });
  log(db, 'employee', 'مریم رضایی، پایه 45٬000٬000 تومان');
  log(db, 'payroll_run', 'لیست دی');
  log(db, 'invoice', 'فاکتور F-1');
  log(db, 'user_policy', 'سقف تأیید');
  log(db, 'journal', 'سند دستی');
  createInvoiceTx(db, saleParams(owner, 5, false));
  const seen = (role: RoleId) => {
    const actor = addMember(db, { id: `u_${role}`, role, payroll });
    return { actor, types: new Set(listWorkActivity(db, actor).map((e) => e.entityType)), approvals: listWorkApprovals(db, actor) };
  };
  return { db, owner, seen };
}

describe('finding 6: activity and approval lists show only what the role may see', () => {
  it('hides employee and other people\'s records from roles without that access', () => {
    for (const role of ['restricted', 'sales', 'buyer', 'medical_plugin'] as RoleId[]) {
      expect([...setup().seen(role).types], role).toEqual([]);
    }
  });

  it('hides employee, payroll and policy records from an accountant without payroll access only', () => {
    const without = setup().seen('accountant').types;
    expect([without.has('employee'), without.has('payroll_run'), without.has('user_policy'), without.has('invoice')]).toEqual([false, false, false, true]);
    const withPayroll = setup(true).seen('accountant').types;
    expect([withPayroll.has('employee'), withPayroll.has('payroll_run')]).toEqual([true, true]);
  });

  it('shows HR payroll and employee records but no finance records', () => {
    const { types } = setup().seen('hr');
    expect([types.has('employee'), types.has('payroll_run'), types.has('invoice'), types.has('journal')]).toEqual([true, true, false, false]);
  });

  it('keeps the owner\'s view complete', () => {
    const { db, owner } = setup();
    expect(new Set(listWorkActivity(db, owner).map((e) => e.entityType)).size).toBeGreaterThanOrEqual(5);
  });

  it('lists draft invoice amounts only for people who work with that document', () => {
    const { db, seen } = setup();
    const drafts = (role: RoleId) => seen(role).approvals.filter((a) => a.domainKind === 'draft_invoice').length;
    expect([drafts('restricted'), drafts('medical_plugin'), drafts('buyer'), drafts('accountant')]).toEqual([0, 0, 0, 1]);
    const sales = seen('sales');
    // The draft belongs to this salesperson's own customer: visible, but not theirs to approve.
    expect(sales.approvals.filter((a) => a.domainKind === 'draft_invoice').map((a) => a.canApprove)).toEqual([false]);
    db.prepare("UPDATE invoices SET party_id = 'pty_other', data_json = json_set(data_json, '$.partyId', 'pty_other')").run();
    expect(listWorkApprovals(db, sales.actor).filter((a) => a.domainKind === 'draft_invoice')).toEqual([]);
  });
});
