import { expect, it } from 'vitest';
import { addMember, makeTeamDb, statusOf } from '../../__tests__/helpers/teamFixture.ts';
import { upsertUserPolicyTx } from '../osOperationsService.ts';

it('finding 12: the last active owner can be neither demoted nor deactivated', () => {
  const db = makeTeamDb();
  const owner = addMember(db, { id: 'u_owner', role: 'admin' });
  addMember(db, { id: 'u_old_owner', role: 'admin', active: false });
  addMember(db, { id: 'u_acc', role: 'accountant' });
  expect(statusOf(() => upsertUserPolicyTx(db, owner, 'u_owner', { role: 'accountant' }))).toBe(409);
  expect(statusOf(() => upsertUserPolicyTx(db, owner, 'u_owner', { active: false }))).toBe(409);
  expect(db.prepare("SELECT role FROM users WHERE id = 'u_owner'").get()).toEqual({ role: 'owner' });
  // Ordinary edits, and stepping down once somebody else owns the business, still work.
  expect(statusOf(() => upsertUserPolicyTx(db, owner, 'u_owner', { approvalLimitRial: 5 }))).toBe('ok');
  expect(statusOf(() => upsertUserPolicyTx(db, owner, 'u_acc', { role: 'admin' }))).toBe('ok');
  expect(statusOf(() => upsertUserPolicyTx(db, owner, 'u_owner', { role: 'accountant' }))).toBe('ok');
});
