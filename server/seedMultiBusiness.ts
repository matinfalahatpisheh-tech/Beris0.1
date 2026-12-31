import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { inflateRawSync } from 'node:zlib';
import type { AccountCode, InvoiceRecord, InvoiceStatus, InvoiceType, JournalEntry, JournalLine, ProductVariant, UserRole } from '../src/engine/types.ts';
import { jalaliDateLabel, todayIsoDate } from '../src/engine/jalali.ts';
import { hashPassword } from './auth.ts';
import { runInTransaction } from './services/transaction.ts';

type SourceRow = Record<string, unknown>;

export const MULTIBUSINESS_DEMO_IMPORT_ID = 'beris_multi_business_testdata_v1';
export const MULTIBUSINESS_DEMO_VERSION = '1.0.0';

const ACCOUNT_MAP: Readonly<Record<string, AccountCode>> = {
  '1000-CASH-BANK': '1010',
  '1100-AR-CASH': '1100',
  '1300-INVENTORY': '1200',
  '2100-AP': '2100',
  '2200-TAX-PAYABLE': '2200',
  '4100-SALES': '4100',
  '5100-EXPENSE': '6100',
};

const ROLE_MAP: Readonly<Record<string, UserRole>> = {
  owner: 'owner',
  accountant: 'accountant',
  warehouse: 'warehouse',
  purchaser: 'buyer',
  cashier: 'salesperson',
  sales: 'salesperson',
  ecommerce: 'salesperson',
  driver: 'warehouse',
  quality_control: 'warehouse',
  shift_manager: 'restricted',
  barista: 'restricted',
  kitchen: 'restricted',
  consultant: 'restricted',
  project_manager: 'restricted',
  goldsmith: 'restricted',
};

const ROLE_LABEL_FA: Readonly<Record<string, string>> = {
  owner: 'مالک',
  accountant: 'حسابدار',
  warehouse: 'انباردار',
  purchaser: 'مسئول خرید',
  cashier: 'صندوقدار',
  sales: 'فروشنده',
  ecommerce: 'مسئول فروش آنلاین',
  driver: 'راننده پخش',
  quality_control: 'کنترل کیفیت',
  shift_manager: 'سرپرست شیفت',
  barista: 'باریستا',
  kitchen: 'آشپز',
  consultant: 'مشاور',
  project_manager: 'مدیر پروژه',
  goldsmith: 'طلاساز',
};

const INDUSTRY_PROFILE: Readonly<Record<string, { tradeId: string; modules: string[] }>> = {
  cafe_restaurant: { tradeId: 'cafe', modules: ['production', 'hr_payroll'] },
  supermarket: { tradeId: 'supermarket', modules: ['hr_payroll'] },
  wholesale_food: { tradeId: 'food_distribution', modules: ['hr_payroll'] },
  apparel_retail: { tradeId: 'clothing', modules: ['hr_payroll'] },
  gold_jewelry: { tradeId: 'general', modules: ['hr_payroll'] },
  medical_distribution: { tradeId: 'medical_supply', modules: ['medical_supplies', 'hr_payroll'] },
  professional_services: { tradeId: 'software', modules: ['projects', 'hr_payroll'] },
};

function text(value: unknown, fallback = ''): string {
  return value === null || value === undefined ? fallback : String(value);
}

function number(value: unknown, fallback = 0): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function integer(value: unknown, fallback = 0): number {
  return Math.round(number(value, fallback));
}

