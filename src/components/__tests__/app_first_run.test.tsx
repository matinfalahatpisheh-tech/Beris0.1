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
    // A new business is asked to describe itself first; the setup can be left for later.
    expect(await screen.findByRole('heading', { name: 'فروشگاه الف را معرفی کنید' })).toBeTruthy();
    expect(screen.queryByTestId('active-business')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'بعداً انجام می‌دهم' }));
    expect((await screen.findByTestId('active-business')).textContent).toBe('فروشگاه الف');
    expect(calls(mock, '/api/auth/demo-enter')).toHaveLength(0);
  });

  it('walks a new owner from a sentence about the business to a saved structure', async () => {
    const mock = serve([]);
    render(<App />);
    await screen.findByRole('heading', { name: 'ساخت کسب‌وکار' });
    type('نام کسب‌وکار', 'فروشگاه الف');
    type('نام مالک', 'مالک');
    type('شماره موبایل یا ایمیل', '09120000000');
    type('رمز عبور', 'right-1');
    fireEvent.click(screen.getByRole('button', { name: 'ساخت و ورود' }));
    await screen.findByRole('heading', { name: 'فروشگاه الف را معرفی کنید' });

    type('توضیح کسب‌وکار', 'سوپرمارکت دارم با یک انبار و ۲ کارمند');
    fireEvent.click(screen.getByRole('button', { name: 'ادامه' }));
    // What the sentence said is in the form; what it did not say is asked for.
    expect((screen.getByLabelText('صنف کسب‌وکار') as HTMLSelectElement).value).toBe('supermarket');
    expect(screen.getByText(/تعداد دفتر و شعبه/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'ادامه' }));
    expect((screen.getAllByLabelText('نام')[0] as HTMLInputElement).value).toBe('انبار ۱');
    fireEvent.click(screen.getByRole('button', { name: 'ادامه' }));
    const names = screen.getAllByLabelText('نام و نام خانوادگی');
    expect(names).toHaveLength(2);
    fireEvent.change(names[0], { target: { value: 'سارا' } });
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'انبار ۱' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'ادامه' }));
    fireEvent.click(screen.getByRole('button', { name: 'ثبت و ورود به برنامه' }));

    expect((await screen.findByTestId('active-business')).textContent).toBe('فروشگاه الف');
    const sent = JSON.parse(String(calls(mock, '/api/setup/structure')[0][1]!.body));
    expect(sent.offices.map((o: { name: string }) => o.name)).toEqual(['دفتر مرکزی']);
    expect(sent.warehouses).toHaveLength(1);
    // The person left without a name is not sent; the named one carries the warehouse link.
    expect(sent.people).toHaveLength(1);
    expect(sent.people[0].warehouseKeys).toEqual([sent.warehouses[0].key]);
    expect(JSON.parse(String(calls(mock, '/api/settings')[0][1]!.body)).trade.id).toBe('supermarket');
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
