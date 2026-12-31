import 'dotenv/config';
import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import compression from 'compression';
import express from 'express';
import {
  parsePeriodLock,
  computeInvoiceTotals,
  computeLiquiditySummary,
  computePartyBalances,
  computeProfitAndLoss,
  getCheckReminderStage,
  validateSayadId,
} from './src/engine/accounting.ts';
import { isService } from './src/engine/inventory.ts';
import { todayIsoDate } from './src/engine/jalali.ts';
import { formatToman } from './src/engine/money.ts';
import { persianMatch, normalizePersianText, normalizePersianTight } from './src/engine/persian.ts';
import { suggestPurchaseProductMatches } from './src/engine/purchaseMatching.ts';
import { normalizeTradeSettings } from './src/engine/trades.ts';
import { assertValuationMethodChange } from './server/services/valuationMethodService.ts';
import type {
  InvoiceType,
  OcrReviewItem,
  PartyType,
  UserRole,
} from './src/engine/types.ts';
import { rulesStatus } from './server/ai/config.ts';
import { discoverLocalAi } from './server/ai/localModels.ts';
import { computeDueIsoFromDays } from './server/ai/provider.ts';
import { describeAiFailure, localAiFor, modelStatus, NO_MODEL_FA, noteAiFailure, readWithAi, runAiTask } from './server/ai/sources.ts';
import { registerLocalAiRoutes } from './server/routes/localAi.ts';
import { runBusinessAgent } from './server/ai/agent.ts';
import { readFigureCaution, readReplyParts } from './src/engine/assistantReply.ts';
import {
  type AuthenticatedRequest,
  ensureServerSessionSecret,
  isPasswordLoginAllowedForBusiness,
  createPersistedSessionToken,
  hashPassword,
  listActiveUserSessions,
  requireAuth,
  revokeAllUserSessions,
  revokeSessionByJti,
  verifyPassword,
} from './server/auth.ts';
import {
  appendAuditLog,
  db,
  getBusinessById,
  initDatabase,
  insertAuditLogRow,
  listAllBusinesses,
} from './server/db.ts';
import { assertActorAmountLimit, assertActorHolds, resolveActorAuth } from './server/services/actorAuthorization.ts';
import { requirePermission, requireRole } from './server/services/authorizationService.ts';
import { sodAudit } from './server/services/actorAuthorization.ts';
import { registerBusinessTx } from './server/services/businessRegistrationService.ts';
import { changeCheckStatusTx, createCheckTx } from './server/services/checkService.ts';
import { createExpenseTx } from './server/services/expenseService.ts';
import { assertCanEditParty } from './server/services/partyAccess.ts';
import { canSeeReviewItem } from './server/services/recordVisibility.ts';
import { createPartyTx } from './server/services/partyService.ts';
import { createProductTx } from './server/services/productCatalogService.ts';
import { completeFirstSignInTx, normalizeLoginName } from './server/services/userManagementService.ts';
import { getUserScopedWorkspaceSnapshot } from './server/services/workspaceScopeService.ts';
import {
  dispatchBusinessMessage,
  isSupportedMessagingChannel,
} from './server/messaging/providers.ts';
import { apiErrorHandler, apiNotFoundHandler } from './server/middleware/errorHandler.ts';
import {
  createRateLimiter,
  isProductionRuntime,
  validateBase64Audio,
  validateBase64Image,
  VersionConflictError,
} from './server/middleware/security.ts';
import {
  assertAdjustmentValue,
  registerExtensionRoutes,
  resolveAdjustmentWarehouse,
  warehouseStockQty,
} from './server/routes/extensions.ts';
import { registerMasterDataRoutes, validateOptionalImageDataUrl } from './server/routes/masterData.ts';
import { registerOsCoreRoutes } from './server/routes/osCore.ts';
import { registerAiCommandCenterRoutes } from './server/routes/aiCommandCenter.ts';
import { registerWorkCenterRoutes } from './server/routes/workCenter.ts';
import { registerExperienceOsRoutes } from './server/routes/experienceOs.ts';
import { licenseGuard, registerLicenseRoutes } from './server/routes/license.ts';
import { registerEnterpriseOpsRoutes } from './server/routes/enterpriseOps.ts';
import { registerSearchRoutes } from './server/routes/search.ts';
import { registerWorkbookIntelligenceRoutes } from './server/routes/workbookIntelligence.ts';
import { recordPartySettlementTx } from './server/services/settlementService.ts';
import { adjustStockTx } from './server/services/inventoryAdjustmentService.ts';
import {
  confirmDraftInvoiceTx,
  createInvoiceTx,
  discardDraftInvoiceTx,
  HttpServiceError,
  resolveReviewItemTx,
  reverseConfirmedInvoiceTx,
} from './server/services/invoiceLifecycleService.ts';
import { assertKeepsStock } from './server/services/catalogKindService.ts';
import {
  listAiUserMemories,
  deleteAiUserMemory,
} from './server/services/aiUserMemoryService.ts';
import {
  appendAiAssistantMessage,
  createAiAssistantConversation,
  isAiAssistantConversationOwned,
  loadAiAssistantHistory,
  loadAiAssistantConversation,
  loadAiAssistantResponseForRequest,
  loadLatestAiAssistantConversation,
  listAiAssistantConversations,
} from './server/services/aiConversationService.ts';
import { attachRequestContext, getRequestContext } from './server/services/requestContext.ts';
import { changeMarkOf, markChangesOnSuccess } from './server/services/changeMark.ts';
import { executeIdempotentMutation, runInTransaction } from './server/services/transaction.ts';
import {
  commitOnboardingImportTx,
  getOnboardingImportBatchTx,
  listOnboardingImportBatches,
  stageOnboardingImportTx,
} from './server/services/dataImportService.ts';
import { roleLabelFa } from './src/engine/auditText.ts';

ensureServerSessionSecret();
initDatabase();

const authLimiter = createRateLimiter({
  windowMs: 15 * 60_000,
  maxRequests: 40,
  message: 'تعداد تلاش‌های ورود بیش از حد مجاز است. لطفاً چند دقیقه دیگر امتحان کنید.',
  db,
  bucketPrefix: 'auth',
});

const aiRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 30,
  message: 'درخواست‌های هوش مصنوعی بیش از حد مجاز است. کمی صبر کنید.',
  db,
  bucketPrefix: 'ai',
});

const app = express();
app.use(compression());
// Most JSON bodies are small. Only routes that accept base64 files/images/audio or bulk rows
// (XLSX base64 needs the original file plus base64 expansion) get the 16 MB limit.
const LARGE_BODY_PATH_PREFIXES = [
  '/api/onboarding/import',
  '/api/ai/transcribe-command',
  '/api/ai/historical-documents',
  '/api/ai/ocr-invoice',
  '/api/ai/ocr-check',
  '/api/ai/workbooks',
  '/api/enterprise/treasury/statements',
  '/api/products',
];
const defaultJsonParser = express.json({ limit: '1mb' });
const largeJsonParser = express.json({ limit: '16mb' });
app.use((req, res, next) => {
  const isLarge = LARGE_BODY_PATH_PREFIXES.some(
    (prefix) => req.path === prefix || req.path.startsWith(`${prefix}/`)
  );
  (isLarge ? largeJsonParser : defaultJsonParser)(req, res, next);
});
app.use(attachRequestContext);
// Live data: whatever changes a business moves its mark, so open screens know to load again.
app.use(markChangesOnSuccess);
// Licensing: an installation that needs a licence answers nothing else until it has one for this computer.
app.use(licenseGuard);
registerLicenseRoutes(app);

// Silence direct /favicon.ico requests with 204
app.get('/favicon.ico', (_req, res) => {
  res.status(204).end();
});

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, unit: 'RIAL' });
});

// Public list of businesses for the sign-in screen (no sensitive data)
app.get('/api/auth/businesses', (_req, res) => {
  const demoEntryAllowed = !isProductionRuntime();
  const list = listAllBusinesses().map((b) => ({
    id: b.id,
    name: b.name,
    tradeSegment: b.tradeSegment,
    demoUnlocked: b.demoUnlocked,
    demoEntryAvailable: b.demoUnlocked && demoEntryAllowed,
  }));
  res.json({ businesses: list });
});

// Demo-mode instant entry for the test fixtures (blocked in production and only works if business.demo_unlocked === 1)
app.post('/api/auth/demo-enter', authLimiter, (req, res) => {
  if (isProductionRuntime()) {
    res.status(403).json({
      error: 'ورود فوری دمو در محیط عملیاتی غیرفعال است. لطفاً با نام کاربری و رمز عبور وارد شوید.',
    });
    return;
  }
  const { businessId = 'biz_bahar', role = 'owner' } = req.body ?? {};
  const biz = getBusinessById(String(businessId));
  if (!biz) {
    res.status(404).json({ error: 'کسب‌وکار یافت نشد.' });
    return;
  }
  if (!biz.demoUnlocked) {
    res.status(403).json({
      error: 'این کسب‌وکار دارای رمز اختصاصی است. لطفاً با نام کاربری و رمز عبور وارد شوید.',
    });
    return;
  }
  const userRow = db
    .prepare('SELECT * FROM users WHERE business_id = ? AND role = ? LIMIT 1')
    .get(biz.id, String(role)) as
    | { id: string; business_id: string; name: string; phone_or_email: string; role: UserRole }
    | undefined;

  const fallbackRow =
    userRow ??
    (db.prepare('SELECT * FROM users WHERE business_id = ? LIMIT 1').get(biz.id) as
      | { id: string; business_id: string; name: string; phone_or_email: string; role: UserRole }
      | undefined);

  if (!fallbackRow) {
    res.status(404).json({ error: 'کاربری برای این کسب‌وکار تعریف نشده است.' });
    return;
  }

  const ctx = getRequestContext();
  const { token } = createPersistedSessionToken(
    db,
    {
      userId: fallbackRow.id,
      businessId: fallbackRow.business_id,
      role: fallbackRow.role,
      name: fallbackRow.name,
    },
    {
      deviceLabel: req.header('user-agent'),
      ipAddress: ctx?.ipAddress || req.ip,
    }
  );

  res.json({
    token,
    user: {
      id: fallbackRow.id,
      businessId: fallbackRow.business_id,
      name: fallbackRow.name,
      phoneOrEmail: fallbackRow.phone_or_email,
      role: fallbackRow.role,
    },
  });
});

