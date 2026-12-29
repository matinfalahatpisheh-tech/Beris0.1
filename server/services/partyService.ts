import type { DatabaseSync } from 'node:sqlite';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import type { PartyActivityType, PartyType } from '../../src/engine/types.ts';
import { insertAuditLogRow } from '../db.ts';
import { HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { assertCanEditParty, canSetPartyTerms } from './partyAccess.ts';
import { runInTransaction } from './transaction.ts';

/** Adds a customer or supplier and returns its id. */
export function createPartyTx(db: DatabaseSync, s: LifecycleActor, body: Record<string, unknown>): string {
  return runInTransaction(db, () => createParty(db, s, body));
}

function createParty(db: DatabaseSync, s: LifecycleActor, body: Record<string, unknown>): string {
  const {
    name,
    type = 'customer',
    phone = '',
    secondaryPhone = '',
    contactPerson = '',
    email = '',
    address = '',
    city = '',
    postalCode = '',
    nationalOrEconomicId = '',
    creditLimitRial = 0,
    paymentTermsDays = 30,
    organizationType = 'retail',
    customerGroup = '',
    pricingTier = 'standard',
    contractDiscountBps = 0,
    assignedSalespersonId = '',
    assignedSalespersonName = '',
    suppliedCategories = [],
    suppliedBrands = [],
    nextFollowUpIso = '',
    followUpNote = '',
    notes = '',
  } = body;
  if (!name || String(name).trim().length < 2) {
    throw new HttpServiceError(400, 'نام مشتری یا تأمین‌کننده الزامی است.');
  }
  // Someone who may not decide commercial terms adds the party with standard ones, assigned to themselves.
  const partyType = type === 'supplier' || type === 'both' ? type : 'customer';
  const auth = assertCanEditParty(db, s, { type: partyType, assignedSalespersonId: s.userId });
  const mayDecideTerms = canSetPartyTerms(auth);
  const ownCustomer = partyType !== 'supplier' && auth.permissions.includes('sales.customer.manage');
  const id = `pty_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const createdAt = todayIsoDate();
  const nowIso = new Date().toISOString();
  const cleanSalesId = mayDecideTerms
    ? String(assignedSalespersonId || '').trim() || null
    : ownCustomer ? s.userId : null;
  let cleanSalesName = mayDecideTerms ? String(assignedSalespersonName || '').trim() || null : null;
  if (cleanSalesId && !cleanSalesName) {
    const u = db
      .prepare('SELECT name FROM users WHERE id = ? AND business_id = ?')
      .get(cleanSalesId, s.businessId) as { name: string } | undefined;
    if (u) cleanSalesName = u.name;
  }

  const cleanCats = Array.isArray(suppliedCategories)
    ? suppliedCategories.map((x) => String(x).trim()).filter(Boolean)
    : [];
  const cleanBrands = Array.isArray(suppliedBrands)
    ? suppliedBrands.map((x) => String(x).trim()).filter(Boolean)
    : [];

  db.prepare(
    `INSERT INTO parties (
      id, business_id, name, type, phone, secondary_phone, contact_person, email, address, city, postal_code,
      national_or_economic_id, credit_limit_rial, payment_terms_days, organization_type, customer_group,
      pricing_tier, contract_discount_bps, assigned_salesperson_id, assigned_salesperson_name,
      supplied_categories_json, supplied_brands_json, next_follow_up_iso, follow_up_note, notes,
      version, updated_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
  ).run(
    id,
    s.businessId,
    String(name).trim(),
    partyType,
    String(phone).trim(),
    String(secondaryPhone || '').trim() || null,
    String(contactPerson || '').trim() || null,
    String(email || '').trim() || null,
    String(address || '').trim() || null,
    String(city || '').trim() || null,
    String(postalCode || '').trim() || null,
    String(nationalOrEconomicId).trim(),
    mayDecideTerms && Number.isSafeInteger(Number(creditLimitRial)) && Number(creditLimitRial) >= 0
      ? Number(creditLimitRial)
      : 0,
    mayDecideTerms ? Math.max(0, Math.trunc(Number(paymentTermsDays) || 30)) : 30,
    String(organizationType || 'retail'),
    String(customerGroup || '').trim() || null,
    mayDecideTerms ? String(pricingTier || 'standard') : 'standard',
    mayDecideTerms ? Math.max(0, Math.min(5000, Math.trunc(Number(contractDiscountBps) || 0))) : 0,
    cleanSalesId,
    cleanSalesName,
    JSON.stringify(cleanCats),
    JSON.stringify(cleanBrands),
    String(nextFollowUpIso || '').trim() || null,
    String(followUpNote || '').trim() || null,
    String(notes).trim(),
    nowIso,
    createdAt
  );
  insertAuditLogRow(db, {
    businessId: s.businessId,
    userId: s.userId,
    userName: s.name,
    userRole: s.role,
    action: 'ثبت طرف‌حساب جدید',
    targetType: 'party',
    targetId: id,
    summary: `ثبت «${String(name).trim()}»`,
  });
  return id;
}

/** Logs a call, visit, note or follow-up on a party and returns the activity's id. */
export function logPartyActivityTx(
  db: DatabaseSync,
  s: LifecycleActor,
  partyId: string,
  input: Record<string, unknown>
): string {
  return runInTransaction(db, () => logPartyActivity(db, s, partyId, input));
}

function logPartyActivity(db: DatabaseSync, s: LifecycleActor, partyId: string, input: Record<string, unknown>): string {
  const party = db
    .prepare('SELECT id, name, type, assigned_salesperson_id FROM parties WHERE id = ? AND business_id = ?')
    .get(partyId, s.businessId) as
    | { id: string; name: string; type: PartyType; assigned_salesperson_id: string | null }
    | undefined;
  if (!party) {
    throw new HttpServiceError(404, 'طرف‌حساب یافت نشد.');
  }
  assertCanEditParty(db, s, { type: party.type, assignedSalespersonId: party.assigned_salesperson_id });

  const {
    activityType = 'call',
    title,
    notes = '',
    dateIso = todayIsoDate(),
    nextFollowUpIso = '',
  } = input;

  const validTypes = new Set<PartyActivityType>([
    'call',
    'visit',
    'complaint',
    'return_note',
    'buyer_note',
    'follow_up',
  ]);
  const cleanType: PartyActivityType = validTypes.has(activityType as PartyActivityType) ? (activityType as PartyActivityType) : 'call';
  if (!title || String(title).trim().length < 2) {
    throw new HttpServiceError(400, 'عنوان فعالیت یا یادداشت الزامی است.');
  }

  const id = `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const nowIso = new Date().toISOString();
  const cleanDate = String(dateIso || todayIsoDate());
  const cleanNext = String(nextFollowUpIso || '').trim() || null;

  db.prepare(
    `INSERT INTO party_activities (id, business_id, party_id, activity_type, title, notes, date_iso, next_follow_up_iso, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    s.businessId,
    party.id,
    cleanType,
    String(title).trim(),
    String(notes).trim() || null,
    cleanDate,
    cleanNext,
    s.name,
    nowIso
  );

  db.prepare(
    `UPDATE parties SET
      last_contact_iso = ?,
      next_follow_up_iso = COALESCE(?, next_follow_up_iso),
      follow_up_note = CASE WHEN ? IS NOT NULL THEN ? ELSE follow_up_note END,
      updated_at = ?
    WHERE id = ? AND business_id = ?`
  ).run(
    cleanDate,
    cleanNext,
    cleanNext,
    String(title).trim(),
    nowIso,
    party.id,
    s.businessId
  );

  insertAuditLogRow(db, {
    businessId: s.businessId,
    userId: s.userId,
    userName: s.name,
    userRole: s.role,
    action: 'ثبت تعامل در پرونده طرف‌حساب',
    targetType: 'party',
    targetId: party.id,
    summary: `${party.name}: ${String(title).trim()}`,
  });

  return id;
}
