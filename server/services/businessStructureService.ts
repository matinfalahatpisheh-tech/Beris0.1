/**
 * First-run setup: the shape of the business. Offices (branches) with their place and what they do,
 * warehouses with their place and the office they belong to, and people with their duties. A person
 * can work in several offices and be responsible for several warehouses.
 *
 * People here are staff records (`employees`), not sign-in accounts: giving someone a login and a role
 * stays in Settings, where the owner sets the password and the permissions on purpose.
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import { insertAuditLogRow } from '../db.ts';
import { repairPlaceholderWarehousePolicies } from '../policyRepair.ts';
import { resolveActorAuth } from './actorAuthorization.ts';
import { HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { runInTransaction } from './transaction.ts';

export interface OfficeInput { key: string; name: string; location?: string; activities?: string }
export interface WarehouseInput { key: string; name: string; location?: string; officeKey?: string | null }
export interface PersonInput { name: string; duties?: string; officeKeys?: string[]; warehouseKeys?: string[] }
export interface BusinessStructureInput {
  offices?: OfficeInput[];
  warehouses?: WarehouseInput[];
  people?: PersonInput[];
}

export interface BusinessStructure {
  offices: Array<{ id: string; name: string; location: string; activities: string }>;
  warehouses: Array<{ id: string; name: string; location: string; officeId: string | null }>;
  people: Array<{ id: string; name: string; duties: string; officeIds: string[]; warehouseIds: string[] }>;
}

const LIMITS = { offices: 50, warehouses: 50, people: 300 } as const;
const DEFAULT_DUTY = 'کارمند';

const text = (value: unknown, max = 200): string => String(value ?? '').trim().slice(0, max);
const newId = (prefix: string): string => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 16)}`;

function named<T extends { name: string }>(list: T[] | undefined, what: string, limit: number): T[] {
  const items = Array.isArray(list) ? list : [];
  if (items.length > limit) throw new HttpServiceError(400, `تعداد ${what} بیش از حد مجاز است.`);
  for (const item of items) {
    if (!text(item?.name)) throw new HttpServiceError(400, `نام ${what} را وارد کنید.`);
  }
  return items;
}

/** The offices or warehouses a person is placed in: a list of the form's keys, or nothing. */
function linkKeys(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new HttpServiceError(400, 'دفترها و انبارهای انتخاب‌شده برای کارکنان درست فرستاده نشده است. فرم را دوباره پر کنید.');
  }
  return value;
}

export function getBusinessStructure(db: DatabaseSync, businessId: string): BusinessStructure {
  const offices = db
    .prepare('SELECT id, name, location, activities FROM offices WHERE business_id = ? ORDER BY rowid')
    .all(businessId) as BusinessStructure['offices'];
  const warehouses = (
    db.prepare('SELECT id, name, location, office_id FROM warehouses WHERE business_id = ? ORDER BY rowid').all(businessId) as Array<{
      id: string; name: string; location: string; office_id: string | null;
    }>
  ).map((row) => ({ id: row.id, name: row.name, location: row.location, officeId: row.office_id ?? null }));

  const linksOf = (table: 'office_staff' | 'warehouse_staff', column: 'office_id' | 'warehouse_id') => {
    const map = new Map<string, string[]>();
    const rows = db.prepare(`SELECT employee_id, ${column} AS target FROM ${table} WHERE business_id = ? ORDER BY rowid`).all(businessId) as Array<{
      employee_id: string; target: string;
    }>;
    for (const row of rows) map.set(row.employee_id, [...(map.get(row.employee_id) ?? []), row.target]);
    return map;
  };
  const officeLinks = linksOf('office_staff', 'office_id');
  const warehouseLinks = linksOf('warehouse_staff', 'warehouse_id');
  // Only people placed in the structure: staff added elsewhere (payroll) are not part of this picture yet.
  const people = (
    db.prepare(
      `SELECT id, full_name, role_title FROM employees
       WHERE business_id = ? AND id IN (SELECT employee_id FROM office_staff WHERE business_id = ?1
                                        UNION SELECT employee_id FROM warehouse_staff WHERE business_id = ?1
                                        UNION SELECT employee_id FROM structure_staff WHERE business_id = ?1)
       ORDER BY rowid`
    ).all(businessId) as Array<{ id: string; full_name: string; role_title: string }>
  ).map((row) => ({
    id: row.id,
    name: row.full_name,
    duties: row.role_title,
    officeIds: officeLinks.get(row.id) ?? [],
    warehouseIds: warehouseLinks.get(row.id) ?? [],
  }));
  return { offices, warehouses, people };
}

