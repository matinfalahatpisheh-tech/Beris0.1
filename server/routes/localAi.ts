import type { Express } from 'express';
import { type AuthenticatedRequest, requireAuth } from '../auth.ts';
import { rulesStatus } from '../ai/config.ts';
import { probeHardware } from '../ai/hardware.ts';
import { discoverLocalAi, LOCAL_AI_ROLES, type LocalAiAddress, type LocalAiRole, saveLocalAiChoice } from '../ai/localModels.ts';
import { berisModelName, CONTEXT_TOKENS, MODEL_PARTS, type ModelPart, recommendModels } from '../ai/modelAdvice.ts';
import { cancelModelDownload, type DownloadItem, modelDownloadState, startModelDownload } from '../ai/modelDownload.ts';
import { describeAiFailure, describeAiSetup, localAiFor, noteAiFailure } from '../ai/sources.ts';
import { appendAuditLog, db } from '../db.ts';
import { createRateLimiter } from '../middleware/security.ts';
import { requireRole } from '../services/authorizationService.ts';

function isThisComputer(address: LocalAiAddress): boolean {
  return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(address.baseUrl).hostname);
}

/** What this computer is, what suits it, and what could be fetched now by the programs already on it. */
async function modelPlan(force: boolean) {
  const [hardware, found] = await Promise.all([probeHardware(), discoverLocalAi({ force })]);
  // Models are only fetched onto this computer, so a runner somewhere else is not asked.
  const runnerFor = (wanted: 'isOllama' | 'isBerisSpeech') =>
    found.addresses.find((address) => isThisComputer(address) && found.reachable.some((server) => server.id === address.id && server[wanted]));
  const chatRunner = runnerFor('isOllama');
  const voiceRunner = runnerFor('isBerisSpeech');
  const installed = found.models.map((model) => model.id);
  const advice = recommendModels(hardware, installed);
  const items = MODEL_PARTS.flatMap((role): DownloadItem[] => {
    const pick = advice[role].pick;
    const address = role === 'chat' ? chatRunner : voiceRunner;
    // A chat model counts as ready once the copy with the longer context exists.
    if (!pick || !address || installed.includes(role === 'chat' ? berisModelName(pick.id) : pick.id)) return [];
    return [{ role, id: pick.id, sizeGb: pick.installed ? 0 : pick.sizeGb, address, ...(role === 'chat' ? { contextTokens: CONTEXT_TOKENS } : {}) }];
  });
  return { hardware, advice, items, runners: { chat: Boolean(chatRunner), voice: Boolean(voiceRunner) } };
}

function whyNothingToDownload({ advice, runners }: Awaited<ReturnType<typeof modelPlan>>): string {
  const missing = MODEL_PARTS.filter((part: ModelPart) => !advice[part].pick?.installed);
  if (missing.length === 0) return 'مدل‌های مناسب این رایانه از قبل نصب است.';
  if (missing.some((part) => advice[part].pick)) {
    const program = !runners.chat && advice.chat.pick ? 'برنامهٔ اجرای مدل (Ollama)' : 'برنامهٔ صدای بریس';
    return `${program} روی این رایانه پیدا نشد. اول فایل setup-beris-ai.cmd را از پوشهٔ beris-ai اجرا کنید.`;
  }
  return advice[missing[0]].reasonFa;
}

/**
 * Whether the business's own AI is connected, and which installed model does which work.
 * A request names a server by id and a model by name; addresses never come from here.
 */
