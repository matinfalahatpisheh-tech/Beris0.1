import { Check, KeyRound, Minus } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useI18n } from '../../i18n/index.tsx';
import './aiAccount.css';

type VendorId = 'gemini' | 'openai' | 'anthropic' | 'xai';
type SourceChoice = 'beris' | 'personal' | 'offline';

interface VendorInfo {
  id: VendorId;
  label: string;
  suggestedModel: string | null;
  keyPageHint: string;
  capabilities: { chat: boolean; vision: boolean; pdf: boolean; speechToText: boolean; textToSpeech: boolean };
}

interface PersonalAccount {
  vendor: VendorId;
  model: string;
  keyLast4: string;
  enabled: boolean;
}

interface AiSetup {
  personalKeysAvailable: boolean;
  personal: PersonalAccount | null;
  serverLocal: { model: string; hears: boolean; speaks: boolean } | null;
  serverShared: boolean;
  vendors: VendorInfo[];
}

interface AiAccountSettingProps {
  authToken: string | null | undefined;
  providerMode: 'gemini' | 'local';
  onChangeProviderMode: (mode: 'gemini' | 'local') => void;
}

type Notice = { tone: 'error' | 'ok'; text: string } | null;

const CHOICES: SourceChoice[] = ['beris', 'personal', 'offline'];

/**
 * Where this person's AI answers come from: the business's own service, their own account,
 * or the offline rules. A key typed here is sent once, straight to the server, and is never
 * held anywhere in the browser afterwards.
 */
