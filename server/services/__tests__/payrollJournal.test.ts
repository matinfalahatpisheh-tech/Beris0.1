import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { JournalLine } from '../../../src/engine/types.ts';
import { addMember, BIZ, DAY, makeTeamDb, NOW } from '../../__tests__/helpers/teamFixture.ts';
import { createPayrollRunTx, transitionPayrollRunTx } from '../osOperationsService.ts';

function employee(db: DatabaseSync, id: string, baseSalaryRial: number, advancesRial: number) {
  db.prepare(`INSERT INTO employees (id, business_id, full_name, role_title, phone, base_salary_rial, advances_rial, hire_date_iso, status, created_at)
    VALUES (?, ?, ?, '', '', ?, ?, ?, 'active', ?)`).run(id, BIZ, id, baseSalaryRial, advancesRial, DAY, NOW);
}

function postPayroll(db: DatabaseSync): JournalLine[] {
  const owner = addMember(db, { id: 'u_owner', role: 'admin' });
  const runId = createPayrollRunTx(db, owner, { periodJalali: '1405/10' }).payrollRun.id;
  let lines: JournalLine[] = [];
  for (const nextStatus of ['accountant_review', 'approved', 'batch_paid', 'posted'] as const) {
    lines = transitionPayrollRunTx(db, owner, { runId, nextStatus }).journalEntry?.lines ?? [];
  }
  return lines;
}
const total = (lines: JournalLine[], code: string, side: 'debitRial' | 'creditRial') =>
  lines.filter((l) => l.accountCode === code).reduce((s, l) => s + l[side], 0);

describe('the payroll entry', () => {
  it('books the pay people earned as the cost, also when someone owes more than this month pays', () => {
    const db = makeTeamDb();
    employee(db, 'emp_1', 10_000_000, 0);
    // Owes 8,000,000 on a 5,000,000 salary: nothing is paid out, and only 5,000,000 can be held back.
    employee(db, 'emp_2', 5_000_000, 8_000_000);
    const lines = postPayroll(db);
    expect(total(lines, '6100', 'debitRial')).toBe(15_000_000);
    expect(total(lines, '1020', 'creditRial')).toBe(9_300_000);
    // Insurance comes first; what is left of the pay goes against the advance.
    expect(total(lines, '2100', 'creditRial')).toBe(700_000 + 350_000);
    expect(lines.reduce((s, l) => s + l.debitRial - l.creditRial, 0)).toBe(0);
    expect(lines.reduce((s, l) => s + l.creditRial, 0)).toBe(15_000_000);
  });

  it('is unchanged when every deduction fits in the pay', () => {
    const db = makeTeamDb();
    employee(db, 'emp_1', 10_000_000, 1_000_000);
    const lines = postPayroll(db);
    expect(total(lines, '6100', 'debitRial')).toBe(10_000_000);
    expect(total(lines, '1020', 'creditRial')).toBe(8_300_000);
    expect(total(lines, '2100', 'creditRial')).toBe(700_000);
    expect(lines.reduce((s, l) => s + l.creditRial, 0)).toBe(10_000_000);
  });
});
