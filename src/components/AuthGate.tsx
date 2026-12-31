import { useState, type FormEvent } from 'react';
import { safeReadJson } from '../lib/http.ts';
import { useI18n } from '../i18n/index.tsx';
import type { UserAccount } from '../engine/types.ts';

export interface GateBusiness {
  id: string;
  name: string;
  tradeSegment?: string;
  demoUnlocked?: boolean;
  /** True only when this unlocked fixture can be entered on a non-production server. */
  demoEntryAvailable?: boolean;
}

interface AuthGateProps {
  businesses: GateBusiness[];
  /** The business to open first; the person can pick another when there are several. */
  selectedId?: string;
  /** Set when a business is already open behind the gate, so switching can be called off. */
  onBack?: { label: string; run: () => void };
  onDemoEnter: (businessId: string) => Promise<{ token: string; user: UserAccount; setupRequired?: boolean }>;
  /** `registered` is true when this sign-in created the business; setupRequired also supports the empty demo fixture. */
  onSignedIn: (token: string, user: UserAccount, info?: { registered: boolean; setupRequired?: boolean }) => Promise<void>;
}

const FIELD =
  'w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm';
const PRIMARY =
  'flex-1 min-h-[44px] rounded-full bg-[var(--brand-primary)] text-white text-sm font-semibold cursor-pointer disabled:opacity-60 disabled:cursor-default';
const QUIET =
  'min-h-[44px] px-4 rounded-full bg-[var(--bg-surface-muted)] text-xs font-medium cursor-pointer';