export function registerLocalAiRoutes(app: Express): void {
  const limiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    message: 'تعداد درخواست‌ها زیاد است. کمی بعد دوباره تلاش کنید.',
    db,
    bucketPrefix: 'local_ai',
  });

  // The page asks every two seconds while a download runs.
  const progressLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 90,
    message: 'تعداد درخواست‌ها زیاد است. کمی بعد دوباره تلاش کنید.',
    db,
    bucketPrefix: 'local_ai_progress',
  });

  app.get('/api/ai/local', requireAuth, limiter, async (req: AuthenticatedRequest, res) => {
    try {
      res.json({ ai: await describeAiSetup(db, req.session!.businessId, { force: req.query.refresh === '1' }) });
    } catch (err) {
      console.error('[beris-ai] status failed:', err instanceof Error ? err.name : 'Error');
      res.status(500).json({ error: 'وضعیت هوش مصنوعی خوانده نشد.' });
    }
  });

  app.put('/api/ai/local', requireAuth, requireRole(['owner']), limiter, async (req: AuthenticatedRequest, res) => {
    const session = req.session!;
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const input: Partial<Record<LocalAiRole, unknown>> = {};
      for (const role of LOCAL_AI_ROLES) {
        const wanted = body[role];
        if (wanted === undefined) continue;
        if (wanted !== null && typeof wanted !== 'object') {
          res.status(400).json({ error: 'انتخاب مدل درست فرستاده نشده است.' });
          return;
        }
        input[role] = wanted;
      }
      const saved = saveLocalAiChoice(db, session.businessId, input, await discoverLocalAi());
      if (!saved.ok) {
        res.status(400).json({ error: saved.message });
        return;
      }
      appendAuditLog({
        businessId: session.businessId,
        userId: session.userId,
        userName: session.name,
        userRole: session.role,
        action: 'انتخاب مدل هوش مصنوعی',
        targetType: 'ai_settings',
        targetId: session.businessId,
        summary: `مدل‌های انتخاب‌شده: ${LOCAL_AI_ROLES.map((role) => saved.choice[role]?.model).filter(Boolean).join('، ') || 'خودکار'}`,
      });
      res.json({ ai: await describeAiSetup(db, session.businessId) });
    } catch (err) {
      console.error('[beris-ai] saving the choice failed:', err instanceof Error ? err.name : 'Error');
      res.status(500).json({ error: 'انتخاب مدل ذخیره نشد.' });
    }
  });

  // One short question, so "connected" can be checked rather than assumed. No business data is sent.
  app.post('/api/ai/local/test', requireAuth, requireRole(['owner']), limiter, async (req: AuthenticatedRequest, res) => {
    const ai = await localAiFor(db, req.session!.businessId).catch(() => null);
    if (!ai?.has.chat) {
      res.status(503).json({ error: rulesStatus().reason });
      return;
    }
    const startedAt = Date.now();
    try {
      await ai.transport.generateJson({
        system: 'You check that a connection works.',
        parts: [{ type: 'text', text: 'Reply with {"ok": true}.' }],
        schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
        timeoutMs: 180_000,
      });
      res.json({ ok: true, model: ai.model, tookMs: Date.now() - startedAt });
    } catch (err) {
      noteAiFailure(err);
      res.status(503).json({ error: describeAiFailure(err) });
    }
  });

  // The three below are about the computer itself, so only the owner sees or uses them.
  app.get('/api/ai/local/models', requireAuth, requireRole(['owner']), progressLimiter, async (req: AuthenticatedRequest, res) => {
    try {
      const plan = await modelPlan(req.query.refresh === '1');
      res.json({
        hardware: plan.hardware,
        advice: plan.advice,
        runners: plan.runners,
        canDownload: plan.items.map((item) => item.role),
        downloadGb: Math.round(plan.items.reduce((sum, item) => sum + item.sizeGb, 0) * 100) / 100,
        download: modelDownloadState(),
      });
    } catch (err) {
      console.error('[beris-ai] reading the computer failed:', err instanceof Error ? err.name : 'Error');
      res.status(500).json({ error: 'مشخصات این رایانه خوانده نشد.' });
    }
  });

  // Takes nothing from the request: which models may be fetched is decided by the table alone.
  app.post('/api/ai/local/download', requireAuth, requireRole(['owner']), limiter, async (req: AuthenticatedRequest, res) => {
    const session = req.session!;
    try {
      const plan = await modelPlan(true);
      if (plan.items.length === 0) {
        res.status(409).json({ error: whyNothingToDownload(plan) });
        return;
      }
      if (!startModelDownload(plan.items)) {
        res.status(409).json({ error: 'یک دانلود دیگر در حال انجام است.' });
        return;
      }
      appendAuditLog({
        businessId: session.businessId,
        userId: session.userId,
        userName: session.name,
        userRole: session.role,
        action: 'شروع دانلود مدل هوش مصنوعی',
        targetType: 'ai_settings',
        targetId: session.businessId,
        summary: `مدل‌ها: ${plan.items.map((item) => item.id).join('، ')}`,
      });
      res.status(202).json({ download: modelDownloadState() });
    } catch (err) {
      console.error('[beris-ai] starting the download failed:', err instanceof Error ? err.name : 'Error');
      res.status(500).json({ error: 'دانلود شروع نشد.' });
    }
  });

  app.delete('/api/ai/local/download', requireAuth, requireRole(['owner']), limiter, (_req: AuthenticatedRequest, res) => {
    cancelModelDownload();
    res.json({ download: modelDownloadState() });
  });
}