// Real password sign-in
app.post('/api/auth/login', authLimiter, (req, res) => {
  const { businessId, phoneOrEmail, password, newPassword } = req.body ?? {};
  if (!businessId || !phoneOrEmail || !password) {
    res.status(400).json({ error: 'شماره تماس/ایمیل و رمز عبور الزامی است.' });
    return;
  }
  const user = db
    .prepare(
      `SELECT u.id, u.business_id, u.name, u.phone_or_email, u.password_hash, u.role,
              u.must_change_password, COALESCE(p.active, 1) AS active, b.demo_unlocked
       FROM users AS u
       INNER JOIN businesses AS b ON b.id = u.business_id
       LEFT JOIN user_policies AS p ON p.user_id = u.id AND p.business_id = u.business_id
       WHERE u.business_id = ? AND u.phone_or_email IN (?, ?)
       ORDER BY u.phone_or_email = ? DESC`
    )
    .get(
      String(businessId),
      String(phoneOrEmail).trim(),
      normalizeLoginName(phoneOrEmail),
      String(phoneOrEmail).trim()
    ) as
    | {
        id: string;
        business_id: string;
        name: string;
        phone_or_email: string;
        password_hash: string;
        role: UserRole;
        must_change_password: number;
        active: number;
        demo_unlocked: number;
      }
    | undefined;

  if (
    !user ||
    !isPasswordLoginAllowedForBusiness({
      isProduction: isProductionRuntime(),
      demoUnlocked: user.demo_unlocked,
    }) ||
    !verifyPassword(String(password), user.password_hash)
  ) {
    res.status(401).json({ error: 'نام کاربری یا رمز عبور اشتباه است.' });
    return;
  }
  if (user.active === 0) {
    res.status(403).json({ error: 'حساب کاربری شما غیرفعال شده است.' });
    return;
  }
  if (user.must_change_password === 1) {
    try {
      completeFirstSignInTx(db, user, newPassword);
    } catch (err) {
      if (!(err instanceof HttpServiceError)) throw err;
      res.status(err.statusCode).json({ error: err.message, ...(err.details ?? {}) });
      return;
    }
  }

  const ctx = getRequestContext();
  const { token } = createPersistedSessionToken(
    db,
    {
      userId: user.id,
      businessId: user.business_id,
      role: user.role,
      name: user.name,
    },
    {
      deviceLabel: req.header('user-agent'),
      ipAddress: ctx?.ipAddress || req.ip,
    }
  );

  appendAuditLog({
    businessId: user.business_id,
    userId: user.id,
    userName: user.name,
    userRole: user.role,
    action: 'ورود به سیستم',
    targetType: 'user',
    targetId: user.id,
    summary: `${user.name} با نقش ${roleLabelFa(user.role)} وارد شد`,
  });

  res.json({
    token,
    user: {
      id: user.id,
      businessId: user.business_id,
      name: user.name,
      phoneOrEmail: user.phone_or_email,
      role: user.role,
    },
  });
});

// Register a brand-new empty business + owner account
app.post('/api/auth/register-business', authLimiter, (req, res) => {
  const { businessName, tradeSegment, ownerName, phoneOrEmail, password } = req.body ?? {};
  if (!businessName || !ownerName || !phoneOrEmail || !password || String(password).length < 6) {
    res.status(400).json({ error: 'نام کسب‌وکار، نام مالک، موبایل/ایمیل و رمز حداقل ۶ کاراکتری لازم است.' });
    return;
  }

  const owner = registerBusinessTx(db, { businessName, tradeSegment, ownerName, phoneOrEmail, password });

  const ctx = getRequestContext();
  const { token } = createPersistedSessionToken(
    db,
    { userId: owner.userId, businessId: owner.businessId, role: owner.role, name: owner.name },
    {
      deviceLabel: req.header('user-agent'),
      ipAddress: ctx?.ipAddress || req.ip,
    }
  );

  res.json({
    token,
    user: {
      id: owner.userId,
      businessId: owner.businessId,
      name: owner.name,
      phoneOrEmail: owner.phoneOrEmail,
      role: owner.role,
    },
  });
});

// Session Management: Logout current, Logout all, List active sessions
app.post('/api/auth/logout', requireAuth, (req: AuthenticatedRequest, res) => {
  const s = req.session!;
  if (s.jti) {
    revokeSessionByJti(db, s.jti);
  }
  appendAuditLog({
    businessId: s.businessId,
    userId: s.userId,
    userName: s.name,
    userRole: s.role,
    action: 'خروج از سیستم',
    targetType: 'session',
    targetId: s.jti ?? s.userId,
    summary: `خروج ${s.name} و ابطال نشست فعلی`,
  });
  res.json({ ok: true });
});

app.post('/api/auth/logout-all', requireAuth, (req: AuthenticatedRequest, res) => {
  const s = req.session!;
  const revokedCount = revokeAllUserSessions(db, s.userId, s.businessId);
  appendAuditLog({
    businessId: s.businessId,
    userId: s.userId,
    userName: s.name,
    userRole: s.role,
    action: 'خروج از تمام دستگاه‌ها',
    targetType: 'user',
    targetId: s.userId,
    summary: `ابطال ${revokedCount} نشست فعال کاربر ${s.name}`,
  });
  res.json({ ok: true, revokedCount });
});

app.get('/api/auth/sessions', requireAuth, (req: AuthenticatedRequest, res) => {
  const s = req.session!;
  const sessions = listActiveUserSessions(db, s.userId, s.businessId);
  res.json({ sessions });
});

// Lock demo business with a real owner password
app.post('/api/auth/set-owner-password', requireAuth, requireRole(['owner']), (req: AuthenticatedRequest, res) => {
  const { newPassword } = req.body ?? {};
  if (!newPassword || String(newPassword).length < 6) {
    res.status(400).json({ error: 'رمز عبور باید حداقل ۶ کاراکتر باشد.' });
    return;
  }
  const s = req.session!;
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ? AND business_id = ?').run(
    hashPassword(String(newPassword)),
    s.userId,
    s.businessId
  );
  db.prepare('UPDATE businesses SET demo_unlocked = 0 WHERE id = ?').run(s.businessId);
  appendAuditLog({
    businessId: s.businessId,
    userId: s.userId,
    userName: s.name,
    userRole: s.role,
    action: 'تنظیم رمز اختصاصی مالک',
    targetType: 'business',
    targetId: s.businessId,
    summary: 'ورود سریع غیرفعال و رمز اختصاصی مالک فعال شد',
  });
  res.json({ ok: true });
});

// Workspace snapshot (STRICTLY user-scoped DTO)
app.get('/api/workspace', requireAuth, (req: AuthenticatedRequest, res) => {
  const s = req.session!;
  try {
    const snapshot = getUserScopedWorkspaceSnapshot(db, {
      userId: s.userId,
      businessId: s.businessId,
      name: s.name,
      role: s.role,
    });
    res.json({ ...snapshot, changeMark: changeMarkOf(s.businessId) });
  } catch (err) {
    if (err instanceof HttpServiceError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: 'خطا در بارگذاری فضای کاری.' });
  }
});

// The mark of the caller's business: a screen asks this every few seconds and loads the workspace
// again only when the mark has moved.
app.get('/api/workspace/pulse', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ mark: changeMarkOf(req.session!.businessId) });
});

// Create Party (Customer/Supplier)
app.post(
  '/api/parties',
  requireAuth,
  requireRole(['owner', 'accountant', 'salesperson', 'buyer']),
  (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    try {
      res.json({ id: createPartyTx(db, { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role }, (req.body ?? {}) as Record<string, unknown>) });
    } catch (err) {
      if (!(err instanceof HttpServiceError)) throw err;
      res.status(err.statusCode).json({ error: err.message });
    }
  }
);

// Import recovery: list and inspect staged or completed batches in the caller's tenant.
app.get(
  '/api/onboarding/import/batches',
  requireAuth,
  requireRole(['owner', 'accountant']),
  (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    const actor = { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role };
    const requestedLimit = Number(req.query.limit ?? 30);
    res.json({ batches: listOnboardingImportBatches(db, actor, requestedLimit) });
  }
);

app.get(
  '/api/onboarding/import/batches/:batchId',
  requireAuth,
  requireRole(['owner', 'accountant']),
  (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    const actor = { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role };
    try {
      res.json(getOnboardingImportBatchTx(db, actor, String(req.params.batchId)));
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'خطا در بازیابی بسته ورود داده.' });
    }
  }
);

// Durable, auditable onboarding import: stage first, then commit after explicit user confirmation.
app.post(
  '/api/onboarding/import/prepare',
  requireAuth,
  requireRole(['owner', 'accountant']),
  (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    const idemKey = req.header('Idempotency-Key') || (req.body?.idempotencyKey as string | undefined);
    const result = executeIdempotentMutation(db, {
      businessId: s.businessId,
      idempotencyKey: idemKey,
      method: req.method,
      path: req.path,
      execute: () => ({
        statusCode: 201,
        body: stageOnboardingImportTx(db, {
          userId: s.userId,
          businessId: s.businessId,
          name: s.name,
          role: s.role,
        }, req.body ?? {}),
      }),
    });
    res.status(result.statusCode).json({ ...result.body, replayed: result.replayed });
  }
);

