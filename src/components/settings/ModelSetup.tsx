import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/index.tsx';

type Part = 'chat' | 'hear' | 'speak';

interface Plan {
  hardware: { ramGb: number; cpuCores: number; freeDiskGb: number | null; gpu: { name: string; vramGb: number | null } | null };
  advice: Record<Part, { pick: { id: string; sizeGb: number; installed: boolean } | null; reasonFa: string; reasonEn: string }>;
  runners: { chat: boolean; voice: boolean };
  canDownload: Part[];
  downloadGb: number;
  download: {
    status: 'idle' | 'running' | 'done' | 'failed' | 'cancelled';
    items: Array<{ role: Part; id: string; status: 'waiting' | 'running' | 'done'; completedBytes: number; totalBytes: number }>;
    error: string | null;
  };
}

interface ModelSetupProps {
  authToken: string | null | undefined;
  /** A download finished, so the card should look for models again. */
  onReady: () => void;
  pollMs?: number;
}

const PARTS: Part[] = ['chat', 'hear', 'speak'];

/** What this computer is, which models suit it, and the download, which only starts when the owner asks. */
export function ModelSetup({ authToken, onReady, pollMs = 2_000 }: ModelSetupProps) {
  const { t, lang } = useI18n();
  const [plan, setPlan] = useState<Plan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const wasRunning = useRef(false);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const number = (value: number) => value.toLocaleString(lang === 'en' ? 'en-US' : 'fa-IR', { maximumFractionDigits: 1 });
  const unreachable = t('ارتباط با سرور برقرار نشد. دوباره تلاش کنید.', 'Could not reach the server. Try again.');

  const request = useCallback(
    async (method: string, url: string): Promise<{ ok: boolean; data: Partial<Plan> & { error?: unknown } }> => {
      try {
        const response = await fetch(url, { method, headers: authToken ? { Authorization: `Bearer ${authToken}` } : {} });
        return { ok: response.ok, data: await response.json().catch(() => ({})) };
      } catch {
        return { ok: false, data: {} };
      }
    },
    [authToken]
  );

  const load = useCallback(async () => {
    const { ok, data } = await request('GET', '/api/ai/local/models');
    if (!ok || !data.advice) return false;
    const next = data as Plan;
    setPlan(next);
    if (wasRunning.current && next.download.status === 'done') onReadyRef.current();
    wasRunning.current = next.download.status === 'running';
    return true;
  }, [request]);

  useEffect(() => {
    void load().then((ok) => {
      if (!ok) setError(unreachable);
    });
    // Only the first load reports a failure; a language change must not ask again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  const running = plan?.download.status === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), pollMs);
    return () => clearInterval(timer);
  }, [running, load, pollMs]);

  const act = async (method: 'POST' | 'DELETE') => {
    setBusy(true);
    setError(null);
    const { ok, data } = await request(method, '/api/ai/local/download');
    if (!ok) setError(typeof data.error === 'string' ? data.error : unreachable);
    // A small model may be done before the first look, and that counts as finished too.
    if (ok && method === 'POST') wasRunning.current = true;
    await load();
    setBusy(false);
  };

  if (!plan) {
    return error ? (
      <p role="alert" className="text-xs text-[var(--status-danger)]">{error}</p>
    ) : (
      <p className="text-xs text-[var(--text-secondary)]">{t('در حال بررسی این رایانه…', 'Checking this computer…')}</p>
    );
  }

  const { hardware, download } = plan;
  const gb = t('گیگابایت', 'GB');
  const facts = [
    t(`حافظه ${number(hardware.ramGb)} گیگابایت`, `${number(hardware.ramGb)} GB memory`),
    t(`پردازنده ${number(hardware.cpuCores)} رشته`, `${number(hardware.cpuCores)} processor threads`),
    hardware.gpu
      ? hardware.gpu.vramGb
        ? `${hardware.gpu.name} · ${number(hardware.gpu.vramGb)} ${gb}`
        : t(`${hardware.gpu.name} (برای مدل حساب نشد)`, `${hardware.gpu.name} (not counted on)`)
      : t('کارت گرافیک شناخته نشد', 'Unknown graphics card'),
    hardware.freeDiskGb === null
      ? t('فضای خالی دیسک خوانده نشد', 'Free disk space unknown')
      : t(`${number(hardware.freeDiskGb)} گیگابایت جای خالی`, `${number(hardware.freeDiskGb)} GB free`),
  ];
  const partLabel: Record<Part, string> = {
    chat: t('گفت‌وگو، ابزار و عکس', 'Chat, tools and photos'),
    hear: t('شنیدن صدا', 'Hearing'),
    speak: t('خواندن با صدا', 'Speaking'),
  };
  const waitsFor = (part: Part) => Boolean(plan.advice[part].pick && !plan.advice[part].pick!.installed && !(part === 'chat' ? plan.runners.chat : plan.runners.voice));
  const chatWaits = waitsFor('chat');
  const voiceWaits = waitsFor('hear') || waitsFor('speak');

  const total = download.items.reduce((sum, item) => sum + item.totalBytes, 0);
  const done = download.items.reduce((sum, item) => sum + item.completedBytes, 0);
  const percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  const current = download.items.find((item) => item.status === 'running');
  const stopped = download.status === 'failed' || download.status === 'cancelled';

  return (
    <section className="space-y-3 pt-3 border-t border-[var(--border-hairline)]" aria-label={t('مدل مناسب این رایانه', 'Models for this computer')}>
      <div>
        <div className="text-xs font-medium">{t('مدل مناسب این رایانه', 'Models for this computer')}</div>
        <p className="text-xs text-[var(--text-secondary)] mt-1 leading-relaxed">{facts.join(t('، ', ', '))}</p>
      </div>

      <dl className="space-y-2 text-xs">
        {PARTS.map((part) => {
          const { pick, reasonFa, reasonEn } = plan.advice[part];
          return (
            <div key={part} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
              <dt>{partLabel[part]}</dt>
              <dd className="min-w-0 text-end">
                {pick && (
                  <>
                    <bdi className="font-medium break-all">{pick.id}</bdi>
                    <span className="text-[var(--text-secondary)]">
                      {' · '}
                      {pick.installed ? t('نصب است', 'installed') : `${number(pick.sizeGb)} ${gb}`}
                    </span>
                  </>
                )}
                <span className="block text-[var(--text-secondary)] leading-relaxed">{t(reasonFa, reasonEn)}</span>
              </dd>
            </div>
          );
        })}
      </dl>

      {running ? (
        <div className="space-y-2">
          <div
            role="progressbar"
            aria-label={t('پیشرفت دانلود', 'Download progress')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="h-2 rounded-full overflow-hidden bg-[var(--bg-surface-muted)]"
          >
            <div className="h-full bg-[var(--brand-primary)]" style={{ width: `${percent}%` }} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-[var(--text-secondary)]">
              {t('در حال دانلود', 'Downloading')} <bdi>{current?.id}</bdi> · {number(done / 1e9)} {t('از', 'of')} {number(total / 1e9)} {gb}
            </span>
            <button type="button" className="ai-setting-btn" disabled={busy} onClick={() => void act('DELETE')}>
              {t('لغو دانلود', 'Cancel download')}
            </button>
          </div>
        </div>
      ) : (
        <>
          {download.status === 'failed' && download.error && (
            <p role="alert" className="text-xs leading-relaxed text-[var(--status-danger)]">{download.error}</p>
          )}
          {download.status === 'cancelled' && (
            <p role="status" className="text-xs text-[var(--text-secondary)]">
              {t('لغو شد؛ بخشی که رسیده نگه داشته می‌شود.', 'Cancelled; what has arrived is kept.')}
            </p>
          )}
          {plan.canDownload.length > 0 && (
            <button type="button" className="ai-setting-btn ai-setting-btn-primary" disabled={busy} onClick={() => void act('POST')}>
              {plan.downloadGb === 0
                ? t('آماده‌کردن مدل', 'Prepare the model')
                : stopped
                  ? t(`ادامهٔ دانلود (تا ${number(plan.downloadGb)} گیگابایت)`, `Continue the download (up to ${number(plan.downloadGb)} GB)`)
                  : t(`دانلود از اینترنت (${number(plan.downloadGb)} گیگابایت)`, `Download from the internet (${number(plan.downloadGb)} GB)`)}
            </button>
          )}
        </>
      )}

      {(chatWaits || voiceWaits) && (
        <p className="text-xs leading-relaxed text-[var(--status-warning)]">
          {chatWaits
            ? t('برنامهٔ اجرای مدل (Ollama) روی این رایانه پیدا نشد.', 'The program that runs the model (Ollama) was not found on this computer.')
            : t('برنامهٔ صدای بریس روی این رایانه پیدا نشد.', 'The Beris speech server was not found on this computer.')}{' '}
          {t('فایل setup-beris-ai.cmd را از پوشهٔ beris-ai کنار برنامه اجرا کنید، بعد «دوباره بگرد» را بزنید.', 'Run setup-beris-ai.cmd from the beris-ai folder beside the program, then press Look again.')}
        </p>
      )}
      {error && <p role="alert" className="text-xs leading-relaxed text-[var(--status-danger)]">{error}</p>}
    </section>
  );
}
