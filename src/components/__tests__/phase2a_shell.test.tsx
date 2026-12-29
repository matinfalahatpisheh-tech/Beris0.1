// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import {
  getNavItemByRoute,
  getPermissionsForRole,
  getQuickCreateActionsForRole,
  getVisibleNavigationGroups,
  NAVIGATION_REGISTRY,
  resolveActiveNavItem,
} from '../../navigation/navigationRegistry.ts';
import { WorkspaceProvider } from '../../contexts/WorkspaceContext.tsx';
import { detectCommandIntent, OsShellLayout } from '../OsShellLayout.tsx';
import { BerisIsland } from '../island/BerisIsland.tsx';
import { ContextualPanel } from '../os/ContextualPanel.tsx';
import { I18nContext, buildI18nValue } from '../../i18n/index.tsx';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';

function makeMinimalWorkspace(demoUnlocked = false): WorkspaceSnapshot {
  return {
    business: {
      id: 'biz_test',
      name: 'بازرگانی تست',
      ownerName: 'مدیر تست',
      tradeSegment: 'general',
      createdAt: '2026-01-01',
      demoUnlocked,
      settings: {
        language: 'fa',
        currencyDisplay: 'toman',
        enabledModules: ['hr_payroll'],
      } as WorkspaceSnapshot['business']['settings'],
    },
    businesses: [
      {
        id: 'biz_test',
        name: 'بازرگانی تست',
        ownerName: 'مدیر تست',
        tradeSegment: 'general',
        createdAt: '2026-01-01',
        demoUnlocked,
        settings: { language: 'fa', currencyDisplay: 'toman' } as WorkspaceSnapshot['business']['settings'],
      },
    ],
    users: [],
    parties: [
      {
        id: 'p1',
        businessId: 'biz_test',
        name: 'شرکت بهار',
        type: 'customer',
        phone: '09121112233',
        notes: '',
        createdAt: '2026-01-01',
      } as WorkspaceSnapshot['parties'][number],
    ],
    products: [],
    warehouses: [
      { id: 'wh1', businessId: 'biz_test', name: 'انبار مرکزی', location: 'تهران' } as WorkspaceSnapshot['warehouses'][number],
      { id: 'wh2', businessId: 'biz_test', name: 'انبار غرب', location: 'کرج' } as WorkspaceSnapshot['warehouses'][number],
    ],
    batches: [],
    inventoryMovements: [],
    contracts: [],
    invoices: [],
    checks: [],
    expenses: [],
    journalEntries: [],
    reviewQueue: [],
    auditLogs: [],
    messages: [],
    aiMemories: [],
    automations: [],
    paymentPromises: [],
    employees: [],
    fixedAssets: [],
    loans: [],
  };
}

