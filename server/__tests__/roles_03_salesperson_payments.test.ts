import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildEffectivePermissionContext } from '../../src/engine/authorization.ts';
import type { RoleId } from '../../src/engine/osContracts.ts';
import { roleIdToUserRole } from '../../src/engine/policies.ts';
import { getPermissionsForRole, mapEffectiveAuthToNavPermissions } from '../../src/navigation/navigationRegistry.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';
import { createMixedSettlementTx, getSettlementOverview } from '../services/settlementService.ts';
import { addMember, DAY, makeTeamDb, statusOf } from './helpers/teamFixture.ts';

describe('finding 3: money-out documents need the finance permissions', () => {
  let srv: LiveServer;
  let sales: string;
  let acc: string;
  let owner: string;
  beforeAll(async () => {
    srv = await startLiveServer([
      { id: 'u_owner', role: 'admin' },
      { id: 'u_sales', role: 'sales' },
      { id: 'u_acc', role: 'accountant', limitRial: 1_000_000_000, secondApproverRial: 500_000_000 },
    ]);
    [owner, sales, acc] = [await srv.login('u_owner'), await srv.login('u_sales'), await srv.login('u_acc')];
  }, 60_000);
  afterAll(() => srv?.stop());

  const pay = (amountRial: number, direction = 'pay') => ({ partyId: 'pty_sup', direction, channel: 'bank', amountRial, dateIso: DAY });
  const check = (direction: string, amountRial = 1_000_000) => ({
    direction, partyId: 'pty_sup', sayadId: '1234567890123456', serialNumber: '1', bankName: 'ملت', amountRial, issueDateIso: DAY, dueDateIso: DAY,
  });
  const expense = (amountRial: number) => ({ title: 'اجاره', amountRial, dateIso: DAY });

  it('refuses a salesperson and writes nothing to the ledger', async () => {
    const before = (srv.db.prepare("SELECT COUNT(*) c FROM journal_entries WHERE business_id = 'biz_team'").get() as { c: number }).c;
    expect((await srv.call(sales, 'POST', '/api/settlements', pay(1_000_000))).status).toBe(403);
    expect((await srv.call(sales, 'POST', '/api/settlements', pay(1_000_000, 'receive'))).status).toBe(403);
    expect((await srv.call(sales, 'POST', '/api/checks', check('payable'))).status).toBe(403);
    expect((await srv.call(sales, 'POST', '/api/checks/any/status', { nextStatus: 'cleared' })).status).toBe(403);
    expect((await srv.call(sales, 'POST', '/api/expenses', expense(1_000_000))).status).toBe(403);
    const after = (srv.db.prepare("SELECT COUNT(*) c FROM journal_entries WHERE business_id = 'biz_team'").get() as { c: number }).c;
    expect(after).toBe(before);
  });

  it('lets the accountant record them up to the policy ceiling only', async () => {
    expect((await srv.call(acc, 'POST', '/api/settlements', pay(1_000_000))).status).toBe(200);
    expect((await srv.call(acc, 'POST', '/api/expenses', expense(1_000_000))).status).toBe(200);
    // Above the second-approver threshold the accountant would be approving alone.
    expect((await srv.call(acc, 'POST', '/api/settlements', pay(600_000_000))).status).toBe(403);
    expect((await srv.call(acc, 'POST', '/api/checks', check('payable', 2_000_000_000))).status).toBe(403);
    expect((await srv.call(acc, 'POST', '/api/expenses', expense(2_000_000_000))).status).toBe(403);
  });

  it('never blocks the owner by amount', async () => {
    expect((await srv.call(owner, 'POST', '/api/settlements', pay(200_000_000_000))).status).toBe(200);
  });

  it('gives the client the same buttons whichever permission map it reads', () => {
    const roles: RoleId[] = ['admin', 'accountant', 'sales', 'buyer', 'warehouse', 'hr', 'medical_plugin', 'restricted'];
    for (const role of roles) {
      const ctx = buildEffectivePermissionContext({
        userId: 'u', businessId: 'b', baseUserRole: roleIdToUserRole(role), effectiveRoleId: role,
      });
      expect([...getPermissionsForRole(role)].sort(), role).toEqual([...mapEffectiveAuthToNavPermissions(ctx)].sort());
    }
    expect(getPermissionsForRole('sales').has('create_settlement')).toBe(false);
    expect(getPermissionsForRole('sales').has('create_check')).toBe(false);
  });
});

describe('finding 3: the mixed settlement service holds the same line without its route', () => {
  it('refuses a salesperson and an amount above the ceiling', () => {
    const db = makeTeamDb();
    const sales = addMember(db, { id: 'u_sales', role: 'sales' });
    const acc = addMember(db, { id: 'u_acc', role: 'accountant', limitRial: 100 });
    const params = { direction: 'pay' as const, partyId: 'pty_sup', instruments: [{ kind: 'cash' as const, amountRial: 500 }] };
    expect(statusOf(() => createMixedSettlementTx(db, sales, params))).toBe(403);
    expect(statusOf(() => createMixedSettlementTx(db, acc, params))).toBe(403);
    expect(statusOf(() => getSettlementOverview(db, sales))).toBe('ok');
  });
});
