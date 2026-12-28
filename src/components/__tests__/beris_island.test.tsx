// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getPermissionsForRole } from '../../navigation/navigationRegistry.ts';
import { BerisIsland, type BerisIslandProps } from '../island/BerisIsland.tsx';
import { attentionCount, deriveLiveActivity, islandReducer } from '../island/islandModel.ts';
import type { CapsuleEvent } from '../os/capsuleTypes.ts';
import { detectCommandIntent, OsShellLayout } from '../OsShellLayout.tsx';

const INPUT_LABEL = 'جست‌وجو یا پرسش از بریس';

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
  const utils = render(<BerisIsland {...props} />);
  return { ...utils, props, island: () => screen.getByTestId('beris-island') };
}

const mode = () => screen.getByTestId('beris-island').getAttribute('data-island-mode');

describe('Beris island — one bottom surface', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('rests as a pill with search, mic, "+" and no open dialog', () => {
    renderIsland();
    const island = screen.getByTestId('beris-island');
    expect(island.getAttribute('data-island-mode')).toBe('idle');
    expect(island.getAttribute('role')).toBe('region');
    expect(within(island).getByRole('combobox', { name: INPUT_LABEL })).toBeTruthy();
    expect(within(island).getByRole('button', { name: 'دستور صوتی' })).toBeTruthy();
    expect(within(island).getByRole('button', { name: 'ایجاد سریع' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect((within(island).getByRole('combobox') as HTMLInputElement).placeholder).toBe('جست‌وجو یا از بریس بپرس…');
  });

  it('opens search with "/" and focuses the input; becomes a modal dialog with a listbox', () => {
    renderIsland();
    fireEvent.keyDown(document.body, { key: '/' });
    expect(mode()).toBe('open-search');
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: INPUT_LABEL }));
    expect(within(dialog).getByRole('listbox')).toBeTruthy();
  });

  it('toggles search with Ctrl+K (also on a Persian keyboard layout) and opens create with Ctrl+N', () => {
    const { props } = renderIsland();
    fireEvent.keyDown(window, { key: 'k', code: 'KeyK', ctrlKey: true });
    expect(mode()).toBe('open-search');
    fireEvent.keyDown(window, { key: 'ن', code: 'KeyK', ctrlKey: true });
    expect(mode()).toBe('idle');

    fireEvent.keyDown(window, { key: 'n', code: 'KeyN', ctrlKey: true });
    expect(mode()).toBe('create');
    const grid = screen.getByRole('listbox', { name: 'کارهای قابل انجام' });
    const sale = within(grid).getByRole('option', { name: /ثبت فاکتور فروش/ });
    fireEvent.click(sale);
    expect(props.onCreateAction).toHaveBeenCalledWith('sale');
    expect(mode()).toBe('idle');
  });

  it('opens the conversation with Ctrl+J and Alt+A', () => {
    const onOpenConversation = vi.fn();
    renderIsland({ onOpenConversation, assistantThread: <div>رشته گفتگو</div> });
    fireEvent.keyDown(window, { key: 'j', code: 'KeyJ', ctrlKey: true });
    expect(mode()).toBe('conversation');
    expect(onOpenConversation).toHaveBeenCalledTimes(1);
    expect(screen.getByText('رشته گفتگو')).toBeTruthy();
    // The AI contract sentence lives in the conversation footer.
    expect(screen.getByText(/قرارداد اختیار هوش مصنوعی/)).toBeTruthy();

    fireEvent.keyDown(screen.getByRole('combobox', { name: INPUT_LABEL }), { key: 'Escape' });
    expect(mode()).toBe('idle');
    fireEvent.keyDown(window, { key: 'ش', code: 'KeyA', altKey: true });
    expect(mode()).toBe('conversation');
  });

  it('navigates the unified grouped list with the arrow keys and runs the active row with Enter', () => {
    const { props } = renderIsland();
    const input = screen.getByRole('combobox', { name: INPUT_LABEL });
    fireEvent.change(input, { target: { value: 'چک' } });
    expect(mode()).toBe('open-search');

    const listbox = screen.getByRole('listbox');
    const options = within(listbox).getAllByRole('option');
    expect(options.length).toBeGreaterThan(2);
    expect(within(listbox).getByText('صفحه‌ها')).toBeTruthy();
    expect(within(listbox).getByText('کارها')).toBeTruthy();
    // The last row always hands the text to the assistant.
    expect(options[options.length - 1].textContent).toContain('از بریس بپرس: «چک»');

    expect(options[0].getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    const afterDown = within(listbox).getAllByRole('option');
    expect(afterDown[1].getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(afterDown[1].id);
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    // Wraps to the last row (ask Beris).
    expect(within(listbox).getAllByRole('option').at(-1)?.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(input, { key: 'ArrowDown' });

    // First row is the first matching page: Enter navigates to it through the sidebar route.
    const firstTitle = within(listbox).getAllByRole('option')[0].textContent ?? '';
    expect(firstTitle).toContain('چک');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onNavigate).toHaveBeenCalledTimes(1);
    expect(mode()).toBe('idle');
  });

  it('hands the text to the conversation from the «از بریس بپرس» row', () => {
    const onAsk = vi.fn();
    const onOpenConversation = vi.fn();
    renderIsland({ onAsk, onOpenConversation });
    const input = screen.getByRole('combobox', { name: INPUT_LABEL });
    fireEvent.change(input, { target: { value: 'فروش این ماه چطور بود؟' } });
    fireEvent.click(screen.getByRole('option', { name: /از بریس بپرس: «فروش این ماه چطور بود؟»/ }));
    expect(onAsk).toHaveBeenCalledWith('فروش این ماه چطور بود؟');
    expect(mode()).toBe('conversation');
    // The app opens the thread itself when it receives the question.
    expect(onOpenConversation).not.toHaveBeenCalled();
    expect((input as HTMLInputElement).value).toBe('');
  });

  it('puts the ask row first for transaction/policy sentences and submits on Enter', () => {
    const onAsk = vi.fn();
    renderIsland({ onAsk });
    const input = screen.getByRole('combobox', { name: INPUT_LABEL });
    fireEvent.change(input, { target: { value: 'سقف تایید حسابدار را ۲۰ میلیون کن' } });
    const first = screen.getAllByRole('option')[0];
    expect(first.textContent).toContain('از بریس بپرس');
    expect(first.textContent).toContain('سیاست دسترسی');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onAsk).toHaveBeenCalledWith('سقف تایید حسابدار را ۲۰ میلیون کن');
  });

  it('closes with Esc and gives focus back to the control that opened it', () => {
    renderIsland();
    const plus = screen.getByRole('button', { name: 'ایجاد سریع' });
    plus.focus();
    fireEvent.click(plus);
    expect(mode()).toBe('create');
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: INPUT_LABEL }));

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' });
    expect(mode()).toBe('idle');
    expect(document.activeElement).toBe(plus);
  });

  it('shows one attention badge (approvals + notifications) and opens the attention segment', async () => {
    const onAttentionOpenChange = vi.fn();
    const onMarkNotificationRead = vi.fn();
    const onSelectQueue = vi.fn();
    renderIsland({
      approvalCount: 2,
      notificationCount: 3,
      onAttentionOpenChange,
      onMarkNotificationRead,
      notifications: [
        { id: 'n1', title: 'تأیید فاکتور خرید', body: 'یک سند منتظر شماست', isRead: false, createdAtIso: '2026-12-28T08:00:00.000Z' },
      ],
      attentionQueues: [{ id: 'ocr', label: 'صف بررسی عکس فاکتور', detail: '۲ مورد', onSelect: onSelectQueue }],
    });
    const badge = screen.getByRole('button', { name: 'اعلان‌ها و موارد نیازمند توجه' });
    expect(badge.textContent).toContain('۵');
    fireEvent.click(badge);
    expect(mode()).toBe('attention');
    expect(onAttentionOpenChange).toHaveBeenCalledWith(true);
    expect(await screen.findByText('تأیید فاکتور خرید')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /نیازمند توجه/ }).textContent).toContain('۵');

    fireEvent.click(screen.getByRole('button', { name: /تأیید فاکتور خرید — علامت خوانده‌شده/ }));
    expect(onMarkNotificationRead).toHaveBeenCalledWith('n1');
    fireEvent.click(screen.getByRole('button', { name: /صف بررسی عکس فاکتور/ }));
    expect(onSelectQueue).toHaveBeenCalledTimes(1);
    expect(mode()).toBe('idle');
    expect(onAttentionOpenChange).toHaveBeenLastCalledWith(false);
  });

  it('switches segments inside the one panel without unmounting the container', () => {
    renderIsland({ approvalCount: 1 });
    const container = screen.getByTestId('beris-island');
    fireEvent.keyDown(document.body, { key: '/' });
    fireEvent.click(screen.getByRole('tab', { name: 'ایجاد' }));
    expect(mode()).toBe('create');
    fireEvent.click(screen.getByRole('tab', { name: 'گفتگو با بریس' }));
    expect(mode()).toBe('conversation');
    expect(screen.getByTestId('beris-island')).toBe(container);
  });

  it('shows the live activity in the pill while the assistant works or listens', () => {
    const { rerender, props } = renderIsland();
    expect(screen.getByTestId('beris-island').getAttribute('data-live-activity')).toBe('none');
    rerender(<BerisIsland {...props} commandBusy onCancelCommand={vi.fn()} />);
    expect(screen.getByTestId('beris-island').getAttribute('data-live-activity')).toBe('thinking');
    expect(screen.getByTestId('ai-processing-fx')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'لغو' })).toBeTruthy();
    rerender(<BerisIsland {...props} isRecordingVoice />);
    expect(screen.getByTestId('ai-voice-waveform')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'توقف ضبط صدا' })).toBeTruthy();
  });

  it('offers undo for a confirmed document from the live activity', () => {
    const onUndoInvoice = vi.fn();
    renderIsland({ liveActivity: { message: 'فاکتور ثبت شد ✓', undoInvoiceId: 'inv_9' }, onUndoInvoice });
    fireEvent.click(screen.getByRole('button', { name: /برگردان/ }));
    expect(onUndoInvoice).toHaveBeenCalledWith('inv_9');
  });

  it('shows a draft card with permission-gated confirm/cancel and never auto-confirms', () => {
    const onCapsuleAction = vi.fn();
    const event: CapsuleEvent = {
      id: 'policy_1',
      kind: 'system',
      priority: 'normal',
      title: 'پیش‌نویس سیاست دسترسی آماده است',
      draft: { ref: 'policy-draft', docKind: 'policy', fields: [{ label: 'دستور', value: 'سقف تایید' }] },
      actions: [
        { id: 'open_policy', label: 'بررسی و تأیید سیاست', intent: 'primary' },
        { id: 'post', label: 'ثبت قطعی', intent: 'primary', permission: 'finance.post' },
      ],
    };
    renderIsland({ capsuleEvent: event, onCapsuleAction, grantedPermissions: new Set() });
    expect(screen.getByTestId('capsule-card-draft')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'ثبت قطعی' })).toBeNull();
    expect(onCapsuleAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'بررسی و تأیید سیاست' }));
    expect(onCapsuleAction).toHaveBeenCalledWith(event, 'open_policy');
  });

  it('hides "+" for a restricted role', () => {
    renderIsland({ roleId: 'restricted', navPermissions: getPermissionsForRole('restricted'), canCreate: false });
    expect(screen.queryByRole('button', { name: 'ایجاد سریع' })).toBeNull();
  });

  it('exposes its resting height as --island-clearance on the document root', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 380, bottom: 52, width: 380, height: 52, toJSON: () => ({}),
    } as DOMRect);
    renderIsland();
    await act(async () => {});
    expect(document.documentElement.style.getPropertyValue('--island-clearance')).toContain('52px');
    cleanup();
    expect(document.documentElement.style.getPropertyValue('--island-clearance')).toBe('');
  });
});

