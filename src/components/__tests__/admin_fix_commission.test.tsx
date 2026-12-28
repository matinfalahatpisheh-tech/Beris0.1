// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import { computeEmployeeCommissionRial, HrAndAssetsView } from '../HrAndAssetsView.tsx';

afterEach(cleanup);

const inv = (over: Record<string, unknown>) => ({
  id: 'i',
  type: 'sale',
  status: 'confirmed',
  grandTotalRial: 1_000_000,
  issueDateIso: '2026-03-25', // 1405/01/05
  createdBy: 'u1',
  ...over,
});

describe('payroll commission base', () => {
  it('uses only the linked salesperson, period and nets returns', () => {
    const invoices = [
      inv({ id: 'a' }),
      inv({ id: 'b', grandTotalRial: 500_000 }),
      inv({ id: 'c', createdBy: 'u2', grandTotalRial: 9_000_000 }), // other salesperson
      inv({ id: 'd', issueDateIso: '2026-01-01' }), // other period
      inv({ id: 'e', status: 'draft' }),
      inv({ id: 'f', type: 'sale_return', grandTotalRial: 100_000 }),
    ] as never;
    const rial = computeEmployeeCommissionRial({
      invoices,
      periodJalali: '1405/01',
      salespersonUserId: 'u1',
      ratePct: 2,
    });
    expect(rial).toBe(Math.round((1_000_000 + 500_000 - 100_000) * 0.02));
  });

  it('is zero when the employee is not linked to a user', () => {
    expect(
      computeEmployeeCommissionRial({
        invoices: [inv({})] as never,
        periodJalali: '1405/01',
        salespersonUserId: undefined,
        ratePct: 5,
      })
    ).toBe(0);
  });
});

describe('HrAndAssetsView employee form', () => {
  it('sends one request with an idempotency key on double submit', async () => {
    let resolveFetch: (v: Response) => void = () => {};
    const fetchMock = vi.fn(
      () => new Promise<Response>((resolve) => { resolveFetch = resolve; })
    );
    vi.stubGlobal('fetch', fetchMock);
    const workspace = {
      business: { settings: { enabledModules: ['hr_payroll'] } },
      employees: [],
      invoices: [],
      userPolicies: [],
      payrollRuns: [],
      fixedAssets: [],
      loans: [],
    } as never;
    render(
      <HrAndAssetsView workspace={workspace} token="t" onRefreshWorkspace={async () => {}} onToast={() => {}} />
    );
    fireEvent.change(screen.getByPlaceholderText('نام و نام خانوادگی'), { target: { value: 'x' } });
    const btn = screen.getByText('ثبت همکار', { selector: 'button' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBeTruthy();
    resolveFetch(new Response(JSON.stringify({ employee: { id: 'e9' } }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.unstubAllGlobals();
  });
});

describe('HrAndAssetsView payroll run', () => {
  it('does not give every sales employee the lifetime company sales as commission', async () => {
    const onCreatePayrollRun = vi.fn().mockResolvedValue(undefined);
    const workspace = {
      business: { settings: { enabledModules: ['hr_payroll'] } },
      employees: [{ id: 'e1', fullName: 'علی رضایی', roleTitle: 'فروشنده', phone: '', baseSalaryRial: 1, advancesRial: 0 }],
      invoices: [inv({ createdBy: 'u1' })],
      userPolicies: [{ userId: 'u1', fullName: 'علی رضایی', role: 'sales', commissionRatePct: 10 }],
      payrollRuns: [],
      fixedAssets: [],
      loans: [],
    } as never;
    render(
      <HrAndAssetsView
        workspace={workspace}
        token="t"
        onRefreshWorkspace={async () => {}}
        onToast={() => {}}
        onCreatePayrollRun={onCreatePayrollRun}
      />
    );
    fireEvent.click(screen.getByText('ایجاد لیست حقوق ماه'));
    await waitFor(() => expect(onCreatePayrollRun).toHaveBeenCalled());
    const adj = onCreatePayrollRun.mock.calls[0][1];
    expect(adj.e1.commissionRial).toBe(0);
  });
});