app.post(
  '/api/onboarding/import/:batchId/commit',
  requireAuth,
  requireRole(['owner', 'accountant']),
  (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    const idemKey = req.header('Idempotency-Key') || (req.body?.idempotencyKey as string | undefined);
    const result = executeIdempotentMutation(db, {
      businessId: s.businessId,
      idempotencyKey: idemKey,
      method: req.method,
      path: req.path,
      execute: () => ({
        statusCode: 200,
        body: commitOnboardingImportTx(db, {
          userId: s.userId,
          businessId: s.businessId,
          name: s.name,
          role: s.role,
        }, String(req.params.batchId)),
      }),
    });
    res.status(result.statusCode).json({ ...result.body, replayed: result.replayed });
  }
);

// Backward-compatible adapter for older onboarding clients. New clients use prepare + commit separately.
app.post(
  '/api/onboarding/import',
  requireAuth,
  requireRole(['owner', 'accountant']),
  (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    const actor = { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role };
    const result = runInTransaction(db, () => {
      const staged = stageOnboardingImportTx(db, actor, req.body ?? {});
      const committed = commitOnboardingImportTx(db, actor, staged.batchId);
      return { ...staged, ...committed };
    });
    res.status(201).json(result);
  }
);

// Create Invoice (Atomic + Idempotent + Deterministic COGS/Valuation/FEFO)
app.post(
  '/api/invoices',
  requireAuth,
  requireRole(['owner', 'accountant', 'salesperson', 'buyer']),
  (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    const idemKey = req.header('Idempotency-Key') || (req.body?.idempotencyKey as string | undefined);
    const {
      type = 'sale',
      partyId,
      issueDateIso = todayIsoDate(),
      dueDateIso,
      lines,
      invoiceDiscountRial = 0,
      taxRateBps,
      paidCashRial = 0,
      paidBankRial = 0,
      paidCheckRial = 0,
      cheque,
      notes = '',
      confirmNow = false,
      docKind = 'invoice',
      warehouseId,
      separateFromReceipts,
      originalInvoiceId,
      withoutOriginalInvoice,
      separateFromReturns,
    } = req.body ?? {};


    try {
      const result = executeIdempotentMutation(db, {
        businessId: s.businessId,
        idempotencyKey: idemKey,
        method: req.method,
        path: req.path,
        // A draft the assistant prepared is one document whatever is pressed on it later ("save" now,
        // "confirm" after reopening the conversation): its key alone names the request, so the second
        // press gets "already saved" and not a refusal. Another person's use of the key is still refused.
        ...(typeof idemKey === 'string' && idemKey.startsWith('assistant-draft:') ? { requestBody: { assistantDraft: idemKey } } : {}),
        execute: () => ({
          statusCode: 200,
          body: createInvoiceTx(db, {
            actor: { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
            type,
            partyId: String(partyId ?? ''),
            issueDateIso: String(issueDateIso),
            dueDateIso: dueDateIso ? String(dueDateIso) : undefined,
            lines,
            invoiceDiscountRial,
            taxRateBps,
            paidCashRial,
            paidBankRial,
            paidCheckRial,
            cheque,
            notes,
            confirmNow,
            docKind,
            warehouseId: warehouseId ? String(warehouseId) : undefined,
            separateFromReceipts: separateFromReceipts === true,
            originalInvoiceId: originalInvoiceId ? String(originalInvoiceId) : undefined,
            withoutOriginalInvoice: withoutOriginalInvoice === true,
            separateFromReturns: separateFromReturns === true,
          }),
        }),
      });
      // `replayed` tells the screen that this same request was already saved and no second document was made.
      res.status(result.statusCode).json({ ...result.body, replayed: result.replayed });
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.statusCode).json({ error: err.message, ...(err.details ?? {}) });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در محاسبه فاکتور.' });
    }
  }
);

// Confirm a Draft Invoice (Atomic + Idempotent + FEFO + COGS + Movements)
app.post(
  '/api/invoices/:id/confirm',
  requireAuth,
  requireRole(['owner', 'accountant', 'salesperson']),
  (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    const idemKey = req.header('Idempotency-Key') || (req.body?.idempotencyKey as string | undefined);
    try {
      const result = executeIdempotentMutation(db, {
        businessId: s.businessId,
        idempotencyKey: idemKey,
        method: req.method,
        path: req.path,
        execute: () => ({
          statusCode: 200,
          body: confirmDraftInvoiceTx(db, {
            actor: { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
            invoiceId: String(req.params.id),
            separateFromReceipts: req.body?.separateFromReceipts === true,
            originalInvoiceId: req.body?.originalInvoiceId ? String(req.body.originalInvoiceId) : undefined,
            withoutOriginalInvoice: req.body?.withoutOriginalInvoice === true,
            separateFromReturns: req.body?.separateFromReturns === true,
          }),
        }),
      });
      res.status(result.statusCode).json(result.body);
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.statusCode).json({ error: err.message, ...(err.details ?? {}) });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در تأیید فاکتور.' });
    }
  }
);

