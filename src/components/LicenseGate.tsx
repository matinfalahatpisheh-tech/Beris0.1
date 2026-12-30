/**
 * Shown before anything else when this installation needs a licence and has none that is valid here.
 * One field (the licence key), one action, and a plain reason when it does not work.
 */
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import './setup/setupWizard.css';

interface LicenseInfo {
  required: boolean;
  active: boolean;
  state: string;
  message: string;
}

const UNREACHABLE = 'به برنامه دسترسی نیست. چند لحظه بعد دوباره تلاش کنید.';

export function LicenseGate({ children }: { children: ReactNode }) {
  const [info, setInfo] = useState<LicenseInfo | null>(null);
  const [licenseKey, setLicenseKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch('/api/license/status')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(UNREACHABLE))))
      .then((data: LicenseInfo) => alive && setInfo(data))
      // An older server without licensing, or no answer: the app's own screens report the connection.
      .catch(() => alive && setInfo({ required: false, active: true, state: 'active', message: '' }));
    return () => {
      alive = false;
    };
  }, []);

  if (!info) return null;
  if (!info.required || info.active) return <>{children}</>;

  const activate = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/license/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ licenseKey }),
      });
      const data = (await res.json().catch(() => ({}))) as LicenseInfo & { error?: string };
      if (!res.ok) throw new Error(data.error || 'فعال‌سازی انجام نشد.');
      setInfo(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فعال‌سازی انجام نشد.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="setup-screen" dir="rtl" lang="fa">
      <form className="setup-card" style={{ maxWidth: 480 }} onSubmit={activate} data-testid="license-gate">
        <div>
          <h1 className="setup-title">فعال‌سازی بریس</h1>
          <p className="setup-lead">
            {info.message} کلید مجوزی را که هنگام خرید گرفته‌اید وارد کنید. فعال‌سازی به اینترنت نیاز دارد و مجوز به همین کامپیوتر اختصاص می‌یابد.
          </p>
        </div>
        {error && <p role="alert" className="setup-error">{error}</p>}
        <label className="setup-label">
          کلید مجوز
          <input
            className="setup-field tabular-nums"
            dir="ltr"
            value={licenseKey}
            onChange={(event) => setLicenseKey(event.target.value)}
            placeholder="BRS-XXXX-XXXX-XXXX"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            required
          />
        </label>
        <div className="setup-actions">
          <button type="submit" className="setup-btn is-primary" disabled={busy || !licenseKey.trim()}>
            {busy ? 'در حال فعال‌سازی…' : 'فعال‌سازی'}
          </button>
        </div>
      </form>
    </div>
  );
}