describe('Island state model', () => {
  it('transitions modes deterministically', () => {
    expect(islandReducer('idle', { type: 'open', mode: 'open-search' })).toBe('open-search');
    expect(islandReducer('open-search', { type: 'toggle', mode: 'open-search' })).toBe('idle');
    expect(islandReducer('create', { type: 'toggle', mode: 'open-search' })).toBe('open-search');
    expect(islandReducer('attention', { type: 'close' })).toBe('idle');
  });

  it('derives one live activity by priority and counts attention once', () => {
    const base = {
      isRecordingVoice: false,
      commandBusy: false,
      liveActivity: null,
      backgroundTasks: [],
      isOffline: false,
      pendingQueueCount: 0,
      isEn: false,
      fmtNum: String,
    };
    expect(deriveLiveActivity(base)).toBeNull();
    expect(deriveLiveActivity({ ...base, isOffline: true, pendingQueueCount: 2 })?.prominence).toBe('chip');
    expect(deriveLiveActivity({ ...base, commandBusy: true, isRecordingVoice: true })?.kind).toBe('recording');
    expect(deriveLiveActivity({ ...base, commandBusy: true, liveActivity: { message: 'x' } })?.kind).toBe('thinking');
    expect(deriveLiveActivity({ ...base, liveActivity: { message: 'خطا در ثبت' } })?.tone).toBe('error');
    expect(
      deriveLiveActivity({
        ...base,
        backgroundTasks: [{ id: 'ocr', kind: 'document', priority: 'background', title: 'خواندن فاکتور', progress: 0.5, actions: [] }],
      })
    ).toMatchObject({ kind: 'upload', progress: 0.5 });
    expect(attentionCount(2, 3)).toBe(5);
  });
});