function assertOwner(db: DatabaseSync, actor: LifecycleActor, messageFa: string): void {
  const auth = resolveActorAuth(db, actor);
  if (!auth.active || !auth.isOwnerOrAdmin) throw new HttpServiceError(403, messageFa);
}

/**
 * The whole structure, for the owner. It names every warehouse and every member of staff, which other
 * roles only see in part (their own warehouses) or not at all (the staff list), so it is not theirs to read.
 */
export function readBusinessStructure(db: DatabaseSync, actor: LifecycleActor): BusinessStructure {
  assertOwner(db, actor, 'دیدن ساختار کسب‌وکار فقط با مالک است.');
  return getBusinessStructure(db, actor.businessId);
}

/** Adds what the setup form holds, all of it or none of it. Existing offices, warehouses and staff stay. */
export function saveBusinessStructureTx(db: DatabaseSync, actor: LifecycleActor, input: BusinessStructureInput): BusinessStructure {
  assertOwner(db, actor, 'ثبت ساختار کسب‌وکار فقط با مالک است.');
  const offices = named(input?.offices, 'دفتر یا شعبه', LIMITS.offices);
  const warehouses = named(input?.warehouses, 'انبار', LIMITS.warehouses);
  const people = named(input?.people, 'کارمند', LIMITS.people);
  const nowIso = new Date().toISOString();
  const businessId = actor.businessId;

  return runInTransaction(db, () => {
    const officeIdByKey = new Map<string, string>();
    const insertOffice = db.prepare('INSERT INTO offices (id, business_id, name, location, activities, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    for (const office of offices) {
      const id = newId('ofc');
      officeIdByKey.set(String(office.key), id);
      insertOffice.run(id, businessId, text(office.name), text(office.location), text(office.activities, 500), nowIso);
    }
    const officeOf = (key: unknown): string => {
      const id = officeIdByKey.get(String(key));
      if (!id) throw new HttpServiceError(400, 'دفتر یا شعبهٔ انتخاب‌شده در فهرست نیست.');
      return id;
    };

    const hadWarehouse = Boolean(db.prepare('SELECT 1 FROM warehouses WHERE business_id = ? LIMIT 1').get(businessId));
    const warehouseIdByKey = new Map<string, string>();
    const insertWarehouse = db.prepare(
      'INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at, office_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );
    warehouses.forEach((warehouse, index) => {
      const id = newId('wh');
      warehouseIdByKey.set(String(warehouse.key), id);
      const officeId = warehouse.officeKey ? officeOf(warehouse.officeKey) : null;
      insertWarehouse.run(
        id, businessId, text(warehouse.name), `WH-${id.slice(-4).toUpperCase()}`, text(warehouse.location),
        !hadWarehouse && index === 0 ? 1 : 0, nowIso, officeId
      );
    });
    const warehouseOf = (key: unknown): string => {
      const id = warehouseIdByKey.get(String(key));
      if (!id) throw new HttpServiceError(400, 'انبار انتخاب‌شده در فهرست نیست.');
      return id;
    };

    const insertEmployee = db.prepare(
      `INSERT INTO employees (id, business_id, full_name, role_title, phone, base_salary_rial, advances_rial, hire_date_iso, status, created_at)
       VALUES (?, ?, ?, ?, '', 0, 0, ?, 'active', ?)`
    );
    const placed = db.prepare('INSERT INTO structure_staff (business_id, employee_id) VALUES (?, ?)');
    const inOffice = db.prepare('INSERT OR IGNORE INTO office_staff (business_id, office_id, employee_id) VALUES (?, ?, ?)');
    const inWarehouse = db.prepare('INSERT OR IGNORE INTO warehouse_staff (business_id, warehouse_id, employee_id) VALUES (?, ?, ?)');
    for (const person of people) {
      const id = newId('emp');
      insertEmployee.run(id, businessId, text(person.name), text(person.duties) || DEFAULT_DUTY, todayIsoDate(), nowIso);
      placed.run(businessId, id);
      for (const key of linkKeys(person.officeKeys)) inOffice.run(businessId, officeOf(key), id);
      for (const key of linkKeys(person.warehouseKeys)) inWarehouse.run(businessId, warehouseOf(key), id);
    }

    if (warehouses.length > 0) repairPlaceholderWarehousePolicies(db, businessId);
    insertAuditLogRow(db, {
      businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ثبت ساختار کسب‌وکار',
      targetType: 'business',
      targetId: businessId,
      summary: `${offices.length} دفتر یا شعبه، ${warehouses.length} انبار و ${people.length} کارمند ثبت شد`,
    });
    return getBusinessStructure(db, businessId);
  });
}
