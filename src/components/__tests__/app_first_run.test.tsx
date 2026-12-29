// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../OsShellLayout.tsx', () => ({
  OsShellLayout: (props: { businessName: string; onSwitchBusiness: (id: string) => void }) => (
    <div>
      <div data-testid="active-business">{props.businessName}</div>
      <button type="button" onClick={() => props.onSwitchBusiness('biz_b')}>switch-business</button>
    </div>
  ),
}));
vi.mock('../TodayPulseView.tsx', () => ({ TodayPulseView: () => null }));

import App from '../../App.tsx';

function json(body: unknown, status = 200) {
  return {
    ok: status < 300, status, headers: { get: () => 'application/json' },
    json: async () => body, text: async () => JSON.stringify(body),
  } as unknown as Response;
}
const snapshot = (id: string, name: string) => ({
  business: { id, name, tradeSegment: 'x', demoUnlocked: false, settings: { language: 'fa', currencyDisplay: 'toman' } },
  businesses: [], users: [], parties: [], products: [], warehouses: [], batches: [], invoices: [], checks: [],
  journalEntries: [], reviewQueue: [], workPods: [], userPolicies: [], auditLogs: [], paymentPromises: [], messages: [],
});
const A = { id: 'biz_a', name: 'فروشگاه الف', tradeSegment: 'x', demoUnlocked: false };
const B = { id: 'biz_b', name: 'فروشگاه ب', tradeSegment: 'x', demoUnlocked: false };

function serve(businesses: unknown[]) {
  const mock = vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url === '/api/auth/businesses') return json({ businesses });
    if (url === '/api/auth/login') {
      if (body.password !== 'right') return json({ error: 'نام کاربری یا رمز عبور اشتباه است.' }, 401);
      return json({ token: `t_${body.businessId}`, user: { id: 'u', businessId: body.businessId, name: 'مالک', role: 'owner' } });
    }
    if (url === '/api/auth/register-business')
      return json({ token: 't_biz_a', user: { id: 'u', businessId: 'biz_a', name: body.ownerName, role: 'owner' } });
    if (url === '/api/workspace') {
      const auth = (init?.headers as Record<string, string>).Authorization;
      return json(auth.includes('biz_b') ? snapshot('biz_b', B.name) : snapshot('biz_a', A.name));
    }
    if (url === '/api/work-center/notifications') return json({ notifications: [] });
    return json({});
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}
const calls = (mock: ReturnType<typeof serve>, url: string) => mock.mock.calls.filter(([u]) => u === url);
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('opening the app', () => {
  beforeEach(() => { localStorage.clear(); window.history.replaceState({}, '', '/'); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('leads to business registration when there is no business, with no demo entry', async () => {
    const mock = serve([]);
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'ساخت کسب‌وکار' })).toBeTruthy();
    expect(screen.queryByText(/نمونه|دمو/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'ورود به کسب‌وکار موجود' })).toBeNull();

    type('نام کسب‌وکار', 'فروشگاه الف');
    type('نام مالک', 'مالک');
    type('شماره موبایل یا ایمیل', '09120000000');
    type('رمز عبور', 'right-1');
    fireEvent.click(screen.getByRole('button', { name: 'ساخت و ورود' }));
    expect((await screen.findByTestId('active-business')).textContent).toBe('فروشگاه الف');
    expect(calls(mock, '/api/auth/demo-enter')).toHaveLength(0);
  });

  it('asks for the password of the only business and says when it is wrong', async () => {
    serve([A]);
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'ورود به فروشگاه الف' })).toBeTruthy();
    expect(screen.queryByText(/نمونه|دمو/)).toBeNull();
    type('شماره موبایل یا ایمیل', '09120000000');
    type('رمز عبور', 'wrong');
    fireEvent.click(screen.getByRole('button', { name: 'ورود' }));
    expect((await screen.findByRole('alert')).textContent).toContain('اشتباه');
    type('رمز عبور', 'right');
    fireEvent.click(screen.getByRole('button', { name: 'ورود' }));
    expect((await screen.findByTestId('active-business')).textContent).toBe('فروشگاه الف');
  });

  it('lets the person choose between several businesses', async () => {
    const mock = serve([A, B]);
    render(<App />);
    fireEvent.change(await screen.findByLabelText('کسب‌وکار'), { target: { value: 'biz_b' } });
    type('شماره موبایل یا ایمیل', '09120000000');
    type('رمز عبور', 'right');
    fireEvent.click(screen.getByRole('button', { name: 'ورود' }));
    expect((await screen.findByTestId('active-business')).textContent).toBe('فروشگاه ب');
    expect(String(calls(mock, '/api/auth/login')[0][1]?.body)).toContain('biz_b');
  });

  it('asks for the password when switching business, and can go back to the open one', async () => {
    serve([A, B]);
    render(<App />);
    await screen.findByLabelText('کسب‌وکار');
    type('شماره موبایل یا ایمیل', '09120000000');
    type('رمز عبور', 'right');
    fireEvent.click(screen.getByRole('button', { name: 'ورود' }));
    await screen.findByTestId('active-business');

    fireEvent.click(screen.getByRole('button', { name: 'switch-business' }));
    await waitFor(() => expect((screen.getByLabelText('کسب‌وکار') as HTMLSelectElement).value).toBe('biz_b'));
    fireEvent.click(screen.getByRole('button', { name: 'بازگشت به فروشگاه الف' }));
    expect((await screen.findByTestId('active-business')).textContent).toBe('فروشگاه الف');
  });
});
