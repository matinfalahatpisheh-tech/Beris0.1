import { forgetLocalAi, type LocalAiAddress } from './localModels.ts';
import { berisModelName, type ModelPart } from './modelAdvice.ts';

/**
 * Downloads models by asking the program that runs them, on this computer, to fetch them itself.
 * Beris downloads no file and starts no program. One download at a time for the whole computer,
 * and only ever started by a person.
 */
export interface DownloadItem {
  role: ModelPart;
  id: string;
  sizeGb: number;
  address: LocalAiAddress;
  /** For a chat model: how long a text the copy Beris uses must hold. */
  contextTokens?: number;
}

export interface DownloadState {
  status: 'idle' | 'running' | 'done' | 'failed' | 'cancelled';
  items: Array<{ role: ModelPart; id: string; status: 'waiting' | 'running' | 'done'; completedBytes: number; totalBytes: number }>;
  error: string | null;
}

let state: DownloadState = { status: 'idle', items: [], error: null };
let running: AbortController | null = null;

export function modelDownloadState(): DownloadState {
  return state;
}

export function cancelModelDownload(): void {
  if (!running) return;
  running.abort();
  running = null;
  state = { ...state, status: 'cancelled' };
}

function describePullError(message: string): string {
  if (/no space|disk full|not enough space/i.test(message)) return 'فضای دیسک کافی نیست. جا باز کنید و دوباره دانلود را بزنید.';
  if (/not found|does not exist/i.test(message)) return 'این مدل در مخزن پیدا نشد. شاید نام آن عوض شده باشد.';
  if (/newer version|requires/i.test(message)) return 'برنامهٔ اجرای مدل قدیمی است. آن را به‌روز کنید و دوباره دانلود را بزنید.';
  if (/^HTTP_/.test(message)) return 'برنامهٔ اجرای مدل دانلود را نپذیرفت.';
  return 'دانلود قطع شد. اینترنت را بررسی کنید و دوباره دانلود را بزنید؛ از همان‌جا ادامه پیدا می‌کند.';
}

/** Follows the line-by-line progress until the runner says `success`; anything else is a failure. */
async function follow(url: string, body: object, signal: AbortSignal, onBytes: (completed: number, total: number) => void): Promise<void> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
    signal,
  });
  if (!response.ok || !response.body) throw new Error(`HTTP_${response.status}`);
  const files = new Map<string, { completed: number; total: number }>();
  const decoder = new TextDecoder();
  let rest = '';
  let succeeded = false;
  const read = (line: string) => {
    if (!line.trim()) return;
    const event = JSON.parse(line) as { status?: string; error?: string; digest?: string; total?: number; completed?: number };
    if (event.error) throw new Error(event.error);
    if (event.status === 'success') succeeded = true;
    if (!event.digest || typeof event.total !== 'number') return;
    files.set(event.digest, { completed: event.completed ?? 0, total: event.total });
    let completed = 0;
    let total = 0;
    for (const file of files.values()) {
      completed += file.completed;
      total += file.total;
    }
    onBytes(completed, total);
  };
  for await (const chunk of response.body) {
    rest += decoder.decode(chunk, { stream: true });
    const lines = rest.split('\n');
    rest = lines.pop()!;
    lines.forEach(read);
  }
  read(rest);
  if (!succeeded) throw new Error('stream ended early');
}

/** False when a download is already running. */
export function startModelDownload(items: DownloadItem[]): boolean {
  if (running) return false;
  const controller = new AbortController();
  running = controller;
  state = {
    status: 'running',
    items: items.map(({ role, id, sizeGb }) => ({ role, id, status: 'waiting', completedBytes: 0, totalBytes: Math.round(sizeGb * 1e9) })),
    error: null,
  };
  const update = (index: number, change: Partial<DownloadState['items'][number]>) => {
    if (running !== controller) return;
    state = { ...state, items: state.items.map((item, at) => (at === index ? { ...item, ...change } : item)) };
  };
  void (async () => {
    for (const [index, item] of items.entries()) {
      const root = item.address.baseUrl.replace(/\/v1$/, '');
      update(index, { status: 'running' });
      await follow(`${root}/api/pull`, { model: item.id, stream: true }, controller.signal, (completedBytes, totalBytes) =>
        update(index, { completedBytes, totalBytes })
      );
      if (item.contextTokens) {
        await follow(
          `${root}/api/create`,
          { model: berisModelName(item.id), from: item.id, parameters: { num_ctx: item.contextTokens }, stream: true },
          controller.signal,
          () => {}
        );
      }
      update(index, { status: 'done', completedBytes: state.items[index].totalBytes });
    }
  })().then(
    () => finish(null),
    (err: unknown) => finish(err instanceof Error ? err : new Error('failed'))
  );

  function finish(err: Error | null): void {
    // Whatever arrived is usable already, so the next question looks for models again.
    forgetLocalAi();
    if (running !== controller) return;
    running = null;
    if (err) console.error(`[beris-ai] download failed: ${err.message.slice(0, 200)}`);
    state = { ...state, status: err ? 'failed' : 'done', error: err ? describePullError(err.message) : null };
  }
  return true;
}
