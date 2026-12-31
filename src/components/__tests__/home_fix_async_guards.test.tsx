// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nContext, buildI18nValue } from '../../i18n/index.tsx';
import { AiBriefingCard } from '../home/AiBriefingCard.tsx';
import { DailyClosingSheet, type DailyClosingBriefData } from '../experience/DailyClosingSheet.tsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const briefingResponse = (headline: string) =>
  new Response(
    JSON.stringify({
      briefing: { dateIso: '2026-12-20', headline, summaryBullets: [headline], priorityActions: [] },
    }),
    { status: 200 }
  );

describe('AiBriefingCard stale-response guard', () => {
  it('a slow response for the old language must not overwrite the newer one', async () => {
    const slowFa = deferred<Response>();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(() => slowFa.promise)
      .mockImplementationOnce(async () => briefingResponse('NEW-EN-HEADLINE'));

    const ui = (lang: 'fa' | 'en') => (
      <I18nContext.Provider value={buildI18nValue(lang, 'toman')}>
        <AiBriefingCard scopeKey="b1" onNavigateTarget={vi.fn()} onOpenAdvisor={vi.fn()} />
      </I18nContext.Provider>
    );
    const { rerender } = render(ui('fa'));
    rerender(ui('en'));

    await waitFor(() => expect(screen.getByText('NEW-EN-HEADLINE')).toBeTruthy());
    // The older request finally resolves after the newer one was shown.
    slowFa.resolve(briefingResponse('OLD-FA-HEADLINE'));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('OLD-FA-HEADLINE')).toBeNull();
    expect(screen.getByText('NEW-EN-HEADLINE')).toBeTruthy();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});

describe('AiBriefingCard follows the signed-in person and the live data', () => {
  const ui = (scopeKey: string) => (
    <I18nContext.Provider value={buildI18nValue('fa', 'toman')}>
      <AiBriefingCard scopeKey={scopeKey} authToken="tok-1" onNavigateTarget={vi.fn()} onOpenAdvisor={vi.fn()} />
    </I18nContext.Provider>
  );

  it('signs its request with the session, which lives in memory and not in a cookie', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => briefingResponse('FIRST'));
    render(ui('b1-admin-fa-m1'));
    await waitFor(() => expect(screen.getByText('FIRST')).toBeTruthy());
    const headers = new Headers((fetchSpy.mock.calls[0][1] as RequestInit).headers);
    expect(headers.get('Authorization')).toBe('Bearer tok-1');
  });

  it('reads the business again when its data has changed, keeping the last briefing on screen meanwhile', async () => {
    const second = deferred<Response>();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(async () => briefingResponse('FIRST'))
      .mockImplementationOnce(() => second.promise);
    const { rerender } = render(ui('b1-admin-fa-m1'));
    await waitFor(() => expect(screen.getByText('FIRST')).toBeTruthy());

    rerender(ui('b1-admin-fa-m2')); // a colleague recorded something: the change mark moved
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
    expect(screen.getByText('FIRST')).toBeTruthy(); // no flash of an empty card
    second.resolve(briefingResponse('AFTER-CHANGE'));
    await waitFor(() => expect(screen.getByText('AFTER-CHANGE')).toBeTruthy());
    expect(screen.queryByText('FIRST')).toBeNull();
  });
});

describe('DailyClosingSheet note handling', () => {
  const brief = (note: string): DailyClosingBriefData =>
    ({
      dateIso: '2026-12-20',
      dateJalali: '1405/09/29',
      tomorrowIso: '2026-12-21',
      roleId: 'admin',
      dataScope: 'full',
      metrics: {
        tasksCompletedToday: 0,
        tasksOpenCount: 0,
        tasksOverdueCount: 0,
        pendingApprovalsCount: 0,
        pendingOcrCount: 0,
        missionsCompletedToday: 0,
        missionsFailedToday: 0,
        missionsWaitingApproval: 0,
        openRisksCount: 0,
        salesTodayRial: null,
        purchasesTodayRial: null,
        totalLiquidRial: null,
        confirmedInvoicesToday: null,
      },
      completedTasksToday: [],
      openTasks: [],
      overdueTasks: [],
      pendingApprovalsPreview: [],
      openRisks: [],
      tomorrowPriorities: [],
      savedLog: { noteText: note, keptRiskIds: [], deferredTaskIds: [], completedTaskIds: [], updatedAtIso: '' },
    }) as DailyClosingBriefData;

  it('does not overwrite a note the user typed when the brief reloads', async () => {
    const first = vi.fn(async () => brief('server note'));
    const ui = (loader: () => Promise<DailyClosingBriefData>) => (
      <I18nContext.Provider value={buildI18nValue('en', 'toman')}>
        <DailyClosingSheet open onClose={vi.fn()} authToken="tok" loadBriefOverride={loader} />
      </I18nContext.Provider>
    );
    const { rerender } = render(ui(first));
    const noteBox = async () => (await screen.findByDisplayValue(/./)) as HTMLTextAreaElement;
    expect((await noteBox()).value).toBe('server note');

    fireEvent.change(await noteBox(), { target: { value: 'my typed note' } });
    const second = vi.fn(async () => brief('server note v2'));
    rerender(ui(second)); // new loader identity re-runs the load effect while open
    await waitFor(() => expect(second).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect((await noteBox()).value).toBe('my typed note');
  });
});
