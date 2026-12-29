// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// Light stubs for the heavy shell/home so App's session logic can be tested in isolation.
vi.mock('../OsShellLayout.tsx', () => ({
  OsShellLayout: (props: {
    businessName: string;
    onSwitchBusiness: (id: string) => void;
    onToggleLanguage: () => void;
  }) => (
    <div>
      <div data-testid="active-business">{props.businessName}</div>
      <button type="button" onClick={() => props.onSwitchBusiness('biz_b')}>switch-business</button>
      <button type="button" onClick={() => props.onToggleLanguage()}>mutate</button>
    </div>
  ),
}));
vi.mock('../TodayPulseView.tsx', () => ({ TodayPulseView: () => null }));

import App from '../../App.tsx';

function snapshot(id: string, name: string) {
  return {
    business: { id, name, tradeSegment: 'retail', demoUnlocked: true, settings: { language: 'fa', currencyDisplay: 'toman' } },
    businesses: [],
    users: [],
    parties: [],
    products: [],
    warehouses: [],
    batches: [],
    invoices: [],
    checks: [],
    journalEntries: [],
    reviewQueue: [],
    workPods: [],
    userPolicies: [],
    auditLogs: [],
    paymentPromises: [],
    messages: [],
  };
}

function json(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

const BUSINESSES = [{ id: 'biz_bahar', name: 'فروشگاه بهار' }, { id: 'biz_b', name: 'کسب‌وکار ب' }];

async function signIn() {
  fireEvent.change(await screen.findByLabelText('شماره موبایل یا ایمیل'), { target: { value: '0912' } });
  fireEvent.change(screen.getByLabelText('رمز عبور'), { target: { value: 'secret-1' } });
  fireEvent.click(screen.getByRole('button', { name: 'ورود' }));
}

const ownerA = { id: 'usr_a', businessId: 'biz_bahar', name: 'مدیر بهار', role: 'owner' };

describe('App session / offline-cache fallback', () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('shows an error with retry (not an endless skeleton or a foreign cache) when the server cannot be reached at start', async () => {
    // Legacy per-business cache from some earlier user on this device.
    localStorage.setItem('bahar_workspace_cache_v2_biz_bahar', JSON.stringify(snapshot('biz_bahar', 'کش قدیمی')));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/auth/businesses') throw new TypeError('Failed to fetch');
        return json({});
      })
    );

    render(<App />);

    expect((await screen.findByRole('alert')).textContent).toContain('Failed to fetch');
    expect(screen.getByRole('button', { name: 'تلاش دوباره' })).toBeTruthy();
    expect(screen.queryByText('کش قدیمی')).toBeNull();
  });

  it('keeps the current business when switching business fails (never shows business B with business A credentials)', async () => {
    localStorage.setItem(
      'bahar_workspace_cache_v3_biz_b_usr_b',
      JSON.stringify(snapshot('biz_b', 'کسب‌وکار ب'))
    );
    localStorage.setItem('bahar_workspace_cache_v2_biz_b', JSON.stringify(snapshot('biz_b', 'کسب‌وکار ب')));
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/auth/businesses') return json({ businesses: BUSINESSES });
      if (url === '/api/auth/login') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { businessId: string };
        if (body.businessId === 'biz_b') throw new TypeError('Failed to fetch');
        return json({ token: 'token_a', user: ownerA });
      }
      if (url === '/api/workspace') return json(snapshot('biz_bahar', 'فروشگاه بهار'));
      if (url === '/api/work-center/notifications') return json({ notifications: [] });
      return json({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    await signIn();
    expect((await screen.findByTestId('active-business')).textContent).toContain('فروشگاه بهار');

    fireEvent.click(screen.getByRole('button', { name: 'switch-business' }));
    await signIn();
    expect((await screen.findByRole('alert')).textContent).toContain('Failed to fetch');
    expect(fetchMock.mock.calls.some(([u, i]) => u === '/api/auth/login' && String(i?.body).includes('biz_b'))).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'بازگشت به فروشگاه بهار' }));
    // Still on business A after the failed switch.
    expect((await screen.findByTestId('active-business')).textContent).toContain('فروشگاه بهار');
    expect(screen.queryByText('کسب‌وکار ب')).toBeNull();
    expect(fetchMock.mock.calls.filter(([u]) => u === '/api/workspace')).toHaveLength(1);
  });

  it('coalesces refreshes requested while one is in flight and applies the newest snapshot', async () => {
    const resolvers: Array<(r: Response) => void> = [];
    const fetchMock = vi.fn((url: string) => {
      if (url === '/api/auth/businesses') return Promise.resolve(json({ businesses: BUSINESSES.slice(0, 1) }));
      if (url === '/api/auth/login') return Promise.resolve(json({ token: 'token_a', user: ownerA }));
      if (url === '/api/workspace') return new Promise<Response>((resolve) => resolvers.push(resolve));
      if (url === '/api/work-center/notifications') return Promise.resolve(json({ notifications: [] }));
      return Promise.resolve(json({ ok: true }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const workspaceCalls = () => fetchMock.mock.calls.filter(([u]) => u === '/api/workspace').length;

    render(<App />);
    await signIn();
    await waitFor(() => expect(resolvers).toHaveLength(1));
    resolvers[0](json(snapshot('biz_bahar', 'نسخه ۰')));
    expect((await screen.findByTestId('active-business')).textContent).toContain('نسخه ۰');

    // Three mutations in a row: one refresh in flight + exactly one coalesced follow-up.
    fireEvent.click(screen.getByRole('button', { name: 'mutate' }));
    await waitFor(() => expect(workspaceCalls()).toBe(2));
    fireEvent.click(screen.getByRole('button', { name: 'mutate' }));
    fireEvent.click(screen.getByRole('button', { name: 'mutate' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.filter(([u]) => u === '/api/settings')).toHaveLength(3)
    );
    expect(workspaceCalls()).toBe(2);

    resolvers[1](json(snapshot('biz_bahar', 'نسخه ۱')));
    await waitFor(() => expect(workspaceCalls()).toBe(3));
    resolvers[2](json(snapshot('biz_bahar', 'نسخه ۲')));
    await waitFor(() => expect(screen.getByTestId('active-business').textContent).toContain('نسخه ۲'));
    expect(workspaceCalls()).toBe(3);
  });
});
