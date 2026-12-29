import { Check, Minus } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useI18n } from '../../i18n/index.tsx';
import './berisAi.css';
import { ModelSetup } from './ModelSetup.tsx';

type Role = 'chat' | 'vision' | 'hear' | 'speak';
type Missing = 'chat_model' | 'tool_model' | 'vision_model' | 'hearing_model' | 'speaking_model' | 'pdf_renderer';
type AbilityId = 'chat' | 'assistant' | 'photo' | 'pdf' | 'excel' | 'hear' | 'speak';

interface ModelRef {
  server: string;
  model: string;
}

interface AiSetup {
  connected: boolean;
  model: string | null;
  servers: string[];
  models: Array<{
    server: string;
    serverLabel: string;
    id: string;
    can: { chat: boolean; tools: boolean; vision: boolean; hears: boolean; speaks: boolean };
    declared: boolean;
  }>;
  choice: Partial<Record<Role, ModelRef>>;
  using: Record<Role, ModelRef | null>;
  missingChoices: Role[];
  abilities: Array<{ id: AbilityId; ready: boolean; model: string | null; missing: Missing | null }>;
}

interface BerisAiSettingProps {
  authToken: string | null | undefined;
  providerMode: 'beris' | 'local';
  onChangeProviderMode: (mode: 'beris' | 'local') => void;
  /** Only the owner picks models; everyone sees the state. */
  canChoose: boolean;
}

const ROLES: Role[] = ['chat', 'vision', 'hear', 'speak'];
const ABILITY_OF_ROLE: Record<Role, 'chat' | 'vision' | 'hears' | 'speaks'> = { chat: 'chat', vision: 'vision', hear: 'hears', speak: 'speaks' };
const refValue = (ref: ModelRef | null | undefined) => (ref ? `${ref.server}|${ref.model}` : '');