/** Sign-in to an existing business, or registration of a new one when there is none yet. */
export function AuthGate({ businesses, selectedId, onBack, onDemoEnter, onSignedIn }: AuthGateProps) {
  const { t } = useI18n();
  const [registering, setRegistering] = useState(businesses.length === 0);
  const [businessId, setBusinessId] = useState(
    businesses.find((b) => b.id === selectedId)?.id ?? businesses[0]?.id ?? ''
  );
  const [businessName, setBusinessName] = useState('');
  const [tradeSegment, setTradeSegment] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  // Set once the server says the password is temporary (428).
  const [newPassword, setNewPassword] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [demoBusy, setDemoBusy] = useState(false);

  const selectedBusiness = businesses.find((b) => b.id === businessId);
  const businessLabel = selectedBusiness?.name ?? '';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(registering ? '/api/auth/register-business' : '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          registering
            ? { businessName, tradeSegment, ownerName, phoneOrEmail: phone, password }
            : { businessId, phoneOrEmail: phone, password, newPassword: newPassword || undefined }
        ),
      });
      if (res.status === 428) setNewPassword((v) => v ?? '');
      const data = await safeReadJson<{ token: string; user: UserAccount }>(res, 'ورود ناموفق');
      await onSignedIn(data.token, data.user, { registered: registering });
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ورود ناموفق', 'Could not sign in'));
      setBusy(false);
    }
  };

  const enterDemo = async () => {
    if (!selectedBusiness?.demoEntryAvailable || demoBusy || busy) return;
    setDemoBusy(true);
    setError(null);
    try {
      const result = await onDemoEnter(selectedBusiness.id);
      await onSignedIn(result.token, result.user, {
        registered: false,
        setupRequired: result.setupRequired === true,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ورود آزمایشی ناموفق بود', 'Demo entry failed'));
    } finally {
      setDemoBusy(false);
    }
  };

  const field = (label: string, value: string, onChange: (v: string) => void, extra: Record<string, unknown> = {}) => (
    <label className="block space-y-1.5">
      <span className="text-xs text-[var(--text-secondary)]">{label}</span>
      <input type="text" required value={value} onChange={(e) => onChange(e.target.value)} className={FIELD} {...extra} />
    </label>
  );

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--bg-canvas)]">
      <form onSubmit={submit} className="soft-card w-full max-w-md p-6 space-y-4">
        <div className="space-y-1">
          <h1 className="text-xl font-bold">
            {registering
              ? t('ساخت کسب‌وکار', 'Set up your business')
              : businesses.length === 1
                ? `${t('ورود به', 'Sign in to')} ${businessLabel}`
                : t('ورود', 'Sign in')}
          </h1>
          {registering && (
            <p className="text-sm text-[var(--text-secondary)]">
              {t('با این شماره و رمز وارد می‌شوید. در گام بعد کسب‌وکارتان را معرفی می‌کنید.',
                'You will sign in with this phone and password. Next you describe your business.')}
            </p>
          )}
        </div>

        {error && <div role="alert" className="text-sm text-[var(--status-danger)]">{error}</div>}

        {registering ? (
          <>
            {field(t('نام کسب‌وکار', 'Business name'), businessName, setBusinessName, { autoFocus: true })}
            {field(t('نام مالک', 'Owner name'), ownerName, setOwnerName, { autoComplete: 'name' })}
          </>
        ) : (
          businesses.length > 1 && (
            <label className="block space-y-1.5">
              <span className="text-xs text-[var(--text-secondary)]">{t('کسب‌وکار', 'Business')}</span>
              <select value={businessId} onChange={(e) => setBusinessId(e.target.value)} className={FIELD}>
                {businesses.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}{b.demoEntryAvailable ? t(' · نمونه', ' · Demo') : ''}
                  </option>
                ))}
              </select>
            </label>
          )
        )}

        {!registering && selectedBusiness?.demoEntryAvailable && (
          <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] p-3 space-y-2">
            <button
              type="button"
              data-testid="auth-demo-entry"
              onClick={() => void enterDemo()}
              disabled={demoBusy || busy}
              className={PRIMARY + ' w-full'}
            >
              {demoBusy
                ? t('در حال ورود به محیط نمونه…', 'Opening demo workspace…')
                : t('ورود سریع به محیط نمونه', 'Enter demo workspace')}
            </button>
            <p className="text-xs leading-5 text-[var(--text-secondary)]">
              {t('ورود با نقش مالک و بدون رمز عبور؛ اطلاعات این محیط ساختگی و مخصوص بررسی برنامه است.',
                'Enters as the owner without a password. All data in this workspace is fictional and for testing only.')}
            </p>
          </div>
        )}

        {field(t('شماره موبایل یا ایمیل', 'Phone or email'), phone, setPhone, { autoComplete: 'username' })}
        {field(t('رمز عبور', 'Password'), password, setPassword, {
          type: 'password',
          autoComplete: registering ? 'new-password' : 'current-password',
          ...(registering ? { minLength: 6 } : {}),
        })}
        {registering && (
          <p className="text-xs text-[var(--text-secondary)]">{t('حداقل ۶ کاراکتر', 'At least 6 characters')}</p>
        )}
        {!registering && newPassword !== null &&
          field(t('رمز تازه خودتان (حداقل ۶ کاراکتر)', 'Your own new password (6+ characters)'), newPassword, setNewPassword, {
            type: 'password',
            autoComplete: 'new-password',
          })}

        <div className="flex items-center gap-2">
          <button type="submit" disabled={busy} className={PRIMARY}>
            {registering ? t('ساخت و ورود', 'Create and open') : t('ورود', 'Sign In')}
          </button>
          {onBack && (
            <button type="button" onClick={onBack.run} className={QUIET}>{onBack.label}</button>
          )}
        </div>

        {businesses.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setRegistering((v) => !v);
              setError(null);
            }}
            className="w-full min-h-[44px] text-xs text-[var(--text-secondary)] cursor-pointer"
          >
            {registering
              ? t('ورود به کسب‌وکار موجود', 'Sign in to an existing business')
              : t('ساخت کسب‌وکار تازه', 'Set up a new business')}
          </button>
        )}
      </form>
    </div>
  );
}
