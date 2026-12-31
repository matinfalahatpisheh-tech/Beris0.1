// @vitest-environment jsdom
// Rewritten for the bottom island: the old floating AI capsule (os/AiDock.tsx) was merged into
// BerisIsland. Same coverage — submit a command, open the conversation, live "working" state,
// idle state + capabilities — against the new single surface.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getPermissionsForRole } from '../../navigation/navigationRegistry.ts';
import { BerisIsland, type BerisIslandProps } from '../island/BerisIsland.tsx';

const INPUT_LABEL = 'جست‌وجو یا پرسش از بریس';

function IslandHarness(overrides: Partial<BerisIslandProps>) {
  return (
    <BerisIsland
      roleId="admin"
      navPermissions={getPermissionsForRole('admin')}
      onNavigate={vi.fn()}
      onAsk={vi.fn()}
      onToggleVoice={vi.fn()}
      onTriggerScanCamera={vi.fn()}
      onTriggerUploadFile={vi.fn()}
      {...overrides}
    />
  );
}

describe('Assistant entry in the bottom island', () => {
  afterEach(() => cleanup());

  it('keeps one command input and submits a request to the assistant', () => {
    const onAsk = vi.fn();
    render(<IslandHarness onAsk={onAsk} />);
    const input = screen.getByRole('combobox', { name: INPUT_LABEL });
    fireEvent.change(input, { target: { value: 'خلاصه فروش این ماه را تحلیل کن' } });
    fireEvent.click(screen.getByRole('option', { name: /از بریس بپرس: «خلاصه فروش این ماه را تحلیل کن»/ }));
    expect(onAsk).toHaveBeenCalledWith('خلاصه فروش این ماه را تحلیل کن');

    // Follow-up messages are typed in the same input while the conversation is open.
    fireEvent.change(input, { target: { value: 'جزئیات بیشتر بده' } });
    fireEvent.click(screen.getByRole('button', { name: 'ارسال به بریس' }));
    expect(onAsk).toHaveBeenLastCalledWith('جزئیات بیشتر بده');
  });

  it('opens image capture directly from the dock and keeps file upload in the tools grid', () => {
    const onTriggerScanCamera = vi.fn();
    const onTriggerUploadFile = vi.fn();
    render(<IslandHarness onTriggerScanCamera={onTriggerScanCamera} onTriggerUploadFile={onTriggerUploadFile} />);

    fireEvent.click(screen.getByTestId('beris-dock-camera'));
    expect(onTriggerScanCamera).toHaveBeenCalledTimes(1);
    expect(onTriggerUploadFile).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'ایجاد سریع' }));
    fireEvent.click(screen.getByRole('option', { name: /بارگذاری تصویر یا PDF/ }));
    expect(onTriggerUploadFile).toHaveBeenCalledTimes(1);
  });

  it('opens the persistent conversation and history from the panel segment', () => {
    const onOpenConversation = vi.fn();
    render(<IslandHarness onOpenConversation={onOpenConversation} />);
    expect(screen.queryByRole('button', { name: 'همکار هوشمند زمینه‌ای' })).toBeNull();
    fireEvent.focus(screen.getByRole('combobox', { name: INPUT_LABEL }));
    fireEvent.click(screen.getByRole('tab', { name: 'گفتگو با بریس' }));
    expect(onOpenConversation).toHaveBeenCalledTimes(1);
  });

  it('keeps the composer available while processing; live status belongs to the separate capsule', () => {
    const { rerender } = render(<IslandHarness />);
    expect(screen.getByRole('combobox', { name: INPUT_LABEL })).toBeTruthy();
    rerender(<IslandHarness commandBusy />);
    expect(screen.getByRole('combobox', { name: INPUT_LABEL })).toBeTruthy();
    expect(screen.getByTestId('beris-island').getAttribute('data-live-activity')).toBe('thinking');
    expect(screen.queryByTestId('ai-processing-fx')).toBeNull();
  });

  it('exposes a stable idle state and keeps the capture capabilities one tap away', () => {
    const onTriggerScanCamera = vi.fn();
    const onTriggerUploadFile = vi.fn();
    render(<IslandHarness onTriggerScanCamera={onTriggerScanCamera} onTriggerUploadFile={onTriggerUploadFile} />);
    const island = screen.getByTestId('beris-island');
    expect(island.getAttribute('data-island-mode')).toBe('idle');
    fireEvent.click(within(island).getByRole('button', { name: 'ایجاد سریع' }));
    fireEvent.click(screen.getByRole('option', { name: /اسکن فاکتور با دوربین/ }));
    expect(onTriggerScanCamera).toHaveBeenCalledTimes(1);
    fireEvent.click(within(island).getByRole('button', { name: 'ایجاد سریع' }));
    fireEvent.click(screen.getByRole('option', { name: /بارگذاری تصویر یا PDF/ }));
    expect(onTriggerUploadFile).toHaveBeenCalledTimes(1);
  });
});
