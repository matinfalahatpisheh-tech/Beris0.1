// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getPermissionsForRole } from '../../navigation/navigationRegistry.ts';
import { BerisIsland, type BerisIslandProps } from '../island/BerisIsland.tsx';
import { requestIslandOpen } from '../island/islandModel.ts';
import { detectCommandIntent, OsShellLayout } from '../OsShellLayout.tsx';
import { consumeNewTaskRequest } from '../workcenter/newTaskRequest.ts';

const INPUT_LABEL = 'جست‌وجو یا پرسش از بریس';
const INBOX_LABEL = 'اعلان‌ها و موارد نیازمند توجه';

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

const island = () => screen.getByTestId('beris-island');
const mode = () => island().getAttribute('data-island-mode');

describe('Island: the resting pill carries every tool', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('shows microphone, camera, upload, history, the create grid and send in the pill', () => {
    const props = renderIsland();
    const pill = island();
    expect(within(pill).getByRole('button', { name: 'دستور صوتی' })).toBeTruthy();
    expect(within(pill).getByRole('button', { name: 'ایجاد سریع' })).toBeTruthy();
    expect(within(pill).getByRole('button', { name: 'ارسال به بریس' })).toBeTruthy();

    fireEvent.click(within(pill).getByRole('button', { name: 'اسکن با دوربین' }));
    expect(props.onTriggerScanCamera).toHaveBeenCalledTimes(1);
    fireEvent.click(within(pill).getByRole('button', { name: 'بارگذاری فایل' }));
    expect(props.onTriggerUploadFile).toHaveBeenCalledTimes(1);
    expect(mode()).toBe('idle');

    fireEvent.click(within(pill).getByRole('button', { name: 'گفتگوهای قبلی با بریس' }));
    expect(mode()).toBe('conversation');
  });

  it('leaves out the camera and upload buttons when the shell gives no handler for them', () => {
    renderIsland({ onTriggerScanCamera: undefined, onTriggerUploadFile: undefined });
    expect(screen.queryByRole('button', { name: 'اسکن با دوربین' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'بارگذاری فایل' })).toBeNull();
  });

  it('keeps the inbox button beside the pill even when nothing is waiting', () => {
    renderIsland({ approvalCount: 0, notificationCount: 0 });
    const inbox = screen.getByRole('button', { name: INBOX_LABEL });
    // Beside the pill, not inside it.
    expect(island().contains(inbox)).toBe(false);
    expect(screen.getByTestId('beris-island-anchor').contains(inbox)).toBe(true);
    expect(inbox.textContent).toBe('');
    fireEvent.click(inbox);
    expect(mode()).toBe('attention');
  });

  it('shows the waiting count on the inbox button', () => {
    renderIsland({ approvalCount: 4, notificationCount: 2 });
    expect(screen.getByRole('button', { name: INBOX_LABEL }).textContent).toContain('۶');
  });

  it('puts the inbox button inside the surface when the tab bar is part of it', () => {
    renderIsland({ mobileTabs: <nav aria-label="بخش‌های اصلی" />, tabsPersistent: true, noRail: true });
    expect(island().contains(screen.getByRole('button', { name: INBOX_LABEL }))).toBe(true);
    // The tab bar would disappear with the island, so there is no collapse button.
    expect(screen.queryByRole('button', { name: 'جمع کردن نوار بریس' })).toBeNull();
  });

  it('send asks Beris with the typed text, and opens the conversation when the field is empty', () => {
    const props = renderIsland();
    fireEvent.click(screen.getByRole('button', { name: 'ارسال به بریس' }));
    expect(mode()).toBe('conversation');
    expect(props.onAsk).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByRole('combobox', { name: INPUT_LABEL }), { key: 'Escape' });
    expect(mode()).toBe('idle');
    fireEvent.change(screen.getByRole('combobox', { name: INPUT_LABEL }), { target: { value: 'بدهی مشتری‌ها چقدر است؟' } });
    expect(mode()).toBe('open-search');
    fireEvent.click(screen.getByRole('button', { name: 'ارسال به بریس' }));
    expect(props.onAsk).toHaveBeenCalledWith('بدهی مشتری‌ها چقدر است؟');
    expect(mode()).toBe('conversation');
  });

  it('collapses on its own button and stays collapsed until it is clicked', () => {
    renderIsland({ approvalCount: 3 });
    fireEvent.click(screen.getByRole('button', { name: 'جمع کردن نوار بریس' }));
    expect(island().getAttribute('data-minimized')).toBe('true');
    expect(screen.queryByRole('combobox')).toBeNull();

    // Moving the pointer near the bottom edge brings back a scroll-collapsed island, not this one.
    act(() => {
      const move = new Event('pointermove');
      Object.defineProperty(move, 'clientY', { value: window.innerHeight - 10 });
      window.dispatchEvent(move);
    });
    expect(island().getAttribute('data-minimized')).toBe('true');

    const mini = screen.getByRole('button', { name: 'باز کردن نوار بریس' });
    expect(mini.textContent).toContain('۳');
    fireEvent.click(mini);
    expect(island().getAttribute('data-minimized')).toBe('false');
    expect(mode()).toBe('idle');
    expect(screen.getByRole('combobox', { name: INPUT_LABEL })).toBeTruthy();
  });

  it('opens on request from elsewhere in the shell', () => {
    renderIsland();
    act(() => requestIslandOpen('open-search'));
    expect(mode()).toBe('open-search');
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: INPUT_LABEL }));
    act(() => requestIslandOpen('attention'));
    expect(mode()).toBe('attention');
  });
});

