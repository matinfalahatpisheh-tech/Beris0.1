import type { Express, NextFunction, Request, Response } from 'express';
import { activateLicense, currentLicense, LicenseError, type LicenseEnvironment, licenseEnvironment, refreshLicense } from '../license/licenseService.ts';
import type { LicenseState } from '../license/licenseToken.ts';

const MESSAGE: Record<LicenseState, string> = {
  active: '',
  missing: 'این برنامه هنوز روی این کامپیوتر فعال نشده است.',
  invalid: 'فایل مجوز این برنامه معتبر نیست. دوباره فعال‌سازی کنید.',
  wrong_machine: 'این مجوز برای کامپیوتر دیگری صادر شده است.',
  expired: 'مدت مجوز این برنامه تمام شده است.',
  recheck_required: 'مجوز باید دوباره به‌صورت آنلاین تأیید شود. به اینترنت وصل شوید و دوباره تلاش کنید.',
  refused: 'سرور مجوز دیگر این مجوز را برای این کامپیوتر تأیید نمی‌کند. کلید مجوز را دوباره وارد کنید یا با پشتیبانی تماس بگیرید.',
};

function publicStatus() {
  const environment = licenseEnvironment();
  if (!environment.required) return { required: false, active: true, state: 'active' as LicenseState, message: '' };
  const status = currentLicense(environment);
  return {
    required: true,
    active: status.state === 'active',
    state: status.state,
    message: MESSAGE[status.state],
    customer: status.customer,
    validUntilIso: status.validUntilIso ?? null,
    recheckByIso: status.recheckByIso,
  };
}

/** Until the installation is licensed, the only API that answers is licensing itself (and the health check). */
export function licenseGuard(req: Request, res: Response, next: NextFunction): void {
  // Routes are matched without regard to case, so the lock reads the address the same way.
  const path = req.path.toLowerCase();
  if (!path.startsWith('/api/') || path.startsWith('/api/license/') || path === '/api/health') return next();
  const status = publicStatus();
  if (status.active) return next();
  res.status(402).json({ error: status.message, code: 'license_required', state: status.state });
}

let confirming: Promise<void> | null = null;

/** One online confirmation at a time, however many pages ask. It never rejects. */
function confirmOnline(environment: LicenseEnvironment): Promise<void> {
  confirming ??= refreshLicense(environment)
    .catch(() => undefined)
    .finally(() => {
      confirming = null;
    });
  return confirming;
}

export function registerLicenseRoutes(app: Express): void {
  app.get('/api/license/status', async (_req, res) => {
    const environment = licenseEnvironment();
    if (environment.required) {
      const status = currentLicense(environment);
      // Old enough to confirm again: try quietly. A licence that is still good does not wait for the
      // answer (a licence server that cannot be reached would hold every page for its whole timeout);
      // one past its date does, because the answer decides whether the program opens.
      if (status.refreshDue) {
        const confirmation = confirmOnline(environment);
        if (status.state !== 'active') await confirmation;
      }
    }
    res.json(publicStatus());
  });

  app.post('/api/license/activate', async (req, res) => {
    try {
      await activateLicense(String(req.body?.licenseKey ?? ''));
      res.json(publicStatus());
    } catch (err) {
      const status = err instanceof LicenseError ? err.statusCode : 400;
      res.status(status).json({ error: err instanceof Error ? err.message : 'فعال‌سازی انجام نشد.' });
    }
  });
}