function flag(value: unknown): boolean {
  const normalized = text(value).trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

function isoTimestamp(value: unknown, fallback: string): string {
  const raw = text(value).trim();
  if (!raw) return fallback;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw + 'T12:00:00.000Z';
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? fallback : parsed.toISOString();
}

function sourceRows(db: DatabaseSync, table: string): SourceRow[] {
  if (!/^[a-z_]+$/.test(table)) throw new Error('نام جدول منبع نامعتبر است.');
  const exists = db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  if (!exists) return [];
  return db.prepare('SELECT * FROM "' + table + '"').all() as SourceRow[];
}

function groupRows(rows: SourceRow[], key: string): Map<string, SourceRow[]> {
  const groups = new Map<string, SourceRow[]>();
  for (const row of rows) {
    const id = text(row[key]);
    const list = groups.get(id) ?? [];
    list.push(row);
    groups.set(id, list);
  }
  return groups;
}

function insertRows(stmt: StatementSync, rows: unknown[][]): void {
  for (const row of rows) stmt.run(...row);
}

function mapUserRole(role: unknown): UserRole {
  return ROLE_MAP[text(role)] ?? 'restricted';
}

function tradeSettings(industry: string, hasStockableGoods: boolean) {
  const profile = INDUSTRY_PROFILE[industry] ?? { tradeId: 'general', modules: ['hr_payroll'] };
  return {
    enableMoadianPrep: false,
    defaultTaxRateBps: 0,
    lockedUntilIso: null,
    currencyDisplay: 'toman' as const,
    language: 'fa' as const,
    trade: { id: profile.tradeId, withoutGoods: !hasStockableGoods },
    enabledModules: [...profile.modules],
    inventoryValuationMethod: 'weighted_avg' as const,
  };
}

function mapJournalAccount(code: string): AccountCode {
  const mapped = ACCOUNT_MAP[code];
  if (!mapped) throw new Error('کد حساب در نگاشت دیتاست تعریف نشده است: ' + code);
  return mapped;
}

function mapDocumentStatus(status: string): InvoiceStatus {
  if (status === 'draft') return 'draft';
  if (status === 'cancelled') return 'reversed';
  return 'confirmed';
}

function mapDocumentType(type: string): InvoiceType {
  if (type === 'purchase_invoice') return 'purchase';
  if (type === 'pos_sale' || type === 'sale_invoice' || type === 'service_invoice') return 'sale';
  throw new Error('نوع سند در نگاشت Beris تعریف نشده است: ' + type);
}

function mapPaymentStatus(status: string): string {
  if (status === 'cleared') return 'posted';
  if (status === 'pending') return 'pending';
  if (status === 'returned') return 'reversed';
  return 'pending';
}

function mapMovementType(type: string): string {
  if (type === 'opening_balance') return 'stocktake';
  if (type === 'purchase_receipt') return 'purchase_receipt';
  if (type === 'sale_issue') return 'sale_deduction';
  return 'adjustment';
}

function mapWorkStage(status: string): string {
  if (status === 'done') return 'posted';
  if (status === 'blocked') return 'disputed';
  if (status === 'overdue') return 'needs_review';
  if (status === 'in_progress') return 'handed_off';
  return 'draft';
}

function sourceDate(value: unknown, fallback: string): string {
  const raw = text(value, fallback).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : fallback;
}

function extractSqliteFromZip(archivePath: string): string {
  const stat = fs.statSync(archivePath);
  if (stat.size < 22) throw new Error('فایل دیتاست ZIP معتبر نیست.');
  const archive = fs.readFileSync(archivePath);
  const lowerBound = Math.max(0, archive.length - 65_557);
  let eocd = -1;
  for (let offset = archive.length - 22; offset >= lowerBound; offset -= 1) {
    if (archive.readUInt32LE(offset) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new Error('فهرست ZIP پیدا نشد؛ فایل دیتاست احتمالاً ناقص است.');

  const entryCount = archive.readUInt16LE(eocd + 10);
  let cursor = archive.readUInt32LE(eocd + 16);
  let selected: { method: number; compressedSize: number; uncompressedSize: number; localOffset: number } | null = null;

  for (let index = 0; index < entryCount; index += 1) {
    if (archive.readUInt32LE(cursor) !== 0x02014b50) throw new Error('ساختار ZIP قابل خواندن نیست.');
    const method = archive.readUInt16LE(cursor + 10);
    const compressedSize = archive.readUInt32LE(cursor + 20);
    const uncompressedSize = archive.readUInt32LE(cursor + 24);
    const nameLength = archive.readUInt16LE(cursor + 28);
    const extraLength = archive.readUInt16LE(cursor + 30);
    const commentLength = archive.readUInt16LE(cursor + 32);
    const localOffset = archive.readUInt32LE(cursor + 42);
    const name = archive.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    if (name.endsWith('/beris_testdata.sqlite')) {
      selected = { method, compressedSize, uncompressedSize, localOffset };
      break;
    }
    cursor += 46 + nameLength + extraLength + commentLength;
  }

  if (!selected) throw new Error('فایل beris_testdata.sqlite داخل بسته پیدا نشد.');
  if (selected.uncompressedSize > 250 * 1024 * 1024) throw new Error('حجم دیتابیس داخل ZIP از سقف مجاز بیشتر است.');
  const local = selected.localOffset;
  if (archive.readUInt32LE(local) !== 0x04034b50) throw new Error('سرآیند فایل SQLite در ZIP نامعتبر است.');
  const localNameLength = archive.readUInt16LE(local + 26);
  const localExtraLength = archive.readUInt16LE(local + 28);
  const dataStart = local + 30 + localNameLength + localExtraLength;
  const compressed = archive.subarray(dataStart, dataStart + selected.compressedSize);

  let data: Buffer;
  if (selected.method === 0) data = Buffer.from(compressed);
  else if (selected.method === 8) data = inflateRawSync(compressed);
  else throw new Error('روش فشرده‌سازی ZIP پشتیبانی نمی‌شود: ' + selected.method);
  if (data.length !== selected.uncompressedSize) throw new Error('حجم دیتابیس استخراج‌شده با بسته سازگار نیست.');
  if (data.subarray(0, 16).toString('binary') !== 'SQLite format 3\u0000') {
    throw new Error('فایل داخل ZIP یک دیتابیس SQLite معتبر نیست.');
  }

  const extractedPath = path.resolve(archivePath + '.sqlite');
  if (!fs.existsSync(extractedPath) || fs.statSync(extractedPath).mtimeMs < stat.mtimeMs) {
    fs.writeFileSync(extractedPath, data);
  }
  return extractedPath;
}

export function seedMultiBusinessDatasetFromDatabase(targetDb: DatabaseSync, sourceDb: DatabaseSync): {
  businessCount: number;
  documentCount: number;
  documentLineCount: number;
  journalEntryCount: number;
  journalLineCount: number;
  paymentCount: number;
  inventoryMovementCount: number;
  extraRecordCount: number;
} {
  const sourceBusinessRows = sourceRows(sourceDb, 'businesses');
  if (sourceBusinessRows.length !== 7) {
    throw new Error('این بسته باید دقیقاً شامل ۷ کسب‌وکار نمونه باشد؛ تعداد فعلی: ' + sourceBusinessRows.length);
  }
  const integrity = sourceDb.prepare('PRAGMA integrity_check').all() as Array<{ integrity_check: string }>;
  if (integrity.length && integrity[0]?.integrity_check !== 'ok') {
    throw new Error('کنترل سلامت دیتابیس نمونه ناموفق بود.');
  }

  const unbalanced = sourceDb.prepare(
    'SELECT COUNT(*) AS count FROM (' +
      'SELECT je.journal_id FROM journal_entries je ' +
      'LEFT JOIN journal_lines jl ON jl.journal_id = je.journal_id ' +
      'GROUP BY je.journal_id ' +
      'HAVING COALESCE(SUM(CAST(jl.debit_rial AS INTEGER)), 0) <> COALESCE(SUM(CAST(jl.credit_rial AS INTEGER)), 0)' +
    ')'
  ).get() as { count: number };
  if (number(unbalanced?.count) !== 0) throw new Error('بستهٔ نمونه دارای سند روزنامهٔ نامتوازن است.');

  const docMathErrors = sourceDb.prepare(
    'SELECT COUNT(*) AS count FROM documents ' +
      'WHERE CAST(subtotal_rial AS INTEGER) - CAST(discount_rial AS INTEGER) + CAST(tax_rial AS INTEGER) ' +
      '<> CAST(total_rial AS INTEGER)'
  ).get() as { count: number };
  if (number(docMathErrors?.count) !== 0) throw new Error('کنترل جمع اسناد در بستهٔ نمونه ناموفق بود.');

  const users = sourceRows(sourceDb, 'users');
  const warehouses = sourceRows(sourceDb, 'warehouses');
  const products = sourceRows(sourceDb, 'products');
  const variants = sourceRows(sourceDb, 'product_variants');
  const parties = sourceRows(sourceDb, 'parties');
  const employees = sourceRows(sourceDb, 'employees');
  const contracts = sourceRows(sourceDb, 'contracts');
  const documents = sourceRows(sourceDb, 'documents');
  const documentLines = sourceRows(sourceDb, 'document_lines');
  const payments = sourceRows(sourceDb, 'payments');
  const allocations = sourceRows(sourceDb, 'settlement_allocations');
  const movements = sourceRows(sourceDb, 'inventory_movements');
  const batches = sourceRows(sourceDb, 'stock_batches');
  const expenses = sourceRows(sourceDb, 'expenses');
  const journalEntries = sourceRows(sourceDb, 'journal_entries');
  const journalLines = sourceRows(sourceDb, 'journal_lines');
  const bankTransactions = sourceRows(sourceDb, 'bank_transactions');
  const workItems = sourceRows(sourceDb, 'work_items');

  const businessById = new Map(sourceBusinessRows.map((row) => [text(row.business_id), row]));
  const usersByBusiness = groupRows(users, 'business_id');
  const userById = new Map(users.map((row) => [text(row.user_id), row]));
  const ownerByBusiness = new Map<string, string>();
  for (const [businessId, businessUsers] of usersByBusiness) {
    const owner = businessUsers.find((user) => text(user.role) === 'owner');
    if (!owner) throw new Error('برای کسب‌وکار ' + businessId + ' مالک تعریف نشده است.');
    ownerByBusiness.set(businessId, text(owner.user_id));
  }

  const variantsByProduct = groupRows(variants, 'product_id');
  const linesByDocument = groupRows(documentLines, 'document_id');
  const journalLinesByEntry = groupRows(journalLines, 'journal_id');
  const allocationsByPayment = groupRows(allocations, 'payment_id');
  const paymentsByDocument = groupRows(payments, 'reference_document_id');
  const movementsByProduct = new Map<string, number>();
  for (const movement of movements) {
    const id = text(movement.product_id);
    movementsByProduct.set(id, (movementsByProduct.get(id) ?? 0) + number(movement.qty_delta));
  }
  const warehouseByBusiness = groupRows(warehouses, 'business_id');
  const partyById = new Map(parties.map((party) => [text(party.party_id), party]));
  const productById = new Map(products.map((product) => [text(product.product_id), product]));
  const paymentJournalById = new Map<string, string>();
  for (const entry of journalEntries) {
    if (text(entry.reference_type) === 'payment') paymentJournalById.set(text(entry.reference_id), text(entry.journal_id));
  }
  const paymentById = new Map(payments.map((payment) => [text(payment.payment_id), payment]));
  const sourceUsersByBusiness = new Map(users.map((user) => [text(user.user_id), mapUserRole(user.role)]));

  const nowIso = new Date().toISOString();
  const today = todayIsoDate();
  const extraTables = [
    'monthly_kpis',
    'cash_shift_closings',
    'cafe_recipe_lines',
    'cafe_recipe_consumptions',
    'procurement_lifecycles',
    'sales_fulfillment',
    'gold_trade_details',
    'service_projects',
    'fault_scenarios',
  ] as const;
  const extraRows = new Map<string, SourceRow[]>();
  let extraRecordCount = 0;
  for (const table of extraTables) {
    const list = sourceRows(sourceDb, table);
    extraRows.set(table, list);
    extraRecordCount += list.length;
  }

  const counts = {
    businessCount: sourceBusinessRows.length,
    documentCount: documents.length,
    documentLineCount: documentLines.length,
    journalEntryCount: journalEntries.length,
    journalLineCount: journalLines.length,
    paymentCount: payments.length,
    inventoryMovementCount: movements.length,
    extraRecordCount,
  };

  const insertBusiness = targetDb.prepare(
    'INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)'
  );
  const insertUser = targetDb.prepare(
    'INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  const insertOffice = targetDb.prepare(
    'INSERT INTO offices (id, business_id, name, location, activities, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const insertWarehouse = targetDb.prepare(
    'INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at, office_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insertParty = targetDb.prepare(
    'INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, notes, created_at, organization_type, pricing_tier, contract_discount_bps, version, updated_at, payment_terms_days, city) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)'
  );
  const insertProduct = targetDb.prepare(
    'INSERT INTO products (id, business_id, sku, name, unit, unit_price_rial, cost_price_rial, stock_qty, min_stock_threshold, brand, category, storage_condition, reorder_point, variants_json, track_batches, version, updated_at, barcode, kind, technical_specs_json) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)'
  );
  const insertEmployee = targetDb.prepare(
    'INSERT INTO employees (id, business_id, full_name, role_title, phone, base_salary_rial, advances_rial, hire_date_iso, status, created_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)'
  );
  const insertContract = targetDb.prepare(
    'INSERT INTO institutional_contracts (id, business_id, party_id, party_name, title, discount_bps, payment_terms_days, start_date_iso, end_date_iso, status, notes, created_at) ' +
    'VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)'
  );
  const insertBatch = targetDb.prepare(
    'INSERT INTO product_batches (id, business_id, product_id, warehouse_id, lot_number, mfg_date_iso, expiry_date_iso, qty_on_hand, cost_price_rial, supplier_id, recall_status, recall_notes, created_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insertMovement = targetDb.prepare(
    'INSERT INTO inventory_movements (id, business_id, product_id, warehouse_id, batch_id, movement_type, qty_delta, unit_cost_rial, reference_type, reference_id, notes, created_by, created_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insertInvoice = targetDb.prepare(
    'INSERT INTO invoices (id, business_id, number, type, status, party_id, party_name, issue_date_iso, due_date_iso, data_json, created_by, created_at, confirmed_at, doc_kind, version, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)'
  );
  const insertJournal = targetDb.prepare(
    'INSERT INTO journal_entries (id, business_id, date_iso, reference_type, reference_id, description, lines_json, created_by, created_at, is_reversal, reverses_entry_id) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insertPayment = targetDb.prepare(
    'INSERT INTO settlement_payments (id, business_id, direction, party_id, party_name, date_iso, method, total_amount_rial, allocated_amount_rial, unallocated_amount_rial, reference_number, bank_account_label, instruments_json, journal_entry_id, status, reverses_payment_id, notes, created_by_user_id, created_at_iso, updated_at_iso) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)'
  );
  const insertAllocation = targetDb.prepare(
    'INSERT INTO settlement_allocations (id, business_id, payment_id, invoice_id, allocated_amount_rial, status, created_at_iso) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  const insertExpense = targetDb.prepare(
    'INSERT INTO expenses (id, business_id, title, category, amount_rial, payment_source, date_iso, status, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insertBankAccount = targetDb.prepare(
    'INSERT INTO bank_accounts (id, business_id, label, account_type, bank_name, iban_or_number, opening_balance_rial, active, created_at_iso) VALUES (?, ?, ?, ?, ?, ?, 0, 1, ?)'
  );
  const insertBankStatement = targetDb.prepare(
    'INSERT INTO bank_statements (id, business_id, bank_account_id, tx_date_iso, direction, amount_rial, reference_number, counterparty_name, description, status, matched_payment_id, match_score, match_explanation_json, reconciled_by_user_id, reconciled_at_iso, created_at_iso) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insertWorkPod = targetDb.prepare(
    'INSERT INTO work_pods (id, business_id, name_fa, member_user_ids_json, allowed_kinds_json, auto_draft_for_target_role, pinned_notes_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)'
  );
  const insertHandoff = targetDb.prepare(
    'INSERT INTO pod_handoff_items (id, pod_id, business_id, kind, title_fa, stage, created_by_user_id, assigned_to_user_id, amount_rial, trace_json, low_confidence_fields_json, created_at_jalali, updated_at_jalali, created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, \'[]\', ?, ?, ?, ?)'
  );
  const insertAudit = targetDb.prepare(
    'INSERT INTO audit_logs (id, business_id, user_id, user_name, user_role, action, target_type, target_id, summary, timestamp_iso) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const insertExtra = targetDb.prepare(
    'INSERT INTO demo_dataset_records (id, business_id, record_type, source_id, data_json, created_at_iso) VALUES (?, ?, ?, ?, ?, ?)'
  );

  runInTransaction(targetDb, () => {
    const passwordHash = hashPassword('Beris-Demo-Only-2026');
    const businessNames = new Map<string, string>();
    const businessOwners = new Map<string, SourceRow>();
    const allSourceUserIds = new Set(users.map((user) => text(user.user_id)));

    for (const row of sourceBusinessRows) {
      const businessId = text(row.business_id);
      const industry = text(row.industry);
      const profile = INDUSTRY_PROFILE[industry] ?? { tradeId: 'general', modules: ['hr_payroll'] };
      const businessUsers = usersByBusiness.get(businessId) ?? [];
      const owner = businessUsers.find((user) => text(user.role) === 'owner');
      if (!owner) throw new Error('مالک نمونه پیدا نشد: ' + businessId);
      const ownerName = text(owner.name, text(row.name));
      const productList = products.filter((product) => text(product.business_id) === businessId);
      const hasStockableGoods = productList.some((product) => flag(product.stockable));
      const settings = tradeSettings(industry, hasStockableGoods);
      const createdAt = isoTimestamp(row.created_on, nowIso);
      businessNames.set(businessId, text(row.name));
      businessOwners.set(businessId, owner);

      insertBusiness.run(businessId, text(row.name), text(row.model, industry), ownerName, JSON.stringify(settings), createdAt);
      for (const user of businessUsers) {
        insertUser.run(
          text(user.user_id),
          businessId,
          text(user.name),
          text(user.login, text(user.user_id)),
          passwordHash,
          mapUserRole(user.role),
          createdAt
        );
      }

      const officeId = 'office_' + businessId;
      insertOffice.run(officeId, businessId, 'دفتر مرکزی ' + text(row.city), text(row.city), text(row.model), createdAt);

      const businessWarehouses = warehouseByBusiness.get(businessId) ?? [];
      const defaultWarehouse = businessWarehouses.find((warehouse) => flag(warehouse.is_default)) ?? businessWarehouses[0];
      for (const warehouse of businessWarehouses) {
        insertWarehouse.run(
          text(warehouse.warehouse_id),
          businessId,
          text(warehouse.name),
          text(warehouse.code),
          text(row.city),
          warehouse === defaultWarehouse ? 1 : 0,
          createdAt,
          officeId
        );
      }

      for (const party of parties.filter((item) => text(item.business_id) === businessId)) {
        const type = text(party.type) === 'supplier' ? 'supplier' : 'customer';
        insertParty.run(
          text(party.party_id),
          businessId,
          text(party.name),
          type,
          '',
          '',
          integer(party.credit_limit_rial),
          'دادهٔ مصنوعی بستهٔ تست چندکسب‌وکاره',
          createdAt,
          type === 'supplier' ? 'distributor' : 'retail',
          'standard',
          0,
          nowIso,
          integer(party.payment_terms_days, 30),
          text(party.city, text(row.city))
        );
      }

      for (const product of productList) {
        const productId = text(product.product_id);
        const variantList = (variantsByProduct.get(productId) ?? []).map((variant): ProductVariant => ({
          id: text(variant.variant_id),
          label: [text(variant.size), text(variant.color)].filter(Boolean).join(' / ') || productId,
          size: text(variant.size) || undefined,
          color: text(variant.color) || undefined,
          sku: text(product.sku),
          barcode: undefined,
        } as ProductVariant));
        const technicalSpecs: Array<{ key: string; value: string }> = [];
        if (text(product.metal)) technicalSpecs.push({ key: 'فلز', value: text(product.metal) });
        if (text(product.karat)) technicalSpecs.push({ key: 'عیار', value: text(product.karat) });
        if (text(product.purity_bps)) technicalSpecs.push({ key: 'خلوص برحسب واحد پایه', value: text(product.purity_bps) });
        const stockable = flag(product.stockable);
        const stockQty = stockable ? Math.max(0, integer(movementsByProduct.get(productId))) : 0;
        const variantBarcode = (variantsByProduct.get(productId) ?? []).find((variant) => text(variant.barcode))?.barcode;
        insertProduct.run(
          productId,
          businessId,
          text(product.sku, productId),
          text(product.name),
          text(product.unit, 'عدد'),
          integer(product.sale_price_rial),
          integer(product.cost_price_rial),
          stockQty,
          integer(product.reorder_point),
          null,
          text(product.category) || null,
          null,
          integer(product.reorder_point),
          variantList.length ? JSON.stringify(variantList) : null,
          flag(product.track_batches) ? 1 : 0,
          nowIso,
          text(variantBarcode) || null,
          stockable ? 'goods' : 'service',
          technicalSpecs.length ? JSON.stringify(technicalSpecs) : null
        );
      }

      const businessEmployees = employees.filter((employee) => text(employee.business_id) === businessId);
      for (const employee of businessEmployees) {
        const roleTitle = ROLE_LABEL_FA[text(employee.role)] ?? text(employee.role, 'کارمند');
        const hireDate = sourceDate(employee.hire_date, text(row.created_on, today));
        const employeeStatus = flag(employee.active) ? 'active' : 'inactive';
        insertEmployee.run(
          text(employee.employee_id),
          businessId,
          text(employee.name),
          roleTitle,
          '',
          integer(employee.monthly_salary_rial),
          hireDate,
          employeeStatus,
          createdAt
        );
        targetDb.prepare('INSERT OR IGNORE INTO structure_staff (business_id, employee_id) VALUES (?, ?)').run(businessId, text(employee.employee_id));
        targetDb.prepare('INSERT OR IGNORE INTO office_staff (business_id, office_id, employee_id) VALUES (?, ?, ?)').run(businessId, officeId, text(employee.employee_id));
      }

      const warehouseRoleEmployees = businessEmployees.filter((employee) => ['warehouse', 'driver'].includes(text(employee.role)));
      for (const employee of warehouseRoleEmployees) {
        if (defaultWarehouse) {
          targetDb.prepare('INSERT OR IGNORE INTO warehouse_staff (business_id, warehouse_id, employee_id) VALUES (?, ?, ?)').run(
            businessId,
            text(defaultWarehouse.warehouse_id),
            text(employee.employee_id)
          );
        }
      }

      for (const contract of contracts.filter((item) => text(item.business_id) === businessId)) {
        const party = partyById.get(text(contract.party_id));
        insertContract.run(
          text(contract.contract_id),
          businessId,
          text(contract.party_id),
          text(party?.name),
          text(contract.title),
          integer(contract.payment_terms_days, 30),
          sourceDate(contract.start_date, today),
          sourceDate(contract.end_date, today),
          text(contract.status) === 'active' ? 'active' : text(contract.status) === 'expired' ? 'expired' : 'draft',
          'قرارداد مصنوعی برای آزمون محیط چندکسب‌وکاره',
          createdAt
        );
      }

      const memberIds = businessUsers.map((user) => text(user.user_id));
      const podId = 'pod_dataset_' + businessId;
      insertWorkPod.run(
        podId,
        businessId,
        'عملیات روزانه ' + text(row.name),
        JSON.stringify(memberIds),
        JSON.stringify(['task', 'purchase_invoice', 'warehouse_receipt', 'check_notice', 'price_alert']),
        JSON.stringify(['داده‌های کاری ساختگی بستهٔ تست؛ ثبت نهایی همچنان از سرویس مجاز Beris انجام می‌شود.']),
        createdAt,
        nowIso
      );

      for (const work of workItems.filter((item) => text(item.business_id) === businessId)) {
        const assignee = text(work.assignee_id);
        const creatorId = allSourceUserIds.has(assignee) ? assignee : text(owner.user_id);
        const createdDate = sourceDate(work.created_date, today);
        const dueDate = sourceDate(work.due_date, createdDate);
        const priority = text(work.priority);
        const title = (priority === 'critical' || priority === 'high' ? 'مهم: ' : '') + text(work.title, 'کار نمونه');
        const stage = mapWorkStage(text(work.status));
        const trace = {
          sourceType: 'pod_handoff',
          sourceId: text(work.work_item_id),
          confidence: 1,
          extractedAtJalali: jalaliDateLabel(today),
        };
        insertHandoff.run(
          text(work.work_item_id),
          podId,
          businessId,
          'task',
          title,
          stage,
          creatorId,
          allSourceUserIds.has(assignee) ? assignee : null,
          JSON.stringify(trace),
          jalaliDateLabel(createdDate),
          jalaliDateLabel(dueDate),
          isoTimestamp(createdDate, nowIso),
          isoTimestamp(dueDate, nowIso)
        );
      }
    }

    const variantGroups = variantsByProduct;
    const batchById = new Map(batches.map((batch) => [text(batch.batch_id), batch]));
    const productByBusiness = new Map(products.map((product) => [text(product.product_id), text(product.business_id)]));
    for (const batch of batches) {
      const businessId = text(batch.business_id);
      const ownerId = ownerByBusiness.get(businessId) ?? '';
      const expiry = sourceDate(batch.expiry_date, today);
      const expired = expiry < today;
      const sourceStatus = text(batch.status);
      const recallStatus = sourceStatus === 'recalled' ? 'recalled' : sourceStatus === 'quarantined' || expired ? 'quarantined' : 'active';
      insertBatch.run(
        text(batch.batch_id),
        businessId,
        text(batch.product_id),
        text(batch.warehouse_id),
        text(batch.lot_number),
        sourceDate(batch.mfg_date, today),
        expiry,
        Math.max(0, integer(batch.qty_on_hand)),
        integer(batch.unit_cost_rial),
        text(batch.supplier_id) || null,
        recallStatus,
        expired ? 'تاریخ انقضای بچ در دیتاست نمونه گذشته است.' : null,
        nowIso
      );
    }

    for (const movement of movements) {
      const businessId = text(movement.business_id);
      const ownerId = ownerByBusiness.get(businessId) ?? '';
      insertMovement.run(
        text(movement.movement_id),
        businessId,
        text(movement.product_id),
        text(movement.warehouse_id),
        null,
        mapMovementType(text(movement.movement_type)),
        integer(movement.qty_delta),
        integer(movement.unit_cost_rial),
        text(movement.reference_type) || null,
        text(movement.reference_id) || null,
        text(movement.notes) || null,
        ownerId,
        isoTimestamp(movement.date, nowIso)
      );
    }

    const bankAccountIds = new Set<string>();
    for (const transaction of bankTransactions) {
      const accountId = text(transaction.account_id);
      if (accountId) bankAccountIds.add(text(transaction.business_id) + '|' + accountId);
    }
    const bankAccountBySource = new Map<string, string>();
    for (const compound of bankAccountIds) {
      const parts = compound.split('|');
      const businessId = parts[0] ?? '';
      const accountId = parts[1] ?? '';
      if (!businessId || !accountId) continue;
      bankAccountBySource.set(compound, accountId);
      const ownerId = ownerByBusiness.get(businessId) ?? '';
      insertBankAccount.run(
        accountId,
        businessId,
        'حساب آزمایشی ' + accountId.slice(-4),
        'bank',
        '',
        accountId,
        nowIso
      );
    }

    const paymentAllocations = new Map<string, number>();
    for (const allocation of allocations) {
      const paymentId = text(allocation.payment_id);
      paymentAllocations.set(paymentId, (paymentAllocations.get(paymentId) ?? 0) + integer(allocation.allocated_rial));
    }
    for (const payment of payments) {
      const businessId = text(payment.business_id);
      const paymentId = text(payment.payment_id);
      const party = partyById.get(text(payment.party_id));
      const ownerId = ownerByBusiness.get(businessId) ?? '';
      const amount = integer(payment.amount_rial);
      const allocated = paymentAllocations.get(paymentId) ?? 0;
      const status = mapPaymentStatus(text(payment.status));
      const allocationStatus = status === 'posted' ? 'active' : status === 'pending' ? 'pending' : 'reversed';
      const method = text(payment.method) === 'cheque' ? 'cheque' : text(payment.method) === 'bank_transfer' ? 'bank_transfer' : 'cash';
      const accountId = text(payment.bank_account_id);
      const journalEntryId = paymentJournalById.get(paymentId) ?? null;
      const instrument = [{
        kind: method,
        amountRial: amount,
        referenceNumber: text(payment.reference_document_id),
        bankAccountLabel: accountId || undefined,
      }];
      insertPayment.run(
        paymentId,
        businessId,
        text(payment.direction) === 'out' ? 'pay' : 'receive',
        text(payment.party_id),
        text(party?.name, 'طرف‌حساب نمونه'),
        sourceDate(payment.date, today),
        method,
        amount,
        allocated,
        Math.max(0, amount - allocated),
        text(payment.payment_id),
        accountId,
        JSON.stringify(instrument),
        journalEntryId,
        status,
        'پرداخت مصنوعی دیتاست؛ وضعیت چک/انتقال از منبع حفظ شده است.',
        ownerId,
        isoTimestamp(payment.date, nowIso),
        nowIso
      );
      for (const allocation of allocationsByPayment.get(paymentId) ?? []) {
        insertAllocation.run(
          text(allocation.allocation_id),
          businessId,
          paymentId,
          text(allocation.document_id),
          integer(allocation.allocated_rial),
          allocationStatus,
          isoTimestamp(payment.date, nowIso)
        );
      }
    }

    const insertDocumentGroups = linesByDocument;
    const documentOwnerNames = new Map<string, string>();
    for (const row of documents) {
      const businessId = text(row.business_id);
      const ownerId = ownerByBusiness.get(businessId) ?? '';
      const userCreated = text(row.created_by);
      const creator = allSourceUserIds.has(userCreated) ? userCreated : ownerId;
      const party = partyById.get(text(row.party_id));
      const productLines = insertDocumentGroups.get(text(row.document_id)) ?? [];
      const type = mapDocumentType(text(row.document_type));
      const status = mapDocumentStatus(text(row.status));
      const issueDate = sourceDate(row.issue_date, today);
      const dueDate = sourceDate(row.due_date, issueDate);
      const subtotal = integer(row.subtotal_rial);
      const discount = integer(row.discount_rial);
      const tax = integer(row.tax_rial);
      const total = integer(row.total_rial);
      const computedLines = productLines.map((line) => {
        const qty = Math.max(0, number(line.qty));
        const unitPrice = integer(line.unit_price_rial);
        const lineDiscount = integer(line.discount_rial);
        const gross = Math.round(qty * unitPrice);
        const net = Math.max(0, gross - lineDiscount);
        const product = productById.get(text(line.product_id));
        const productIsService = product ? !flag(product.stockable) : text(row.document_type) === 'service_invoice';
        return {
          productId: text(line.product_id) || undefined,
          description: text(line.description),
          qty,
          unit: text(line.unit, 'عدد'),
          unitPriceRial: unitPrice,
          discountRial: lineDiscount,
          grossRial: gross,
          netRial: net,
          ...(productIsService ? { productKind: 'service' as const } : {}),
          ...(text(line.variant_id) ? { variantLabel: text(line.variant_id) } : {}),
        };
      });
      const lineDiscountSum = computedLines.reduce((sum, line) => sum + line.discountRial, 0);
      const taxableBase = Math.max(0, subtotal - discount);
      const taxRateBps = taxableBase > 0 ? Math.round((tax * 10_000) / taxableBase) : 0;
      const invoice: InvoiceRecord = {
        id: text(row.document_id),
        businessId,
        number: text(row.document_no),
        type,
        docKind: 'invoice',
        status,
        partyId: text(row.party_id),
        partyName: text(party?.name, 'مشتری نمونه'),
        issueDateIso: issueDate,
        dueDateIso: dueDate,
        lines: computedLines,
        grossTotalRial: subtotal,
        lineDiscountTotalRial: lineDiscountSum,
        invoiceDiscountRial: Math.max(0, discount - lineDiscountSum),
        taxableBaseRial: taxableBase,
        taxRateBps,
        taxTotalRial: tax,
        grandTotalRial: total,
        paidCashRial: 0,
        paidBankRial: 0,
        paidCheckRial: 0,
        paidTotalRial: 0,
        remainingCreditRial: total,
        paymentType: 'credit',
        trace: {
          label: 'سند واردشده از بستهٔ مصنوعی چندکسب‌وکاره',
          formula: 'مقادیر ریالی و ردیف‌ها از دیتاست canonical نگاشت شده‌اند؛ جمع سند با کنترل سلامت بسته تطبیق داده شده است.',
          documentIds: [text(row.document_id)],
          details: ['synthetic=true', 'seed=20261231'],
        },
        warehouseId: text(row.warehouse_id) || undefined,
        notes: text(row.notes) || 'سند نمونه',
        createdBy: creator,
        createdAt: isoTimestamp(issueDate, nowIso),
        confirmedAt: status === 'confirmed' || status === 'reversed' ? isoTimestamp(issueDate, nowIso) : undefined,
        version: 1,
        updatedAt: isoTimestamp(issueDate, nowIso),
      };
      insertInvoice.run(
        invoice.id,
        businessId,
        invoice.number,
        invoice.type,
        invoice.status,
        invoice.partyId,
        invoice.partyName,
        issueDate,
        dueDate,
        JSON.stringify(invoice),
        creator,
        invoice.createdAt,
        invoice.confirmedAt ?? null,
        'invoice',
        invoice.updatedAt
      );
      const documentOwner = businessOwners.get(businessId);
      if (documentOwner) documentOwnerNames.set(businessId, text(documentOwner.name));
    }

    for (const entry of journalEntries) {
      const businessId = text(entry.business_id);
      const ownerId = ownerByBusiness.get(businessId) ?? '';
      const lines = (journalLinesByEntry.get(text(entry.journal_id)) ?? []).map((line): JournalLine => ({
        accountCode: mapJournalAccount(text(line.account_code)),
        accountName: text(line.account_name),
        debitRial: integer(line.debit_rial),
        creditRial: integer(line.credit_rial),
      }));
      const referenceType = text(entry.reference_type) === 'document' ? 'invoice'
        : text(entry.reference_type) === 'expense' ? 'expense'
        : 'manual';
      const journal: JournalEntry = {
        id: text(entry.journal_id),
        businessId,
        dateIso: sourceDate(entry.date, today),
        referenceType,
        referenceId: text(entry.reference_id),
        description: text(entry.description),
        lines,
        createdBy: ownerId,
        createdAt: isoTimestamp(entry.date, nowIso),
        isReversal: flag(entry.is_reversal),
      };
      insertJournal.run(
        journal.id,
        businessId,
        journal.dateIso,
        journal.referenceType,
        journal.referenceId,
        journal.description,
        JSON.stringify(journal.lines),
        journal.createdBy,
        journal.createdAt,
        journal.isReversal ? 1 : 0,
        null
      );
    }

    for (const expense of expenses) {
      const businessId = text(expense.business_id);
      const ownerId = ownerByBusiness.get(businessId) ?? '';
      const sourceStatus = text(expense.status);
      insertExpense.run(
        text(expense.expense_id),
        businessId,
        text(expense.description, 'هزینهٔ نمونه'),
        text(expense.category, 'سایر'),
        integer(expense.amount_rial),
        text(expense.payment_method) === 'cash' ? 'cash' : 'bank',
        sourceDate(expense.date, today),
        sourceStatus === 'paid' ? 'confirmed' : sourceStatus === 'reversed' ? 'reversed' : 'draft',
        [text(expense.cost_center), text(expense.reference), 'دادهٔ مصنوعی'].filter(Boolean).join(' | '),
        isoTimestamp(expense.date, nowIso)
      );
    }

    for (const transaction of bankTransactions) {
      const businessId = text(transaction.business_id);
      const sourceAccountId = text(transaction.account_id);
      const accountId = bankAccountBySource.get(businessId + '|' + sourceAccountId);
      if (!accountId) continue;
      const amountSigned = integer(transaction.amount_rial);
      const matchStatus = text(transaction.match_status) === 'matched' ? 'matched' : 'unmatched';
      insertBankStatement.run(
        text(transaction.bank_transaction_id),
        businessId,
        accountId,
        sourceDate(transaction.date, today),
        amountSigned >= 0 ? 'in' : 'out',
        Math.abs(amountSigned),
        text(transaction.tracking_code),
        '',
        text(transaction.description),
        matchStatus,
        null,
        matchStatus === 'matched' ? 80 : 0,
        JSON.stringify(matchStatus === 'matched' ? ['علامت تطبیق در دیتاست نمونه'] : []),
        null,
        null,
        isoTimestamp(transaction.date, nowIso)
      );
    }

    const extraSourceId = (row: SourceRow, index: number): string => {
      for (const key of ['scenario_id', 'project_id', 'document_id', 'line_id', 'period', 'work_item_id', 'id']) {
        if (row[key] !== undefined && row[key] !== null && text(row[key])) return text(row[key]);
      }
      return 'row_' + String(index + 1).padStart(8, '0');
    };
    for (const [recordType, rows] of extraRows) {
      let index = 0;
      for (const row of rows) {
        const businessId = text(row.business_id);
        if (!businessId) {
          index += 1;
          continue;
        }
        const sourceId = extraSourceId(row, index);
        insertExtra.run(
          recordType + ':' + sourceId,
          businessId,
          recordType,
          sourceId,
          JSON.stringify(row),
          nowIso
        );
        index += 1;
      }
    }

    for (const row of sourceBusinessRows) {
      const businessId = text(row.business_id);
      const owner = businessOwners.get(businessId);
      const ownerId = ownerByBusiness.get(businessId) ?? '';
      insertAudit.run(
        'aud_dataset_seed_' + businessId,
        businessId,
        ownerId,
        text(owner?.name, text(row.name)),
        'owner',
        'ورود دادهٔ آزمایشی',
        'business',
        businessId,
        'بستهٔ مصنوعی Beris Multi-Business TestData v1.0.0 با ۳۶ ماه تاریخچه وارد شد.',
        nowIso
      );
    }

    const summary = {
      businesses: counts.businessCount,
      users: users.length,
      warehouses: warehouses.length,
      products: products.length,
      parties: parties.length,
      employees: employees.length,
      contracts: contracts.length,
      documents: counts.documentCount,
      documentLines: counts.documentLineCount,
      payments: counts.paymentCount,
      journalEntries: counts.journalEntryCount,
      journalLines: counts.journalLineCount,
      inventoryMovements: counts.inventoryMovementCount,
      stockBatches: batches.length,
      expenses: expenses.length,
      bankTransactions: bankTransactions.length,
      workItems: workItems.length,
      preservedExtensionRows: counts.extraRecordCount,
    };
    targetDb.prepare(
      'INSERT INTO demo_dataset_imports (id, dataset_version, seed, imported_at_iso, business_count, document_count, document_line_count, journal_entry_count, journal_line_count, payment_count, inventory_movement_count, extra_record_count, summary_json) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      MULTIBUSINESS_DEMO_IMPORT_ID,
      MULTIBUSINESS_DEMO_VERSION,
      20261231,
      nowIso,
      counts.businessCount,
      counts.documentCount,
      counts.documentLineCount,
      counts.journalEntryCount,
      counts.journalLineCount,
      counts.paymentCount,
      counts.inventoryMovementCount,
      counts.extraRecordCount,
      JSON.stringify(summary)
    );
  });

  return counts;
}

export function seedMultiBusinessDataset(targetDb: DatabaseSync, archivePath: string) {
  if (!fs.existsSync(archivePath)) {
    throw new Error(
      'فایل هفت‌کسب‌وکاره پیدا نشد. بستهٔ Beris_MultiBusiness_TestData_v1.zip را در مسیر ' +
      archivePath + ' قرار بده و دوباره npm run dev را اجرا کن.'
    );
  }
  const sqlitePath = extractSqliteFromZip(archivePath);
  const sourceDb = new DatabaseSync(sqlitePath);
  try {
    return seedMultiBusinessDatasetFromDatabase(targetDb, sourceDb);
  } finally {
    sourceDb.close();
  }
}
