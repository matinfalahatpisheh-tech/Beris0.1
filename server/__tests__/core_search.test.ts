import { describe, expect, it, vi } from 'vitest';

// No shared database: db.ts is stubbed and the scoped snapshot is replaced by a fixture.
vi.mock('../db.ts', () => ({ db: {} }));

const fixture = vi.hoisted(() => ({
  snapshot: {} as Record<string, unknown>,
}));

vi.mock('../services/workspaceScopeService.ts', () => ({
  getUserScopedWorkspaceSnapshot: () => fixture.snapshot,
}));

import { persianMatch, toAsciiDigits } from '../../src/engine/persian.ts';
import { createSearchMatcher, executeScopedGlobalSearch } from '../routes/search.ts';

const actor = { userId: 'u1', businessId: 'b1', name: 'x', role: 'owner' as const };

function referenceMatch(fields: Array<string | number | undefined | null>, query: string): boolean {
  const asciiQ = toAsciiDigits(query).toLowerCase().trim();
  for (const raw of fields) {
    if (raw === undefined || raw === null) continue;
    const str = String(raw);
    if (!str) continue;
    if (persianMatch(str, query)) return true;
    if (asciiQ && toAsciiDigits(str).toLowerCase().includes(asciiQ)) return true;
  }
  return false;
}

function party(id: string, name: string) {
  return { id, name, type: 'customer', phone: '', address: '', notes: '', nationalOrEconomicId: '' };
}

function makeSnapshot(parties: unknown[], invoices: unknown[] = []) {
  return {
    authContext: { isOwnerOrAdmin: true, permissions: [], scopes: { payrollAllowed: true } },
    parties,
    products: [],
    invoices,
    reviewQueue: [],
    workTasks: [],
    workPods: [],
    expenses: [],
    paymentPromises: [],
    checks: [],
    employees: [],
    auditLogs: [],
  };
}

describe('createSearchMatcher', () => {
  const cases: Array<[Array<string | number | undefined | null>, string]> = [
    [['علی رضایی'], 'رضایی'],
    [['علي رضايي'], 'علی'],
    [['نیم‌فاصله'], 'نیم فاصله'],
    [['نیم فاصله'], 'نیمفاصله'],
    [['۰۹۱۲۳۴۵۶۷۸۹'], '0912'],
    [['INV-1001'], 'inv-10'],
    [[undefined, null, '', 42], '42'],
    [['abc'], 'zzz'],
    [['abc'], '   '],
  ];
  for (const [fields, q] of cases) {
    it(`matches the persianMatch+ASCII reference for "${q}"`, () => {
      expect(createSearchMatcher(q)(fields)).toBe(referenceMatch(fields, q) || q.trim() === '');
    });
  }
});

describe('executeScopedGlobalSearch', () => {
  it('returns every match with exact totals when under the limit', () => {
    fixture.snapshot = makeSnapshot([party('p1', 'علی رضایی'), party('p2', 'مریم احمدی'), party('p3', 'رضا علوی')]);
    const res = executeScopedGlobalSearch({} as never, actor, { query: 'علی', limit: 10 });
    expect(res.results.map((r) => r.id)).toEqual(['cust_p1']);
    expect(res.total).toBe(1);
    expect(res.truncated).toBe(false);
    expect(res.countsByCategory).toEqual({ customers: 1 });
  });

  it('matches invoices through line descriptions only when header fields do not match', () => {
    const inv = (id: string, desc: string, number: string) => ({
      id,
      number,
      partyName: 'شرکت',
      issueDateIso: '2026-01-01',
      notes: '',
      status: 'confirmed',
      docKind: 'invoice',
      type: 'sale',
      grandTotalRial: 0,
      lines: [{ description: desc }],
    });
    fixture.snapshot = makeSnapshot([], [inv('i1', 'کابل شبکه', 'F-1'), inv('i2', 'موس', 'F-2')]);
    const res = executeScopedGlobalSearch({} as never, actor, { query: 'کابل', limit: 10 });
    expect(res.results.map((r) => r.id)).toEqual(['inv_i1']);
    const byNumber = executeScopedGlobalSearch({} as never, actor, { query: 'F-2', limit: 10 });
    expect(byNumber.results.map((r) => r.id)).toEqual(['inv_i2']);
  });

  it('keeps the first `limit` results in order and flags truncation when there are more', () => {
    const parties = Array.from({ length: 30 }, (_, i) => party(`p${i}`, `مشتری ${i}`));
    fixture.snapshot = makeSnapshot(parties);
    const res = executeScopedGlobalSearch({} as never, actor, { query: 'مشتری', limit: 5 });
    expect(res.results.map((r) => r.id)).toEqual(['cust_p0', 'cust_p1', 'cust_p2', 'cust_p3', 'cust_p4']);
    expect(res.truncated).toBe(true);
    expect(res.total).toBeGreaterThan(5);
  });
});