describe('Phase 2A: Production Shell, Registry, Context, Palette, Quick Create & Panel', () => {
  it('enforces unique IDs and routes in NAVIGATION_REGISTRY and resolves sub-pages', () => {
    const ids = new Set<string>();
    const routes = new Set<string>();
    for (const item of NAVIGATION_REGISTRY) {
      expect(ids.has(item.id)).toBe(false);
      expect(routes.has(item.route)).toBe(false);
      ids.add(item.id);
      routes.add(item.route);
    }

    expect(resolveActiveNavItem('work_center', 'approvals')?.id).toBe('wc_approvals');
    expect(resolveActiveNavItem('business_space', 'checks')?.id).toBe('biz_checks');
    expect(getNavItemByRoute('/finance/accountant')?.subTarget).toBe('accountant');
    expect(getNavItemByRoute('/unknown/route')).toBeUndefined();
  });

  it('filters navigation groups and Quick Create actions strictly by role permissions', () => {
    const warehouseGroups = getVisibleNavigationGroups('warehouse', []);
    const warehouseItemIds = warehouseGroups.flatMap((g) => g.items.map((i) => i.id));
    expect(warehouseItemIds).toContain('biz_inventory');
    expect(warehouseItemIds).not.toContain('biz_accountant');
    expect(warehouseItemIds).not.toContain('admin_policies');

    const warehouseQuick = getQuickCreateActionsForRole('warehouse').map((a) => a.kind);
    expect(warehouseQuick).toContain('product');
    expect(warehouseQuick).not.toContain('sale');
    expect(warehouseQuick).not.toContain('settlement');

    const adminQuick = getQuickCreateActionsForRole('admin').map((a) => a.kind);
    expect(adminQuick.length).toBe(7);
  });

  it('persists Sidebar collapse state, guards non-demo role switching, and opens Mobile Drawer', () => {
    window.localStorage.clear();
    const ws = makeMinimalWorkspace(false);
    const onSelectPillar = vi.fn();
    const onGoBack = vi.fn();

    const { unmount } = render(
      <WorkspaceProvider
        activeUser={{ id: 'u1', name: 'علی رضایی', role: 'owner' }}
        activeRoleId="admin"
        canSwitchDemoRole={false}
        activeOrganization={{ id: ws.business.id, name: ws.business.name, demoUnlocked: false }}
        warehouses={ws.warehouses}
        enabledModules={['hr_payroll']}
      >
        <OsShellLayout
          activePillar="business_space"
          activeSubTarget="checks"
          onSelectPillar={onSelectPillar}
          businessName={ws.business.name}
          businesses={ws.businesses}
          activeBusinessId={ws.business.id}
          onSwitchBusiness={() => {}}
          userName="علی رضایی"
          activeRoleId="admin"
          onSwitchRole={() => {}}
          shiftLabelFa="شیفت مجاز"
          isInShift={true}
          isOffline={false}
          pendingQueueCount={0}
          workflowBadgeCount={1}
          approvalBadgeCount={2}
          financeBadgeCount={3}
          darkMode={false}
          onToggleDarkMode={() => {}}
          commandInput=""
          onCommandInputChange={() => {}}
          onSubmitCommand={() => {}}
          commandBusy={false}
          isRecordingVoice={false}
          onToggleVoice={() => {}}
          onTriggerScanCamera={() => {}}
          onOpenCommandPalette={() => {}}
          onOpenQuickAdd={() => {}}
          primaryActionLabel="ایجاد جدید"
          canGoBack={true}
          onGoBack={onGoBack}
        >
          <div>محتوای صفحه</div>
        </OsShellLayout>
      </WorkspaceProvider>
    );

    // Non-demo tenant must NOT render role switcher dropdown
    expect(screen.queryByLabelText('تغییر میز کار نقش')).toBeNull();

    // Active sub-route breadcrumb & real warehouse selector appear
    expect(screen.getByText(/فضای کسب‌وکار \/ چک‌های صیادی/)).toBeTruthy();
    expect(screen.getByLabelText('انتخاب انبار فعال')).toBeTruthy();

    // Top header uses frosted surface with soft fade edge to soften scrolled content
    const headerEl = document.querySelector('header');
    expect(headerEl?.className).toContain('header-frosted');

    // Default per-role identity color is applied for admin (teal) with data-role attribute
    const rootShell = headerEl?.closest('[data-workspace="business_space"]');
    expect(rootShell?.getAttribute('data-role')).toBe('admin');
    expect(rootShell?.getAttribute('data-accent')).toBe('teal');

    // Back button is visible and invokes navigation callback
    fireEvent.click(screen.getByRole('button', { name: 'برگشت' }));
    expect(onGoBack).toHaveBeenCalledTimes(1);

    // Personalize sheet opens, switches to workspace auto (emerald), manual override (violet), and hides a section
    fireEvent.click(screen.getByRole('button', { name: 'شخصی‌سازی رنگ و بخش‌ها' }));
    fireEvent.click(screen.getByRole('button', { name: /بر اساس محیط کاری/ }));
    expect(rootShell?.getAttribute('data-accent')).toBe('emerald');
    fireEvent.click(screen.getByRole('button', { name: 'مخفی کردن بخش هوشمندی' }));
    expect(window.localStorage.getItem('beris.shell.prefs.biz_test.u1.admin')).toContain('"intelligence"');
    fireEvent.click(screen.getByRole('button', { name: /بنفش تخصصی/ }));
    expect(rootShell?.getAttribute('data-accent')).toBe('violet');
    fireEvent.click(screen.getByRole('button', { name: 'انجام شد' }));

    // Collapse sidebar and verify preference persists in localStorage
    fireEvent.click(screen.getByRole('button', { name: 'جمع کردن منو' }));
    const saved = window.localStorage.getItem('beris.shell.prefs.biz_test.u1.admin');
    expect(saved).toContain('"sidebarCollapsed":true');

    // Mobile drawer is a focused field menu, not the full professional module directory.
    fireEvent.click(screen.getByRole('button', { name: 'باز کردن منوی ناوبری' }));
    expect(screen.getByRole('navigation', { name: 'منوی عملیات سریع' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'منوی کامل موبایل' })).toBeNull();
    expect(screen.getByText('فقط مسیرهای اصلی و مجاز نقش شما در موبایل نمایش داده می‌شود.')).toBeTruthy();

    unmount();

    // Re-mounting restores collapsed state from localStorage
    render(
      <WorkspaceProvider
        activeUser={{ id: 'u1', name: 'علی رضایی', role: 'owner' }}
        activeRoleId="admin"
        canSwitchDemoRole={false}
        activeOrganization={{ id: ws.business.id, name: ws.business.name, demoUnlocked: false }}
        warehouses={ws.warehouses}
        enabledModules={['hr_payroll']}
      >
        <OsShellLayout
          activePillar="home"
          onSelectPillar={onSelectPillar}
          businessName={ws.business.name}
          businesses={ws.businesses}
          activeBusinessId={ws.business.id}
          onSwitchBusiness={() => {}}
          userName="علی رضایی"
          activeRoleId="admin"
          onSwitchRole={() => {}}
          shiftLabelFa="شیفت مجاز"
          isInShift={true}
          isOffline={false}
          pendingQueueCount={0}
          workflowBadgeCount={0}
          financeBadgeCount={0}
          darkMode={false}
          onToggleDarkMode={() => {}}
          commandInput=""
          onCommandInputChange={() => {}}
          onSubmitCommand={() => {}}
          commandBusy={false}
          isRecordingVoice={false}
          onToggleVoice={() => {}}
          onTriggerScanCamera={() => {}}
          onOpenCommandPalette={() => {}}
          onOpenQuickAdd={() => {}}
          primaryActionLabel="ایجاد جدید"
        >
          <div>خانه</div>
        </OsShellLayout>
      </WorkspaceProvider>
    );
    expect(screen.getByRole('button', { name: 'باز کردن منو' })).toBeTruthy();
  });

  it('names the island action for the list on screen: a new service on the services tab', () => {
    window.localStorage.clear();
    const ws = makeMinimalWorkspace(false);
    const shell = (catalogueShows: 'goods' | 'services') => (
      <WorkspaceProvider
        activeUser={{ id: 'u1', name: 'علی رضایی', role: 'owner' }}
        activeRoleId="admin"
        canSwitchDemoRole={false}
        activeOrganization={{ id: ws.business.id, name: ws.business.name, demoUnlocked: false }}
        warehouses={ws.warehouses}
        enabledModules={['services']}
      >
        <OsShellLayout
          activePillar="business_space"
          activeSubTarget="inventory"
          catalogueShows={catalogueShows}
          onSelectPillar={() => {}}
          businessName={ws.business.name}
          businesses={ws.businesses}
          activeBusinessId={ws.business.id}
          onSwitchBusiness={() => {}}
          userName="علی رضایی"
          activeRoleId="admin"
          onSwitchRole={() => {}}
          shiftLabelFa="شیفت مجاز"
          isInShift={true}
          isOffline={false}
          pendingQueueCount={0}
          workflowBadgeCount={0}
          financeBadgeCount={0}
          darkMode={false}
          onToggleDarkMode={() => {}}
          commandInput=""
          onCommandInputChange={() => {}}
          onSubmitCommand={() => {}}
          commandBusy={false}
          isRecordingVoice={false}
          onToggleVoice={() => {}}
          onTriggerScanCamera={() => {}}
          onOpenCommandPalette={() => {}}
          onOpenQuickAdd={() => {}}
          primaryActionLabel="ایجاد جدید"
        >
          <div>فهرست</div>
        </OsShellLayout>
      </WorkspaceProvider>
    );
    const { rerender } = render(shell('goods'));
    expect(screen.getByRole('button', { name: /کالای جدید/ })).toBeTruthy();
    rerender(shell('services'));
    expect(screen.getByRole('button', { name: /خدمت جدید/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /کالای جدید/ })).toBeNull();
  });

  // The Ctrl+K palette became the island's open state (same registry + permissions).
  it('Island (Ctrl+K) separates Pages and Actions, navigates with the keyboard and never writes policy directly', () => {
    // This file has no afterEach cleanup; unmount earlier shells so only one island listens for Ctrl+K.
    cleanup();
    const onNavigate = vi.fn();
    const onAsk = vi.fn();
    const onOpenSearchResult = vi.fn();

    render(
      <I18nContext.Provider value={buildI18nValue('fa', 'toman')}>
        <BerisIsland
          roleId="admin"
          navPermissions={getPermissionsForRole('admin')}
          onNavigate={onNavigate}
          onAsk={onAsk}
          onOpenSearchResult={onOpenSearchResult}
          classifyIntent={detectCommandIntent}
        />
      </I18nContext.Provider>
    );

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const dialog = screen.getByRole('dialog');
    const input = within(dialog).getByRole('combobox');
    fireEvent.change(input, { target: { value: 'چک' } });
    expect(within(dialog).getByText('صفحه‌ها')).toBeTruthy();
    expect(within(dialog).getByText('کارها')).toBeTruthy();

    // Typing a policy command offers only "ask Beris" (a reviewed draft), never a direct apply.
    fireEvent.change(input, { target: { value: 'سقف تایید سارا را ۵ میلیون کن' } });
    expect(screen.queryByText('اعمال سیاست دسترسی')).toBeNull();
    expect(within(dialog).getAllByRole('option')[0].textContent).toContain('از بریس بپرس');

    // Escape closes cleanly without submitting anything
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onAsk).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  // Quick create (Ctrl+N) became the island's create grid, filtered by role permissions.
  it('Island create grid filters options by role and supports Escape closing', () => {
    cleanup();
    const onCreateAction = vi.fn();
    render(
      <I18nContext.Provider value={buildI18nValue('fa', 'toman')}>
        <BerisIsland
          roleId="warehouse"
          navPermissions={getPermissionsForRole('warehouse')}
          onNavigate={vi.fn()}
          onAsk={vi.fn()}
          onCreateAction={onCreateAction}
        />
      </I18nContext.Provider>
    );

    fireEvent.keyDown(window, { key: 'n', ctrlKey: true });
    const grid = screen.getByRole('listbox', { name: 'کارهای قابل انجام' });
    expect(within(grid).getByText('تعریف کالای جدید')).toBeTruthy();
    expect(within(grid).queryByText('فاکتور فروش')).toBeNull();

    fireEvent.click(within(grid).getByText('تعریف کالای جدید'));
    expect(onCreateAction).toHaveBeenCalledWith('product');

    fireEvent.keyDown(window, { key: 'n', ctrlKey: true });
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('ContextualPanel handles Escape, suspended modal guard, and expand toggle', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <I18nContext.Provider value={buildI18nValue('fa', 'toman')}>
        <ContextualPanel open={true} title="جزئیات پرونده" onClose={onClose} suspended={true}>
          <div>محتوای جزئیات</div>
        </ContextualPanel>
      </I18nContext.Provider>
    );

    // When suspended behind a modal, Escape must NOT close the panel underneath
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    // When active, expand toggle switches label and Escape closes panel
    rerender(
      <I18nContext.Provider value={buildI18nValue('fa', 'toman')}>
        <ContextualPanel open={true} title="جزئیات پرونده" onClose={onClose} suspended={false}>
          <div>محتوای جزئیات</div>
        </ContextualPanel>
      </I18nContext.Provider>
    );
    const expandBtn = screen.getByRole('button', { name: 'گسترش عرض پنل' });
    fireEvent.click(expandBtn);
    expect(screen.getByRole('button', { name: 'بازگرداندن عرض پنل' })).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