// Undo / Reverse a confirmed invoice (Atomic + Idempotent + Reverses Journal, FEFO Batches, Valuation Layers)
app.post(
  '/api/invoices/:id/reverse',
  requireAuth,
  requirePermission('finance.journal.reverse'),
  (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    const idemKey = req.header('Idempotency-Key') || (req.body?.idempotencyKey as string | undefined);
    try {
      const result = executeIdempotentMutation(db, {
        businessId: s.businessId,
        idempotencyKey: idemKey,
        method: req.method,
        path: req.path,
        execute: () => ({
          statusCode: 200,
          body: reverseConfirmedInvoiceTx(db, {
            actor: { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
            invoiceId: String(req.params.id),
            // Always a string, so a missing reason is refused by the service.
            reason: String(req.body?.reason ?? ''),
          }),
        }),
      });
      res.status(result.statusCode).json(result.body);
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در برگردان فاکتور.' });
    }
  }
);

// Delete draft invoice (only drafts can be discarded; confirmed documents are reversed)
app.delete('/api/invoices/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const s = req.session!;
  try {
    res.json(
      discardDraftInvoiceTx(
        db,
        { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
        String(req.params.id)
      )
    );
  } catch (err) {
    if (err instanceof HttpServiceError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در لغو پیش‌نویس.' });
  }
});

// Create Check (Atomic + Idempotent)
app.post(
  '/api/checks',
  requireAuth,
  requirePermission('finance.check.manage'),
  (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    const {
      direction = 'receivable',
      partyId,
      sayadId = '',
      serialNumber,
      bankName,
      amountRial,
      issueDateIso = todayIsoDate(),
      dueDateIso,
      notes = '',
    } = req.body ?? {};
    const idemKey = req.header('Idempotency-Key') || (req.body?.idempotencyKey as string | undefined);

    const sayadCheck = validateSayadId(String(sayadId));
    if (!sayadCheck.valid) {
      res.status(400).json({ error: sayadCheck.message });
      return;
    }

    const amt = Number(amountRial);
    if (!Number.isSafeInteger(amt) || amt <= 0) {
      res.status(400).json({ error: 'مبلغ چک باید عدد صحیح مثبت (ریال) باشد.' });
      return;
    }

    try {
      const result = executeIdempotentMutation(db, {
        businessId: s.businessId,
        idempotencyKey: idemKey,
        method: req.method,
        path: req.path,
        execute: () => {
          const check = createCheckTx(db, { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role }, {
            direction, partyId, sayadId, serialNumber, bankName, amountRial: amt, issueDateIso, dueDateIso, notes,
          });
          return { statusCode: 200, body: { check } };
        },
      });
      res.status(result.statusCode).json(result.body);
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در ثبت چک.' });
    }
  }
);

// Update Check Status (Atomic + Idempotent + Deterministic Journal)
app.post(
  '/api/checks/:id/status',
  requireAuth,
  requirePermission('finance.check.manage'),
  (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    const { nextStatus, endorsedToPartyId, expectedVersion } = req.body ?? {};
    const idemKey = req.header('Idempotency-Key') || (req.body?.idempotencyKey as string | undefined);

    try {
      const result = executeIdempotentMutation(db, {
        businessId: s.businessId,
        idempotencyKey: idemKey,
        method: req.method,
        path: req.path,
        execute: () => {
          changeCheckStatusTx(db, { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role }, {
            checkId: String(req.params.id), nextStatus, endorsedToPartyId, expectedVersion,
          });
          return { statusCode: 200, body: { ok: true, status: nextStatus } };
        },
      });
      res.status(result.statusCode).json(result.body);
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      if (err instanceof VersionConflictError) {
        res.status(409).json({
          error: err.message,
          conflict: true,
          serverVersion: err.serverVersion,
          serverRecord: err.serverRecord,
        });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'تغییر وضعیت چک ممکن نیست.' });
    }
  }
);

// Create Expense (Atomic + Idempotent)
app.post(
  '/api/expenses',
  requireAuth,
  requirePermission('finance.expense.manage'),
  (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    const { title, category = 'عمومی', amountRial, paymentSource = 'cash', dateIso = todayIsoDate(), notes = '' } =
      req.body ?? {};
    const idemKey = req.header('Idempotency-Key') || (req.body?.idempotencyKey as string | undefined);
    const amt = Number(amountRial);
    if (!title || !Number.isSafeInteger(amt) || amt <= 0) {
      res.status(400).json({ error: 'عنوان و مبلغ صحیح (ریال) برای هزینه الزامی است.' });
      return;
    }
    try {
      const result = executeIdempotentMutation(db, {
        businessId: s.businessId,
        idempotencyKey: idemKey,
        method: req.method,
        path: req.path,
        execute: () => {
          const expense = createExpenseTx(db, { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role }, {
            title, category, amountRial: amt, paymentSource, dateIso, notes,
          });
          return { statusCode: 200, body: { expense } };
        },
      });
      res.status(result.statusCode).json(result.body);
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در ثبت هزینه.' });
    }
  }
);

// Log & dispatch reminder / message (SMS, Bale, Eitaa — zero WhatsApp)
app.post(
  '/api/messages',
  requireAuth,
  requireRole(['owner', 'accountant', 'salesperson']),
  async (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    const { partyId, channel = 'sms', tone = 'رسمی', body } = req.body ?? {};
    if (!partyId || !body || String(body).trim().length < 2) {
      res.status(400).json({ error: 'گیرنده و متن پیام الزامی است.' });
      return;
    }
    if (!isSupportedMessagingChannel(channel)) {
      res.status(400).json({ error: 'فقط کانال‌های پیامک (sms)، بله (bale) یا ایتا (eitaa) پشتیبانی می‌شوند.' });
      return;
    }

    const party = db
      .prepare('SELECT id, name, phone, type, assigned_salesperson_id FROM parties WHERE id = ? AND business_id = ?')
      .get(String(partyId), s.businessId) as
      | { id: string; name: string; phone: string; type: PartyType; assigned_salesperson_id: string | null }
      | undefined;
    if (!party) {
      res.status(404).json({ error: 'طرف‌حساب انتخاب‌شده یافت نشد.' });
      return;
    }
    // A message goes to a party the sender works with; the answer may name the party's number.
    try {
      assertCanEditParty(db, s, { type: party.type, assignedSalespersonId: party.assigned_salesperson_id });
    } catch (err) {
      if (!(err instanceof HttpServiceError)) throw err;
      res.status(err.statusCode).json({ error: err.message });
      return;
    }

    const delivery = await dispatchBusinessMessage({
      channel,
      recipientPhone: party.phone ?? '',
      partyName: party.name,
      body: String(body).trim(),
    });

    const id = `msg_${Date.now()}`;
    const createdAt = todayIsoDate();
    db.prepare(
      `INSERT INTO messages (id, business_id, party_id, channel, tone, body, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, s.businessId, party.id, channel, String(tone), String(body).trim(), createdAt);

    appendAuditLog({
      businessId: s.businessId,
      userId: s.userId,
      userName: s.name,
      userRole: s.role,
      action: 'ارسال یادآوری',
      targetType: 'message',
      targetId: id,
      summary: `ارسال پیام (${delivery.providerName} - ${tone} · کد ${delivery.externalMessageId})`,
    });

    res.json({ id, createdAt, delivery });
  }
);

// Settle Cash / Bank Payment with Customer or Supplier (Atomic + Idempotent + Deterministic Journal)
app.post(
  '/api/settlements',
  requireAuth,
  requirePermission('finance.settlement.create'),
  (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    const biz = getBusinessById(s.businessId);
    if (!biz) {
      res.status(404).json({ error: 'کسب‌وکار یافت نشد.' });
      return;
    }

    const { partyId, direction = 'receive', channel = 'bank', amountRial, dateIso = todayIsoDate(), notes = '' } =
      req.body ?? {};
    const idemKey = req.header('Idempotency-Key') || (req.body?.idempotencyKey as string | undefined);

    const amt = Number(amountRial);
    if (!Number.isSafeInteger(amt) || amt <= 0) {
      res.status(400).json({ error: 'مبلغ دریافت یا پرداخت باید عدد صحیح مثبت (ریال) باشد.' });
      return;
    }

    try {
      const result = executeIdempotentMutation(db, {
        businessId: s.businessId,
        idempotencyKey: idemKey,
        method: req.method,
        path: req.path,
        execute: () => {
          assertActorAmountLimit(resolveActorAuth(db, s), amt);
          return {
            statusCode: 200,
            body: {
              ok: true,
              settlement: recordPartySettlementTx(
                db,
                { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
                {
                  partyId: String(partyId ?? ''),
                  direction: direction === 'pay' ? 'pay' : 'receive',
                  channel: channel === 'cash' ? 'cash' : 'bank',
                  amountRial: amt,
                  dateIso: String(dateIso),
                  notes: String(notes),
                }
              ),
            },
          };
        },
      });
      res.status(result.statusCode).json(result.body);
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در ثبت تسویه حساب.' });
    }
  }
);

// Create New Product in Inventory / Catalog
app.post(
  '/api/products',
  requireAuth,
  requireRole(['owner', 'accountant', 'warehouse', 'buyer']),
  (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    let image: string | null | undefined;
    try {
      image = validateOptionalImageDataUrl(body.imageDataUrl);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تصویر کالا نامعتبر است.' });
      return;
    }
    try {
      res.json(createProductTx(db, { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role }, { ...body, imageDataUrl: image }));
    } catch (err) {
      if (!(err instanceof HttpServiceError)) throw err;
      res.status(err.statusCode).json({ error: err.message });
    }
  }
);

// Adjust Inventory Stock (In / Out / Count Set)
app.post(
  '/api/products/:id/adjust',
  requireAuth,
  (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    const { mode = 'in', qty, reason = 'اصلاح دستی موجودی', warehouseId: requestedWarehouseId } = req.body ?? {};
    const q = Number(qty);
    if (!Number.isSafeInteger(q) || q < 0) {
      res.status(400).json({ error: 'تعداد باید عدد صحیح نامنفی باشد.' });
      return;
    }

    try {
      const nextStock = runInTransaction(db, () => {
        const target = resolveAdjustmentWarehouse(db, s, String(requestedWarehouseId ?? '').trim());
        const product = db
          .prepare('SELECT id, name, unit, stock_qty, cost_price_rial, kind FROM products WHERE id = ? AND business_id = ?')
          .get(String(req.params.id), s.businessId) as
          | { id: string; name: string; unit: string; stock_qty: number; cost_price_rial: number; kind: string }
          | undefined;

        if (!product) {
          throw new HttpServiceError(404, 'کالای انتخاب‌شده یافت نشد.');
        }
        assertKeepsStock(product);

        const heldQty = target.perWarehouse
          ? warehouseStockQty(db, s.businessId, product.id, target.warehouseId, target.defaultWarehouseId, product.stock_qty)
          : product.stock_qty;
        const delta =
          (mode === 'set' ? q : mode === 'out' ? Math.min(heldQty, Math.max(0, heldQty - q)) : heldQty + q) - heldQty;
        const updatedStock = product.stock_qty + delta;
        const sodException = assertAdjustmentValue(db, s, target.auth, Math.abs(delta) * product.cost_price_rial);
        // One service changes the quantity, the cost layers, the batches, the movement and the ledger together.
        adjustStockTx(
          db,
          { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
          {
            productId: product.id,
            warehouseId: target.warehouseId,
            delta,
            movementType: 'adjustment',
            referenceType: 'manual_adjust',
            referenceId: product.id,
            notes: String(reason).trim(),
            allowOtherWarehouses: true,
          }
        );

        const modeLabel = mode === 'set' ? 'شمارش و تعدیل موجودی' : mode === 'out' ? 'خروج کالا از انبار' : 'ورود کالا به انبار';
        insertAuditLogRow(db, {
          businessId: s.businessId,
          userId: s.userId,
          userName: s.name,
          userRole: s.role,
          action: modeLabel,
          targetType: 'product',
          targetId: product.id,
          summary: `${product.name}: از ${product.stock_qty} به ${updatedStock} ${product.unit} (${String(reason).trim()})`,
          beforeJson: JSON.stringify({ stockQty: product.stock_qty }),
          afterJson: JSON.stringify({ stockQty: updatedStock, ...sodAudit(sodException) }),
        });

        return updatedStock;
      });

      res.json({ ok: true, stockQty: nextStock });
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در تعدیل موجودی.' });
    }
  }
);

// What answers right now: the business's own model or the built-in rules.
app.get('/api/ai/status', requireAuth, async (req: AuthenticatedRequest, res) => {
  if (req.query.providerMode === 'local') {
    res.json({ aiStatus: rulesStatus({ chosen: true }) });
    return;
  }
  try {
    if (req.query.refresh === '1') await discoverLocalAi({ force: true });
    const ai = await localAiFor(db, req.session!.businessId);
    res.json({ aiStatus: ai?.has.chat ? modelStatus(ai) : rulesStatus() });
  } catch (err) {
    noteAiFailure(err);
    res.json({ aiStatus: rulesStatus() });
  }
});

type AiParty = { id: string; name: string; type: string };
type AiProduct = { id: string; name: string; unit: string; unitPriceRial: number; sku?: string | null };

/**
 * The parties and products an AI route may recognise for this person, and so name to the model or back
 * to them: the ones their own workspace shows. When the scope cannot be read, nothing is recognised.
 */
function aiCatalogFor(s: { userId: string; businessId: string; name: string; role: UserRole }): {
  parties: AiParty[];
  products: AiProduct[];
} {
  try {
    const snapshot = getUserScopedWorkspaceSnapshot(
      db,
      { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
      { includeWorkTasks: false }
    );
    return {
      parties: snapshot.parties.map((p) => ({ id: p.id, name: p.name, type: p.type })),
      products: snapshot.products.map((p) => ({
        id: p.id,
        name: p.name,
        unit: p.unit,
        unitPriceRial: p.unitPriceRial,
        sku: p.sku,
      })),
    };
  } catch {
    return { parties: [], products: [] };
  }
}

// AI Command Parser (never computes numbers; understands full scoped business context!)
app.post('/api/ai/command', requireAuth, aiRateLimiter, async (req: AuthenticatedRequest, res) => {
  const s = req.session!;
  const { text, providerMode } = req.body ?? {};
  if (!text || String(text).trim().length < 2) {
    res.status(400).json({ error: 'متن دستور را وارد کنید.' });
    return;
  }

  let scopedParties: Array<{ id: string; name: string; type: string }> = [];
  let scopedProducts: Array<{ id: string; name: string; unit: string; unitPriceRial: number; costPriceRial?: number; stockQty?: number }> = [];
  let businessSummary: {
    businessName: string;
    tradeSegment: string;
    activeRole: string;
    warehouses: string[];
    cashAndBankTomanText: string;
    receivables7dText: string;
    payables7dText: string;
    operatingProfitText: string;
    bouncedChecksCount: number;
    dueSoonChecksCount: number;
    lowStockNames: string[];
    overdueCustomers: Array<{ name: string; balanceText: string; overdueDays: number }>;
    pendingReviewsCount: number;
  } | undefined;

  try {
    const snapshot = getUserScopedWorkspaceSnapshot(
      db,
      { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
      { includeWorkTasks: false }
    );
    scopedParties = snapshot.parties.map((p) => ({ id: p.id, name: p.name, type: p.type }));
    scopedProducts = snapshot.products.map((p) => ({
      id: p.id,
      name: p.name,
      unit: p.unit,
      unitPriceRial: p.unitPriceRial,
      // 0 for a role that may not see costs: a purchase asked by such a person gets a question, not a price.
      costPriceRial: p.costPriceRial,
      stockQty: isService(p) ? undefined : p.stockQty,
    }));

    const today = todayIsoDate();
    const liquidity = computeLiquiditySummary(
      snapshot.journalEntries,
      snapshot.invoices,
      snapshot.checks,
      today
    );
    const pnl = computeProfitAndLoss(snapshot.journalEntries);
    const partyBalances = computePartyBalances(
      snapshot.parties,
      snapshot.invoices,
      snapshot.checks,
      snapshot.journalEntries,
      today
    );
    businessSummary = {
      businessName: snapshot.business.name,
      tradeSegment: snapshot.business.tradeSegment,
      activeRole: s.role,
      warehouses: snapshot.warehouses.map((w) => w.name),
      cashAndBankTomanText: formatToman(liquidity.totalLiquidRial),
      receivables7dText: formatToman(liquidity.receivablesDue7DaysRial),
      payables7dText: formatToman(liquidity.payablesDue7DaysRial),
      operatingProfitText: formatToman(pnl.operatingProfitRial),
      bouncedChecksCount: snapshot.checks.filter((c) => c.status === 'bounced').length,
      dueSoonChecksCount: snapshot.checks.filter(
        (c) =>
          (c.status === 'in_flow' || c.status === 'deposited') &&
          getCheckReminderStage(c.dueDateIso, today) !== null
      ).length,
      lowStockNames: snapshot.products
        .filter((p) => !isService(p) && p.stockQty <= p.minStockThreshold)
        .slice(0, 8)
        .map((p) => p.name),
      overdueCustomers: partyBalances
        .filter((p) => p.netReceivableRial > 0)
        .sort((a, b) => b.netReceivableRial - a.netReceivableRial)
        .slice(0, 5)
        .map((p) => ({
          name: p.partyName,
          balanceText: formatToman(p.netReceivableRial),
          overdueDays: p.maxOverdueDays,
        })),
      pendingReviewsCount: snapshot.reviewQueue.filter((r) => r.status === 'pending').length,
    };
  } catch {
    // The scope could not be read: the command is parsed without knowing any party or product.
    scopedParties = [];
    scopedProducts = [];
    businessSummary = undefined;
  }

  try {
    const { result: parsed, aiStatus } = await runAiTask(
      providerMode === 'local' ? 'local' : undefined,
      (provider) =>
      provider.parseCommand(String(text), {
        parties: scopedParties,
        products: scopedProducts,
        businessSummary,
      }),
      await localAiFor(db, s.businessId)
    );

    // If AI returned a sale or purchase draft with valid party and lines, run deterministic engine for ALL numbers!
    if (
      (parsed.action === 'create_sale_draft' || parsed.action === 'create_purchase_draft') &&
      parsed.partyId &&
      parsed.lines &&
      parsed.lines.length > 0 &&
      parsed.lines.every((l) => typeof l.unitPriceRial === 'number' && l.unitPriceRial > 0)
    ) {
      const issueDateIso = todayIsoDate();
      const dueDateIso = computeDueIsoFromDays(issueDateIso, parsed.dueDays);
      const computed = computeInvoiceTotals({
        type: parsed.action === 'create_purchase_draft' ? 'purchase' : 'sale',
        partyId: parsed.partyId,
        issueDateIso,
        dueDateIso,
        lines: parsed.lines.map((l) => ({
          productId: l.productId,
          description: l.description,
          qty: l.qty,
          unit: l.unit,
          unitPriceRial: l.unitPriceRial!,
        })),
      });
      res.json({
        parsed,
        aiStatus,
        draftPreview: {
          type: parsed.action === 'create_purchase_draft' ? 'purchase' : 'sale',
          partyId: parsed.partyId,
          partyName: parsed.partyName,
          issueDateIso,
          dueDateIso,
          paymentMode: parsed.paymentMode ?? 'credit',
          computed,
        },
      });
      return;
    }

    res.json({ parsed, aiStatus, draftPreview: null });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'خطا در تحلیل دستور هوشمند.',
    });
  }
});

// AI Voice -> Transcribe (local speech model) -> Structured Draft Preview (deterministic numbers only)
app.post('/api/ai/transcribe-command', requireAuth, aiRateLimiter, async (req: AuthenticatedRequest, res) => {
  const s = req.session!;
  const { audioDataUrl, transcript: providedTranscript, providerMode, lang } = req.body ?? {};
  const transcribeOnly = req.body?.transcribeOnly === true;
  const cleanLang: 'fa' | 'en' = lang === 'en' ? 'en' : 'fa';

  let transcript = typeof providedTranscript === 'string' ? providedTranscript.trim() : '';

  if (!transcript) {
    if (!audioDataUrl || typeof audioDataUrl !== 'string' || !audioDataUrl.startsWith('data:audio/')) {
      res.status(400).json({ error: 'فایل صوتی معتبر ارسال نشده است.' });
      return;
    }
    const match = audioDataUrl.match(/^data:(audio\/[^;]+)(?:;[^,]+)*;base64,(.+)$/);
    if (!match) {
      res.status(400).json({ error: 'فرمت فایل صوتی پشتیبانی نمی‌شود.' });
      return;
    }

    let mimeType: string;
    let base64Data: string;
    try {
      const validated = validateBase64Audio(match[2], match[1]);
      mimeType = validated.mimeType;
      base64Data = validated.cleanBase64;
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'فایل صوتی نامعتبر است.' });
      return;
    }

    try {
      const ai = await localAiFor(db, s.businessId);
      if (!ai?.transport.transcribe) {
        res.status(503).json({
          error: 'مدل تبدیل گفتار روی این رایانه نصب نیست؛ دستور را تایپ کنید. راه نصب آن در تنظیمات، بخش هوش مصنوعی، آمده است.',
        });
        return;
      }
      transcript = await ai.transport.transcribe(base64Data, mimeType, cleanLang);
    } catch (err) {
      noteAiFailure(err);
      res.status(503).json({ error: `${describeAiFailure(err)} لطفاً دستور را تایپ کنید.` });
      return;
    }
    if (!transcript) {
      res.status(400).json({ error: 'صدایی در فایل ارسالی تشخیص داده نشد. نزدیک‌تر به میکروفون صحبت کنید.' });
      return;
    }
  }

  // Voice in the conversational assistant needs transcription only. Running the old
  // command parser here would call a second model before the actual agent answers.
  if (transcribeOnly) {
    res.json({ transcript });
    return;
  }

  const { parties, products } = aiCatalogFor(s);

  try {
    const { result: parsed, aiStatus } = await runAiTask(
      providerMode === 'local' ? 'local' : undefined,
      (provider) => provider.parseCommand(transcript, { parties, products }),
      await localAiFor(db, s.businessId)
    );

    if (
      (parsed.action === 'create_sale_draft' || parsed.action === 'create_purchase_draft') &&
      parsed.partyId &&
      parsed.lines &&
      parsed.lines.length > 0 &&
      parsed.lines.every((l) => typeof l.unitPriceRial === 'number' && l.unitPriceRial > 0)
    ) {
      const issueDateIso = todayIsoDate();
      const dueDateIso = computeDueIsoFromDays(issueDateIso, parsed.dueDays);
      const computed = computeInvoiceTotals({
        type: parsed.action === 'create_purchase_draft' ? 'purchase' : 'sale',
        partyId: parsed.partyId,
        issueDateIso,
        dueDateIso,
        lines: parsed.lines.map((l) => ({
          productId: l.productId,
          description: l.description,
          qty: l.qty,
          unit: l.unit,
          unitPriceRial: l.unitPriceRial!,
        })),
      });
      res.json({
        transcript,
        parsed,
        aiStatus,
        draftPreview: {
          type: parsed.action === 'create_purchase_draft' ? 'purchase' : 'sale',
          partyId: parsed.partyId,
          partyName: parsed.partyName,
          issueDateIso,
          dueDateIso,
          paymentMode: parsed.paymentMode ?? 'credit',
          computed,
        },
      });
      return;
    }

    res.json({ transcript, parsed, aiStatus, draftPreview: null });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'خطا در تحلیل دستور صوتی.',
    });
  }
});

// Historical document intelligence: classify and extract archival files without posting financial data.
app.post(
  '/api/ai/historical-documents/analyze',
  requireAuth,
  requireRole(['owner', 'accountant']),
  aiRateLimiter,
  async (req: AuthenticatedRequest, res) => {
    const session = req.session!;
    const { fileDataUrl, sourceName, providerMode } = req.body ?? {};
    const ai = providerMode === 'local' ? null : await localAiFor(db, session.businessId);
    if (!ai) {
      res.status(503).json({ error: NO_MODEL_FA, aiStatus: rulesStatus({ chosen: providerMode === 'local' }) });
      return;
    }
    if (typeof fileDataUrl !== 'string') {
      res.status(400).json({ error: 'فایل PDF یا تصویر برای تحلیل ارسال نشده است.' });
      return;
    }

    let mimeType = '';
    let base64Data = '';
    if (fileDataUrl.startsWith('data:application/pdf;base64,')) {
      const clean = fileDataUrl.slice('data:application/pdf;base64,'.length).trim();
      if (!clean || !/^[A-Za-z0-9+/=]+$/.test(clean)) {
        res.status(400).json({ error: 'ساختار فایل PDF نامعتبر است.' });
        return;
      }
      const approxBytes = Math.floor((clean.length * 3) / 4);
      if (approxBytes <= 0 || approxBytes > 6 * 1024 * 1024) {
        res.status(413).json({ error: 'حجم هر فایل PDF باید حداکثر ۶ مگابایت باشد.' });
        return;
      }
      mimeType = 'application/pdf';
      base64Data = clean;
    } else {
      const match = fileDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (!match) {
        res.status(400).json({ error: 'فرمت فایل پشتیبانی نمی‌شود؛ PDF، JPG، PNG یا WebP انتخاب کنید.' });
        return;
      }
      try {
        const validated = validateBase64Image(match[2], match[1]);
        mimeType = validated.mimeType;
        base64Data = validated.cleanBase64;
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'تصویر نامعتبر است.' });
        return;
      }
    }

    const cleanSourceName =
      typeof sourceName === 'string' && sourceName.trim().length > 0
        ? sourceName.replace(/[\\/\u0000-\u001f]/g, '_').trim().slice(0, 180)
        : 'historical-document';
    try {
      const { result: analysis, aiStatus } = await readWithAi(
        undefined,
        (provider) => provider.analyzeHistoricalDocument(base64Data, mimeType, cleanSourceName),
        ai
      );
      const intakeId = `hdi_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const sourceHash = createHash('sha256').update(Buffer.from(base64Data, 'base64')).digest('hex');
      const createdAtIso = new Date().toISOString();

      db.prepare(
        `INSERT INTO ai_historical_document_intakes (
          id, business_id, created_by_user_id, source_name, source_mime_type,
          source_sha256, document_kind, overall_confidence, analysis_json, created_at_iso
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        intakeId,
        session.businessId,
        session.userId,
        cleanSourceName,
        mimeType,
        sourceHash,
        analysis.documentKind,
        analysis.overallConfidence,
        JSON.stringify(analysis),
        createdAtIso
      );

      appendAuditLog({
        businessId: session.businessId,
        userId: session.userId,
        userName: session.name,
        userRole: session.role,
        action: 'تحلیل سند آرشیوی با هوش مصنوعی',
        targetType: 'ai_historical_document',
        targetId: intakeId,
        summary: `سند «${cleanSourceName}» به‌عنوان «${analysis.documentKind}» تحلیل شد؛ ${analysis.records.length} ردیف استخراج شد. فایل اصلی ذخیره نشد.`,
      });

      res.status(201).json({ intakeId, sourceName: cleanSourceName, createdAtIso, analysis, aiStatus });
    } catch (err) {
      res.status(503).json({ error: err instanceof Error ? err.message : 'تحلیل سند آرشیوی ناموفق بود.', aiStatus: rulesStatus() });
    }
  }
);

app.get(
  '/api/ai/historical-documents',
  requireAuth,
  requireRole(['owner', 'accountant']),
  (req: AuthenticatedRequest, res) => {
    const session = req.session!;
    const rows = db.prepare(
      `SELECT id, source_name, document_kind, overall_confidence, created_at_iso, analysis_json
       FROM ai_historical_document_intakes
       WHERE business_id = ? AND created_by_user_id = ?
       ORDER BY created_at_iso DESC LIMIT 30`
    ).all(session.businessId, session.userId) as Array<{
      id: string;
      source_name: string;
      document_kind: string;
      overall_confidence: number;
      created_at_iso: string;
      analysis_json: string;
    }>;
    res.json({
      documents: rows.map((row) => ({
        intakeId: row.id,
        sourceName: row.source_name,
        documentKind: row.document_kind,
        overallConfidence: row.overall_confidence,
        createdAtIso: row.created_at_iso,
        analysis: JSON.parse(row.analysis_json),
      })),
    });
  }
);

// AI Photo / PDF -> Invoice OCR (isolated behind provider interface, inserts into Review Queue, NEVER auto-saves!)
app.post('/api/ai/ocr-invoice', requireAuth, aiRateLimiter, async (req: AuthenticatedRequest, res) => {
  const s = req.session!;
  const { imageDataUrl, title = 'سند فاکتور جدید', providerMode } = req.body ?? {};
  // Nobody puts into the review queue a document they could not see there afterwards.
  let mayQueue: (invoiceType: InvoiceType) => boolean = () => false;
  try {
    const scannerAuth = resolveActorAuth(db, s);
    mayQueue = (invoiceType) => canSeeReviewItem(scannerAuth, { kind: 'invoice_photo', invoiceType });
  } catch {
    // The person's access could not be read: refused below.
  }
  if (!mayQueue('sale') && !mayQueue('purchase')) {
    res.status(403).json({ error: 'نقش شما مجوز فرستادن سند به صف بررسی را ندارد.' });
    return;
  }
  const isImageData =
    typeof imageDataUrl === 'string' && imageDataUrl.startsWith('data:image/');
  const isPdfData =
    typeof imageDataUrl === 'string' && imageDataUrl.startsWith('data:application/pdf;base64,');
  if (!imageDataUrl || typeof imageDataUrl !== 'string' || (!isImageData && !isPdfData)) {
    res.status(400).json({ error: 'فایل معتبر تصویر (JPG/PNG/WebP) یا PDF ارسال نشده است.' });
    return;
  }

  let mimeType: string;
  let base64Data: string;
  if (isPdfData) {
    const cleanPdfBase64 = imageDataUrl.slice('data:application/pdf;base64,'.length).trim();
    if (!cleanPdfBase64 || !/^[A-Za-z0-9+/=]+$/.test(cleanPdfBase64)) {
      res.status(400).json({ error: 'ساختار فایل PDF نامعتبر است.' });
      return;
    }
    const approxBytes = Math.floor((cleanPdfBase64.length * 3) / 4);
    if (approxBytes <= 0 || approxBytes > 6 * 1024 * 1024) {
      res.status(400).json({ error: 'حجم فایل PDF باید کمتر از ۶ مگابایت باشد.' });
      return;
    }
    mimeType = 'application/pdf';
    base64Data = cleanPdfBase64;
  } else {
    const match = imageDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (!match) {
      res.status(400).json({ error: 'فرمت تصویر پشتیبانی نمی‌شود.' });
      return;
    }
    try {
      const validated = validateBase64Image(match[2], match[1]);
      mimeType = validated.mimeType;
      base64Data = validated.cleanBase64;
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'تصویر نامعتبر است.' });
      return;
    }
  }

  const { parties, products } = aiCatalogFor(s);

  try {
    const { result: extracted, aiStatus } = await readWithAi(
      providerMode === 'local' ? 'local' : undefined,
      (provider) => provider.extractInvoiceFromImage(base64Data, mimeType, { parties, products }),
      await localAiFor(db, s.businessId)
    );
    if (!mayQueue(extracted.invoiceType)) {
      res.status(403).json({ error: 'این نوع سند در محدوده کاری شما نیست؛ آن را به همکار مسئول بدهید.' });
      return;
    }

    const expectedPartyType =
      extracted.invoiceType === 'purchase' || extracted.invoiceType === 'purchase_return'
        ? 'supplier'
        : 'customer';
    const normalizedPartyName = normalizePersianTight(String(extracted.partyName ?? ''));
    const matchingPartyCandidates = normalizedPartyName
      ? parties.filter(
          (p) =>
            (p.type === expectedPartyType || p.type === 'both') &&
            normalizePersianTight(p.name) === normalizedPartyName
        )
      : [];
    const matchedParty = matchingPartyCandidates.length === 1 ? matchingPartyCandidates[0] : undefined;
    const reviewedLines = extracted.lines.map((line) => ({
      ...line,
      ...(extracted.invoiceType === 'purchase'
        ? {
            productMatchCandidates: suggestPurchaseProductMatches(
              line.description,
              products.map((product) => ({ id: product.id, name: product.name, sku: product.sku }))
            ),
          }
        : {}),
    }));
    const computedCheck =
      extracted.lines.length > 0
        ? computeInvoiceTotals({
            type: extracted.invoiceType,
            partyId: matchedParty?.id ?? 'unknown',
            issueDateIso: extracted.issueDateIso,
            dueDateIso: extracted.issueDateIso,
            lines: extracted.lines.map((l) => ({
              description: l.description,
              qty: l.qty,
              unit: l.unit,
              unitPriceRial: l.unitPriceRial,
            })),
          })
        : undefined;

    const reviewItem: OcrReviewItem = {
      id: `rev_${Date.now()}`,
      businessId: s.businessId,
      kind: 'invoice_photo',
      title: String(title),
      imageDataUrl,
      invoiceType: extracted.invoiceType,
      partyName: extracted.partyName,
      partyId: matchedParty?.id,
      issueDateIso: extracted.issueDateIso,
      dueDateIso: extracted.issueDateIso,
      lines: reviewedLines,
      extractedTotalRial: extracted.extractedPrintedTotalRial,
      priceCurrency: extracted.priceCurrency,
      computedCheck,
      fields: extracted.fields,
      status: 'pending',
      createdAt: new Date().toISOString(),
      providerName: extracted.providerName,
    };

    db.prepare(
      `INSERT INTO review_queue (id, business_id, kind, title, image_data_url, data_json, status, created_at, provider_name)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
    ).run(
      reviewItem.id,
      reviewItem.businessId,
      reviewItem.kind,
      reviewItem.title,
      reviewItem.imageDataUrl ?? null,
      JSON.stringify(reviewItem),
      reviewItem.createdAt,
      reviewItem.providerName
    );

    appendAuditLog({
      businessId: s.businessId,
      userId: s.userId,
      userName: s.name,
      userRole: s.role,
      action: 'ارسال تصویر به صف بررسی',
      targetType: 'review_queue',
      targetId: reviewItem.id,
      summary: `استخراج تصویر «${reviewItem.title}» در صف تأیید قرار گرفت`,
    });

    res.json({ reviewItem, aiStatus });
  } catch (err) {
    res.status(503).json({ error: err instanceof Error ? err.message : 'خواندن تصویر انجام نشد.', aiStatus: rulesStatus({ chosen: providerMode === 'local' }) });
  }
});

// AI Photo -> Check OCR (returns structured draft for user verification, NEVER auto-saves!)
app.post('/api/ai/ocr-check', requireAuth, aiRateLimiter, async (req: AuthenticatedRequest, res) => {
  const s = req.session!;
  const { imageDataUrl, providerMode } = req.body ?? {};
  try {
    assertActorHolds(db, s, ['finance.check.read'], 'خواندن عکس چک برای نقشی است که با چک‌ها کار می‌کند.');
  } catch (err) {
    res.status(err instanceof HttpServiceError ? err.statusCode : 403).json({
      error: err instanceof HttpServiceError ? err.message : 'دسترسی شما برای این عملیات بررسی نشد.',
    });
    return;
  }
  if (!imageDataUrl || typeof imageDataUrl !== 'string' || !imageDataUrl.startsWith('data:image/')) {
    res.status(400).json({ error: 'تصویر معتبر چک ارسال نشده است.' });
    return;
  }
  const match = imageDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) {
    res.status(400).json({ error: 'فرمت تصویر پشتیبانی نمی‌شود.' });
    return;
  }
  let mimeType: string;
  let base64Data: string;
  try {
    const validated = validateBase64Image(match[2], match[1]);
    mimeType = validated.mimeType;
    base64Data = validated.cleanBase64;
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تصویر نامعتبر است.' });
    return;
  }

  const { parties, products } = aiCatalogFor(s);

  try {
    const { result: extracted, aiStatus } = await readWithAi(
      providerMode === 'local' ? 'local' : undefined,
      (provider) => provider.extractCheckFromImage(base64Data, mimeType, { parties, products }),
      await localAiFor(db, s.businessId)
    );

    // Only a name that fits exactly one party is offered. Anything else stays empty for the person to pick:
    // a cheque is never put on somebody's account by a guess.
    const readName = normalizePersianText(String(extracted.partyName ?? ''));
    const nameMatches = readName.length >= 2 ? parties.filter((p) => persianMatch(p.name, readName)) : [];
    const matchedParty = nameMatches.length === 1 ? nameMatches[0] : undefined;

    res.json({
      extracted: {
        ...extracted,
        partyId: matchedParty?.id ?? '',
      },
      aiStatus,
    });
  } catch (err) {
    res.status(503).json({ error: err instanceof Error ? err.message : 'خواندن تصویر انجام نشد.', aiStatus: rulesStatus({ chosen: providerMode === 'local' }) });
  }
});

