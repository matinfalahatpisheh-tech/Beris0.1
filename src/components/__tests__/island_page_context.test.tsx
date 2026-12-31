// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getPermissionsForRole } from '../../navigation/navigationRegistry.ts';
import { BerisIsland, type BerisIslandProps } from '../island/BerisIsland.tsx';
import type { IslandPageContext } from '../island/pageContext.ts';
import { detectCommandIntent } from '../OsShellLayout.tsx';

const SALES: IslandPageContext = {
  id: 'business_space/sales',
  fact: { label: 'فروش ثبت‌شده', value: '۹۰۰٬۰۰۰ تومان', tone: 'neutral' },
  action: { label: 'فروش جدید', run: { type: 'create', kind: 'sale' } },
  placeholder: 'جست‌وجو در فروش…',
};

function renderIsland(overrides: Partial<BerisIslandProps> = {}) {
  const props: BerisIslandProps = {
    roleId: 'admin',
    navPermissions: getPermissionsForRole('admin'),
    onNavigate: vi.fn(),
    onAsk: vi.fn(),
    onCreateAction: vi.fn(),
    onToggleVoice: vi.fn(),
    onTriggerScanCamera: vi.fn(),
    onTriggerUploadFile: vi.fn(),
    classifyIntent: detectCommandIntent,
    ...overrides,
  };
  render(<BerisIsland {...props} />);
  return props;
}

describe('island page strip', () => {
  afterEach(cleanup);

  it('shows the page figure and runs the page action', () => {
    const props = renderIsland({ pageContext: SALES });
    const strip = screen.getByTestId('island-page-strip');
    expect(within(strip).getByText('فروش ثبت‌شده')).toBeTruthy();
    expect(within(strip).getByText('۹۰۰٬۰۰۰ تومان')).toBeTruthy();
    fireEvent.click(within(strip).getByRole('button', { name: 'فروش جدید' }));
    expect(props.onCreateAction).toHaveBeenCalledWith('sale');
  });

  it('names the part of the page in place of the figure, and goes back to the top from there', () => {
    const onBackToTop = vi.fn();
    renderIsland({ pageContext: { ...SALES, section: 'فهرست فاکتورها' }, onBackToTop });
    const strip = screen.getByTestId('island-page-strip');
    expect(within(strip).queryByText('۹۰۰٬۰۰۰ تومان')).toBeNull();
    fireEvent.click(within(strip).getByRole('button', { name: 'فهرست فاکتورها، بازگشت به بالای صفحه' }));
    expect(onBackToTop).toHaveBeenCalled();
    expect(within(strip).getByRole('button', { name: 'فروش جدید' })).toBeTruthy();
  });

  it('names the part of a page that has no figure or action of its own', () => {
    renderIsland({ pageContext: { id: 'system_admin/settings', section: 'دسترسی و امنیت' } });
    expect(within(screen.getByTestId('island-page-strip')).getByText('دسترسی و امنیت')).toBeTruthy();
  });

  it('sends a scan action to the camera', () => {
    const props = renderIsland({ pageContext: { id: 'work_center/ocr', action: { label: 'عکس فاکتور', run: { type: 'scan' } } } });
    fireEvent.click(screen.getByRole('button', { name: 'عکس فاکتور' }));
    expect(props.onTriggerScanCamera).toHaveBeenCalled();
  });

  it('scopes the search hint to the page', () => {
    renderIsland({ pageContext: SALES });
    expect((screen.getByRole('combobox') as HTMLInputElement).placeholder).toBe('جست‌وجو در فروش…');
  });

  it('steps aside while the island is open, and when there is no context', () => {
    renderIsland({ pageContext: SALES });
    fireEvent.keyDown(document.body, { key: '/' });
    expect(screen.queryByTestId('island-page-strip')).toBeNull();
    cleanup();
    renderIsland();
    expect(screen.queryByTestId('island-page-strip')).toBeNull();
  });

  it('runs the page action from the keyboard with Alt+N', () => {
    const props = renderIsland({ pageContext: SALES });
    fireEvent.keyDown(document.body, { key: 'n', code: 'KeyN', altKey: true });
    expect(props.onCreateAction).toHaveBeenCalledWith('sale');
  });

  it('leaves Alt+N alone on a page without an action', () => {
    const props = renderIsland({ pageContext: { id: 'intelligence', title: 'گزارش‌ها' } });
    fireEvent.keyDown(document.body, { key: 'n', code: 'KeyN', altKey: true });
    expect(props.onCreateAction).not.toHaveBeenCalled();
  });

  it('shows the shortcut beside the page action only where it is asked to', () => {
    renderIsland({ pageContext: SALES });
    const plain = screen.getByRole('button', { name: 'فروش جدید' });
    expect(plain.querySelector('kbd')).toBeNull();
    expect(plain.getAttribute('aria-keyshortcuts')).toBe('Alt+N');
    cleanup();

    renderIsland({ pageContext: SALES, showPageShortcut: true });
    const hinted = screen.getByRole('button', { name: 'فروش جدید' });
    expect(hinted.querySelector('kbd')?.textContent).toBe('Alt N');
  });

  it('reserves room for its layout height, not the height a press or spring is showing', () => {
    const layout = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(120);
    const painted = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ height: 116.4, width: 300, top: 0, left: 0, right: 300, bottom: 116.4, x: 0, y: 0, toJSON: () => ({}) });
    try {
      renderIsland({ pageContext: SALES });
      expect(document.documentElement.style.getPropertyValue('--island-clearance')).toContain('120px');
    } finally {
      layout.mockRestore();
      painted.mockRestore();
    }
  });

  it('keeps persistent tabs in the surface at desktop width and marks the anchor rail-less', () => {
    renderIsland({ mobileTabs: <nav aria-label="بخش‌های اصلی" />, tabsPersistent: true, noRail: true });
    const anchor = screen.getByTestId('beris-island-anchor');
    expect(anchor.className).toContain('island-anchor-no-rail');
    expect(within(anchor).getByRole('navigation', { name: 'بخش‌های اصلی' })).toBeTruthy();
    expect(anchor.querySelector('.island-tabs-persistent')).toBeTruthy();
  });
});