export function AiAccountSetting({ authToken, providerMode, onChangeProviderMode }: AiAccountSettingProps) {
  const { t } = useI18n();
  const groupLabelId = useId();
  const keyFieldId = useId();
  const modelFieldId = useId();
  const [setup, setSetup] = useState<AiSetup | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [wantsPersonal, setWantsPersonal] = useState(false);
  const [editing, setEditing] = useState(false);
  const [vendor, setVendor] = useState<VendorId>('openai');
  const [apiKey, setApiKey] = useState('');
  const [models, setModels] = useState<string[] | null>(null);
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState<'check' | 'save' | 'test' | 'delete' | 'switch' | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const radios = useRef<Array<HTMLButtonElement | null>>([]);

  // The key must never land in the offline queue, so these calls go straight to the server.
  const call = useCallback(
    async (method: string, url: string, body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> => {
      try {
        const response = await fetch(url, {
          method,
          headers: { 'Content-Type': 'application/json', ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        return { ok: response.ok, data };
      } catch {
        return { ok: false, data: {} };
      }
    },
    [authToken]
  );

  useEffect(() => {
    let alive = true;
    void call('GET', '/api/ai/account').then(({ ok, data }) => {
      if (!alive) return;
      if (ok && data.aiAccount) setSetup(data.aiAccount as AiSetup);
      else setLoadFailed(true);
    });
    return () => {
      alive = false;
    };
  }, [call]);

  const personal = setup?.personal ?? null;
  const choice: SourceChoice =
    providerMode === 'local' ? 'offline' : personal?.enabled || wantsPersonal ? 'personal' : 'beris';
  const activeVendor = setup?.vendors.find((entry) => entry.id === vendor) ?? null;
  const savedVendor = personal ? (setup?.vendors.find((entry) => entry.id === personal.vendor) ?? null) : null;
  const showForm = choice === 'personal' && (!personal || editing);

  const failure = (data: Record<string, unknown>, fallback: string): Notice => ({
    tone: 'error',
    text: typeof data.error === 'string' ? data.error : fallback,
  });
  const unreachable = t('ارتباط با سرور برقرار نشد. دوباره تلاش کنید.', 'Could not reach the server. Try again.');

  const applySetup = (data: Record<string, unknown>) => {
    if (data.aiAccount) setSetup(data.aiAccount as AiSetup);
  };

  const choose = async (next: SourceChoice) => {
    setNotice(null);
    if (next === 'offline') {
      onChangeProviderMode('local');
      return;
    }
    if (providerMode === 'local') onChangeProviderMode('gemini');
    if (next === 'beris') {
      setWantsPersonal(false);
      setEditing(false);
      if (personal?.enabled) {
        setBusy('switch');
        const { ok, data } = await call('PATCH', '/api/ai/account', { enabled: false });
        setBusy(null);
        if (ok) applySetup(data);
        else setNotice(failure(data, unreachable));
      }
      return;
    }
    setWantsPersonal(true);
    if (personal && !personal.enabled) {
      setBusy('switch');
      const { ok, data } = await call('PATCH', '/api/ai/account', { enabled: true });
      setBusy(null);
      if (ok) applySetup(data);
      else setNotice(failure(data, unreachable));
    }
  };

  const onRadioKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === 'ArrowDown' || event.key === 'ArrowLeft' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowRight' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = (index + step + CHOICES.length) % CHOICES.length;
    radios.current[next]?.focus();
    void choose(CHOICES[next]);
  };

  const pickVendor = (next: VendorId) => {
    setVendor(next);
    setModels(null);
    setModel('');
    setNotice(null);
  };

  const checkKey = async () => {
    setBusy('check');
    setNotice(null);
    const { ok, data } = await call('POST', '/api/ai/account/models', { vendor, apiKey: apiKey.trim() });
    setBusy(null);
    if (!ok || !Array.isArray(data.models)) {
      setModels(null);
      setNotice(failure(data, unreachable));
      return;
    }
    const list = data.models as string[];
    setModels(list);
    setModel(typeof data.suggestedModel === 'string' ? data.suggestedModel : (list[0] ?? ''));
    if (list.length === 0) {
      setNotice({ tone: 'error', text: t('این حساب مدلی برای استفاده ندارد.', 'This account has no usable model.') });
    }
  };

  const save = async () => {
    setBusy('save');
    setNotice(null);
    const { ok, data } = await call('PUT', '/api/ai/account', { vendor, apiKey: apiKey.trim(), model });
    setBusy(null);
    if (!ok) {
      setNotice(failure(data, unreachable));
      return;
    }
    // The key has done its job; nothing keeps it on this page.
    setApiKey('');
    setModels(null);
    setEditing(false);
    applySetup(data);
    setNotice({ tone: 'ok', text: t('حساب شما متصل شد.', 'Your account is connected.') });
  };

  const test = async () => {
    setBusy('test');
    setNotice(null);
    const { ok, data } = await call('POST', '/api/ai/account/test');
    setBusy(null);
    if (ok && data.ok === true) {
      setNotice({ tone: 'ok', text: t('اتصال برقرار است و پاسخ گرفتیم.', 'Connected: the service answered.') });
    } else {
      setNotice(failure(data, unreachable));
    }
  };

  const remove = async () => {
    setBusy('delete');
    setNotice(null);
    const { ok, data } = await call('DELETE', '/api/ai/account');
    setBusy(null);
    if (!ok) {
      setNotice(failure(data, unreachable));
      return;
    }
    applySetup(data);
    setWantsPersonal(false);
    setEditing(false);
    setNotice({ tone: 'ok', text: t('کلید از سرور پاک شد.', 'The key was removed from the server.') });
  };

  const berisDetail = setup?.serverLocal
    ? t(`مدل خودمان روی سرور بریس (${setup.serverLocal.model})`, `Our own model on the Beris server (${setup.serverLocal.model})`)
    : setup?.serverShared
      ? t('سرویس مشترک سرور بریس', 'The shared service of the Beris server')
      : t('هنوز روی این سرور راه‌اندازی نشده؛ تا آن زمان قواعد داخلی پاسخ می‌دهد.', 'Not set up on this server yet; the built-in rules answer until then.');
  const personalDetail = personal && savedVendor
    ? `${savedVendor.label} · ${personal.model}`
    : t('با کلید حساب OpenAI، Claude، Gemini یا Grok خودتان', 'With the key of your own OpenAI, Claude, Gemini or Grok account');

  const rows: Array<{ id: SourceChoice; title: string; detail: string }> = [
    { id: 'beris', title: t('هوش مصنوعی بریس', 'Beris AI'), detail: berisDetail },
    { id: 'personal', title: t('حساب خودم', 'My own account'), detail: personalDetail },
    { id: 'offline', title: t('بدون اینترنت', 'Offline'), detail: t('قواعد داخلی فارسی؛ عکس و صدا را نمی‌خواند.', 'Built-in Persian rules; cannot read photos or audio.') },
  ];

  const capabilityRows = (info: VendorInfo) => [
    { on: info.capabilities.chat, label: t('گفت‌وگو و دستور', 'Chat and commands') },
    { on: info.capabilities.vision, label: t('عکس فاکتور و چک', 'Invoice and cheque photos') },
    { on: info.capabilities.pdf, label: t('فایل PDF', 'PDF files') },
    { on: info.capabilities.speechToText && info.capabilities.textToSpeech, label: t('صدا', 'Voice') },
  ];
  const shownVendor = showForm ? activeVendor : savedVendor;

  return (
    <div className="space-y-3">
      <div id={groupLabelId} className="text-sm font-medium">
        {t('پاسخ‌های هوش مصنوعی از کجا بیاید؟', 'Where should AI answers come from?')}
      </div>

      <div role="radiogroup" aria-labelledby={groupLabelId} className="ai-source-list">
        {rows.map((row, index) => {
          const checked = choice === row.id;
          const disabled = row.id === 'personal' && setup !== null && !setup.personalKeysAvailable;
          return (
            <button
              key={row.id}
              ref={(node) => {
                radios.current[index] = node;
              }}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={row.title}
              tabIndex={checked ? 0 : -1}
              disabled={disabled || busy === 'switch'}
              onClick={() => void choose(row.id)}
              onKeyDown={(event) => onRadioKey(event, index)}
              className="ai-source-row"
            >
              <span className="ai-source-mark" aria-hidden="true">
                {checked && <Check className="w-3.5 h-3.5" strokeWidth={3} />}
              </span>
              <span className="min-w-0 flex-1 text-start">
                <span className="block text-sm font-medium">{row.title}</span>
                <span className="block text-xs text-[var(--text-secondary)] mt-0.5 break-words">
                  {disabled ? t('ذخیره کلید شخصی روی این سرور فعال نیست.', 'Saving personal keys is not enabled on this server.') : row.detail}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      {loadFailed && (
        <p role="alert" className="text-xs ai-account-error">
          {t('وضعیت حساب هوش مصنوعی خوانده نشد.', 'Could not read the AI account status.')}
        </p>
      )}

      {choice === 'personal' && setup && (
        <div className="space-y-3 pt-1">
          {personal && savedVendor && !editing && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                <KeyRound className="w-3.5 h-3.5" />
                <span dir="ltr">••••{personal.keyLast4}</span>
              </span>
              <span className="flex-1" />
              <button type="button" className="ai-account-btn" disabled={busy !== null} onClick={() => void test()}>
                {busy === 'test' ? t('در حال آزمایش…', 'Testing…') : t('آزمایش اتصال', 'Test connection')}
              </button>
              <button
                type="button"
                className="ai-account-btn"
                disabled={busy !== null}
                onClick={() => {
                  setVendor(personal.vendor);
                  setEditing(true);
                  setNotice(null);
                }}
              >
                {t('تغییر', 'Change')}
              </button>
              <button type="button" className="ai-account-btn ai-account-btn-danger" disabled={busy !== null} onClick={() => void remove()}>
                {busy === 'delete' ? t('در حال حذف…', 'Removing…') : t('حذف کلید', 'Remove key')}
              </button>
            </div>
          )}

          {showForm && (
            <div className="space-y-3">
              <div role="radiogroup" aria-label={t('سرویس', 'Service')} className="grid grid-cols-2 gap-2">
                {setup.vendors.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    role="radio"
                    aria-checked={vendor === entry.id}
                    onClick={() => pickVendor(entry.id)}
                    className="ai-vendor-option"
                  >
                    {entry.label}
                  </button>
                ))}
              </div>

              <div className="space-y-1.5">
                <label htmlFor={keyFieldId} className="block text-xs font-medium">
                  {t('کلید حساب', 'Account key')}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id={keyFieldId}
                    type="password"
                    dir="ltr"
                    autoComplete="off"
                    spellCheck={false}
                    value={apiKey}
                    onChange={(event) => {
                      setApiKey(event.target.value);
                      setModels(null);
                    }}
                    className="ai-account-input flex-1 min-w-0"
                  />
                  <button
                    type="button"
                    className="ai-account-btn shrink-0"
                    disabled={busy !== null || apiKey.trim().length < 16}
                    onClick={() => void checkKey()}
                  >
                    {busy === 'check' ? t('در حال بررسی…', 'Checking…') : t('بررسی کلید', 'Check key')}
                  </button>
                </div>
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  {activeVendor
                    ? t(
                        `کلید را از ${activeVendor.keyPageHint} بگیرید. روی سرور رمز می‌شود و دیگر نمایش داده نمی‌شود.`,
                        `Create the key at ${activeVendor.keyPageHint}. It is encrypted on the server and never shown again.`
                      )
                    : null}
                </p>
              </div>

              {models && models.length > 0 && (
                <div className="space-y-1.5">
                  <label htmlFor={modelFieldId} className="block text-xs font-medium">
                    {t('مدل', 'Model')}
                  </label>
                  <select
                    id={modelFieldId}
                    dir="ltr"
                    value={model}
                    onChange={(event) => setModel(event.target.value)}
                    className="ai-account-input w-full"
                  >
                    {models.map((id) => (
                      <option key={id} value={id}>
                        {id}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="ai-account-btn ai-account-btn-primary"
                  disabled={busy !== null || !models || !model}
                  onClick={() => void save()}
                >
                  {busy === 'save' ? t('در حال ذخیره…', 'Saving…') : t('ذخیره و اتصال', 'Save and connect')}
                </button>
                {personal && (
                  <button type="button" className="ai-account-btn" disabled={busy !== null} onClick={() => setEditing(false)}>
                    {t('انصراف', 'Cancel')}
                  </button>
                )}
              </div>
            </div>
          )}

          {shownVendor && (
            <div className="space-y-1.5">
              <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
                {capabilityRows(shownVendor).map((item) => (
                  <li key={item.label} className={`inline-flex items-center gap-1 ${item.on ? '' : 'text-[var(--text-secondary)]'}`}>
                    {item.on ? <Check className="w-3.5 h-3.5 text-[var(--brand-primary)]" /> : <Minus className="w-3.5 h-3.5" />}
                    <span>{item.label}</span>
                    {!item.on && <span className="sr-only">{t('(ندارد)', '(not available)')}</span>}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                {t(
                  'آنچه این سرویس ندارد از هوش مصنوعی بریس گرفته می‌شود. متن و تصویری که به دستیار می‌دهید به همین سرویس فرستاده می‌شود.',
                  'What this service lacks comes from Beris AI. Text and images you give the assistant are sent to this service.'
                )}
              </p>
            </div>
          )}
        </div>
      )}

      {notice && (
        <p
          role={notice.tone === 'error' ? 'alert' : 'status'}
          className={`text-xs leading-relaxed ${notice.tone === 'error' ? 'ai-account-error' : 'text-[var(--text-secondary)]'}`}
        >
          {notice.text}
        </p>
      )}
    </div>
  );
}
