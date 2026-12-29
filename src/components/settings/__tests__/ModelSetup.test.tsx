// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildI18nValue, I18nContext } from '../../../i18n/index.tsx';
import { ModelSetup } from '../ModelSetup.tsx';

const pick = (id: string, sizeGb: number, installed = false) => ({ pick: { id, sizeGb, runsOn: 'gpu', installed }, blockedBy: null, reasonFa: 'دلیل', reasonEn: 'reason' });
const plan = {
  hardware: { ramGb: 64, cpuCores: 16, freeDiskGb: 500, gpu: { name: 'NVIDIA GeForce RTX 4090', vramGb: 24 } },
  advice: { chat: pick('qwen3.8:27b', 17.8), hear: pick('beris-hear-fa', 0.82), speak: pick('beris-speak-fa', 0.07, true) },
  runners: { chat: true, voice: true },
  canDownload: ['chat', 'hear'],
  downloadGb: 18.62,
  download: { status: 'idle', items: [], error: null },
};
const running = {
  ...plan,
  download: { status: 'running', error: null, items: [{ role: 'chat', id: 'qwen3.8:27b', status: 'running', completedBytes: 8.9e9, totalBytes: 17.8e9 }, { role: 'hear', id: 'beris-hear-fa', status: 'waiting', completedBytes: 0, totalBytes: 0.82e9 }] },
};

function show(answer: (method: string, url: string) => unknown, onReady = vi.fn()) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const body = answer(init?.method ?? 'GET', String(url)) as { error?: string };
    return new Response(JSON.stringify(body), { status: typeof body.error === 'string' ? 409 : 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <I18nContext.Provider value={buildI18nValue('fa')}>
      <ModelSetup authToken="t" onReady={onReady} pollMs={20} />
    </I18nContext.Provider>
  );
  return { fetchMock, onReady, methods: () => fetchMock.mock.calls.map(([, init]) => init?.method ?? 'GET') };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ModelSetup', () => {
  it('shows the computer, the advice and the size, and downloads only when asked', async () => {
    let started = false;
    const { methods } = show((method) => {
      if (method === 'POST') started = true;
      return started ? running : plan;
    });
    expect(await screen.findByText(/RTX 4090/)).toBeTruthy();
    expect(screen.getByText('qwen3.8:27b')).toBeTruthy();
    const button = screen.getByRole('button', { name: /دانلود/ });
    expect(button.textContent).toContain('۱۸٫۶');
    expect(methods()).not.toContain('POST');
    fireEvent.click(button);
    const bar = await screen.findByRole('progressbar');
    expect(bar.getAttribute('aria-valuenow')).toBe('48');
  });

  it('can be cancelled', async () => {
    let cancelled = false;
    show((method) => {
      if (method === 'DELETE') cancelled = true;
      return cancelled ? { ...plan, download: { ...running.download, status: 'cancelled' } } : running;
    });
    fireEvent.click(await screen.findByRole('button', { name: 'لغو دانلود' }));
    expect(await screen.findByText(/لغو شد/)).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByRole('button', { name: /ادامهٔ دانلود/ })).toBeTruthy();
  });

  it('says why it stopped, offers to try again, and tells the card when it is done', async () => {
    let phase: 'running' | 'failed' | 'done' = 'running';
    const { onReady } = show((method) => {
      if (method === 'POST') phase = 'done';
      if (phase === 'done') return { ...plan, canDownload: [], downloadGb: 0, download: { status: 'done', items: [], error: null } };
      if (phase === 'failed') return { ...plan, download: { status: 'failed', items: [], error: 'دانلود قطع شد.' } };
      phase = 'failed';
      return running;
    });
    expect((await screen.findByRole('alert')).textContent).toContain('دانلود قطع شد');
    fireEvent.click(screen.getByRole('button', { name: /ادامهٔ دانلود/ }));
    await waitFor(() => expect(onReady).toHaveBeenCalled());
  });

  it('sends the owner to the setup script when the runner is missing, without a download button', async () => {
    show(() => ({ ...plan, runners: { chat: false, voice: false }, canDownload: [], downloadGb: 0 }));
    expect(await screen.findByText(/setup-beris-ai\.cmd/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /دانلود/ })).toBeNull();
  });

  it('says plainly when the computer is too weak and the graphics card is unknown', async () => {
    const none = { pick: null, blockedBy: 'hardware', reasonFa: 'این رایانه ضعیف است.', reasonEn: 'weak' };
    show(() => ({ ...plan, hardware: { ramGb: 8, cpuCores: 4, freeDiskGb: null, gpu: null }, advice: { chat: none, hear: none, speak: none }, runners: { chat: false, voice: false }, canDownload: [], downloadGb: 0 }));
    expect((await screen.findAllByText('این رایانه ضعیف است.')).length).toBe(3);
    expect(screen.getByText(/کارت گرافیک شناخته نشد/)).toBeTruthy();
    expect(screen.queryByText(/setup-beris-ai/)).toBeNull();
  });
});
