/**
 * First-run setup, shown once right after a business is registered.
 * The owner describes the business in their own words, or fills the form; either way every value is
 * shown and can be corrected before anything is saved, and the whole setup can be left for later.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { readBusinessDescription, type BusinessDescriptionReading } from '../../engine/businessDescription.ts';
import { toPersianDigits } from '../../engine/persian.ts';
import { capabilitiesForTrade, settingsPatchFor, TRADE_GROUPS, TRADES, tradeById } from '../../engine/trades.ts';
import { useI18n } from '../../i18n/index.tsx';
import { safeReadJson } from '../../lib/http.ts';
import './setupWizard.css';

interface OfficeRow { key: string; name: string; location: string; activities: string }
interface WarehouseRow { key: string; name: string; location: string; officeKey: string }
interface PersonRow { key: string; name: string; duties: string; officeKeys: string[]; warehouseKeys: string[] }

interface SetupWizardProps {
  token: string;
  businessName: string;
  existingWarehouses: Array<{ id: string; name: string }>;
  onDone: () => Promise<void> | void;
  onSkip: () => void;
}

type StepId = 'describe' | 'offices' | 'warehouses' | 'people' | 'review';
const STEPS: StepId[] = ['describe', 'offices', 'warehouses', 'people', 'review'];
const MAX_PREFILL = 20;

let rowSeq = 0;
const nextKey = (prefix: string) => `${prefix}${++rowSeq}`;
const blankOffice = (name = ''): OfficeRow => ({ key: nextKey('o'), name, location: '', activities: '' });
const blankWarehouse = (officeKey = '', name = ''): WarehouseRow => ({ key: nextKey('w'), name, location: '', officeKey });
const blankPerson = (): PersonRow => ({ key: nextKey('p'), name: '', duties: '', officeKeys: [], warehouseKeys: [] });
const toggled = (list: string[], key: string) => (list.includes(key) ? list.filter((item) => item !== key) : [...list, key]);

export function SetupWizard({ token, businessName, existingWarehouses, onDone, onSkip }: SetupWizardProps) {
  const { t, lang } = useI18n();
  const isEn = lang === 'en';
  const num = (value: number) => (isEn ? String(value) : toPersianDigits(value));

  const [step, setStep] = useState<StepId>('describe');
  const [description, setDescription] = useState('');
  const [reading, setReading] = useState<BusinessDescriptionReading | null>(null);
  const [tradeId, setTradeId] = useState('');
  const [offices, setOffices] = useState<OfficeRow[]>(() => [blankOffice()]);
  const [warehouses, setWarehouses] = useState<WarehouseRow[]>([]);
  const [people, setPeople] = useState<PersonRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Saving has two steps (the structure, then the trade). Once the structure is stored it is not sent again.
  const [structureSaved, setStructureSaved] = useState(false);
  const saving = useRef(false);
  // The same form goes out under the same key, so the server recognises a repeat whose answer was lost.
  const lastSent = useRef<{ body: string; key: string } | null>(null);

  // Moving to a step puts focus on its title, so a keyboard or screen-reader user knows the screen changed.
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    titleRef.current?.focus();
  }, [step]);

  const stepIndex = STEPS.indexOf(step);
  const namedOffices = useMemo(() => offices.filter((office) => office.name.trim()), [offices]);
  const namedWarehouses = useMemo(() => warehouses.filter((warehouse) => warehouse.name.trim()), [warehouses]);
  const namedPeople = useMemo(() => people.filter((person) => person.name.trim()), [people]);

  const go = (next: StepId) => {
    setError(null);
    setStep(next);
  };

  /** Free text: fill the form with what was understood; the owner checks it on the next screens. */
  const useDescription = () => {
    const read = readBusinessDescription(description);
    setReading(read);
    if (read.tradeId) setTradeId(read.tradeId);
    const officeCount = Math.min(read.offices ?? 1, MAX_PREFILL);
    const nextOffices = Array.from({ length: officeCount }, (_, i) =>
      blankOffice(officeCount === 1 ? t('دفتر مرکزی', 'Head office') : i === 0 ? t('دفتر مرکزی', 'Head office') : `${t('شعبه', 'Branch')} ${num(i + 1)}`)
    );
    setOffices(nextOffices);
    setWarehouses(
      Array.from({ length: Math.min(read.warehouses ?? 0, MAX_PREFILL) }, (_, i) =>
        blankWarehouse(nextOffices[Math.min(i, nextOffices.length - 1)].key, `${t('انبار', 'Warehouse')} ${num(i + 1)}`)
      )
    );
    setPeople(Array.from({ length: Math.min(read.people ?? 0, MAX_PREFILL) }, () => blankPerson()));
    go('offices');
  };

  const validate = (): string | null => {
    if (step === 'offices') {
      if (!tradeId) return t('صنف کسب‌وکار را انتخاب کنید.', 'Choose the trade of the business.');
      if (namedOffices.length === 0) return t('دست‌کم نام یک دفتر یا شعبه را بنویسید.', 'Name at least one office or branch.');
    }
    return null;
  };

  const next = () => {
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    go(STEPS[stepIndex + 1]);
  };

  const save = async () => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(null);
    const officeKeys = new Set(namedOffices.map((office) => office.key));
    const warehouseKeys = new Set(namedWarehouses.map((warehouse) => warehouse.key));
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
    let stored = structureSaved;
    try {
      if (!stored) {
        const body = JSON.stringify({
          offices: namedOffices,
          warehouses: namedWarehouses.map((warehouse) => ({ ...warehouse, officeKey: officeKeys.has(warehouse.officeKey) ? warehouse.officeKey : null })),
          people: namedPeople.map((person) => ({
            name: person.name,
            duties: person.duties,
            officeKeys: person.officeKeys.filter((key) => officeKeys.has(key)),
            warehouseKeys: person.warehouseKeys.filter((key) => warehouseKeys.has(key)),
          })),
        });
        if (lastSent.current?.body !== body) {
          lastSent.current = { body, key: `setup-${Date.now()}-${Math.random().toString(36).slice(2, 10)}` };
        }
        const structure = await fetch('/api/setup/structure', {
          method: 'POST',
          headers: { ...headers, 'Idempotency-Key': lastSent.current.key },
          body,
        });
        await safeReadJson(structure, t('ثبت ساختار ناموفق بود', 'Could not save the structure'));
        stored = true;
        setStructureSaved(true);
      }
      if (tradeById(tradeId)) {
        const settings = await fetch('/api/settings', {
          method: 'POST',
          headers,
          body: JSON.stringify(settingsPatchFor(tradeId, capabilitiesForTrade([], tradeId))),
        });
        await safeReadJson(settings, t('ثبت صنف ناموفق بود', 'Could not save the trade'));
      }
      await onDone();
    } catch (err) {
      const message = err instanceof Error ? err.message : t('ثبت ناموفق بود', 'Could not save');
      // Say what is already stored, so the owner knows a second try does not repeat it.
      setError(stored ? t(`دفترها، انبارها و کارکنان ثبت شدند، اما صنف ثبت نشد: ${message} دوباره «ثبت و ورود به برنامه» را بزنید.`, `Offices, warehouses and people are saved, but the trade is not: ${message} Press save again.`) : message);
      setBusy(false);
    } finally {
      saving.current = false;
    }
  };

  const officeName = (key: string) => namedOffices.find((office) => office.key === key)?.name ?? '';

  const titles: Record<StepId, [string, string]> = {
    describe: [t(`${businessName} را معرفی کنید`, `Tell us about ${businessName}`), t('در یکی دو جمله بنویسید چه کاری می‌کنید، چند شعبه، انبار و کارمند دارید. هرچه را متوجه شویم در فرم می‌گذاریم و بقیه را می‌پرسیم؛ پیش از ثبت همه را می‌بینید و اصلاح می‌کنید.', 'In a sentence or two: what you do, and how many branches, warehouses and staff you have. We fill the form with what we understand and ask for the rest; you check everything before it is saved.')],
    offices: [t('صنف، دفترها و شعبه‌ها', 'Trade, offices and branches'), t('هر دفتر یا شعبه کجاست و چه کاری در آن انجام می‌شود؟', 'Where is each office or branch, and what is done there?')],
    warehouses: [t('انبارها', 'Warehouses'), t('هر انبار کجاست و به کدام دفتر یا شعبه مربوط است؟ اگر انباری ندارید، همین‌طور ادامه دهید.', 'Where is each warehouse and which office does it belong to? If you have none, just continue.')],
    people: [t('کارکنان', 'People'), t('هر نفر چه وظیفه‌ای دارد و در کدام دفترها و انبارها کار می‌کند؟ یک نفر می‌تواند در چند جا باشد. حساب ورود و سطح دسترسی را بعداً در تنظیمات می‌دهید.', 'What does each person do, and in which offices and warehouses? One person can be in several. Sign-in accounts and permissions are given later in Settings.')],
    review: [t('مرور و ثبت', 'Review and save'), t('اگر چیزی درست نیست برگردید و اصلاح کنید. بعد از ثبت هم می‌توانید در تنظیمات تغییر دهید.', 'Go back to correct anything. You can also change it later in Settings.')],
  };

  return (
    <div className="setup-screen">
      <div className="setup-card" data-testid="setup-wizard">
        <div className="setup-steps" role="group" aria-label={t(`گام ${num(stepIndex + 1)} از ${num(STEPS.length)}`, `Step ${stepIndex + 1} of ${STEPS.length}`)}>
          {STEPS.map((id, index) => (
            <span key={id} className={`setup-step-dot ${index <= stepIndex ? 'is-done' : ''}`} aria-hidden="true" />
          ))}
          <span className="setup-step-count tabular-nums">{t(`گام ${num(stepIndex + 1)} از ${num(STEPS.length)}`, `Step ${stepIndex + 1} of ${STEPS.length}`)}</span>
        </div>

        <div>
          <h1 ref={titleRef} tabIndex={-1} className="setup-title">{titles[step][0]}</h1>
          <p className="setup-lead">{titles[step][1]}</p>
        </div>

        {error && <p role="alert" className="setup-error">{error}</p>}

        {step === 'describe' && (
          <div className="setup-body">
            <label className="setup-label">
              {t('توضیح کسب‌وکار', 'About the business')}
              <textarea
                className="setup-field"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder={t('مثلاً: پخش لبنیات هستیم، دو شعبه در تهران و کرج داریم، سه انبار و دوازده کارمند.', 'For example: we distribute dairy, two branches in Tehran and Karaj, three warehouses and twelve staff.')}
              />
            </label>
          </div>
        )}

        {step === 'offices' && (
          <div className="setup-body">
            {reading && (
              <p className="setup-note">
                {reading.missing.length === 0
                  ? t('از توضیح شما صنف و تعداد شعبه، انبار و کارمند را برداشتیم. لطفاً بررسی و کامل کنید.', 'We read the trade and the number of branches, warehouses and staff from your description. Please check and complete them.')
                  : t(`از توضیح شما این‌ها را متوجه نشدیم و باید خودتان وارد کنید: ${reading.missing.map((item) => ({ trade: 'صنف', offices: 'تعداد دفتر و شعبه', warehouses: 'تعداد انبار', people: 'تعداد کارکنان' })[item]).join('، ')}.`, `Not found in your description, please enter: ${reading.missing.join(', ')}.`)}
              </p>
            )}
            <label className="setup-label">
              {t('صنف کسب‌وکار', 'Trade')}
              <select className="setup-field" value={tradeId} onChange={(event) => setTradeId(event.target.value)}>
                <option value="">{t('انتخاب کنید', 'Choose')}</option>
                {TRADE_GROUPS.map((group) => (
                  <optgroup key={group.id} label={isEn ? group.en : group.fa}>
                    {TRADES.filter((trade) => trade.group === group.id).map((trade) => (
                      <option key={trade.id} value={trade.id}>{isEn ? trade.en : trade.fa}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            {offices.map((office, index) => (
              <div key={office.key} className="setup-item">
                <div className="setup-item-head">
                  <span className="setup-item-title">{t(`دفتر یا شعبه ${num(index + 1)}`, `Office ${index + 1}`)}</span>
                  {offices.length > 1 && (
                    <button type="button" className="setup-link" onClick={() => setOffices((list) => list.filter((item) => item.key !== office.key))}>
                      {t('حذف', 'Remove')}
                    </button>
                  )}
                </div>
                <div className="setup-row">
                  <label className="setup-label">
                    {t('نام', 'Name')}
                    <input className="setup-field" value={office.name} onChange={(event) => setOffices((list) => list.map((item) => (item.key === office.key ? { ...item, name: event.target.value } : item)))} />
                  </label>
                  <label className="setup-label">
                    {t('شهر یا نشانی', 'City or address')}
                    <input className="setup-field" value={office.location} onChange={(event) => setOffices((list) => list.map((item) => (item.key === office.key ? { ...item, location: event.target.value } : item)))} />
                  </label>
                </div>
                <label className="setup-label">
                  {t('چه کاری در آن انجام می‌شود؟', 'What is done there?')}
                  <input className="setup-field" value={office.activities} placeholder={t('مثلاً فروش، حسابداری، پخش', 'e.g. sales, accounting, distribution')} onChange={(event) => setOffices((list) => list.map((item) => (item.key === office.key ? { ...item, activities: event.target.value } : item)))} />
                </label>
              </div>
            ))}
            <div>
              <button type="button" className="setup-btn" onClick={() => setOffices((list) => [...list, blankOffice()])}>
                {t('افزودن دفتر یا شعبه', 'Add an office or branch')}
              </button>
            </div>
          </div>
        )}

        {step === 'warehouses' && (
          <div className="setup-body">
            {existingWarehouses.length > 0 && (
              <p className="setup-note">{t(`انبارهای ثبت‌شدهٔ قبلی سر جای خود می‌مانند: ${existingWarehouses.map((w) => w.name).join('، ')}`, `Existing warehouses stay: ${existingWarehouses.map((w) => w.name).join(', ')}`)}</p>
            )}
            {warehouses.map((warehouse, index) => (
              <div key={warehouse.key} className="setup-item">
                <div className="setup-item-head">
                  <span className="setup-item-title">{t(`انبار ${num(index + 1)}`, `Warehouse ${index + 1}`)}</span>
                  <button type="button" className="setup-link" onClick={() => setWarehouses((list) => list.filter((item) => item.key !== warehouse.key))}>
                    {t('حذف', 'Remove')}
                  </button>
                </div>
                <div className="setup-row">
                  <label className="setup-label">
                    {t('نام', 'Name')}
                    <input className="setup-field" value={warehouse.name} onChange={(event) => setWarehouses((list) => list.map((item) => (item.key === warehouse.key ? { ...item, name: event.target.value } : item)))} />
                  </label>
                  <label className="setup-label">
                    {t('شهر یا نشانی', 'City or address')}
                    <input className="setup-field" value={warehouse.location} onChange={(event) => setWarehouses((list) => list.map((item) => (item.key === warehouse.key ? { ...item, location: event.target.value } : item)))} />
                  </label>
                </div>
                <label className="setup-label">
                  {t('مربوط به کدام دفتر یا شعبه؟', 'Belongs to which office?')}
                  <select className="setup-field" value={warehouse.officeKey} onChange={(event) => setWarehouses((list) => list.map((item) => (item.key === warehouse.key ? { ...item, officeKey: event.target.value } : item)))}>
                    <option value="">{t('هیچ‌کدام', 'None')}</option>
                    {namedOffices.map((office) => (
                      <option key={office.key} value={office.key}>{office.name}</option>
                    ))}
                  </select>
                </label>
              </div>
            ))}
            <div>
              <button type="button" className="setup-btn" onClick={() => setWarehouses((list) => [...list, blankWarehouse(namedOffices[0]?.key ?? '')])}>
                {t('افزودن انبار', 'Add a warehouse')}
              </button>
            </div>
          </div>
        )}

        {step === 'people' && (
          <div className="setup-body">
            {people.map((person, index) => (
              <div key={person.key} className="setup-item">
                <div className="setup-item-head">
                  <span className="setup-item-title">{t(`نفر ${num(index + 1)}`, `Person ${index + 1}`)}</span>
                  <button type="button" className="setup-link" onClick={() => setPeople((list) => list.filter((item) => item.key !== person.key))}>
                    {t('حذف', 'Remove')}
                  </button>
                </div>
                <div className="setup-row">
                  <label className="setup-label">
                    {t('نام و نام خانوادگی', 'Full name')}
                    <input className="setup-field" value={person.name} onChange={(event) => setPeople((list) => list.map((item) => (item.key === person.key ? { ...item, name: event.target.value } : item)))} />
                  </label>
                  <label className="setup-label">
                    {t('مسئولیت و وظیفه', 'Duties')}
                    <input className="setup-field" value={person.duties} placeholder={t('مثلاً حسابدار، انباردار، فروشنده', 'e.g. accountant, storekeeper, sales')} onChange={(event) => setPeople((list) => list.map((item) => (item.key === person.key ? { ...item, duties: event.target.value } : item)))} />
                  </label>
                </div>
                {namedOffices.length > 0 && (
                  <fieldset className="setup-label">
                    <legend>{t('در کدام دفترها و شعبه‌ها کار می‌کند؟', 'Works in which offices?')}</legend>
                    <div className="setup-checks">
                      {namedOffices.map((office) => (
                        <label key={office.key} className="setup-check">
                          <input type="checkbox" checked={person.officeKeys.includes(office.key)} onChange={() => setPeople((list) => list.map((item) => (item.key === person.key ? { ...item, officeKeys: toggled(item.officeKeys, office.key) } : item)))} />
                          {office.name}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                )}
                {namedWarehouses.length > 0 && (
                  <fieldset className="setup-label">
                    <legend>{t('مسئول کدام انبارهاست؟', 'Responsible for which warehouses?')}</legend>
                    <div className="setup-checks">
                      {namedWarehouses.map((warehouse) => (
                        <label key={warehouse.key} className="setup-check">
                          <input type="checkbox" checked={person.warehouseKeys.includes(warehouse.key)} onChange={() => setPeople((list) => list.map((item) => (item.key === person.key ? { ...item, warehouseKeys: toggled(item.warehouseKeys, warehouse.key) } : item)))} />
                          {warehouse.name}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                )}
              </div>
            ))}
            <div>
              <button type="button" className="setup-btn" onClick={() => setPeople((list) => [...list, blankPerson()])}>
                {t('افزودن نفر', 'Add a person')}
              </button>
            </div>
          </div>
        )}

        {step === 'review' && (
          <dl className="setup-summary">
            <dt>{t('صنف', 'Trade')}</dt>
            <dd>{tradeById(tradeId) ? (isEn ? tradeById(tradeId)!.en : tradeById(tradeId)!.fa) : t('انتخاب نشده', 'Not chosen')}</dd>
            <dt>{t(`دفترها و شعبه‌ها (${num(namedOffices.length)})`, `Offices (${namedOffices.length})`)}</dt>
            <dd>{namedOffices.map((office) => [office.name, office.location, office.activities].filter(Boolean).join(' · ')).join('؛ ') || '—'}</dd>
            <dt>{t(`انبارهای تازه (${num(namedWarehouses.length)})`, `New warehouses (${namedWarehouses.length})`)}</dt>
            <dd>{namedWarehouses.map((warehouse) => [warehouse.name, warehouse.location, officeName(warehouse.officeKey)].filter(Boolean).join(' · ')).join('؛ ') || '—'}</dd>
            <dt>{t(`کارکنان (${num(namedPeople.length)})`, `People (${namedPeople.length})`)}</dt>
            <dd>{namedPeople.map((person) => [person.name, person.duties].filter(Boolean).join(' · ')).join('؛ ') || '—'}</dd>
          </dl>
        )}

        <div className="setup-actions">
          {step === 'describe' ? (
            <>
              <button type="button" className="setup-btn is-primary" disabled={!description.trim()} onClick={useDescription}>
                {t('ادامه', 'Continue')}
              </button>
              <button type="button" className="setup-btn" onClick={() => { setReading(null); go('offices'); }}>
                {t('ترجیح می‌دهم فرم را پر کنم', 'I would rather fill in the form')}
              </button>
            </>
          ) : step === 'review' ? (
            <>
              <button type="button" className="setup-btn is-primary" disabled={busy} onClick={save}>
                {busy ? t('در حال ثبت…', 'Saving…') : t('ثبت و ورود به برنامه', 'Save and open the app')}
              </button>
              <button type="button" className="setup-btn" disabled={busy || structureSaved} onClick={() => go(STEPS[stepIndex - 1])}>
                {t('برگشت', 'Back')}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="setup-btn is-primary" onClick={next}>
                {t('ادامه', 'Continue')}
              </button>
              <button type="button" className="setup-btn" onClick={() => go(STEPS[stepIndex - 1])}>
                {t('برگشت', 'Back')}
              </button>
            </>
          )}
          <span className="setup-spacer" />
          <button type="button" className="setup-link" disabled={busy} onClick={onSkip}>
            {t('بعداً انجام می‌دهم', 'I will do this later')}
          </button>
        </div>
      </div>
    </div>
  );
}
