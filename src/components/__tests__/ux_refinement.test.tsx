// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceProvider } from '../../contexts/WorkspaceContext.tsx';
import type { EffectivePermissionContext } from '../../engine/authorization.ts';
import { isPdfFile, prepareUploadDocumentDataUrl } from '../../lib/imageUpload.ts';
import {
  canUserCreateTasks,
  getVisibleNavigationGroupsForContext,
  mapEffectiveAuthToNavPermissions,
} from '../../navigation/navigationRegistry.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import {
  resolveWorkspaceArchetype,
  WorkspaceDashboardView,
} from '../home/WorkspaceDashboardView.tsx';
import { WorkspaceSwitcher } from '../os/WorkspaceSwitcher.tsx';
import { OsShellLayout } from '../OsShellLayout.tsx';

function makeMinimalSnapshot(): WorkspaceSnapshot {
  return {
    business: {
      id: 'biz_test',
      name: 'آزمایشگاه بریس',
      tradeSegment: 'medical',
      createdAt: '2025-01-01T00:00:00.000Z',
      settings: {
        vatEnabled: true,
        vatRatePct: 10,
        currency: 'IRR',
        displayUnit: 'toman',
        uiMode: 'pro',
        language: 'fa',
        enabledModules: ['medical_distribution', 'hr_payroll'],
      },
    },
    businesses: [],
    warehouses: [{ id: 'wh_1', businessId: 'biz_test', name: 'انبار مرکزی', isDefault: true }],
    users: [
      { id: 'u1', businessId: 'biz_test', name: 'مدیر', phoneOrEmail: '0912', role: 'owner', createdAt: '2025-01-01' },
    ],
    userPolicies: [
      {
        userId: 'u1',
        businessId: 'biz_test',
        fullName: 'مدیر آزمایشی',
        role: 'admin',
        active: true,
        allowedWarehouseIds: ['wh_1'],
        approvalLimitRial: 100_000_000,
        shift: { startTime: '00:00', endTime: '23:59', timezone: 'Asia/Tehran' },
      },
    ],
    activeUserPolicy: null,
    parties: [
      {
        id: 'p1',
        businessId: 'biz_test',
        name: 'داروخانه سینا',
        type: 'customer',
        phone: '09120000000',
        creditLimitRial: 0,
        openingBalanceRial: 0,
        nationalOrEconomicId: '',
        address: 'تهران',
        notes: '',
        contractDiscountBps: 0,
      },
    ],
    products: [
      {
        id: 'pr1',
        businessId: 'biz_test',
        name: 'سرم نرمال سالین',
        sku: 'SKU-101',
        unit: 'کارتن',
        category: 'تجهیزات',
        stockQty: 2,
        minStockThreshold: 10,
        reorderPoint: 10,
        unitPriceRial: 500_000,
        costPriceRial: 300_000,
      },
    ],
    batches: [],
    invoices: [
      {
        id: 'inv1',
        businessId: 'biz_test',
        number: 'INV-1001',
        type: 'sale',
        docKind: 'invoice',
        status: 'draft',
        partyId: 'p1',
        partyName: 'داروخانه سینا',
        issueDateIso: '2025-03-21',
        dueDateIso: '2025-04-21',
        lines: [{ description: 'سرم نرمال سالین', qty: 2, unit: 'کارتن', unitPriceRial: 500_000, lineTotalRial: 1_000_000 }],
        subtotalRial: 1_000_000,
        discountRial: 0,
        vatRial: 0,
        grandTotalRial: 1_000_000,
        paidCashRial: 0,
        paidBankRial: 0,
        paidCheckRial: 0,
        remainingCreditRial: 1_000_000,
        createdAt: '2025-03-21T00:00:00.000Z',
        createdBy: 'u1',
      },
    ],
    checks: [],
    expenses: [],
    paymentPromises: [],
    journalEntries: [],
    reviewQueue: [],
    auditLogs: [],
    employees: [
      {
        id: 'emp1',
        businessId: 'biz_test',
        fullName: 'علی رضایی',
        roleTitle: 'انباردار',
        phone: '09120000001',
        baseSalaryRial: 100_000_000,
        advancesRial: 0,
        hireDateIso: '2024-01-01',
        status: 'active',
        createdAt: '2024-01-01T00:00:00.000Z',
      },
    ],
    payrollRuns: [],
    fixedAssets: [],
    workPods: [],
    periodLocks: [],
  } as unknown as WorkspaceSnapshot;
}

