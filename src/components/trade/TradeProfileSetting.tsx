import { Check, Search } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import {
  CAPABILITIES,
  OWN_ARRANGEMENT_ID,
  TRADE_GROUPS,
  capabilitiesForTrade,
  resolveCapabilities,
  searchTrades,
  setCapability,
  settingsPatchFor,
  tradeById,
  type Capability,
  type TradeDef,
  type TradeGroupId,
  type TradeSettingsSlice,
} from '../../engine/trades.ts';
import { useI18n } from '../../i18n/index.tsx';
import './tradeProfile.css';

export type TradeSettingsPatch = ReturnType<typeof settingsPatchFor>;

interface TradeProfileSettingProps {
  settings: TradeSettingsSlice;
  /** The owner and the accountant change what the business shows; everyone else only sees it. */
  canEdit: boolean;
  onSave: (patch: TradeSettingsPatch) => Promise<void>;
}

/**
 * The trade of the business and the capabilities it has switched on. Choosing a trade is a preset:
 * it is previewed first and only applied on confirm. Each capability can then be switched alone.
 * Nothing here deletes anything; a capability that is off is only left out of the menus.
 */
export function TradeProfileSetting({ settings, canEdit, onSave }: TradeProfileSettingProps) {
  const { t, lang } = useI18n();
  const isEn = lang === 'en';
  const headingId = useId();
  const stored = useMemo(() => resolveCapabilities(settings), [settings]);
  const storedKey = stored.join(',');
  const [capabilities, setCapabilities] = useState<Capability[]>(stored);
  const [tradeId, setTradeId] = useState<string | undefined>(settings.trade?.id);
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<TradeGroupId | 'all'>('all');
  const [preview, setPreview] = useState<TradeDef | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  // The stored settings are the truth; what is on screen follows them whenever they change.
  useEffect(() => {
    setCapabilities(storedKey ? (storedKey.split(',') as Capability[]) : []);
    setTradeId(settings.trade?.id);
  }, [storedKey, settings.trade?.id]);

  const nameOf = (id: Capability) => {
    const def = CAPABILITIES.find((capability) => capability.id === id);
    return def ? (isEn ? def.en : def.fa) : id;
  };
  const tradeName = (trade: TradeDef) => (isEn ? trade.en : trade.fa);
  const listed = useMemo(
    () => searchTrades(query).filter((trade) => group === 'all' || trade.group === group),
    [query, group]
  );
  const currentTrade = tradeById(tradeId);
  const currentLabel = currentTrade
    ? tradeName(currentTrade)
    : tradeId
      ? t('چیدمان دلخواه', 'Own arrangement')
      : t('هنوز انتخاب نشده', 'Not chosen yet');

  const save = async (nextTradeId: string, next: Capability[], said: string) => {
    const before = { capabilities, tradeId };
    setError('');
    setBusy(true);
    setCapabilities(next);
    setTradeId(nextTradeId);
    try {
      await onSave(settingsPatchFor(nextTradeId, next));
      setNote(said);
    } catch {
      setCapabilities(before.capabilities);
      setTradeId(before.tradeId);
      setNote('');
      setError(t('ذخیره نشد. اتصال را بررسی کنید و دوباره امتحان کنید.', 'Not saved. Check the connection and try again.'));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (id: Capability) => {
    const on = !capabilities.includes(id);
    const change = setCapability(capabilities, id, on);
    if (change.refused) {
      setError('');
      setNote(
        t(
          'دست‌کم یکی از «کالا و انبار»، «خدمات»، «تولید» یا «پروژه و قرارداد» باید روشن بماند.',
          'At least one of goods, services, production or projects has to stay on.'
        )
      );
      return;
    }
    const others = change.alsoChanged.map((other) => `«${nameOf(other)}»`).join(isEn ? ', ' : '، ');
    const said = !others
      ? ''
      : on
        ? t(`«${nameOf(id)}» به ${others} نیاز دارد؛ آن هم روشن شد.`, `${nameOf(id)} needs ${others}, so it was switched on too.`)
        : t(`${others} به «${nameOf(id)}» نیاز داشت و همراهش خاموش شد.`, `${others} needed ${nameOf(id)} and was switched off with it.`);
    void save(tradeId ?? OWN_ARRANGEMENT_ID, change.capabilities, said);
  };

  const previewOn = preview ? capabilitiesForTrade(capabilities, preview.id) : [];
  const previewOff = preview ? capabilities.filter((id) => !previewOn.includes(id)) : [];

  const applyPreview = () => {
    if (!preview) return;
    const chosen = preview;
    setPicking(false);
    setPreview(null);
    setQuery('');
    setGroup('all');
    void save(chosen.id, capabilitiesForTrade(capabilities, chosen.id), '');
  };

  const general = tradeById('general');

  return (
    <section className="trade-profile" aria-labelledby={headingId}>
      <header>
        <h2 id={headingId} className="trade-profile-title">
          {t('صنف و قابلیت‌ها', 'Trade and capabilities')}
        </h2>
        <p className="trade-profile-lede">
          {t(
            'برنامه فقط بخش‌هایی را نشان می‌دهد که این‌جا روشن است. هر وقت کارتان عوض شد، همین‌جا عوضش کنید.',
            'The app shows only what is switched on here. Change it whenever the business changes.'
          )}
        </p>
      </header>

      <div className="trade-current">
        <p className="trade-current-text">
          <span className="trade-current-label">{t('صنف', 'Trade')}</span>
          <span className={`trade-current-name ${tradeId ? '' : 'is-empty'}`}>{currentLabel}</span>
        </p>
        {canEdit && !picking && (
          <button type="button" className="trade-btn" onClick={() => setPicking(true)}>
            {tradeId ? t('تغییر صنف', 'Change trade') : t('انتخاب صنف', 'Choose trade')}
          </button>
        )}
      </div>

      {picking && (
        <div className="trade-picker">
          <label className="trade-search">
            <Search className="trade-search-icon" aria-hidden="true" />
            <input
              type="search"
              name="trade-query"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="search"
              data-1p-ignore
              data-lpignore="true"
              className="trade-search-input"
              aria-label={t('جست‌وجوی صنف', 'Search trades')}
              placeholder={t('مثلاً رستوران، تعمیرگاه، پوشاک…', 'e.g. restaurant, repair shop, clothing…')}
              value={query}
              autoFocus
              onChange={(event) => {
                setQuery(event.target.value);
                setPreview(null);
              }}
            />
          </label>

          <div className="trade-groups" role="group" aria-label={t('دسته‌ها', 'Groups')}>
            {[{ id: 'all' as const, fa: 'همه', en: 'All' }, ...TRADE_GROUPS].map((item) => (
              <button
                key={item.id}
                type="button"
                className="trade-chip"
                aria-pressed={group === item.id}
                onClick={() => {
                  setGroup(item.id);
                  setPreview(null);
                }}
              >
                {isEn ? item.en : item.fa}
              </button>
            ))}
          </div>

          {listed.length > 0 ? (
            <ul className="trade-list" aria-label={t('صنف‌ها', 'Trades')}>
              {listed.map((trade) => (
                <li key={trade.id}>
                  <button
                    type="button"
                    className="trade-row"
                    aria-pressed={preview?.id === trade.id}
                    onClick={() => setPreview(trade)}
                  >
                    <span className="trade-row-name">{tradeName(trade)}</span>
                    <span className="trade-row-caps">{trade.capabilities.map(nameOf).join(' · ')}</span>
                    {trade.id === tradeId && <Check className="trade-row-check" aria-label={t('صنف فعلی', 'Current trade')} />}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="trade-empty">
              <p>{t('صنفی با این نام پیدا نشد. نام دیگری را امتحان کنید، یا:', 'No trade by that name. Try another word, or:')}</p>
              {general && (
                <button type="button" className="trade-btn" onClick={() => setPreview(general)}>
                  {tradeName(general)}
                </button>
              )}
            </div>
          )}

          {preview && (
            <div className="trade-preview" data-testid="trade-preview">
              <p className="trade-preview-title">
                {t(`با «${tradeName(preview)}» این بخش‌ها روشن می‌شود:`, `"${tradeName(preview)}" switches these on:`)}
              </p>
              <ul className="trade-preview-caps">
                {previewOn.map((id) => (
                  <li key={id}>{nameOf(id)}</li>
                ))}
              </ul>
              {previewOff.length > 0 && (
                <p className="trade-preview-off">
                  {t(
                    `خاموش می‌شود: ${previewOff.map(nameOf).join('، ')}. چیزی پاک نمی‌شود؛ فقط از منو کنار می‌رود.`,
                    `Switched off: ${previewOff.map(nameOf).join(', ')}. Nothing is deleted; it only leaves the menus.`
                  )}
                </p>
              )}
              <div className="trade-preview-actions">
                <button type="button" className="trade-btn trade-btn-primary" disabled={busy} onClick={applyPreview}>
                  {t('همین صنف', 'Use this trade')}
                </button>
                <button
                  type="button"
                  className="trade-btn"
                  onClick={() => {
                    setPicking(false);
                    setPreview(null);
                  }}
                >
                  {t('انصراف', 'Cancel')}
                </button>
              </div>
            </div>
          )}
          {!preview && (
            <button type="button" className="trade-btn trade-picker-close" onClick={() => setPicking(false)}>
              {t('بستن فهرست', 'Close the list')}
            </button>
          )}
        </div>
      )}

      <ul className="trade-caps" aria-label={t('قابلیت‌ها', 'Capabilities')}>
        {CAPABILITIES.map((capability) => {
          const on = capabilities.includes(capability.id);
          return (
            <li key={capability.id} className="trade-cap">
              <div className="trade-cap-text">
                <span className="trade-cap-name">
                  {isEn ? capability.en : capability.fa}
                  {capability.status === 'building' && (
                    <span className="trade-cap-tag">{t('در دست ساخت', 'Being built')}</span>
                  )}
                </span>
                <span className="trade-cap-hint">{isEn ? capability.hintEn : capability.hintFa}</span>
              </div>
              <button
                type="button"
                role="switch"
                className="trade-switch"
                aria-checked={on}
                aria-label={isEn ? capability.en : capability.fa}
                disabled={!canEdit || busy}
                onClick={() => toggle(capability.id)}
              >
                <span className="trade-switch-knob" aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>

      <p className="trade-note" role="status">
        {note}
      </p>
      {error && (
        <p className="trade-error" role="alert">
          {error}
        </p>
      )}
      {!canEdit && (
        <p className="trade-note">{t('تغییر این بخش با مالک یا حسابدار است.', 'The owner or the accountant changes these.')}</p>
      )}
    </section>
  );
}
