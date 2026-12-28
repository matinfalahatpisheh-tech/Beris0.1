// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkCenterInboxItem } from '../../types/workCenter.ts';
import { WorkCenterDetailPanel } from '../workcenter/WorkCenterDetailPanel.tsx';

function makeTask(id: string, title: string): WorkCenterInboxItem {
  return {
    id: `task:${id}`,
    kind: 'task',
    sourceModule: 'TaskService',
    sourceRecordId: id,
    title,
    shortDescription: '',
    currentOwnerName: 'رضا',
    senderName: 'علی',
    priority: 'high',
    priorityScore: 90,
    priorityReasonFa: 'اولویت بالا',
    dueDateIso: '2026-12-10',
    createdAtIso: '2026-12-08T08:00:00Z',
    statusLabelFa: 'باز',
    statusKey: 'open',
    needsAction: true,
    allowedActions: ['accepted', 'cancelled'],
    sensitivity: 'normal',
    orgScope: 'انبار',
    sla: {
      dueDateIso: '2026-12-10',
      status: 'on_track',
      labelFa: 'در مسیر',
      isEstimate: false,
      timezone: 'Asia/Tehran',
    },
    task: {
      id,
      businessId: 'biz_1',
      title,
      description: 'شرح',
      creatorId: 'u1',
      creatorName: 'علی',
      assigneeId: 'u2',
      assigneeName: 'رضا',
      priority: 'high',
      sensitive: false,
      dueDateIso: '2026-12-10',
      status: 'open',
      dependencyIds: [],
      attachmentRefs: [],
      comments: [],
      history: [],
      createdAtIso: '2026-12-08T08:00:00Z',
      updatedAtIso: '2026-12-08T08:00:00Z',
    },
  } as unknown as WorkCenterInboxItem;
}

function renderPanel(item: WorkCenterInboxItem, onTransitionTask: (...a: any[]) => Promise<any>) {
  const props = {
    users: [],
    busy: false,
    errorMsg: null,
    onClose: vi.fn(),
    onTransitionTask,
    onDecideApproval: vi.fn(),
    onHandoffAction: vi.fn(),
    onRetryMission: vi.fn(),
    onDecideMission: vi.fn(),
    onMarkNotificationRead: vi.fn(),
  };
  const utils = render(<WorkCenterDetailPanel item={item} {...props} />);
  return {
    ...utils,
    swap: (next: WorkCenterInboxItem) => utils.rerender(<WorkCenterDetailPanel item={next} {...props} />),
  };
}

const noteBox = () => screen.getByPlaceholderText('توضیح کوتاه یا دلیل تغییر وضعیت…') as HTMLTextAreaElement;

afterEach(() => cleanup());

describe('WorkCenterDetailPanel input handling', () => {
  it('does not carry text typed for item A over to item B', () => {
    const { swap } = renderPanel(makeTask('a', 'وظیفه الف'), vi.fn().mockResolvedValue(undefined));
    fireEvent.change(noteBox(), { target: { value: 'دلیل مخصوص الف' } });
    expect(noteBox().value).toBe('دلیل مخصوص الف');
    swap(makeTask('b', 'وظیفه ب'));
    expect(noteBox().value).toBe('');
  });

  it('keeps the typed reason when the action throws, clears it on success', async () => {
    const fail = vi.fn().mockRejectedValue(new Error('boom'));
    const first = renderPanel(makeTask('a', 'وظیفه الف'), fail);
    fireEvent.change(noteBox(), { target: { value: 'دلیل مهم' } });
    fireEvent.click(screen.getByRole('button', { name: 'لغو وظیفه' }));
    await waitFor(() => expect(fail).toHaveBeenCalled());
    await Promise.resolve();
    expect(noteBox().value).toBe('دلیل مهم');
    first.unmount();

    const ok = vi.fn().mockResolvedValue(undefined);
    renderPanel(makeTask('a', 'وظیفه الف'), ok);
    fireEvent.change(noteBox(), { target: { value: 'دلیل مهم' } });
    fireEvent.click(screen.getByRole('button', { name: 'لغو وظیفه' }));
    await waitFor(() => expect(noteBox().value).toBe(''));
  });

  it('keeps the typed reason when the action reports failure with false', async () => {
    const failFalse = vi.fn().mockResolvedValue(false);
    renderPanel(makeTask('a', 'وظیفه الف'), failFalse);
    fireEvent.change(noteBox(), { target: { value: 'دلیل مهم' } });
    fireEvent.click(screen.getByRole('button', { name: 'لغو وظیفه' }));
    await waitFor(() => expect(failFalse).toHaveBeenCalled());
    await Promise.resolve();
    expect(noteBox().value).toBe('دلیل مهم');
  });
});