/** Whether the business's own AI is connected, what it can do, and which installed model does each job. */
export function BerisAiSetting({ authToken, providerMode, onChangeProviderMode, canChoose }: BerisAiSettingProps) {
  const { t } = useI18n();
  const groupLabelId = useId();
  const abilitiesLabelId = useId();
  const fieldId = useId();
  const [setup, setSetup] = useState<AiSetup | null>(null);
  const [busy, setBusy] = useState<'refresh' | 'save' | 'test' | null>(null);
  const [notice, setNotice] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null);
  const [looks, setLooks] = useState(0);
  const radios = useRef<Array<HTMLButtonElement | null>>([]);
  const unreachable = t('ارتباط با سرور برقرار نشد. دوباره تلاش کنید.', 'Could not reach the server. Try again.');

  const call = useCallback(
    async (method: string, url: string, body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> => {
      try {
        const response = await fetch(url, {
          method,
          headers: { 'Content-Type': 'application/json', ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}) },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        return { ok: response.ok, data: (await response.json().catch(() => ({}))) as Record<string, unknown> };
      } catch {
        return { ok: false, data: {} };
      }
    },
    [authToken]
  );

  const receive = ({ ok, data }: { ok: boolean; data: Record<string, unknown> }) => {
    if (ok && data.ai) setSetup(data.ai as AiSetup);
    else setNotice({ tone: 'error', text: typeof data.error === 'string' ? data.error : unreachable });
  };

  useEffect(() => {
    let alive = true;
    void call('GET', '/api/ai/local').then((answer) => {
      if (alive) receive(answer);
    });
    return () => {
      alive = false;
    };
    // `receive` only sets state; reloading on a language change would be a wasted request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [call]);

  const refresh = async () => {
    setBusy('refresh');
    setNotice(null);
    receive(await call('GET', '/api/ai/local?refresh=1'));
    setLooks((count) => count + 1);
    setBusy(null);
  };

  const choose = async (role: Role, value: string) => {
    const split = value.indexOf('|');
    setBusy('save');
    setNotice(null);
    receive(await call('PUT', '/api/ai/local', { [role]: value ? { server: value.slice(0, split), model: value.slice(split + 1) } : null }));
    setBusy(null);
  };

  const test = async () => {
    setBusy('test');
    setNotice(null);
    const { ok, data } = await call('POST', '/api/ai/local/test');
    setBusy(null);
    if (ok) {
      const seconds = Math.max(1, Math.round(Number(data.tookMs) / 1000));
      setNotice({
        tone: 'ok',
        text: t(`مدل پاسخ داد؛ ${seconds.toLocaleString('fa-IR')} ثانیه طول کشید.`, `The model answered in ${seconds} s.`),
      });
    } else {
      setNotice({ tone: 'error', text: typeof data.error === 'string' ? data.error : unreachable });
    }
  };

  const rows = [
    {
      mode: 'beris' as const,
      title: t('هوش مصنوعی بریس', 'Beris AI'),
      detail: !setup
        ? t('در حال جست‌وجوی مدل…', 'Looking for the model…')
        : setup.connected
          ? t(`وصل است · ${setup.model}`, `Connected · ${setup.model}`)
          : t('وصل نیست؛ تا وصل شدن، قواعد داخلی پاسخ می‌دهد.', 'Not connected; the built-in rules answer until it is.'),
    },
    {
      mode: 'local' as const,
      title: t('قواعد داخلی', 'Built-in rules'),
      detail: t('بدون مدل؛ عکس، فایل و صدا را نمی‌خواند.', 'No model; cannot read photos, files or voice.'),
    },
  ];

  const onRadioKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const next = 1 - index;
    radios.current[next]?.focus();
    onChangeProviderMode(rows[next].mode);
  };

  const abilityLabel: Record<AbilityId, string> = {
    chat: t('گفت‌وگو و دستور', 'Chat and commands'),
    assistant: t('دستیار با ابزار و مغایرت‌گیری', 'Assistant with tools and reconciliation'),
    photo: t('خواندن عکس فاکتور و چک', 'Reading invoice and cheque photos'),
    pdf: t('خواندن PDF', 'Reading PDF'),
    excel: t('تحلیل فایل اکسل', 'Analysing Excel files'),
    hear: t('فهمیدن صدا', 'Understanding voice'),
    speak: t('خواندن پاسخ با صدا', 'Reading answers aloud'),
  };
  const missingLabel: Record<Missing, string> = {
    chat_model: t('مدل گفت‌وگو نصب نیست', 'No chat model is installed'),
    tool_model: t('این مدل کار با ابزار را بلد نیست', 'This model cannot use tools'),
    vision_model: t('مدلی که عکس ببیند نصب نیست', 'No model that can see is installed'),
    hearing_model: t('مدل شنیدن صدا نصب نیست', 'No hearing model is installed'),
    speaking_model: t('مدل خواندن متن نصب نیست', 'No speaking model is installed'),
    pdf_renderer: t('برنامهٔ pdftoppm روی سرور نیست', 'pdftoppm is not on the server'),
  };
  const roleLabel: Record<Role, string> = {
    chat: t('گفت‌وگو و دستیار', 'Chat and assistant'),
    vision: t('خواندن عکس و PDF', 'Reading photos and PDF'),
    hear: t('شنیدن صدا', 'Hearing'),
    speak: t('خواندن متن', 'Speaking'),
  };

  return (
    <div className="space-y-3">
      <div id={groupLabelId} className="text-sm font-medium">
        {t('پاسخ‌های هوش مصنوعی از کجا بیاید؟', 'Where should AI answers come from?')}
      </div>

      <div role="radiogroup" aria-labelledby={groupLabelId} className="ai-source-list">
        {rows.map((row, index) => {
          const checked = providerMode === row.mode;
          return (
            <button
              key={row.mode}
              ref={(node) => {
                radios.current[index] = node;
              }}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={row.title}
              tabIndex={checked ? 0 : -1}
              onClick={() => onChangeProviderMode(row.mode)}
              onKeyDown={(event) => onRadioKey(event, index)}
              className="ai-source-row"
            >
              <span className="ai-source-mark" aria-hidden="true">
                {checked && <Check className="w-3.5 h-3.5" strokeWidth={3} />}
              </span>
              <span className="min-w-0 flex-1 text-start">
                <span className="block text-sm font-medium">{row.title}</span>
                <span className="block text-xs text-[var(--text-secondary)] mt-0.5 break-words">{row.detail}</span>
              </span>
            </button>
          );
        })}
      </div>

      {setup && providerMode === 'beris' && (
        <>
          <div id={abilitiesLabelId} className="text-xs font-medium pt-1">
            {t('توانایی‌ها', 'Abilities')}
          </div>
          <ul aria-labelledby={abilitiesLabelId} className="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-2 text-xs">
            {setup.abilities.map((item) => (
              <li key={item.id} className="flex items-start gap-2 min-w-0">
                {item.ready ? (
                  <Check className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--brand-primary)]" aria-hidden="true" />
                ) : (
                  <Minus className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
                )}
                <span className="min-w-0">
                  <span className="block">{abilityLabel[item.id]}</span>
                  <span className="block text-[var(--text-secondary)] break-words">
                    {item.ready ? t('کار می‌کند', 'Works') : item.missing ? missingLabel[item.missing] : null}
                  </span>
                </span>
              </li>
            ))}
          </ul>

          {setup.missingChoices.length > 0 && (
            <p role="status" className="text-xs text-[var(--status-warning)] leading-relaxed">
              {t(
                `مدل انتخاب‌شده برای «${setup.missingChoices.map((role) => roleLabel[role]).join('، ')}» دیگر نصب نیست.`,
                `The model chosen for ${setup.missingChoices.map((role) => roleLabel[role]).join(', ')} is no longer installed.`
              )}
            </p>
          )}

          {canChoose && setup.models.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              {ROLES.map((role) => {
                const able = setup.models.filter((model) => !model.declared || model.can[ABILITY_OF_ROLE[role]]);
                const chosen = setup.missingChoices.includes(role) ? '' : refValue(setup.choice[role]);
                if (able.length === 0) return null;
                return (
                  <div key={role} className="space-y-1.5 min-w-0">
                    <label htmlFor={`${fieldId}-${role}`} className="block text-xs font-medium">
                      {roleLabel[role]}
                    </label>
                    <select
                      id={`${fieldId}-${role}`}
                      value={chosen}
                      disabled={busy !== null}
                      onChange={(event) => void choose(role, event.target.value)}
                      className="ai-model-select w-full"
                    >
                      <option value="">
                        {setup.using[role] && !chosen
                          ? t(`خودکار (${setup.using[role]!.model})`, `Automatic (${setup.using[role]!.model})`)
                          : t('خودکار', 'Automatic')}
                      </option>
                      {able.map((model) => (
                        <option key={refValue({ server: model.server, model: model.id })} value={refValue({ server: model.server, model: model.id })}>
                          {setup.servers.length > 1 ? `${model.id} · ${model.serverLabel}` : model.id}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="ai-setting-btn" disabled={busy !== null} onClick={() => void refresh()}>
              {busy === 'refresh' ? t('در حال جست‌وجو…', 'Looking…') : t('دوباره بگرد', 'Look again')}
            </button>
            {canChoose && setup.connected && (
              <button type="button" className="ai-setting-btn" disabled={busy !== null} onClick={() => void test()}>
                {busy === 'test' ? t('منتظر پاسخ مدل…', 'Waiting for the model…') : t('آزمایش', 'Test')}
              </button>
            )}
          </div>
          {canChoose && <ModelSetup key={looks} authToken={authToken} onReady={() => void refresh()} />}
          {!canChoose && !setup.connected && (
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              {t('مالک کسب‌وکار می‌تواند مدل را از همین صفحه راه‌اندازی کند.', 'The owner can set the model up from this page.')}
            </p>
          )}
          <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
            {t(
              'مدل روی رایانهٔ خود کسب‌وکار اجرا می‌شود و متن، عکس، فایل و صدا به هیچ سرویس بیرونی فرستاده نمی‌شود. عددهای حسابداری را بریس حساب می‌کند و ثبت با تأیید شماست.',
              'The model runs on the business’s own computer; text, photos, files and voice are not sent to any outside service. Beris computes the accounting numbers, and nothing is posted until you confirm.'
            )}
          </p>
        </>
      )}

      {notice && (
        <p
          role={notice.tone === 'error' ? 'alert' : 'status'}
          className={`text-xs leading-relaxed ${notice.tone === 'error' ? 'text-[var(--status-danger)]' : 'text-[var(--text-secondary)]'}`}
        >
          {notice.text}
        </p>
      )}
    </div>
  );
}