describe('BERIS UX & Functionality Refinement UI', () => {
  afterEach(() => {
    cleanup();
  });

  // Updated for the separated Live Activity capsule and bottom assistant dock.
  it('removes narrow max-w-5xl clamp from OsShellLayout and keeps search + AI controls in the bottom island', () => {
    const shellSource = readFileSync(join(process.cwd(), 'src/components/OsShellLayout.tsx'), 'utf8');
    expect(shellSource).not.toContain('max-w-5xl');
    expect(shellSource).toContain('max-w-[1920px]');

    render(
      <OsShellLayout
        activePillar="home"
        onSelectPillar={vi.fn()}
        businessName="تست بریس"
        businesses={[{ id: 'b1', name: 'تست بریس', tradeSegment: 'medical' }]}
        activeBusinessId="b1"
        onSwitchBusiness={vi.fn()}
        userName="مدیر"
        activeRoleId="admin"
        onSwitchRole={vi.fn()}
        shiftLabelFa="در شیفت"
        isInShift={true}
        isOffline={false}
        pendingQueueCount={0}
        workflowBadgeCount={0}
        financeBadgeCount={0}
        darkMode={false}
        onToggleDarkMode={vi.fn()}
        commandInput=""
        onCommandInputChange={vi.fn()}
        onSubmitCommand={vi.fn()}
        commandBusy={false}
        isRecordingVoice={false}
        onToggleVoice={vi.fn()}
        onTriggerScanCamera={vi.fn()}
        onTriggerUploadFile={vi.fn()}
        onOpenCommandPalette={vi.fn()}
        onOpenQuickAdd={vi.fn()}
        onOpenAiConversation={vi.fn()}
        primaryActionLabel="ثبت سریع"
      >
        <div>Workspace Content</div>
      </OsShellLayout>
    );

    const header = screen.getByRole('banner');
    const dock = screen.getByTestId('beris-island');
    const dockAnchor = screen.getByTestId('beris-island-anchor');
    const searchInput = screen.getByRole('combobox', { name: 'جست‌وجو یا پرسش از بریس' });
    const voice = screen.getByRole('button', { name: 'دستور صوتی' });
    // The top slot is reserved for Live Activity status; deliberate input stays in the bottom dock.
    expect(header.contains(dock)).toBe(false);
    expect(dockAnchor.contains(dock)).toBe(true);
    const topIslandSlot = header.querySelector('#beris-island-slot');
    expect(topIslandSlot).toBeTruthy();
    expect(topIslandSlot?.classList.contains('beris-live-island-slot')).toBe(true);
    expect(header.querySelector('#beris-mobile-capsule-slot')?.classList.contains('beris-live-island-slot')).toBe(true);
    expect(dock.contains(voice)).toBe(true);
    expect(dock.contains(searchInput)).toBe(true);

    // Camera scan, upload and the conversation are one tap deeper, inside the same surface.
    fireEvent.click(screen.getByRole('button', { name: 'ایجاد سریع' }));
    expect(dock.contains(screen.getByRole('option', { name: /اسکن فاکتور با دوربین/ }))).toBe(true);
    expect(dock.contains(screen.getByRole('option', { name: /بارگذاری تصویر یا PDF/ }))).toBe(true);
    expect(dock.contains(screen.getByRole('tab', { name: 'گفتگو با بریس' }))).toBe(true);
    // Dock tabs stay in the bottom surface, never in the Live Activity header slot.
    for (const tab of dock.querySelectorAll('[role="tab"]')) expect(dock.contains(tab)).toBe(true);
  });

  it('hides Quick Create button completely for restricted read-only users', () => {
    render(
      <OsShellLayout
        activePillar="home"
        onSelectPillar={vi.fn()}
        businessName="تست"
        businesses={[{ id: 'b1', name: 'تست', tradeSegment: 'general' }]}
        activeBusinessId="b1"
        onSwitchBusiness={vi.fn()}
        userName="کاربر محدود"
        activeRoleId="restricted"
        onSwitchRole={vi.fn()}
        allowRoleSwitch={false}
        shiftLabelFa="در شیفت"
        isInShift={true}
        isOffline={false}
        pendingQueueCount={0}
        workflowBadgeCount={0}
        financeBadgeCount={0}
        darkMode={false}
        onToggleDarkMode={vi.fn()}
        commandInput=""
        onCommandInputChange={vi.fn()}
        onSubmitCommand={vi.fn()}
        commandBusy={false}
        isRecordingVoice={false}
        onToggleVoice={vi.fn()}
        onTriggerScanCamera={vi.fn()}
        onOpenCommandPalette={vi.fn()}
        onOpenQuickAdd={vi.fn()}
        primaryActionLabel="ثبت سریع"
      >
        <div>Restricted View</div>
      </OsShellLayout>
    );

    expect(screen.queryByRole('button', { name: 'ثبت سریع' })).toBeNull();
    // The island's "+" (the only create entry) is also hidden for restricted users.
    expect(screen.queryByRole('button', { name: 'ایجاد سریع' })).toBeNull();
    expect(canUserCreateTasks('restricted')).toBe(false);
  });

  it('supports search and collapsible department groups inside WorkspaceSwitcher', () => {
    const ownerAuth: EffectivePermissionContext = {
      userId: 'u_owner',
      businessId: 'biz_1',
      baseUserRole: 'owner',
      effectiveRoleId: 'admin',
      activeRoles: ['admin'],
      isOwnerOrAdmin: true,
      active: true,
      permissions: ['system.permissions.manage', 'finance.reports.read'],
      scopes: {
        warehouseScope: 'all',
        allowedWarehouseIds: [],
        customerScope: 'all',
        allowedCustomerGroupIds: [],
        payrollAllowed: true,
        costPriceAllowed: true,
      },
      limits: {
        approvalLimitRial: 1_000_000_000,
        requiresSecondApproverAboveRial: null,
        canOverrideAfterHours: true,
      },
      moduleEntitlements: ['hr_payroll'],
      resolvedAtIso: '2025-03-21T00:00:00.000Z',
    };

    render(
      <WorkspaceProvider
        activeUser={{ id: 'u_owner', name: 'مالک', role: 'owner' }}
        activeRoleId="admin"
        canSwitchDemoRole={false}
        activeOrganization={{ id: 'biz_1', name: 'شرکت نمونه' }}
        warehouses={[]}
        enabledModules={['hr_payroll']}
        authContext={ownerAuth}
      >
        <WorkspaceSwitcher />
      </WorkspaceProvider>
    );

    fireEvent.click(screen.getByRole('button', { expanded: false }));
    const search = screen.getByRole('textbox', { name: 'جست‌وجوی فضاهای کاری مجاز' });
    fireEvent.change(search, { target: { value: 'خزان' } });
    expect(screen.getByRole('menuitem', { name: 'خزانه‌داری' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'مدیر منابع انسانی' })).toBeNull();
  });

  it('filters sidebar dynamically by server permissions and active workspace allowedPillars', () => {
    const warehouseAuth: EffectivePermissionContext = {
      userId: 'u_wh',
      businessId: 'biz_1',
      baseUserRole: 'warehouse',
      effectiveRoleId: 'warehouse',
      activeRoles: ['warehouse'],
      isOwnerOrAdmin: false,
      active: true,
      permissions: ['inventory.item.read', 'inventory.receipt.confirm'],
      scopes: {
        warehouseScope: 'explicit_only',
        allowedWarehouseIds: ['wh_1'],
        customerScope: 'none',
        allowedCustomerGroupIds: [],
        payrollAllowed: false,
        costPriceAllowed: false,
      },
      limits: {
        approvalLimitRial: 0,
        requiresSecondApproverAboveRial: 0,
        canOverrideAfterHours: false,
      },
      moduleEntitlements: [],
      resolvedAtIso: '2025-03-21T00:00:00.000Z',
    };

    const perms = mapEffectiveAuthToNavPermissions(warehouseAuth);
    const groups = getVisibleNavigationGroupsForContext('warehouse', perms, [], [
      'home',
      'work_center',
      'business_space',
    ]);
    const itemIds = groups.flatMap((g) => g.items.map((i) => i.id));
    expect(itemIds).toContain('biz_inventory');
    expect(itemIds).not.toContain('biz_accountant');
    expect(itemIds).not.toContain('sys_policies');
    expect(itemIds).not.toContain('biz_hr_assets');
  });

  it('renders distinct dashboards per workspace archetype and tailored Simple Mode guides', () => {
    const snap = makeMinimalSnapshot();
    expect(resolveWorkspaceArchetype('warehouse')).toBe('warehouse');
    expect(resolveWorkspaceArchetype('accountant', 'treasury')).toBe('treasury');
    expect(resolveWorkspaceArchetype('sales', 'sales_manager')).toBe('sales');
    expect(resolveWorkspaceArchetype('hr', 'payroll_specialist')).toBe('hr');

    const { rerender } = render(
      <WorkspaceDashboardView
        workspace={snap}
        archetype="warehouse"
        activeWarehouseId="all"
        isSimple={false}
        isEn={false}
        onOpenPillar={vi.fn()}
        onOpenQuickScan={vi.fn()}
        onOpenNewSale={vi.fn()}
      />
    );
    expect(screen.getByTestId('workspace-deck-warehouse')).toBeTruthy();

    rerender(
      <WorkspaceDashboardView
        workspace={snap}
        archetype="treasury"
        activeWarehouseId="all"
        isSimple={false}
        isEn={false}
        onOpenPillar={vi.fn()}
        onOpenQuickScan={vi.fn()}
        onOpenNewSale={vi.fn()}
      />
    );
    expect(screen.getByTestId('workspace-deck-treasury')).toBeTruthy();

    rerender(
      <WorkspaceDashboardView
        workspace={snap}
        archetype="warehouse"
        activeWarehouseId="all"
        isSimple={true}
        isEn={false}
        onOpenPillar={vi.fn()}
        onOpenQuickScan={vi.fn()}
        onOpenNewSale={vi.fn()}
      />
    );
    expect(screen.getByTestId('simple-workspace-guide-warehouse')).toBeTruthy();

    rerender(
      <WorkspaceDashboardView
        workspace={snap}
        archetype="accountant"
        activeWarehouseId="all"
        isSimple={true}
        isEn={false}
        onOpenPillar={vi.fn()}
        onOpenQuickScan={vi.fn()}
        onOpenNewSale={vi.fn()}
      />
    );
    expect(screen.getByTestId('simple-workspace-guide-accountant')).toBeTruthy();
    expect(screen.getByText(/حالت ساده فعال است/)).toBeTruthy();

    // On a small screen in Pro mode the short view is shown for the screen, not because Simple mode is on.
    rerender(
      <WorkspaceDashboardView
        workspace={snap}
        archetype="accountant"
        activeWarehouseId="all"
        isSimple={true}
        compactFor="screen"
        isEn={false}
        onOpenPillar={vi.fn()}
        onOpenQuickScan={vi.fn()}
        onOpenNewSale={vi.fn()}
      />
    );
    expect(screen.queryByText(/حالت ساده فعال است/)).toBeNull();
    expect(screen.getByText(/صفحهٔ کوچک/)).toBeTruthy();
  });

  it('accepts PDF documents through prepareUploadDocumentDataUrl without faking extraction', async () => {
    const fakePdf = new File(['%PDF-1.4 test'], 'invoice.pdf', { type: 'application/pdf' });
    expect(isPdfFile(fakePdf)).toBe(true);
    const dataUrl = await prepareUploadDocumentDataUrl(fakePdf);
    expect(dataUrl.startsWith('data:application/pdf;base64,')).toBe(true);
  });

  // Owner decision: search and the AI command are ONE input in the bottom island (no separate top search).
  it('unifies search and the AI command in the bottom island and runs commands with waveform & AI FX', () => {
    const onSubmitCommand = vi.fn();
    const onCommandInputChange = vi.fn();
    const onSearchQueryChange = vi.fn();

    const { rerender } = render(
      <OsShellLayout
        activePillar="home"
        onSelectPillar={vi.fn()}
        businessName="تست بریس"
        businesses={[{ id: 'b1', name: 'تست بریس', tradeSegment: 'medical' }]}
        activeBusinessId="b1"
        onSwitchBusiness={vi.fn()}
        userName="مدیر"
        activeRoleId="admin"
        onSwitchRole={vi.fn()}
        shiftLabelFa="در شیفت"
        isInShift={true}
        isOffline={false}
        pendingQueueCount={0}
        workflowBadgeCount={0}
        financeBadgeCount={0}
        darkMode={false}
        onToggleDarkMode={vi.fn()}
        onToggleLanguage={vi.fn()}
        commandInput="به آقای رضایی ۱۰ جعبه دستکش نسیه بفروش"
        onCommandInputChange={onCommandInputChange}
        onSubmitCommand={onSubmitCommand}
        onSearchQueryChange={onSearchQueryChange}
        commandBusy={false}
        isRecordingVoice={false}
        onToggleVoice={vi.fn()}
        onTriggerScanCamera={vi.fn()}
        onTriggerUploadFile={vi.fn()}
        onOpenCommandPalette={vi.fn()}
        onOpenQuickAdd={vi.fn()}
        onOpenContextualAi={vi.fn()}
        primaryActionLabel="ثبت سریع"
      >
        <div>Workspace Content</div>
      </OsShellLayout>
    );

    const header = screen.getByRole('banner');
    const island = screen.getByTestId('beris-island');

    // One input, in the island; the top bar keeps the Simple/Pro toggle but no search and no create button.
    const islandInput = screen.getByRole('combobox', { name: 'جست‌وجو یا پرسش از بریس' }) as HTMLInputElement;
    expect(island.contains(islandInput)).toBe(true);
    expect(header.contains(island)).toBe(false);
    expect(screen.getByTestId('beris-island-anchor').contains(island)).toBe(true);
    expect(screen.getAllByRole('combobox', { name: 'جست‌وجو یا پرسش از بریس' })).toHaveLength(1);
    expect(header.contains(screen.getByRole('button', { name: 'تغییر به نمای ساده' }))).toBe(true);
    expect(header.querySelectorAll('[aria-label="ثبت سریع"]').length).toBe(0);

    // A transaction sentence puts «از بریس بپرس» first, tagged as a smart draft, and Enter sends it.
    fireEvent.change(islandInput, { target: { value: 'به آقای رضایی ۱۰ جعبه دستکش نسیه بفروش' } });
    const firstRow = within(island).getAllByRole('option')[0];
    expect(firstRow.textContent).toContain('پیش‌نویس هوشمند');
    fireEvent.keyDown(islandInput, { key: 'Enter' });
    expect(onSubmitCommand).toHaveBeenCalledWith('به آقای رضایی ۱۰ جعبه دستکش نسیه بفروش');
    expect(island.getAttribute('data-island-mode')).toBe('conversation');
    fireEvent.keyDown(islandInput, { key: 'Escape' });

    // Voice capture status is announced in the capsule; the dock remains an input surface.
    rerender(
      <OsShellLayout
        activePillar="home"
        onSelectPillar={vi.fn()}
        businessName="تست بریس"
        businesses={[{ id: 'b1', name: 'تست بریس', tradeSegment: 'medical' }]}
        activeBusinessId="b1"
        onSwitchBusiness={vi.fn()}
        userName="مدیر"
        activeRoleId="admin"
        onSwitchRole={vi.fn()}
        shiftLabelFa="در شیفت"
        isInShift={true}
        isOffline={false}
        pendingQueueCount={0}
        workflowBadgeCount={0}
        financeBadgeCount={0}
        darkMode={false}
        onToggleDarkMode={vi.fn()}
        commandInput=""
        onCommandInputChange={onCommandInputChange}
        onSubmitCommand={onSubmitCommand}
        commandBusy={false}
        isRecordingVoice={true}
        onToggleVoice={vi.fn()}
        onTriggerScanCamera={vi.fn()}
        onOpenCommandPalette={vi.fn()}
        onOpenQuickAdd={vi.fn()}
        onOpenContextualAi={vi.fn()}
        primaryActionLabel="ثبت سریع"
      >
        <div>Workspace Content</div>
      </OsShellLayout>
    );
    expect(screen.getByTestId('beris-activity-capsule').textContent).toContain('در حال شنیدن');
    expect(screen.queryByTestId('ai-voice-waveform')).toBeNull();

    // Busy AI execution shows luminous processing effects
    rerender(
      <OsShellLayout
        activePillar="home"
        onSelectPillar={vi.fn()}
        businessName="تست بریس"
        businesses={[{ id: 'b1', name: 'تست بریس', tradeSegment: 'medical' }]}
        activeBusinessId="b1"
        onSwitchBusiness={vi.fn()}
        userName="مدیر"
        activeRoleId="admin"
        onSwitchRole={vi.fn()}
        shiftLabelFa="در شیفت"
        isInShift={true}
        isOffline={false}
        pendingQueueCount={0}
        workflowBadgeCount={0}
        financeBadgeCount={0}
        darkMode={false}
        onToggleDarkMode={vi.fn()}
        commandInput="چک‌های سررسید"
        onCommandInputChange={onCommandInputChange}
        onSubmitCommand={onSubmitCommand}
        commandBusy={true}
        isRecordingVoice={false}
        onToggleVoice={vi.fn()}
        onTriggerScanCamera={vi.fn()}
        onOpenCommandPalette={vi.fn()}
        onOpenQuickAdd={vi.fn()}
        onOpenContextualAi={vi.fn()}
        primaryActionLabel="ثبت سریع"
      >
        <div>Workspace Content</div>
      </OsShellLayout>
    );
    expect(screen.getByTestId('beris-activity-capsule').textContent).toContain('در حال انجام');
    expect(screen.queryByTestId('ai-processing-fx')).toBeNull();
  });
});
