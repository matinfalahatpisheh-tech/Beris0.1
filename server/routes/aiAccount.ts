import type { Express } from 'express';
import {
  deleteUserAiCredential,
  getUserAiCredentialSummary,
  loadUserAiCredential,
  saveUserAiCredential,
  setUserAiCredentialEnabled,
  setUserAiCredentialModel,
} from '../ai/credentialStore.ts';
import { aiSourcesFor, describeAiSetup, describeSourceFailure, listModelsForKey } from '../ai/sources.ts';
import { AI_VENDORS, isAiVendorId, isSafeModelName } from '../ai/vendors.ts';
import { type AuthenticatedRequest, requireAuth } from '../auth.ts';
import { appendAuditLog, db } from '../db.ts';
import { createRateLimiter } from '../middleware/security.ts';

/**
 * A person's own AI account. Every route acts only on the signed-in person's own row; the
 * key goes in once and never comes back out.
 */
export function registerAiAccountRoutes(app: Express): void {
  const limiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 20,
    message: 'تعداد درخواست‌های تنظیم حساب هوش مصنوعی بیش از حد مجاز است. کمی صبر کنید.',
    db,
    bucketPrefix: 'ai_account',
  });
  const ownerOf = (req: AuthenticatedRequest) => ({ businessId: req.session!.businessId, userId: req.session!.userId });
  const audit = (req: AuthenticatedRequest, action: string, summary: string) => {
    const s = req.session!;
    appendAuditLog({
      businessId: s.businessId,
      userId: s.userId,
      userName: s.name,
      userRole: s.role,
      action,
      targetType: 'user_ai_credential',
      targetId: s.userId,
      summary,
    });
  };

  app.get('/api/ai/account', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ aiAccount: describeAiSetup(db, ownerOf(req)) });
  });

  // The models an account can use. With a key in the body it checks that key before it is saved;
  // without one it uses the key already saved for the same vendor.
  app.post('/api/ai/account/models', requireAuth, limiter, async (req: AuthenticatedRequest, res) => {
    const { vendor, apiKey } = req.body ?? {};
    if (!isAiVendorId(vendor)) {
      res.status(400).json({ error: 'سرویس هوش مصنوعی انتخاب‌شده پشتیبانی نمی‌شود.' });
      return;
    }
    let key = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!key) {
      const stored = loadUserAiCredential(db, ownerOf(req));
      if (stored?.vendor === vendor) key = stored.apiKey;
    }
    if (key.length < 16) {
      res.status(400).json({ error: 'کلید حساب را وارد کنید.' });
      return;
    }
    try {
      const models = await listModelsForKey(vendor, key);
      const suggested = AI_VENDORS[vendor].suggestedModel;
      res.json({ models, suggestedModel: suggested && models.includes(suggested) ? suggested : null });
    } catch (err) {
      res.status(400).json({ error: describeSourceFailure({ label: AI_VENDORS[vendor].labelFa }, err) });
    }
  });

  app.put('/api/ai/account', requireAuth, limiter, async (req: AuthenticatedRequest, res) => {
    const { vendor, apiKey, model } = req.body ?? {};
    if (!isAiVendorId(vendor) || typeof apiKey !== 'string' || !isSafeModelName(model)) {
      res.status(400).json({ error: 'سرویس، کلید و مدل را کامل وارد کنید.' });
      return;
    }
    // A key is saved only after the service itself has accepted it.
    try {
      await listModelsForKey(vendor, apiKey.trim());
    } catch (err) {
      res.status(400).json({ error: describeSourceFailure({ label: AI_VENDORS[vendor].labelFa }, err) });
      return;
    }
    const saved = saveUserAiCredential(db, ownerOf(req), { vendor, apiKey, model });
    if (!saved.ok) {
      res.status(400).json({ error: saved.message });
      return;
    }
    audit(req, 'اتصال حساب هوش مصنوعی شخصی', `حساب ${AI_VENDORS[vendor].labelFa} با مدل ${model} متصل شد.`);
    res.json({ aiAccount: describeAiSetup(db, ownerOf(req)) });
  });

  app.patch('/api/ai/account', requireAuth, limiter, (req: AuthenticatedRequest, res) => {
    const owner = ownerOf(req);
    const { enabled, model } = req.body ?? {};
    if (!getUserAiCredentialSummary(db, owner)) {
      res.status(404).json({ error: 'حساب شخصی‌ای ذخیره نشده است.' });
      return;
    }
    if (model !== undefined) {
      if (!setUserAiCredentialModel(db, owner, String(model))) {
        res.status(400).json({ error: 'نام مدل معتبر نیست.' });
        return;
      }
      audit(req, 'تغییر مدل حساب هوش مصنوعی شخصی', `مدل به ${String(model)} تغییر کرد.`);
    }
    if (typeof enabled === 'boolean') {
      setUserAiCredentialEnabled(db, owner, enabled);
      audit(
        req,
        enabled ? 'فعال‌سازی حساب هوش مصنوعی شخصی' : 'توقف استفاده از حساب هوش مصنوعی شخصی',
        enabled ? 'استفاده از حساب شخصی فعال شد.' : 'استفاده از حساب شخصی متوقف شد.'
      );
    }
    res.json({ aiAccount: describeAiSetup(db, owner) });
  });

  app.delete('/api/ai/account', requireAuth, limiter, (req: AuthenticatedRequest, res) => {
    const owner = ownerOf(req);
    if (deleteUserAiCredential(db, owner)) {
      audit(req, 'حذف حساب هوش مصنوعی شخصی', 'کلید حساب شخصی از سرور پاک شد.');
    }
    res.json({ aiAccount: describeAiSetup(db, owner) });
  });

  // One small real request through the saved account, so the person sees it work end to end.
  app.post('/api/ai/account/test', requireAuth, limiter, async (req: AuthenticatedRequest, res) => {
    const [source] = aiSourcesFor(db, ownerOf(req)).filter((candidate) => candidate.kind === 'user');
    if (!source) {
      res.status(404).json({ error: 'حساب شخصی فعالی ذخیره نشده است.' });
      return;
    }
    const startedAt = Date.now();
    try {
      await source.provider.parseCommand('سلام', { parties: [], products: [] });
      res.json({ ok: true, model: `${source.label} · ${source.model}`, latencyMs: Date.now() - startedAt });
    } catch (err) {
      res.json({ ok: false, error: describeSourceFailure(source, err), latencyMs: Date.now() - startedAt });
    }
  });
}
