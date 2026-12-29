import { useEffect, type ReactNode } from 'react';
import { vi } from 'vitest';

/** Shared stand-ins for tests that drive the real App: a light shell, a snapshot and a fake server. */
export function ShellStub(props: {
  activePillar: string;
  activeSubTarget?: string;
  darkMode: boolean;
  onSelectPillar: (pillar: string, subTarget?: string) => void;
  onToggleDarkMode: () => void;
  onSubmitCommand: (text: string) => void;
  liveActivity?: { message: string } | null;
  children?: ReactNode;
}) {
  const go = (pillar: string, subTarget?: string) => (
    <button type="button" onClick={() => props.onSelectPillar(pillar, subTarget)}>{`go:${pillar}/${subTarget}`}</button>
  );
  return (
    <div>
      <div data-testid="place">{`${props.activePillar}/${props.activeSubTarget ?? ''}`}</div>
      <div data-testid="toast">{props.liveActivity?.message ?? ''}</div>
      {go('business_space', 'hr_assets')}
      {go('system_admin', 'enterprise')}
      {go('work_center', 'inbox')}
      {go('business_space', 'parties')}
      <button type="button" onClick={props.onToggleDarkMode}>toggle-dark</button>
      <button type="button" onClick={() => props.onSubmitCommand('فروش')}>command</button>
      <main>{props.children}</main>
    </div>
  );
}

const OWNER = { id: 'usr_1', businessId: 'biz_1', name: 'مالک', role: 'owner' };

/** Stands in for the sign-in screen: the owner is signed in as soon as it appears. */
export function AuthGateStub(props: { onSignedIn: (token: string, user: typeof OWNER) => Promise<void> | void }) {
  const { onSignedIn } = props;
  useEffect(() => {
    void onSignedIn('tok', OWNER);
    // Once, when the gate opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

export function appSnapshot(over: { users?: unknown[]; enabledModules?: string[]; [key: string]: unknown } = {}) {
  const { enabledModules = [], ...rest } = over;
  return {
    business: {
      id: 'biz_1',
      name: 'فروشگاه نمونه',
      tradeSegment: 'retail',
      demoUnlocked: true,
      settings: { language: 'fa', currencyDisplay: 'toman', enabledModules },
    },
    businesses: [],
    users: [{ id: 'usr_1', businessId: 'biz_1', name: 'مالک', role: 'owner' }],
    parties: [],
    products: [],
    warehouses: [],
    batches: [],
    invoices: [],
    checks: [],
    expenses: [],
    journalEntries: [],
    inventoryMovements: [],
    reviewQueue: [],
    workPods: [],
    userPolicies: [],
    auditLogs: [],
    paymentPromises: [],
    messages: [],
    employees: [],
    fixedAssets: [],
    loans: [],
    payrollRuns: [],
    ...rest,
  };
}

export function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

/** Signs the owner in and answers the workspace; `extra` answers anything else first. */
export function stubAppServer(
  workspace: unknown,
  extra?: (url: string, init?: RequestInit) => unknown
) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const special = extra?.(url, init);
    if (special !== undefined) return jsonResponse(special);
    if (url === '/api/auth/businesses') return jsonResponse({ businesses: [{ id: 'biz_1', name: 'فروشگاه نمونه' }] });
    if (url === '/api/workspace') return jsonResponse(workspace);
    if (url === '/api/work-center/notifications') return jsonResponse({ notifications: [] });
    return jsonResponse({});
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
