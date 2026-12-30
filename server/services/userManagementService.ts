import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { RoleId, UserPolicy } from '../../src/engine/osContracts.ts';
import { toAsciiDigits } from '../../src/engine/persian.ts';
import { roleIdToUserRole } from '../../src/engine/policies.ts';
import type { UserRole } from '../../src/engine/types.ts';
import { hashPassword, revokeAllUserSessions, verifyPassword } from '../auth.ts';
import { insertAuditLogRow } from '../db.ts';
import { resolveActorAuth } from './actorAuthorization.ts';
import { HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { ASSIGNABLE_ROLES, upsertUserPolicyTx } from './osOperationsService.ts';
import { runInTransaction } from './transaction.ts';
import { roleLabelFa } from '../../src/engine/auditText.ts';

const MIN_PASSWORD_LENGTH = 6;

/** Ownership itself, not a delegated admin role: whoever creates accounts can create another owner. */
function assertOwner(db: DatabaseSync, actor: LifecycleActor): void {
  const ctx = resolveActorAuth(db, actor);
  if (!ctx.active || !ctx.isOwnerOrAdmin) {
    throw new HttpServiceError(403, 'مدیریت کاربران فقط با مالک کسب‌وکار است.');
  }
}

function assertPassword(password: unknown): string {
  const value = typeof password === 'string' ? password : '';
  if (value.length < MIN_PASSWORD_LENGTH) {
    throw new HttpServiceError(400, 'رمز عبور باید حداقل ۶ کاراکتر باشد.');
  }
  return value;
}

export function normalizeLoginName(value: unknown): string {
  return toAsciiDigits(String(value ?? '')).trim();
}

/** Adds a member with an initial password that login refuses until the member replaces it. */
export function createUserTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  input: { name?: unknown; phoneOrEmail?: unknown; role?: unknown; password?: unknown; warehouseIds?: unknown }
): { policy: UserPolicy } {
  return runInTransaction(db, () => {
    assertOwner(db, actor);
    const name = String(input.name ?? '').trim();
    const phoneOrEmail = normalizeLoginName(input.phoneOrEmail);
    const role = String(input.role ?? '') as RoleId;
    if (name.length < 2 || phoneOrEmail.length < 3) {
      throw new HttpServiceError(400, 'نام همکار و موبایل یا ایمیل او الزامی است.');
    }
    if (!ASSIGNABLE_ROLES.has(role)) throw new HttpServiceError(400, 'نقش انتخاب‌شده معتبر نیست.');
    const password = assertPassword(input.password);

    const existingIds = (
      db.prepare('SELECT id FROM warehouses WHERE business_id = ?').all(actor.businessId) as Array<{ id: string }>
    ).map((w) => w.id);
    const requested = Array.isArray(input.warehouseIds) ? input.warehouseIds.map(String) : null;
    if (requested?.some((id) => !existingIds.includes(id))) {
      throw new HttpServiceError(400, 'انبار انتخاب‌شده در این کسب‌وکار یافت نشد.');
    }
    // Before the first warehouse exists the default policy keeps its placeholder, which creating one replaces.
    const allowedWarehouseIds =
      existingIds.length === 0 ? undefined : requested ?? (existingIds.length === 1 ? existingIds : []);

    const taken = db
      .prepare('SELECT 1 FROM users WHERE business_id = ? AND phone_or_email = ? COLLATE NOCASE')
      .get(actor.businessId, phoneOrEmail);
    if (taken) throw new HttpServiceError(409, 'کاربری با این موبایل یا ایمیل قبلاً ثبت شده است.');

    const userId = `usr_${crypto.randomUUID()}`;
    db.prepare(
      `INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, must_change_password, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
    ).run(
      userId, actor.businessId, name, phoneOrEmail, hashPassword(password), roleIdToUserRole(role), new Date().toISOString()
    );
    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'افزودن کاربر جدید',
      targetType: 'user',
      targetId: userId,
      summary: `افزودن «${name}» با نقش ${roleLabelFa(role)}`,
    });
    return upsertUserPolicyTx(db, actor, userId, { role, allowedWarehouseIds });
  });
}

/** Gives a member a new temporary password and signs them out everywhere. */
export function resetUserPasswordTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  userId: string,
  password: unknown
): { ok: true; revokedSessions: number } {
  return runInTransaction(db, () => {
    assertOwner(db, actor);
    if (userId === actor.userId) {
      throw new HttpServiceError(400, 'رمز خودتان را از بخش رمز مالک تغییر دهید.');
    }
    const user = db.prepare('SELECT name FROM users WHERE id = ? AND business_id = ?').get(userId, actor.businessId) as
      | { name: string }
      | undefined;
    if (!user) throw new HttpServiceError(404, 'کاربر در این کسب‌وکار یافت نشد.');
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ? AND business_id = ?').run(
      hashPassword(assertPassword(password)), userId, actor.businessId
    );
    const revokedSessions = revokeAllUserSessions(db, userId, actor.businessId);
    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'بازنشانی رمز کاربر',
      targetType: 'user',
      targetId: userId,
      summary: `رمز موقت تازه برای «${user.name}» و خروج از ${revokedSessions} نشست`,
    });
    return { ok: true, revokedSessions };
  });
}

/**
 * Called by login once the password is verified. An account still on a temporary password gets no session
 * until the same request also brings the member's own password.
 */
export function completeFirstSignInTx(
  db: DatabaseSync,
  user: { id: string; business_id: string; name: string; role: UserRole; password_hash: string },
  newPassword: unknown
): void {
  if (newPassword === undefined || newPassword === null || newPassword === '') {
    throw new HttpServiceError(428, 'این رمز موقت است. برای ورود، یک رمز تازه برای خودتان تعیین کنید.', {
      code: 'PASSWORD_CHANGE_REQUIRED',
    });
  }
  const own = assertPassword(newPassword);
  if (verifyPassword(own, user.password_hash)) {
    throw new HttpServiceError(400, 'رمز تازه باید با رمز موقت فرق داشته باشد.');
  }
  runInTransaction(db, () => {
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ? AND business_id = ?').run(
      hashPassword(own), user.id, user.business_id
    );
    insertAuditLogRow(db, {
      businessId: user.business_id,
      userId: user.id,
      userName: user.name,
      userRole: user.role,
      action: 'تعیین رمز شخصی',
      targetType: 'user',
      targetId: user.id,
      summary: `«${user.name}» رمز موقت را با رمز خودش عوض کرد`,
    });
  });
}