// AI conversation APIs are strictly scoped to the authenticated business and user.
app.get('/api/ai/advisor/conversations', requireAuth, aiRateLimiter, (req: AuthenticatedRequest, res) => {
  const s = req.session!;
  const requestedLimit = Number(req.query.limit);
  const limit = Number.isFinite(requestedLimit) ? requestedLimit : 20;
  const conversations = listAiAssistantConversations(
    db,
    { businessId: s.businessId, userId: s.userId },
    limit
  );
  res.json({ conversations });
});

app.get('/api/ai/advisor/conversations/:id', requireAuth, aiRateLimiter, (req: AuthenticatedRequest, res) => {
  const s = req.session!;
  const conversationId = String(req.params.id ?? '').slice(0, 100);
  const conversation = loadAiAssistantConversation(
    db,
    { businessId: s.businessId, userId: s.userId },
    conversationId,
    80
  );
  if (!conversation) {
    res.status(404).json({ error: 'گفتگو در حساب فعلی پیدا نشد.' });
    return;
  }
  res.json({ conversation });
});

app.get('/api/ai/advisor/conversation/latest', requireAuth, aiRateLimiter, (req: AuthenticatedRequest, res) => {
  const s = req.session!;
  const conversation = loadLatestAiAssistantConversation(db, { businessId: s.businessId, userId: s.userId }, 50);
  res.json({ conversation });
});