describe('Header: new task, search and the icon group', () => {
  afterEach(() => {
    cleanup();
    consumeNewTaskRequest();
  });

  function renderShell(overrides: Record<string, unknown> = {}) {
    const onSelectPillar = vi.fn();
    render(
      <OsShellLayout
        activePillar="home"
        onSelectPillar={onSelectPillar}
        businessName="تست"
        businesses={[{ id: 'b1', name: 'تست', tradeSegment: 'general' }]}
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
        notificationCount={2}
        onOpenNotifications={vi.fn()}
        darkMode={false}
        onToggleDarkMode={vi.fn()}
        commandInput=""
        onCommandInputChange={vi.fn()}
        onSubmitCommand={vi.fn()}
        commandBusy={false}
        isRecordingVoice={false}
        onToggleVoice={vi.fn()}
        onTriggerScanCamera={vi.fn()}
        {...overrides}
      >
        <div>محتوا</div>
      </OsShellLayout>
    );
    return { onSelectPillar };
  }

  it('puts deliberate input in the bottom dock, separate from the header activity capsule', () => {
    renderShell();
    const header = screen.getByRole('banner');
    expect(within(header).queryByRole('button', { name: /جستجوی مشتری، فاکتور، کالا، چک یا وظیفه/ })).toBeNull();
    expect(within(header).queryByRole('combobox', { name: INPUT_LABEL })).toBeNull();
    const field = screen.getByRole('combobox', { name: INPUT_LABEL });
    expect(header.contains(island())).toBe(false);
    expect(screen.getByTestId('beris-island-anchor').getAttribute('data-island-dock')).toBe('bottom');
    fireEvent.focus(field);
    expect(mode()).toBe('open-search');
    expect(screen.getAllByRole('combobox', { name: INPUT_LABEL })).toHaveLength(1);
  });

  it('the inbox is one button, inside the island, and the command button opens the island too', () => {
    renderShell();
    const header = screen.getByRole('banner');
    // The inbox orb stays beside the dock, not inside the status-only capsule.
    expect(within(header).queryByRole('button', { name: 'اعلان‌ها' })).toBeNull();
    const anchor = screen.getByTestId('beris-island-anchor');
    const inbox = within(anchor).getByRole('button', { name: INBOX_LABEL });
    expect(island().contains(inbox)).toBe(false);
    fireEvent.click(inbox);
    expect(mode()).toBe('attention');
    fireEvent.keyDown(island(), { key: 'Escape' });
    fireEvent.click(within(header).getByRole('button', { name: 'فرمان‌ها و ایجاد سریع' }));
    expect(mode()).toBe('create');
  });

  it('«تسک جدید» goes to the work centre and asks it to open a new task', () => {
    const { onSelectPillar } = renderShell();
    fireEvent.click(within(screen.getByRole('banner')).getByRole('button', { name: 'تسک جدید' }));
    expect(onSelectPillar).toHaveBeenCalledWith('work_center', 'inbox');
    expect(consumeNewTaskRequest()).toBe(true);
    // Asked once, opened once.
    expect(consumeNewTaskRequest()).toBe(false);
  });

  it('a restricted role gets no «تسک جدید» button', () => {
    renderShell({ activeRoleId: 'restricted' });
    expect(within(screen.getByRole('banner')).queryByRole('button', { name: 'تسک جدید' })).toBeNull();
  });
});