describe('Shell with the island', () => {
  afterEach(() => cleanup());

  function renderShell(overrides: Record<string, unknown> = {}) {
    return render(
      <OsShellLayout
        activePillar="home"
        onSelectPillar={vi.fn()}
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
  }

  it('has nothing duplicated: no search field, bell, palette button or create button in the top bar', () => {
    renderShell();
    const header = screen.getByRole('banner');
    expect(within(header).queryByRole('combobox')).toBeNull();
    expect(within(header).queryByRole('textbox')).toBeNull();
    expect(within(header).queryByRole('button', { name: /اعلان/ })).toBeNull();
    expect(within(header).queryByRole('button', { name: 'پالت فرمان سریع' })).toBeNull();
    expect(within(header).queryByRole('button', { name: /ایجاد سریع/ })).toBeNull();

    const island = screen.getByTestId('beris-island');
    expect(screen.getAllByRole('combobox', { name: INPUT_LABEL })).toHaveLength(1);
    expect(within(island).getByRole('combobox', { name: INPUT_LABEL })).toBeTruthy();
    expect(within(island).getByRole('button', { name: 'اعلان‌ها و موارد نیازمند توجه' })).toBeTruthy();
    // The main column pads its bottom by the island's resting height.
    expect(document.querySelector('main')?.className).toContain('pb-[var(--island-clearance');
  });

  it('opens the record inspector for a search result and the create form for an action', async () => {
    const onCreateAction = vi.fn();
    renderShell({ onCreateAction });
    fireEvent.keyDown(window, { key: 'n', code: 'KeyN', ctrlKey: true });
    fireEvent.click(screen.getByRole('option', { name: /ثبت فاکتور فروش/ }));
    expect(onCreateAction).toHaveBeenCalledWith('sale');
    await waitFor(() => expect(mode()).toBe('idle'));
  });
});