app.post('/api/ai/advisor/conversation', requireAuth, aiRateLimiter, (req: AuthenticatedRequest, res) => {
  const s = req.session!;
  const owner = { businessId: s.businessId, userId: s.userId };
  const conversationId = createAiAssistantConversation(db, owner);
  res.status(201).json({ conversationId });
});

// Personal assistant memory is visible and removable only by its owner within this business.
app.get('/api/ai/advisor/memories', requireAuth, aiRateLimiter, (req: AuthenticatedRequest, res) => {
  const s = req.session!;
  res.json({
    memories: listAiUserMemories(db, { businessId: s.businessId, userId: s.userId }, 50),
    maxMemories: 100,
  });
});

app.delete('/api/ai/advisor/memories/:id', requireAuth, aiRateLimiter, (req: AuthenticatedRequest, res) => {
  const s = req.session!;
  const memoryId = String(req.params.id ?? '').slice(0, 100);
  const deleted = deleteAiUserMemory(db, { businessId: s.businessId, userId: s.userId }, memoryId);
  if (!deleted) {
    res.status(404).json({ error: 'این حافظه در حساب فعلی پیدا نشد.' });
    return;
  }
  appendAuditLog({
    businessId: s.businessId,
    userId: s.userId,
    userName: s.name ?? 'کاربر',
    userRole: s.role,
    action: 'حذف حافظه شخصی دستیار',
    targetType: 'ai_user_memory',
    targetId: memoryId,
    summary: 'یک مورد از حافظه شخصی دستیار حذف شد.',
  });
  res.json({ deleted: true });
});

