// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildI18nValue, I18nContext } from '../../i18n/index.tsx';

vi.mock('../ai/AiCommandCenterPanel.tsx', () => ({ AiCommandCenterPanel: () => null }));

import { AssistantWorkspaceView } from '../AssistantWorkspaceView.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show(role: string, answers: Record<string, unknown>) {
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    const key = Object.keys(answers).find((path) => String(url).startsWith(path));
    return new Response(JSON.stringify(key ? answers[key] : { conversation: null }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <I18nContext.Provider value={buildI18nValue('fa')}>
      <AssistantWorkspaceView
        workspace={{ business: { id: 'b1', name: 'فروشگاه' }, aiMemories: [], activeUserPolicy: { role }, authContext: { role } } as never}
        currentRole={role as never}
        token="t"
        aiProviderMode="beris"
        aiStatus={{ mode: 'online', model: 'm', fallbackUsed: false }}
        onRefreshWorkspace={async () => {}}
        onNavigate={() => {}}
        onSaveDraftFromAgent={async () => {}}
      />
    </I18nContext.Provider>
  );
  fireEvent.click(screen.getByText('گفتگو و حافظه کسب‌وکار'));
  return fetchMock;
}
const bodyOf = (fetchMock: ReturnType<typeof show>, path: string) => {
  const call = fetchMock.mock.calls.find(([url]) => String(url).startsWith(path));
  return call ? JSON.parse(String(call[1]?.body)) : null;
};
const answer = { conversationId: 'c', answer: { providerName: 'p', reply: 'این فایل دفتر فروش است.' } };

describe('the assistant with files and voice', () => {
  it('analyses an attached Excel file, then asks the assistant about it', async () => {
    const fetchMock = show('owner', { '/api/ai/workbooks/analyze': { analysisId: 'w1' }, '/api/ai/advisor': answer });
    await waitFor(() => expect((screen.getByRole('button', { name: 'پیوست فایل اکسل' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.change(screen.getByLabelText('انتخاب فایل اکسل برای دستیار'), { target: { files: [new File(['x'], 'sales.xlsx')] } });
    expect(await screen.findByText('این فایل دفتر فروش است.')).toBeTruthy();
    expect(bodyOf(fetchMock, '/api/ai/workbooks/analyze').sourceName).toBe('sales.xlsx');
    const asked = fetchMock.mock.calls.filter(([url]) => String(url) === '/api/ai/advisor').at(-1)!;
    expect(JSON.parse(String(asked[1]?.body)).question).toContain('sales.xlsx');
  });

  it('does not offer the file to people the server would refuse', async () => {
    show('salesperson', {});
    expect(await screen.findByRole('button', { name: 'ورودی صوتی' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'پیوست فایل اکسل' })).toBeNull();
  });

  it('reads an answer aloud with the local voice, and says so when there is none', async () => {
    const play = vi.fn(async () => {});
    vi.stubGlobal('Audio', class { play = play; pause() {} addEventListener() {} });
    const answers: Record<string, unknown> = { '/api/ai/advisor/': { conversation: null }, '/api/ai/tts': { audioDataUrl: 'data:audio/wav;base64,UklG' }, '/api/ai/advisor': answer };
    show('owner', answers);
    await waitFor(() => expect((screen.getAllByRole('textbox')[0] as HTMLInputElement).disabled).toBe(false));
    fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'سلام چطوری' } });
    fireEvent.click(screen.getByRole('button', { name: 'ارسال' }));
    fireEvent.click(await screen.findByRole('button', { name: 'خواندن پاسخ با صدا' }));
    await waitFor(() => expect(play).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole('button', { name: 'توقف صدا' }));
    answers['/api/ai/tts'] = { fallbackToBrowser: true };
    fireEvent.click(screen.getByRole('button', { name: 'خواندن پاسخ با صدا' }));
    expect(await screen.findByText(/مدل خواندن متن/)).toBeTruthy();
  });

  it('never hands the microphone to the browser\'s own speech service', async () => {
    const start = vi.fn();
    vi.stubGlobal('webkitSpeechRecognition', class { start = start; });
    show('owner', {});
    fireEvent.click(await screen.findByRole('button', { name: 'ورودی صوتی' }));
    expect(await screen.findByText(/ضبط صدا/)).toBeTruthy();
    expect(start).not.toHaveBeenCalled();
  });
});
