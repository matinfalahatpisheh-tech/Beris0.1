// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { UserPolicy } from '../../engine/osContracts.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { AccountantView } from '../AccountantView.tsx';
import { HrAndAssetsView } from '../HrAndAssetsView.tsx';
import { PolicyManagerView } from '../PolicyManagerView.tsx';
import { ProductCatalogView } from '../ProductCatalogView.tsx';
import { UserPoliciesPanel } from '../UserPoliciesPanel.tsx';
import { WorkPodBoardView } from '../WorkPodBoardView.tsx';
import { appSnapshot, jsonResponse } from './appTestKit.tsx';

const REFUSED = 'سرور نپذیرفت';
const refuse = () => vi.fn(async () => Promise.reject(new Error(REFUSED)));
const workspaceWith = (over: Record<string, unknown> = {}) => appSnapshot(over) as unknown as WorkspaceSnapshot;
const alertSays = async (text = REFUSED) =>
  waitFor(() => expect(screen.getAllByRole('alert').some((el) => el.textContent?.includes(text))).toBe(true));

const policy = {
  userId: 'u1',
  fullName: 'علی',
  role: 'sales',
  active: true,
  shift: { daysOfWeek: [0, 1], startTime: '08:00', endTime: '17:00', timezone: 'Asia/Tehran' },
  approvalLimitRial: 20_000_000,
  allowedWarehouseIds: [],
  allowedCustomerGroupIds: [],
  canOverrideAfterHours: false,
} as unknown as UserPolicy;

beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({}))));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a refused save says so', () => {
  it('accountant link: creating and revoking', async () => {
    const share = { id: 's1', token: 'x', label: 'حسابدار', expiresAt: '2999-01-01', revoked: false, createdAt: '2026-01-01' };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST' || init?.method === 'DELETE') return jsonResponse({ error: `${REFUSED} ${init.method}` }, 403);
        if (url === '/api/accounting/inventory-position') return jsonResponse({ gapRial: 0, quantityMismatches: [] });
        return jsonResponse({ missing: [], shares: [share] });
      })
    );
    render(<AccountantView workspace={workspaceWith()} token="t" onUpdatePeriodLock={vi.fn(async () => {})} />);
    fireEvent.click(screen.getByRole('button', { name: /اشتراک/ }));
    fireEvent.click(screen.getByRole('button', { name: /ساخت لینک گزارش/ }));
    await alertSays(`${REFUSED} POST`);
    fireEvent.click(await screen.findByRole('button', { name: 'لغو دسترسی' }));
    await alertSays(`${REFUSED} DELETE`);
  });

  it('a colleague’s access policy', async () => {
    render(<UserPoliciesPanel policies={[policy]} onSavePolicy={refuse()} />);
    fireEvent.submit(screen.getByDisplayValue('08:00').closest('form')!);
    await alertSays();
  });

  it('a policy written in words, whose text stays for another try', async () => {
    render(<PolicyManagerView policies={[policy]} onSavePolicy={refuse()} />);
    const box = screen.getByPlaceholderText(/آقای رضایی/) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'سقف تایید فروشنده را ۵ میلیون تومان کن' } });
    fireEvent.click(screen.getByRole('button', { name: 'تأیید و اعمال سیاست' }));
    await alertSays();
    expect(box.value).toContain('۵ میلیون');
  });

  it('a supplier link', async () => {
    render(
      <ProductCatalogView
        workspace={workspaceWith({
          products: [{ id: 'prd_1', name: 'چای', sku: 'S', unit: 'بسته', unitPriceRial: 10, costPriceRial: 8, stockQty: 5, minStockThreshold: 1 }],
          parties: [{ id: 'sup_1', name: 'پخش البرز', type: 'supplier' }],
        })}
        searchQuery=""
        initialSelectedProductId="prd_1"
        onOrderRestock={vi.fn()}
        onAddProduct={vi.fn()}
        onEditProduct={vi.fn()}
        onAdjustStock={vi.fn(async () => {})}
        onGenerateLowStockDraft={vi.fn(async () => {})}
        onSaveSupplierLink={refuse()}
        onDeleteSupplierLink={vi.fn(async () => {})}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'ثبت تأمین‌کننده' }));
    await alertSays();
  });

  it('a step in a shared room', async () => {
    const item = {
      id: 'h1', podId: 'pod_1', kind: 'task', titleFa: 'تحویل کالا', stage: 'needs_review', createdByUserId: 'usr_1',
      assignedToUserId: 'usr_1', trace: { sourceType: 'manual', sourceId: 'x' }, createdAtIso: '2026-12-01T00:00:00.000Z',
    };
    render(
      <WorkPodBoardView
        workspace={workspaceWith({
          workPods: [{ id: 'pod_1', nameFa: 'فروش و انبار', memberUserIds: ['usr_1'], allowedKinds: ['task'], items: [item], pinnedNotes: [] }],
          podHandoffs: [item],
        })}
        activeRoleId="admin"
        onUploadPhoto={vi.fn(async () => {})}
        onVerifyOcrFields={vi.fn(async () => {})}
        onHandoffOcrToPod={vi.fn(async () => {})}
        onCreatePod={vi.fn(async () => {})}
        onCreateHandoff={vi.fn(async () => {})}
        onTransitionHandoff={refuse()}
        onAddPodNote={refuse()}
        onOpenDetailedOcr={vi.fn()}
        onInspectTrace={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /تحویل به انبار/ }));
    await alertSays();
    // And a note that was refused is not thrown away.
    const note = screen.getByPlaceholderText(/یادداشت کوتاه/) as HTMLInputElement;
    fireEvent.change(note, { target: { value: 'هماهنگ شد' } });
    fireEvent.click(screen.getByRole('button', { name: 'ثبت یادداشت' }));
    await alertSays();
    expect(note.value).toBe('هماهنگ شد');
  });
});

describe('payroll', () => {
  const employee = { id: 'e1', fullName: 'سارا', roleTitle: 'فروشنده', baseSalaryRial: 10_000_000, advancesRial: 0 };
  const hr = (over: Partial<Parameters<typeof HrAndAssetsView>[0]>) => (
    <HrAndAssetsView
      workspace={workspaceWith({ enabledModules: ['hr_payroll'], employees: [employee] })}
      token="t"
      onRefreshWorkspace={vi.fn(async () => {})}
      onToast={vi.fn()}
      {...over}
    />
  );

  it('says when the month’s list could not be made', async () => {
    const onToast = vi.fn();
    render(hr({ onToast, onCreatePayrollRun: refuse() }));
    fireEvent.click(screen.getByRole('button', { name: 'ایجاد لیست حقوق ماه' }));
    await waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.stringContaining(REFUSED)));
  });

  it('says a colleague was saved even when the page could not be refreshed', async () => {
    const onToast = vi.fn();
    render(hr({ onToast, onRefreshWorkspace: refuse() }));
    const name = screen.getAllByRole('textbox')[0];
    fireEvent.change(name, { target: { value: 'رضا' } });
    fireEvent.submit(name.closest('form')!);
    await waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.stringMatching(/پرونده همکار ثبت شد.*تازه نشد/)));
  });
});