// AI Business Advisor / Copilot (uses ONLY deterministic numbers computed on server)
app.post('/api/ai/advisor', requireAuth, aiRateLimiter, async (req: AuthenticatedRequest, res) => {
  const requestStartedAt = performance.now();
  const s = req.session!;
  const { question, providerMode, lang } = req.body ?? {};
  if (typeof question !== 'string' || question.trim().length < 2) {
    res.status(400).json({ error: 'سؤال یا درخواست خود را بنویسید.' });
    return;
  }

  let snapshot;
  try {
    snapshot = getUserScopedWorkspaceSnapshot(
      db,
      { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
      { includeWorkTasks: true }
    );
  } catch (err) {
    if (err instanceof HttpServiceError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    res.status(404).json({ error: 'کسب‌وکار یافت نشد.' });
    return;
  }

  const owner = { businessId: s.businessId, userId: s.userId };
  const suppliedConversationId = typeof req.body?.conversationId === 'string'
    ? req.body.conversationId.trim().slice(0, 100)
    : '';
  const conversationId = suppliedConversationId || createAiAssistantConversation(db, owner);
  if (suppliedConversationId && !isAiAssistantConversationOwned(db, owner, conversationId)) {
    res.status(404).json({ error: 'گفتگوی دستیار در حساب فعلی پیدا نشد.' });
    return;
  }

  const requestId = typeof req.body?.requestId === 'string' && req.body.requestId.trim()
    ? req.body.requestId.trim().slice(0, 100)
    : randomUUID();
  const savedResponse = loadAiAssistantResponseForRequest(db, owner, conversationId, requestId);
  if (savedResponse) {
    res.json({
      conversationId,
      answer: {
        providerName: savedResponse.providerName,
        reply: savedResponse.content,
        suggestedActions: savedResponse.suggestedActions,
      },
      toolsUsed: Array.isArray(savedResponse.responseMetadata?.toolsUsed)
        ? savedResponse.responseMetadata.toolsUsed.filter((item): item is string => typeof item === 'string').slice(0, 20)
        : [],
      preparedDraft: savedResponse.responseMetadata?.preparedDraft ?? undefined,
      evidence: readReplyParts(savedResponse.responseMetadata?.evidence),
      figureCaution: readFigureCaution(savedResponse.responseMetadata?.figureCaution) ?? undefined,
      memorySaved: savedResponse.responseMetadata?.memorySaved ?? undefined,
      aiStatus: savedResponse.responseMetadata?.aiStatus ?? undefined,
      executionMetrics: savedResponse.responseMetadata?.executionMetrics ?? undefined,
      processingMs: typeof savedResponse.responseMetadata?.processingMs === 'number'
        ? savedResponse.responseMetadata.processingMs
        : Math.max(0, Math.round(performance.now() - requestStartedAt)),
      replayed: true,
    });
    return;
  }

  const history = loadAiAssistantHistory(db, owner, conversationId, 8);
  const savedUserMessage = appendAiAssistantMessage(db, {
    ...owner,
    conversationId,
    role: 'user',
    requestId,
    content: question.slice(0, 1200),
  });
  if (!savedUserMessage) {
    res.status(409).json({ error: 'این پیام قبلاً دریافت شده و هنوز پاسخ آن آماده نشده است.' });
    return;
  }

  try {
    const rawUi = req.body?.uiContext && typeof req.body.uiContext === 'object'
      ? req.body.uiContext as Record<string, unknown>
      : {};
    const result = await runBusinessAgent({
      question: question.slice(0, 1200),
      history,
      snapshot,
      session: { userId: s.userId, role: s.role, name: s.name },
      providerMode: providerMode === 'local' ? 'local' : undefined,
      ai: providerMode === 'local' ? null : await localAiFor(db, s.businessId),
      lang: lang === 'en' ? 'en' : snapshot.business.settings.language ?? 'fa',
      uiContext: {
        activeWorkspace: typeof rawUi.activeWorkspace === 'string' ? rawUi.activeWorkspace.slice(0, 60) : undefined,
        activeSubTab: typeof rawUi.activeSubTab === 'string' ? rawUi.activeSubTab.slice(0, 60) : undefined,
        selectedEntityType: typeof rawUi.selectedEntityType === 'string' ? rawUi.selectedEntityType.slice(0, 40) : undefined,
        selectedEntityId: typeof rawUi.selectedEntityId === 'string' ? rawUi.selectedEntityId.slice(0, 80) : undefined,
      },
    });
    const processingMs = Math.max(0, Math.round(performance.now() - requestStartedAt));
    const assistantSaved = appendAiAssistantMessage(db, {
      ...owner,
      conversationId,
      role: 'assistant',
      requestId,
      content: result.reply,
      providerName: result.providerName,
      suggestedActions: result.suggestedActions,
      responseMetadata: {
        toolsUsed: result.toolsUsed,
        preparedDraft: result.preparedDraft ?? null,
        // Built by the tools from stored documents; the screen shows them under the text when the thread is opened again.
        evidence: result.evidence ?? [],
        figureCaution: result.figureCaution ?? null,
        memorySaved: result.memorySaved ?? null,
        aiStatus: result.aiStatus ?? null,
        executionMetrics: result.executionMetrics ?? null,
        processingMs,
      },
    });
    if (!assistantSaved) {
      const replay = loadAiAssistantResponseForRequest(db, owner, conversationId, requestId);
      if (replay) {
        res.json({
          conversationId,
          answer: { providerName: replay.providerName, reply: replay.content, suggestedActions: replay.suggestedActions },
          toolsUsed: Array.isArray(replay.responseMetadata?.toolsUsed)
            ? replay.responseMetadata.toolsUsed.filter((item): item is string => typeof item === 'string').slice(0, 20)
            : result.toolsUsed,
          preparedDraft: replay.responseMetadata?.preparedDraft ?? undefined,
          evidence: readReplyParts(replay.responseMetadata?.evidence),
          figureCaution: readFigureCaution(replay.responseMetadata?.figureCaution) ?? undefined,
          memorySaved: replay.responseMetadata?.memorySaved ?? undefined,
          aiStatus: replay.responseMetadata?.aiStatus ?? result.aiStatus,
          executionMetrics: replay.responseMetadata?.executionMetrics ?? result.executionMetrics,
          processingMs: typeof replay.responseMetadata?.processingMs === 'number'
            ? replay.responseMetadata.processingMs
            : Math.max(0, Math.round(performance.now() - requestStartedAt)),
          replayed: true,
        });
        return;
      }
      throw new Error('پاسخ دستیار ذخیره نشد؛ لطفاً دوباره تلاش کنید.');
    }

    res.json({
      conversationId,
      answer: {
        providerName: result.providerName,
        reply: result.reply,
        suggestedActions: result.suggestedActions,
      },
      aiStatus: result.aiStatus,
      toolsUsed: result.toolsUsed,
      preparedDraft: result.preparedDraft,
      evidence: result.evidence ?? [],
      figureCaution: result.figureCaution,
      memorySaved: result.memorySaved,
      executionMetrics: result.executionMetrics,
      processingMs,
    });
  } catch (err) {
    appendAiAssistantMessage(db, {
      ...owner,
      conversationId,
      role: 'assistant',
      requestId,
      content: 'این پیام دریافت شد، اما پاسخ کامل نشد. می‌توانید درخواست را دوباره ارسال کنید.',
      providerName: 'Beris System',
    });
    res.status(500).json({
      error: err instanceof Error ? err.message : 'خطا در اجرای عامل هوشمند.',
      conversationId,
    });
  }
});

// Approve or Reject Review Queue Item -> Atomic Idempotent Invoice, Inventory Valuation & Journal creation
app.post(
  '/api/review-queue/:id/resolve',
  requireAuth,
  requireRole(['owner', 'accountant', 'salesperson']),
  (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    const idemKey = req.header('Idempotency-Key') || (req.body?.idempotencyKey as string | undefined);
    const { decision, editedLines, editedPartyId, editedIssueDateIso, verifiedFieldKeys } = req.body ?? {};
    try {
      const result = executeIdempotentMutation(db, {
        businessId: s.businessId,
        idempotencyKey: idemKey,
        method: req.method,
        path: req.path,
        execute: () => ({
          statusCode: 200,
          body: resolveReviewItemTx(db, {
            actor: { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
            reviewId: String(req.params.id),
            decision,
            editedLines,
            editedPartyId,
            editedIssueDateIso,
            verifiedFieldKeys: Array.isArray(verifiedFieldKeys) ? verifiedFieldKeys.map(String) : undefined,
          }),
        }),
      });
      res.status(result.statusCode).json(result.body);
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در تأیید آیتم.' });
    }
  }
);

// Update Business Settings (including Period Lock, Inventory Valuation Method, and Moadian prep toggle)
app.post(
  '/api/settings',
  requireAuth,
  requireRole(['owner', 'accountant']),
  (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    const biz = getBusinessById(s.businessId);
    if (!biz) {
      res.status(404).json({ error: 'کسب‌وکار یافت نشد.' });
      return;
    }
    const {
      enableMoadianPrep,
      defaultTaxRateBps,
      lockedUntilIso,
      language,
      currencyDisplay,
      enabledModules,
      uiMode,
      inventoryValuationMethod,
      trade,
    } = req.body ?? {};
    const tradeSettings = normalizeTradeSettings({ trade, enabledModules }, biz.settings);
    if (inventoryValuationMethod === 'fifo' || inventoryValuationMethod === 'weighted_avg') {
      try {
        assertValuationMethodChange(db, s.businessId, inventoryValuationMethod);
      } catch (err) {
        if (!(err instanceof HttpServiceError)) throw err;
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
    }
    let nextLock = biz.settings.lockedUntilIso;
    if (lockedUntilIso !== undefined) {
      try {
        nextLock = parsePeriodLock(lockedUntilIso);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'تاریخ قفل دوره نامعتبر است.' });
        return;
      }
    }
    const updatedSettings = {
      ...biz.settings,
      enableMoadianPrep:
        typeof enableMoadianPrep === 'boolean' ? enableMoadianPrep : biz.settings.enableMoadianPrep,
      defaultTaxRateBps:
        typeof defaultTaxRateBps === 'number' && Number.isSafeInteger(defaultTaxRateBps)
          ? defaultTaxRateBps
          : biz.settings.defaultTaxRateBps,
      lockedUntilIso: nextLock,
      language: language === 'en' || language === 'fa' ? language : biz.settings.language ?? 'fa',
      currencyDisplay:
        currencyDisplay === 'rial' || currencyDisplay === 'toman'
          ? currencyDisplay
          : biz.settings.currencyDisplay ?? 'toman',
      enabledModules: tradeSettings.enabledModules,
      ...(tradeSettings.trade ? { trade: tradeSettings.trade } : {}),
      uiMode: uiMode === 'simple' || uiMode === 'pro' ? uiMode : biz.settings.uiMode ?? 'pro',
      inventoryValuationMethod:
        inventoryValuationMethod === 'fifo' || inventoryValuationMethod === 'weighted_avg'
          ? inventoryValuationMethod
          : biz.settings.inventoryValuationMethod ?? 'weighted_avg',
    };

    db.prepare('UPDATE businesses SET settings_json = ? WHERE id = ?').run(
      JSON.stringify(updatedSettings),
      s.businessId
    );

    appendAuditLog({
      businessId: s.businessId,
      userId: s.userId,
      userName: s.name,
      userRole: s.role,
      action: 'به‌روزرسانی تنظیمات و قفل دوره',
      targetType: 'business',
      targetId: s.businessId,
      summary: `قفل دوره: ${updatedSettings.lockedUntilIso ?? 'باز'} · ارزش‌گذاری انبار: ${
        updatedSettings.inventoryValuationMethod === 'fifo' ? 'FIFO' : 'میانگین موزون'
      } · مودیان: ${updatedSettings.enableMoadianPrep ? 'روشن' : 'خاموش'}`,
      beforeJson: JSON.stringify(biz.settings),
      afterJson: JSON.stringify(updatedSettings),
    });

    res.json({ settings: updatedSettings });
  }
);

// Full JSON Backup download for current business (scoped by role & explicit payroll permission)
app.get(
  '/api/backup/export',
  requireAuth,
  requireRole(['owner', 'accountant']),
  (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    let snapshot;
    try {
      snapshot = getUserScopedWorkspaceSnapshot(db, {
        userId: s.userId,
        businessId: s.businessId,
        name: s.name,
        role: s.role,
      });
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'خطا در تهیه نسخه پشتیبان.' });
      return;
    }
    appendAuditLog({
      businessId: s.businessId,
      userId: s.userId,
      userName: s.name,
      userRole: s.role,
      action: 'دریافت فایل پشتیبان',
      targetType: 'backup',
      targetId: s.businessId,
      summary:
        s.role === 'owner'
          ? 'دانلود نسخه پشتیبان کامل کسب‌وکار'
          : 'دانلود نسخه پشتیبان مطابق سطح دسترسی کاربر',
    });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="backup-${s.businessId}-${todayIsoDate()}.json"`);
    res.send(JSON.stringify(snapshot, null, 2));
  }
);

registerExtensionRoutes(app);
registerMasterDataRoutes(app);
registerOsCoreRoutes(app);
registerWorkCenterRoutes(app);
registerAiCommandCenterRoutes(app);
registerLocalAiRoutes(app);
registerExperienceOsRoutes(app);
registerEnterpriseOpsRoutes(app);
registerSearchRoutes(app);
registerWorkbookIntelligenceRoutes(app);
app.use(apiNotFoundHandler);

async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;
  // Only this computer can reach the server when HOST is 127.0.0.1; the default accepts the whole network.
  const HOST = process.env.HOST || '0.0.0.0';
  // The Windows test build serves the built client without being a production deployment.
  const serveBuiltClient = process.env.NODE_ENV === 'production' || process.env.BERIS_SERVE_BUILT_CLIENT === '1';
  const httpServer = http.createServer(app);

  if (!serveBuiltClient) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        immutable: true,
        maxAge: '1y',
        setHeaders: (res) => {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        },
      })
    );
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (path.basename(filePath) === 'index.html') {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.use(apiErrorHandler);

  httpServer.listen(PORT, HOST, () => {
    console.log(`Server running on http://${HOST}:${PORT}`);
    // Look for the model now, so the first question does not wait for the search.
    void discoverLocalAi();
  });
}

startServer();
