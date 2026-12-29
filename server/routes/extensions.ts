import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Express } from 'express';
import {
  ACCOUNT_NAMES,
  assertJournalBalanced,
  assertPeriodNotLocked,
  buildLedgerAggregate,
  computeBalanceSheet,
  computeProfitAndLoss,
} from '../../src/engine/accounting.ts';
import {
  findExpiringBatches,
  traceBatchRecallImpact,
} from '../../src/engine/inventory.ts';
import { addDaysIso, todayIsoDate } from '../../src/engine/jalali.ts';
import { formatToman, roundHalfUp } from '../../src/engine/money.ts';
import { toPersianDigits } from '../../src/engine/persian.ts';
import type {
  AccountCode,
  AiMemoryItem,
  AppLanguage,
  AutomationRule,
  EmployeeRecord,
  FixedAssetRecord,
  InstitutionalContract,
  InvoiceRecord,
  JournalEntry,
  JournalLine,
  LoanObligation,
  PaymentPromise,
  Product,
  ProductBatch,
  UserRole,
  Warehouse,
} from '../../src/engine/types.ts';
import {
  generateMorningBriefing,
  runBusinessAgent,
  scanBusinessAnomalies,
} from '../ai/agent.ts';
import { isGeminiConfigured } from '../ai/config.ts';
import { aiSourcesFor, canSpeak, speakForOwner } from '../ai/sources.ts';
import { type AuthenticatedRequest, requireAuth } from '../auth.ts';
import { requirePermission, requireRole } from '../services/authorizationService.ts';
import {
  assertActorHolds,
  assertActorPermission,
  enforceSegregationOfDuties,
  sodAuditJson,
  type SodException,
} from '../services/actorAuthorization.ts';
import type { EffectivePermissionContext } from '../../src/engine/authorization.ts';
import { appendAuditLog, db, getBusinessById, insertAuditLogRow } from '../db.ts';
import { createRateLimiter } from '../middleware/security.ts';
import { repairPlaceholderWarehousePolicies } from '../policyRepair.ts';
import { findChequePaymentsWithoutCheque, registerMissingChequeTx } from '../services/checkLedgerService.ts';
import { addToBatchTx, assignExistingStockToBatchTx, takeFromBatchesTx, warehouseStockQty } from '../services/batchStockService.ts';
import {
  adjustStockTx,
  computeInventoryLedgerPosition,
  moveLayersTx,
  postInventoryLedgerCorrectionTx,
  postStockValueJournalTx,
} from '../services/inventoryAdjustmentService.ts';
import { assertKeepsStock, parseProductKind } from '../services/catalogKindService.ts';
import { convertDocumentToInvoiceTx, HttpServiceError } from '../services/invoiceLifecycleService.ts';
import { executeIdempotentMutation, runInTransaction } from '../services/transaction.ts';
import { recordAutomationMissionTx } from '../services/workCenterService.ts';
import { getUserScopedWorkspaceSnapshot } from '../services/workspaceScopeService.ts';

type Actor = { userId: string; businessId: string; name: string; role: UserRole };

// ---------------------------------------------------------------------------
// Transactional helpers (exported so they can be tested against an in-memory database)
// ---------------------------------------------------------------------------

export function createBusinessMemoryTx(
  database: DatabaseSync,
  actor: Actor,
  input: { title: string; content: string; scope: AiMemoryItem['scope'] }
): AiMemoryItem {
  const memory: AiMemoryItem = {
    id: `mem_${crypto.randomUUID()}`,
    businessId: actor.businessId,
    scope: input.scope,
    title: input.title,
    content: input.content,
    source: 'user',
    createdBy: actor.userId,
    updatedAt: new Date().toISOString(),
  };
  return runInTransaction(database, () => {
    database
      .prepare(
        `INSERT INTO ai_memories (id, business_id, scope, title, content, source, created_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        memory.id,
        memory.businessId,
        memory.scope,
        memory.title,
        memory.content,
        memory.source,
        memory.createdBy,
        memory.updatedAt
      );
    insertAuditLogRow(database, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ثبت حافظه کسب‌وکار',
      targetType: 'ai_memory',
      targetId: memory.id,
      summary: `افزودن حافظه: ${memory.title}`,
    });
    return memory;
  });
}

function listBusinessWarehouses(database: DatabaseSync, businessId: string): Array<{ id: string; isDefault: boolean }> {
  return (
    database
      .prepare('SELECT id, is_default FROM warehouses WHERE business_id = ? ORDER BY is_default DESC, created_at ASC, id ASC')
      .all(businessId) as Array<{ id: string; is_default: number }>
  ).map((w) => ({ id: w.id, isDefault: w.is_default === 1 }));
}

// Kept importable from here: older callers take it from this module.
export { warehouseStockQty };

/**
 * The warehouse a manual stock correction applies to. A person limited to some warehouses must stay inside
 * them; when the request names none, the only one in scope is meant. `perWarehouse` says the correction is
 * measured against that warehouse's own stock instead of the whole business.
 */
export function resolveAdjustmentWarehouse(
  database: DatabaseSync,
  actor: Actor,
  requestedId: string
): { auth: EffectivePermissionContext; warehouseId: string; defaultWarehouseId: string; perWarehouse: boolean } {
  const auth = assertActorHolds(database, actor, ['inventory.adjustment.create'], 'مجوز اصلاح موجودی انبار را ندارید.');
  const warehouses = listBusinessWarehouses(database, actor.businessId);
  const defaultWarehouseId = warehouses.find((w) => w.isDefault)?.id ?? warehouses[0]?.id ?? 'wh_default';
  if (requestedId && !warehouses.some((w) => w.id === requestedId)) {
    throw new HttpServiceError(404, 'انبار انتخاب‌شده در این کسب‌وکار یافت نشد.');
  }
  let warehouseId = requestedId;
  if (!warehouseId && auth.scopes.warehouseScope !== 'all') {
    const own = warehouses.filter((w) => auth.scopes.allowedWarehouseIds.includes(w.id));
    if (own.length > 1) throw new HttpServiceError(400, 'انبار مورد نظر برای اصلاح موجودی را انتخاب کنید.');
    warehouseId = own[0]?.id ?? '';
  }
  const perWarehouse = warehouses.length > 1 && warehouseId !== '';
  if (!warehouseId && auth.scopes.warehouseScope === 'all') warehouseId = defaultWarehouseId;
  assertActorPermission(database, actor, 'inventory.adjustment.create', { warehouseId });
  return { auth, warehouseId, defaultWarehouseId, perWarehouse };
}

/** A correction is recorded and applied by one person, so above the rule's threshold only the owner may do it. */
export function assertAdjustmentValue(
  database: DatabaseSync,
  actor: Actor,
  auth: EffectivePermissionContext,
  amountRial: number
): SodException | null {
  return enforceSegregationOfDuties(database, actor, auth, {
    action: 'inventory.adjustment.approve',
    creatorUserId: actor.userId,
    amountRial,
    refusalFa: 'ارزش این اصلاح موجودی از سقف مجاز برای ثبت یک‌نفره بیشتر است؛ ثبت آن با مالک کسب‌وکار است.',
  });
}

export function transferStockTx(
  database: DatabaseSync,
  actor: Actor,
  input: { productId: string; fromWarehouseId: string; toWarehouseId: string; qty: number; notes?: string }
): { ok: true; referenceId: string } {
  const { productId, fromWarehouseId, toWarehouseId, qty } = input;
  const notes = input.notes ?? '';
  return runInTransaction(database, () => {
    const prod = database
      .prepare('SELECT id, name, stock_qty, cost_price_rial, track_batches, kind FROM products WHERE id = ? AND business_id = ?')
      .get(productId, actor.businessId) as
      | { id: string; name: string; stock_qty: number; cost_price_rial: number; track_batches: number; kind: string }
      | undefined;
    if (!prod) throw new HttpServiceError(404, 'کالا یافت نشد.');
    assertKeepsStock(prod);

    const warehouses = listBusinessWarehouses(database, actor.businessId);
    if (!warehouses.some((w) => w.id === fromWarehouseId) || !warehouses.some((w) => w.id === toWarehouseId)) {
      throw new HttpServiceError(404, 'انبار مبدأ یا مقصد در این کسب‌وکار یافت نشد.');
    }
    assertActorPermission(database, actor, 'inventory.transfer.create', { warehouseId: fromWarehouseId });
    const defaultWhId = warehouses.find((w) => w.isDefault)?.id ?? warehouses[0].id;
    const available = warehouseStockQty(database, actor.businessId, prod.id, fromWarehouseId, defaultWhId, prod.stock_qty);
    if (available < input.qty) {
      throw new HttpServiceError(400, `موجودی انبار مبدأ (${available}) برای انتقال ${input.qty} عدد کافی نیست.`);
    }

    const nowIso = new Date().toISOString();
    const refId = `trf_${crypto.randomUUID()}`;
    if (prod.track_batches === 1) {
      const moves = takeFromBatchesTx(database, {
        businessId: actor.businessId,
        productId: prod.id,
        productName: prod.name,
        warehouseId: fromWarehouseId,
        qty,
      });
      for (const m of moves) {
        addToBatchTx(database, {
          businessId: actor.businessId,
          productId: prod.id,
          warehouseId: toWarehouseId,
          lotNumber: m.lotNumber,
          expiryDateIso: m.expiryDateIso,
          mfgDateIso: m.row.mfg_date_iso,
          qty: m.qty,
          unitCostRial: m.row.cost_price_rial,
          supplierId: m.row.supplier_id,
        });
      }
    }
    moveLayersTx(database, actor, { productId: prod.id, fromWarehouseId, toWarehouseId, qty, sourceId: refId });
    const insertMov = database.prepare(
      `INSERT INTO inventory_movements (id, business_id, product_id, warehouse_id, batch_id, movement_type, qty_delta, unit_cost_rial, reference_type, reference_id, notes, created_by, created_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 'transfer', ?, ?, ?, ?)`
    );
    insertMov.run(
      `mov_out_${crypto.randomUUID()}`,
      actor.businessId,
      prod.id,
      fromWarehouseId,
      'transfer_out',
      -qty,
      prod.cost_price_rial,
      refId,
      `انتقال خروجی: ${notes}`,
      actor.userId,
      nowIso
    );
    insertMov.run(
      `mov_in_${crypto.randomUUID()}`,
      actor.businessId,
      prod.id,
      toWarehouseId,
      'transfer_in',
      qty,
      prod.cost_price_rial,
      refId,
      `انتقال ورودی: ${notes}`,
      actor.userId,
      nowIso
    );

    insertAuditLogRow(database, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'انتقال بین انبارها',
      targetType: 'product',
      targetId: prod.id,
      summary: `انتقال ${qty} عدد ${prod.name}`,
    });
    return { ok: true as const, referenceId: refId };
  });
}

export function recallBatchTx(
  database: DatabaseSync,
  actor: Actor,
  batchId: string,
  nextStatus: 'active' | 'quarantined' | 'recalled',
  reason: string
) {
  return runInTransaction(database, () => {
    const row = database
      .prepare('SELECT * FROM product_batches WHERE id = ? AND business_id = ?')
      .get(batchId, actor.businessId) as
      | {
          id: string;
          business_id: string;
          product_id: string;
          warehouse_id: string;
          lot_number: string;
          mfg_date_iso: string;
          expiry_date_iso: string;
          qty_on_hand: number;
          cost_price_rial: number;
          supplier_id: string | null;
          created_at: string;
        }
      | undefined;
    if (!row) throw new HttpServiceError(404, 'بچ یافت نشد.');
    const auth = assertActorPermission(database, actor, 'inventory.quality.resolve', { warehouseId: row.warehouse_id });

    database
      .prepare('UPDATE product_batches SET recall_status = ?, recall_notes = ? WHERE id = ? AND business_id = ?')
      .run(nextStatus, reason, row.id, actor.businessId);
    if (nextStatus !== 'active') {
      // The same lot may lie in several warehouses. Making it sellable again is decided per batch.
      database
        .prepare(
          `UPDATE product_batches SET recall_status = ?, recall_notes = ?
           WHERE business_id = ? AND product_id = ? AND lot_number = ? AND recall_status = 'active'`
        )
        .run(nextStatus, reason, actor.businessId, row.product_id, row.lot_number);
    }

    const batch: ProductBatch = {
      id: row.id,
      businessId: row.business_id,
      productId: row.product_id,
      warehouseId: row.warehouse_id,
      lotNumber: row.lot_number,
      mfgDateIso: row.mfg_date_iso,
      expiryDateIso: row.expiry_date_iso,
      qtyOnHand: row.qty_on_hand,
      costPriceRial: auth.scopes.costPriceAllowed ? row.cost_price_rial : 0,
      supplierId: row.supplier_id ?? undefined,
      recallStatus: nextStatus,
      recallNotes: reason,
      createdAt: row.created_at,
    };

    // Only invoices whose JSON mentions this batch id or lot number can have matching allocations.
    const invoiceRows = database
      .prepare(
        'SELECT data_json FROM invoices WHERE business_id = ? AND (INSTR(data_json, ?) > 0 OR INSTR(data_json, ?) > 0)'
      )
      .all(actor.businessId, JSON.stringify(row.id), JSON.stringify(row.lot_number)) as Array<{ data_json: string }>;
    const invoices = invoiceRows.map((r) => JSON.parse(r.data_json) as InvoiceRecord);
    const productRow = database
      .prepare('SELECT id, name FROM products WHERE id = ? AND business_id = ?')
      .get(row.product_id, actor.businessId) as { id: string; name: string } | undefined;
    const trace = traceBatchRecallImpact(batch, productRow ? ([productRow] as unknown as Product[]) : [], invoices);

    insertAuditLogRow(database, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'فراخوان / قرنطینه بچ',
      targetType: 'batch',
      targetId: batch.id,
      summary: `تغییر وضعیت لات ${batch.lotNumber} به ${nextStatus} (${trace.affectedInvoices.length} فاکتور متأثر)`,
    });
    return { batch, trace };
  });
}

export function stocktakeTx(
  database: DatabaseSync,
  actor: Actor,
  input: { warehouseId?: unknown; counts: unknown[]; notes: string }
): { updatedItems: Array<{ productId: string; name: string; oldQty: number; countedQty: number; delta: number }> } {
  const rows = input.counts.map((raw) => {
    const row = (raw ?? {}) as { productId?: unknown; countedQty?: unknown };
    const productId = String(row.productId || '');
    const countedQty = Number(row.countedQty);
    if (!productId || row.countedQty === null || row.countedQty === '' || !Number.isSafeInteger(countedQty) || countedQty < 0) {
      throw new HttpServiceError(400, 'تعداد شمارش‌شده باید عدد صحیح نامنفی باشد.');
    }
    return { productId, countedQty };
  });

  return runInTransaction(database, () => {
    const warehouses = listBusinessWarehouses(database, actor.businessId);
    const multiWarehouse = warehouses.length > 1;
    const requestedId = input.warehouseId ? String(input.warehouseId) : '';
    const defaultWhId = warehouses.find((w) => w.isDefault)?.id ?? warehouses[0]?.id ?? 'wh_default';
    let targetWhId: string;
    if (multiWarehouse) {
      if (!requestedId || !warehouses.some((w) => w.id === requestedId)) {
        throw new HttpServiceError(400, 'در کسب‌وکار با چند انبار، انتخاب انبارِ شمارش‌شده الزامی است.');
      }
      targetWhId = requestedId;
    } else {
      targetWhId = requestedId && warehouses.some((w) => w.id === requestedId) ? requestedId : defaultWhId;
    }
    const auth = assertActorPermission(database, actor, 'inventory.adjustment.create', { warehouseId: targetWhId });
    let correctedValueRial = 0;

    const stocktakeId = `stk_${crypto.randomUUID()}`;
    const updatedItems: Array<{ productId: string; name: string; oldQty: number; countedQty: number; delta: number }> = [];
    for (const { productId, countedQty } of rows) {
      const prod = database
        .prepare('SELECT id, name, stock_qty, cost_price_rial, kind FROM products WHERE id = ? AND business_id = ?')
        .get(productId, actor.businessId) as
        | { id: string; name: string; stock_qty: number; cost_price_rial: number; kind: string }
        | undefined;
      if (!prod) continue;
      // Count sheets list the whole catalogue. A service has nothing to count; a figure for one is a mistake.
      if (parseProductKind(prod.kind) === 'service' && countedQty === 0) continue;
      assertKeepsStock(prod);

      // With several warehouses the count is compared with (and adjusts) that warehouse only.
      const oldQty = multiWarehouse
        ? warehouseStockQty(database, actor.businessId, prod.id, targetWhId, defaultWhId, prod.stock_qty)
        : prod.stock_qty;
      const delta = countedQty - oldQty;
      correctedValueRial += Math.abs(delta) * prod.cost_price_rial;
      if (delta !== 0) {
        adjustStockTx(database, actor, {
          productId: prod.id,
          warehouseId: targetWhId,
          delta,
          movementType: 'stocktake',
          referenceType: 'stocktake',
          referenceId: stocktakeId,
          notes: `${input.notes.trim()} (از ${oldQty} به ${countedQty})`,
          allowOtherWarehouses: !multiWarehouse,
        });
      }
      updatedItems.push({ productId: prod.id, name: prod.name, oldQty, countedQty, delta });
    }

    const sodException = assertAdjustmentValue(database, actor, auth, correctedValueRial);
    const changedCount = updatedItems.filter((i) => i.delta !== 0).length;
    insertAuditLogRow(database, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ثبت انبارگردانی (شمارش دوره‌ای)',
      targetType: 'inventory',
      targetId: targetWhId,
      summary: `شمارش ${updatedItems.length} کالا (${changedCount} مورد مغایرت اصلاح شد)`,
      afterJson: sodAuditJson(sodException),
    });
    return { updatedItems };
  });
}

export function createManualJournalTx(
  database: DatabaseSync,
  actor: Actor,
  input: { dateIso: string; description: string; lines: Array<Record<string, unknown>>; lockedUntilIso?: string | null }
): JournalEntry {
  assertPeriodNotLocked(input.dateIso, input.lockedUntilIso ?? null);
  const partyExists = database.prepare('SELECT 1 FROM parties WHERE id = ? AND business_id = ?');
  const cleanLines: JournalLine[] = input.lines.map((l) => {
    const code = String(l.accountCode) as AccountCode;
    if (!ACCOUNT_NAMES[code]) {
      throw new Error(`کد حساب نامعتبر است: ${code}`);
    }
    const debitRial = Number(l.debitRial) || 0;
    const creditRial = Number(l.creditRial) || 0;
    if (!Number.isSafeInteger(debitRial) || !Number.isSafeInteger(creditRial) || debitRial < 0 || creditRial < 0) {
      throw new Error('مبالغ بدهکار و بستانکار باید عدد صحیح نامنفی (ریال) باشند.');
    }
    if ((debitRial > 0 && creditRial > 0) || (debitRial === 0 && creditRial === 0)) {
      throw new Error('هر ردیف سند باید فقط بدهکار یا فقط بستانکار غیرصفر باشد.');
    }
    const partyId = l.partyId ? String(l.partyId) : undefined;
    if (partyId && !partyExists.get(partyId, actor.businessId)) {
      throw new Error('طرف‌حساب انتخاب‌شده در این کسب‌وکار یافت نشد.');
    }
    return { accountCode: code, accountName: ACCOUNT_NAMES[code], partyId, debitRial, creditRial };
  });
  assertJournalBalanced(cleanLines);

  const entry: JournalEntry = {
    id: `jrn_man_${crypto.randomUUID()}`,
    businessId: actor.businessId,
    dateIso: input.dateIso,
    referenceType: 'opening',
    referenceId: `manual_${crypto.randomUUID()}`,
    description: input.description,
    lines: cleanLines,
    createdBy: actor.userId,
    createdAt: new Date().toISOString(),
  };
  const totalDebit = cleanLines.reduce((acc, l) => acc + l.debitRial, 0);

  return runInTransaction(database, () => {
    database
      .prepare(
        `INSERT INTO journal_entries (id, business_id, date_iso, reference_type, reference_id, description, lines_json, created_by, created_at, is_reversal, reverses_entry_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)`
      )
      .run(
        entry.id,
        entry.businessId,
        entry.dateIso,
        entry.referenceType,
        entry.referenceId,
        entry.description,
        JSON.stringify(entry.lines),
        entry.createdBy,
        entry.createdAt
      );
    insertAuditLogRow(database, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ثبت سند دستی تراز',
      targetType: 'journal',
      targetId: entry.id,
      summary: `سند دستی «${entry.description}» به مبلغ ${formatToman(totalDebit)}`,
    });
    return entry;
  });
}

/** Every table column (besides invoices and journals) that points at a party, with its copy of the name. */
const PARTY_REFERENCES: ReadonlyArray<readonly [table: string, idColumn: string, nameColumn?: string]> = [
  ['checks', 'party_id', 'party_name'],
  ['checks', 'endorsed_to_party_id', 'endorsed_to_party_name'],
  ['messages', 'party_id'],
  ['institutional_contracts', 'party_id', 'party_name'],
  ['payment_promises', 'party_id', 'party_name'],
  ['party_activities', 'party_id'],
  ['settlement_payments', 'party_id', 'party_name'],
  ['sales_orders', 'party_id', 'party_name'],
  ['delivery_orders', 'party_id', 'party_name'],
  ['support_tickets', 'party_id', 'party_name'],
  ['customer_returns', 'party_id', 'party_name'],
  ['product_batches', 'supplier_id'],
  ['product_suppliers', 'supplier_id', 'supplier_name'],
  ['purchase_orders', 'supplier_id', 'supplier_name'],
  ['goods_receipt_notes', 'supplier_id', 'supplier_name'],
];

export function mergePartiesTx(
  database: DatabaseSync,
  actor: Actor,
  primary: { id: string; name: string },
  duplicate: { id: string; name: string }
): void {
  const nowIso = new Date().toISOString();
  runInTransaction(database, () => {
    const invRows = database
      .prepare('SELECT id, data_json FROM invoices WHERE business_id = ? AND party_id = ?')
      .all(actor.businessId, duplicate.id) as Array<{ id: string; data_json: string }>;
    const updateInvoice = database.prepare(
      'UPDATE invoices SET party_id = ?, party_name = ?, data_json = ?, updated_at = ? WHERE id = ? AND business_id = ?'
    );
    for (const r of invRows) {
      const inv = JSON.parse(r.data_json) as InvoiceRecord;
      inv.partyId = primary.id;
      inv.partyName = primary.name;
      inv.updatedAt = nowIso;
      updateInvoice.run(primary.id, primary.name, JSON.stringify(inv), nowIso, r.id, actor.businessId);
    }

    for (const [table, idColumn, nameColumn] of PARTY_REFERENCES) {
      database
        .prepare(
          `UPDATE ${table} SET ${idColumn} = ?${nameColumn ? `, ${nameColumn} = ?` : ''} WHERE business_id = ? AND ${idColumn} = ?`
        )
        .run(primary.id, ...(nameColumn ? [primary.name] : []), actor.businessId, duplicate.id);
    }

    // Posted entries are never rewritten: the link below tells readers whose they are now.
    const duplicateRow = database
      .prepare('SELECT * FROM parties WHERE id = ? AND business_id = ?')
      .get(duplicate.id, actor.businessId);
    database
      .prepare('UPDATE party_merges SET primary_party_id = ? WHERE business_id = ? AND primary_party_id = ?')
      .run(primary.id, actor.businessId, duplicate.id);
    database
      .prepare(
        `INSERT INTO party_merges (merged_party_id, business_id, primary_party_id, party_json, merged_by, merged_at_iso)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(duplicate.id, actor.businessId, primary.id, JSON.stringify(duplicateRow ?? duplicate), actor.userId, nowIso);

    database.prepare('DELETE FROM parties WHERE id = ? AND business_id = ?').run(duplicate.id, actor.businessId);

    insertAuditLogRow(database, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ادغام طرف‌حساب تکراری',
      targetType: 'party',
      targetId: primary.id,
      summary: `ادغام «${duplicate.name}» در پرونده «${primary.name}» با انتقال فاکتورها، چک‌ها، تسویه‌ها، سفارش‌ها و رسیدها؛ اسناد حسابداری ثبت‌شده تغییر نکردند`,
    });
  });
}

// Same payroll detection as the scoped workspace snapshot (accountants without payroll access).
const SHARED_PAYROLL_TEXT_RE = /حقوق|دستمزد|payroll|فیش\s*حقوق|مساعده|بیمه\s*تامین/i;
function isPayrollJournalEntry(entry: JournalEntry): boolean {
  if (SHARED_PAYROLL_TEXT_RE.test(entry.description)) return true;
  if (entry.referenceId && entry.referenceId.startsWith('pr_')) return true;
  return entry.lines.some((l) => l.accountCode === '6100' && /حقوق|دستمزد/.test(l.accountName));
}

export const SHARED_REPORT_MAX_JOURNALS = 500;
const SHARED_REPORT_CACHE_MS = 30_000;
const sharedReportCache = new Map<string, { expiresAt: number; payload: unknown }>();

export function clearSharedAccountantReportCache(): void {
  sharedReportCache.clear();
}

export function buildSharedAccountantReport(
  database: DatabaseSync,
  token: string,
  share: { business_id: string; label: string; expires_at: string },
  today: string,
  nowMs: number = Date.now()
): unknown | null {
  const cached = sharedReportCache.get(token);
  if (cached && cached.expiresAt > nowMs) return cached.payload;

  const biz = database
    .prepare('SELECT name, trade_segment FROM businesses WHERE id = ?')
    .get(share.business_id) as { name: string; trade_segment: string } | undefined;
  if (!biz) return null;

  const entries = (
    database
      .prepare(
        `SELECT id, business_id, date_iso, reference_type, reference_id, description, lines_json, created_by, created_at, is_reversal, reverses_entry_id
         FROM journal_entries WHERE business_id = ? ORDER BY date_iso DESC, created_at DESC`
      )
      .all(share.business_id) as Array<{
      id: string;
      business_id: string;
      date_iso: string;
      reference_type: JournalEntry['referenceType'];
      reference_id: string;
      description: string;
      lines_json: string;
      created_by: string;
      created_at: string;
      is_reversal: number;
      reverses_entry_id: string | null;
    }>
  )
    .map(
      (r): JournalEntry => ({
        id: r.id,
        businessId: r.business_id,
        dateIso: r.date_iso,
        referenceType: r.reference_type,
        referenceId: r.reference_id,
        description: r.description,
        lines: JSON.parse(r.lines_json) as JournalLine[],
        createdBy: r.created_by,
        createdAt: r.created_at,
        isReversal: r.is_reversal === 1,
        reversesEntryId: r.reverses_entry_id ?? undefined,
      })
    )
    // The external accountant has no payroll access: same exclusion as the scoped snapshot.
    .filter((e) => !isPayrollJournalEntry(e));

  const productRows = database
    .prepare('SELECT stock_qty, cost_price_rial FROM products WHERE business_id = ?')
    .all(share.business_id) as Array<{ stock_qty: number; cost_price_rial: number }>;
  const products = productRows.map((p) => ({ stockQty: p.stock_qty, costPriceRial: p.cost_price_rial })) as unknown as Product[];

  const ledger = buildLedgerAggregate(entries);
  const bs = computeBalanceSheet(entries, products, today, ledger);
  const payload = {
    businessName: biz.name,
    tradeSegment: biz.trade_segment,
    shareLabel: share.label,
    expiresAt: share.expires_at,
    generatedAt: today,
    trialBalance: ledger.trialBalance,
    pnlSummary: computeProfitAndLoss(entries, ledger),
    balanceSheetSummary: {
      totalAssetsRial: bs.assets.totalAssetsRial,
      totalLiabilitiesRial: bs.liabilities.totalLiabilitiesRial,
      totalEquityRial: bs.equity.totalEquityRial,
      balanced: bs.balanced,
    },
    journalsTotal: entries.length,
    journalsTruncated: entries.length > SHARED_REPORT_MAX_JOURNALS,
    journals: entries.slice(0, SHARED_REPORT_MAX_JOURNALS).map((j: JournalEntry) => ({
      id: j.id,
      dateIso: j.dateIso,
      description: j.description,
      isReversal: Boolean(j.isReversal),
      lines: j.lines.map((l: JournalLine) => ({
        accountCode: l.accountCode,
        accountName: l.accountName,
        debitRial: l.debitRial,
        creditRial: l.creditRial,
      })),
    })),
  };
  if (sharedReportCache.size >= 200) sharedReportCache.clear();
  sharedReportCache.set(token, { expiresAt: nowMs + SHARED_REPORT_CACHE_MS, payload });
  return payload;
}

const aiAgentLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 30,
  message: 'تعداد درخواست‌های دستیار هوشمند زیاد است. لطفاً کمی صبر کنید.',
  db,
  bucketPrefix: 'ai_agent',
});

export function registerExtensionRoutes(app: Express): void {
  // 1. Morning Executive Briefing & Proactive Anomalies (role-scoped, never leaks cash/profit to warehouse)
  app.get('/api/ai/briefing', requireAuth, (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    let snapshot;
    try {
      snapshot = getUserScopedWorkspaceSnapshot(
        db,
        { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
        { includeWorkTasks: false }
      );
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(404).json({ error: 'کسب‌وکار یافت نشد.' });
      return;
    }
    const lang: AppLanguage = req.query.lang === 'en' ? 'en' : snapshot.business.settings.language ?? 'fa';
    const rawBriefing = generateMorningBriefing(snapshot, todayIsoDate(), lang);
    const effectiveRole = snapshot.activeUserPolicy?.role ?? s.role;
    const isWarehouseOnly = effectiveRole === 'warehouse' || s.role === 'warehouse';
    const isSalesOnly = effectiveRole === 'sales' || s.role === 'salesperson';
    const canSeeFullFinancials = !isWarehouseOnly && !isSalesOnly;

    const filteredBullets = isWarehouseOnly
      ? [
          lang === 'en'
            ? `${rawBriefing.metrics.pendingReviewsCount} scanned documents awaiting review, ${rawBriefing.metrics.lowStockCount} items below reorder point, ${rawBriefing.metrics.expiringBatchesCount} expiring batches.`
            : `${toPersianDigits(rawBriefing.metrics.pendingReviewsCount)} مورد در صف تأیید عکس، ${toPersianDigits(rawBriefing.metrics.lowStockCount)} قلم نیاز به سفارش و ${toPersianDigits(rawBriefing.metrics.expiringBatchesCount)} بچ نزدیک انقضا.`,
        ]
      : isSalesOnly
        ? rawBriefing.summaryBullets.filter((b) => !/سود عملیاتی|Operating profit/i.test(b))
        : rawBriefing.summaryBullets;

    const filteredAnomalies = isWarehouseOnly
      ? rawBriefing.anomalies.filter((a) => a.category === 'stock' || a.category === 'expiry')
      : rawBriefing.anomalies;

    const filteredPriorityActions = isWarehouseOnly
      ? rawBriefing.priorityActions.filter(
          (a) => a.targetSubTab === 'inventory' || a.targetSubTab === 'review'
        )
      : rawBriefing.priorityActions;

    res.json({
      briefing: {
        ...rawBriefing,
        summaryBullets: filteredBullets,
        anomalies: filteredAnomalies,
        priorityActions: filteredPriorityActions,
        metrics: {
          ...rawBriefing.metrics,
          totalLiquidRial: canSeeFullFinancials ? rawBriefing.metrics.totalLiquidRial : null,
          operatingProfitRial: canSeeFullFinancials ? rawBriefing.metrics.operatingProfitRial : null,
          receivables7dRial: isWarehouseOnly ? null : rawBriefing.metrics.receivables7dRial,
          payables7dRial: canSeeFullFinancials ? rawBriefing.metrics.payables7dRial : null,
        },
        generatedAtIso: new Date().toISOString(),
        dataScope: isWarehouseOnly ? 'warehouse' : isSalesOnly ? 'sales' : 'full',
        source: 'deterministic_engine',
      },
    });
  });

  // 2. Multi-Tool Conversational AI Agent
  app.post('/api/ai/agent', requireAuth, aiAgentLimiter, async (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    const { question, history, providerMode, lang } = req.body ?? {};
    if (!question || String(question).trim().length < 2) {
      res.status(400).json({ error: 'سؤال یا دستور خود را بنویسید.' });
      return;
    }

    let snapshot;
    try {
      snapshot = getUserScopedWorkspaceSnapshot(
        db,
        { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
        { includeWorkTasks: false }
      );
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(404).json({ error: 'کسب‌وکار یافت نشد.' });
      return;
    }

    // Express 4 does not catch async rejections: always answer, never leave the request hanging.
    try {
      const result = await runBusinessAgent({
        question: String(question),
        history: Array.isArray(history) ? history : [],
        snapshot,
        session: { userId: s.userId, role: s.role },
        providerMode: providerMode === 'local' ? 'local' : undefined,
        aiSources: aiSourcesFor(db, { businessId: s.businessId, userId: s.userId }),
        lang: lang === 'en' ? 'en' : snapshot.business.settings.language ?? 'fa',
      });
      res.json({ agent: result });
    } catch (err) {
      console.error('[ai-agent] request failed:', err instanceof Error ? err.name : 'Error');
      if (!res.headersSent) {
        res.status(500).json({ error: 'دستیار هوشمند موقتاً قادر به پاسخ نیست. لطفاً دوباره تلاش کنید.' });
      }
    }
  });

  // 3. Editable Tenant-Isolated Business Memory
  app.post(
    '/api/ai/memories',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { title, content, scope = 'business' } = req.body ?? {};
      if (!title || !content) {
        res.status(400).json({ error: 'عنوان و محتوای یادداشت حافظه الزامی است.' });
        return;
      }

      const validScopes = new Set(['business', 'pricing', 'inventory', 'customer', 'policy']);
      const cleanScope: AiMemoryItem['scope'] = validScopes.has(String(scope))
        ? (String(scope) as AiMemoryItem['scope'])
        : 'business';

      try {
        const memory = createBusinessMemoryTx(
          db,
          { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
          {
            title: String(title).trim().slice(0, 80),
            content: String(content).trim().slice(0, 600),
            scope: cleanScope,
          }
        );
        res.json({ memory });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'خطا در ثبت حافظه.' });
      }
    }
  );

  app.delete(
    '/api/ai/memories/:id',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      db.prepare('DELETE FROM ai_memories WHERE id = ? AND business_id = ?').run(String(req.params.id), s.businessId);
      appendAuditLog({
        businessId: s.businessId,
        userId: s.userId,
        userName: s.name,
        userRole: s.role,
        action: 'حذف حافظه کسب‌وکار',
        targetType: 'ai_memory',
        targetId: String(req.params.id),
        summary: 'حذف یک قانون از حافظه دستیار',
      });
      res.json({ ok: true });
    }
  );

  // 4. Natural Language Automations
  app.post(
    '/api/automations',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { promptText, title } = req.body ?? {};
      if (!promptText || String(promptText).trim().length < 4) {
        res.status(400).json({ error: 'توضیح قانون اتوماسیون را وارد کنید.' });
        return;
      }

      const txt = String(promptText).trim();
      const lower = txt.toLowerCase();
      let triggerType: AutomationRule['triggerType'] = 'daily_briefing';
      let actionSummary = 'تولید گزارش خلاصه مدیریتی و شناسایی اولویت‌ها';
      if (txt.includes('معوق') || txt.includes('بده') || lower.includes('overdue')) {
        triggerType = 'overdue_check';
        actionSummary = 'شناسایی مشتریان با تأخیر سررسید و آماده‌سازی لیست پیگیری';
      } else if (txt.includes('انقضا') || txt.includes('بچ') || lower.includes('expir')) {
        triggerType = 'expiry_watch';
        actionSummary = 'بررسی لات‌های نزدیک به انقضا و پیشنهاد خروج FEFO';
      } else if (txt.includes('موجودی') || txt.includes('انبار') || lower.includes('stock')) {
        triggerType = 'low_stock';
        actionSummary = 'بررسی کالاهای زیر نقطه سفارش و پیشنهاد خرید';
      }

      const rule: AutomationRule = {
        id: `auto_${Date.now()}`,
        businessId: s.businessId,
        title: String(title || txt.slice(0, 46)).trim(),
        promptText: txt,
        triggerType,
        actionSummary,
        enabled: true,
        createdAt: new Date().toISOString(),
      };

      db.prepare(
        `INSERT INTO automations (id, business_id, title, prompt_text, trigger_type, action_summary, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
      ).run(rule.id, rule.businessId, rule.title, rule.promptText, rule.triggerType, rule.actionSummary, rule.createdAt);

      appendAuditLog({
        businessId: s.businessId,
        userId: s.userId,
        userName: s.name,
        userRole: s.role,
        action: 'ساخت اتوماسیون هوشمند',
        targetType: 'automation',
        targetId: rule.id,
        summary: `اتوماسیون «${rule.title}» فعال شد`,
      });

      res.json({ automation: rule });
    }
  );

  app.post('/api/automations/:id/run', requireAuth, requireRole(['owner', 'accountant']), (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    const row = db
      .prepare('SELECT * FROM automations WHERE id = ? AND business_id = ?')
      .get(String(req.params.id), s.businessId) as
      | { id: string; trigger_type: AutomationRule['triggerType']; title: string }
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'اتوماسیون یافت نشد.' });
      return;
    }

    let snapshot;
    try {
      snapshot = getUserScopedWorkspaceSnapshot(
        db,
        { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
        { includeWorkTasks: false }
      );
    } catch (err) {
      if (err instanceof HttpServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(404).json({ error: 'کسب‌وکار یافت نشد.' });
      return;
    }
    const today = todayIsoDate();
    let resultSummary = '';

    if (row.trigger_type === 'expiry_watch') {
      const expiring = findExpiringBatches(snapshot.batches, snapshot.products, snapshot.warehouses, today, 60);
      resultSummary =
        expiring.length === 0
          ? 'هیچ بچی در ۶۰ روز آینده منقضی نمی‌شود.'
          : `${expiring.length} بچ نیازمند توجه (اولویت اول: ${expiring[0].productName} - ${expiring[0].batch.lotNumber}).`;
    } else if (row.trigger_type === 'low_stock') {
      const low = snapshot.products.filter((p) => p.stockQty <= (p.reorderPoint ?? p.minStockThreshold));
      resultSummary =
        low.length === 0 ? 'موجودی تمام کالاها کافی است.' : `${low.length} قلم زیر نقطه سفارش: ${low.map((p) => p.name).slice(0, 3).join('، ')}.`;
    } else {
      const anomalies = scanBusinessAnomalies(snapshot, today);
      resultSummary =
        anomalies.length === 0
          ? 'همه شاخص‌ها در وضعیت عادی هستند.'
          : `${anomalies.length} مورد شناسایی شد (${anomalies[0].title}).`;
    }

    const nowIso = new Date().toISOString();
    db.prepare('UPDATE automations SET last_run_at = ?, last_result_summary = ? WHERE id = ? AND business_id = ?').run(
      nowIso,
      resultSummary,
      row.id,
      s.businessId
    );
    try {
      recordAutomationMissionTx(
        db,
        { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
        row.id,
        resultSummary,
        'completed'
      );
    } catch {
      // Non-blocking mission log
    }

    res.json({ ok: true, lastRunAt: nowIso, lastResultSummary: resultSummary });
  });

  app.post('/api/automations/:id/toggle', requireAuth, requireRole(['owner', 'accountant']), (req: AuthenticatedRequest, res) => {
    const s = req.session!;
    const row = db
      .prepare('SELECT enabled FROM automations WHERE id = ? AND business_id = ?')
      .get(String(req.params.id), s.businessId) as { enabled: number } | undefined;
    if (!row) {
      res.status(404).json({ error: 'اتوماسیون یافت نشد.' });
      return;
    }
    const next = row.enabled === 1 ? 0 : 1;
    db.prepare('UPDATE automations SET enabled = ? WHERE id = ? AND business_id = ?').run(
      next,
      String(req.params.id),
      s.businessId
    );
    res.json({ ok: true, enabled: next === 1 });
  });

  // 5. Warehouses, Batch/FEFO, Transfers & Recall Traceability
  app.post(
    '/api/warehouses',
    requireAuth,
    requireRole(['owner', 'warehouse', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { name, code, location = '' } = req.body ?? {};
      if (!name) {
        res.status(400).json({ error: 'نام انبار الزامی است.' });
        return;
      }
      const wh: Warehouse = {
        id: `wh_${Date.now()}`,
        businessId: s.businessId,
        name: String(name).trim(),
        code: String(code || `WH-${Math.floor(10 + Math.random() * 89)}`).trim(),
        location: String(location).trim(),
        isDefault: false,
        createdAt: new Date().toISOString(),
      };
      db.prepare(
        `INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?)`
      ).run(wh.id, wh.businessId, wh.name, wh.code, wh.location, wh.createdAt);
      repairPlaceholderWarehousePolicies(db, s.businessId);
      res.json({ warehouse: wh });
    }
  );

  app.post(
    '/api/inventory/batches',
    requireAuth,
    requireRole(['owner', 'warehouse', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { productId, warehouseId, lotNumber, mfgDateIso, expiryDateIso, qty, costPriceRial, supplierId } =
        req.body ?? {};
      const qtyInt = Number(qty);
      if (!productId || !warehouseId || !lotNumber || !expiryDateIso || !Number.isSafeInteger(qtyInt) || qtyInt <= 0) {
        res.status(400).json({ error: 'اطلاعات بچ (کالا، انبار، شماره لات، تاریخ انقضا و تعداد صحیح) کامل نیست.' });
        return;
      }

      try {
        if (req.body?.existingStock === true) {
          const assigned = assignExistingStockToBatchTx(
            db,
            { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
            {
              productId: String(productId),
              warehouseId: String(warehouseId),
              qty: qtyInt,
              lotNumber: String(lotNumber),
              expiryDateIso: String(expiryDateIso),
              mfgDateIso: mfgDateIso ? String(mfgDateIso) : undefined,
            }
          );
          res.json({ batch: assigned });
          return;
        }
        const batch = runInTransaction(db, () => {
          if (!listBusinessWarehouses(db, s.businessId).some((w) => w.id === String(warehouseId))) {
            throw new HttpServiceError(404, 'انبار انتخاب‌شده در این کسب‌وکار یافت نشد.');
          }
          assertActorPermission(db, s, 'inventory.movement.create', { warehouseId: String(warehouseId) });
          const prod = db
            .prepare('SELECT id, name, stock_qty, cost_price_rial, kind FROM products WHERE id = ? AND business_id = ?')
            .get(String(productId), s.businessId) as
            | { id: string; name: string; stock_qty: number; cost_price_rial: number; kind: string }
            | undefined;
          if (!prod) {
            throw new HttpServiceError(404, 'کالا یافت نشد.');
          }
          assertKeepsStock(prod);

          const nowIso = new Date().toISOString();
          const unitCost =
            Number.isSafeInteger(Number(costPriceRial)) && Number(costPriceRial) >= 0
              ? Number(costPriceRial)
              : prod.cost_price_rial;
          const batchObj: ProductBatch = {
            id: `bat_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            businessId: s.businessId,
            productId: prod.id,
            warehouseId: String(warehouseId),
            lotNumber: String(lotNumber).trim(),
            mfgDateIso: String(mfgDateIso || todayIsoDate()),
            expiryDateIso: String(expiryDateIso),
            qtyOnHand: qtyInt,
            costPriceRial: unitCost,
            supplierId: supplierId ? String(supplierId) : undefined,
            recallStatus: 'active',
            createdAt: nowIso,
          };

          db.prepare(
            `INSERT INTO product_batches (id, business_id, product_id, warehouse_id, lot_number, mfg_date_iso, expiry_date_iso, qty_on_hand, cost_price_rial, supplier_id, recall_status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`
          ).run(
            batchObj.id,
            batchObj.businessId,
            batchObj.productId,
            batchObj.warehouseId,
            batchObj.lotNumber,
            batchObj.mfgDateIso,
            batchObj.expiryDateIso,
            batchObj.qtyOnHand,
            batchObj.costPriceRial,
            batchObj.supplierId ?? null,
            batchObj.createdAt
          );

          db.prepare(
            `INSERT INTO stock_valuation_layers (
              id, business_id, product_id, warehouse_id, batch_id, source_type, source_id,
              unit_cost_rial, initial_qty, remaining_qty, acquired_date_iso, created_at
            ) VALUES (?, ?, ?, ?, ?, 'purchase', ?, ?, ?, ?, ?, ?)`
          ).run(
            `svl_bat_${batchObj.id}`,
            s.businessId,
            prod.id,
            batchObj.warehouseId,
            batchObj.id,
            batchObj.id,
            unitCost,
            qtyInt,
            qtyInt,
            todayIsoDate(),
            nowIso
          );

          const layerStats = db
            .prepare(
              'SELECT COALESCE(SUM(remaining_qty), 0) as qty, COALESCE(SUM(remaining_qty * unit_cost_rial), 0) as val FROM stock_valuation_layers WHERE business_id = ? AND product_id = ? AND remaining_qty > 0'
            )
            .get(s.businessId, prod.id) as { qty: number; val: number };
          const nextCostPrice = layerStats.qty > 0 ? roundHalfUp(layerStats.val, layerStats.qty) : unitCost;

          db.prepare(
            'UPDATE products SET stock_qty = stock_qty + ?, cost_price_rial = ?, track_batches = 1, updated_at = ? WHERE id = ? AND business_id = ?'
          ).run(qtyInt, nextCostPrice, nowIso, prod.id, s.businessId);
          postStockValueJournalTx(
            db,
            { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
            {
              valueDeltaRial: qtyInt * unitCost,
              counterAccount: '3100',
              referenceType: 'opening',
              referenceId: batchObj.id,
              description: `ورود بچ ${batchObj.lotNumber} کالای «${prod.name}» بدون فاکتور خرید`,
              dateIso: todayIsoDate(),
            }
          );

          db.prepare(
            `INSERT INTO inventory_movements (id, business_id, product_id, warehouse_id, batch_id, movement_type, qty_delta, unit_cost_rial, reference_type, reference_id, notes, created_by, created_at)
             VALUES (?, ?, ?, ?, ?, 'purchase_receipt', ?, ?, 'batch_receipt', ?, ?, ?, ?)`
          ).run(
            `mov_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            s.businessId,
            prod.id,
            batchObj.warehouseId,
            batchObj.id,
            qtyInt,
            unitCost,
            batchObj.id,
            `ثبت رسید بچ ${batchObj.lotNumber}`,
            s.userId,
            nowIso
          );

          insertAuditLogRow(db, {
            businessId: s.businessId,
            userId: s.userId,
            userName: s.name,
            userRole: s.role,
            action: 'ورود بچ کالا به انبار',
            targetType: 'batch',
            targetId: batchObj.id,
            summary: `ورود ${qtyInt} واحد ${prod.name} (لات ${batchObj.lotNumber})`,
            afterJson: JSON.stringify(batchObj),
          });

          return batchObj;
        });

        res.json({ batch });
      } catch (err) {
        if (err instanceof HttpServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در ثبت بچ کالا.' });
      }
    }
  );

  app.post(
    '/api/inventory/transfer',
    requireAuth,
    requireRole(['owner', 'warehouse', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { productId, fromWarehouseId, toWarehouseId, qty, notes = '' } = req.body ?? {};
      const qtyInt = Number(qty);
      if (!productId || !fromWarehouseId || !toWarehouseId || fromWarehouseId === toWarehouseId || !Number.isSafeInteger(qtyInt) || qtyInt <= 0) {
        res.status(400).json({ error: 'انبار مبدأ، مقصد، کالا و تعداد معتبر لازم است.' });
        return;
      }

      try {
        const result = transferStockTx(db, { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role }, {
          productId: String(productId),
          fromWarehouseId: String(fromWarehouseId),
          toWarehouseId: String(toWarehouseId),
          qty: qtyInt,
          notes: String(notes),
        });
        res.json(result);
      } catch (err) {
        if (err instanceof HttpServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در انتقال بین انبارها.' });
      }
    }
  );

  app.post(
    '/api/inventory/batches/:id/recall',
    requireAuth,
    requireRole(['owner', 'warehouse', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { status = 'recalled', reason = 'فراخوان کیفی / قرنطینه' } = req.body ?? {};
      const nextStatus = status === 'active' || status === 'quarantined' ? status : 'recalled';
      try {
        res.json(recallBatchTx(db, { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role }, String(req.params.id), nextStatus, String(reason)));
      } catch (err) {
        if (err instanceof HttpServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در ثبت فراخوان بچ.' });
      }
    }
  );

  // 6. Institutional Contracts (Medical Hospitals / Clinics / Enterprise Buyers)
  app.post(
    '/api/contracts',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { partyId, title, discountBps = 0, paymentTermsDays = 30, startDateIso, endDateIso, notes = '' } = req.body ?? {};
      const party = db
        .prepare('SELECT id, name FROM parties WHERE id = ? AND business_id = ?')
        .get(String(partyId), s.businessId) as { id: string; name: string } | undefined;
      if (!party || !title) {
        res.status(400).json({ error: 'طرف‌حساب و عنوان قرارداد الزامی است.' });
        return;
      }

      const contract: InstitutionalContract = {
        id: `ctr_${Date.now()}`,
        businessId: s.businessId,
        partyId: party.id,
        partyName: party.name,
        title: String(title).trim(),
        discountBps: Math.max(0, Math.min(5000, Number(discountBps) || 0)),
        paymentTermsDays: Math.max(0, Number(paymentTermsDays) || 30),
        startDateIso: String(startDateIso || todayIsoDate()),
        endDateIso: String(endDateIso || todayIsoDate()),
        status: 'active',
        notes: String(notes),
        createdAt: new Date().toISOString(),
      };

      db.prepare(
        `INSERT INTO institutional_contracts (id, business_id, party_id, party_name, title, discount_bps, payment_terms_days, start_date_iso, end_date_iso, status, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`
      ).run(
        contract.id,
        contract.businessId,
        contract.partyId,
        contract.partyName,
        contract.title,
        contract.discountBps,
        contract.paymentTermsDays,
        contract.startDateIso,
        contract.endDateIso,
        contract.notes ?? '',
        contract.createdAt
      );

      db.prepare(
        'UPDATE parties SET pricing_tier = ?, contract_discount_bps = ? WHERE id = ? AND business_id = ?'
      ).run('institutional', contract.discountBps, party.id, s.businessId);

      appendAuditLog({
        businessId: s.businessId,
        userId: s.userId,
        userName: s.name,
        userRole: s.role,
        action: 'ثبت قرارداد سازمانی',
        targetType: 'contract',
        targetId: contract.id,
        summary: `قرارداد «${contract.title}» با ${party.name}`,
      });

      res.json({ contract });
    }
  );

  // 7. Convert Quotation / Proforma / Order to Confirmed Invoice (Atomic + Idempotent + FEFO + COGS)
  app.post(
    '/api/invoices/:id/convert',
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
            body: convertDocumentToInvoiceTx(db, {
              actor: { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
              sourceInvoiceId: String(req.params.id),
            }),
          }),
        });
        res.status(result.statusCode).json(result.body);
      } catch (err) {
        if (err instanceof HttpServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در تبدیل پیش‌فاکتور.' });
      }
    }
  );

  // 8. Manual Balanced Double-Entry Journal Entry (Accountant / Owner Pro Mode)
  app.post(
    '/api/journal/manual',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const biz = getBusinessById(s.businessId);
      if (!biz) {
        res.status(404).json({ error: 'کسب‌وکار یافت نشد.' });
        return;
      }

      const { dateIso = todayIsoDate(), description, lines } = req.body ?? {};
      if (!description || String(description).trim().length < 3) {
        res.status(400).json({ error: 'شرح سند حسابداری الزامی است.' });
        return;
      }
      if (!Array.isArray(lines) || lines.length < 2) {
        res.status(400).json({ error: 'سند حسابداری باید حداقل دو ردیف بدهکار و بستانکار داشته باشد.' });
        return;
      }

      try {
        const entry = createManualJournalTx(db, { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role }, {
          dateIso: String(dateIso),
          description: String(description).trim(),
          lines,
          lockedUntilIso: biz.settings.lockedUntilIso,
        });
        res.json({ entry });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در ثبت سند حسابداری.' });
      }
    }
  );

  // Cheque payments posted by older versions without a cheque record, and recording their cheque
  app.get('/api/checks/missing', requireAuth, requireRole(['owner', 'accountant']), (req: AuthenticatedRequest, res) => {
    res.json({ missing: findChequePaymentsWithoutCheque(db, req.session!.businessId) });
  });

  app.post(
    '/api/checks/missing',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { documentType, documentId, cheque } = req.body ?? {};
      try {
        const result = executeIdempotentMutation(db, {
          businessId: s.businessId,
          idempotencyKey: req.header('Idempotency-Key') || (req.body?.idempotencyKey as string | undefined),
          method: req.method,
          path: req.path,
          execute: () => ({
            statusCode: 201,
            body: registerMissingChequeTx(
              db,
              { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
              {
                documentType: documentType === 'settlement' ? 'settlement' : 'invoice',
                documentId: String(documentId ?? ''),
                cheque: cheque ?? {},
              }
            ),
          }),
        });
        res.status(result.statusCode).json(result.body);
      } catch (err) {
        const status = err instanceof HttpServiceError ? err.statusCode : 400;
        res.status(status).json({ error: err instanceof Error ? err.message : 'خطا در ثبت چک.' });
      }
    }
  );

  // Stock value against account 1200, and the owner-confirmed correction of what older versions left out
  app.get('/api/accounting/inventory-position', requireAuth, requireRole(['owner', 'accountant']), (req: AuthenticatedRequest, res) => {
    res.json(computeInventoryLedgerPosition(db, req.session!.businessId));
  });

  app.post(
    '/api/accounting/inventory-correction',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const expectedGapRial = Number(req.body?.expectedGapRial);
      if (!Number.isSafeInteger(expectedGapRial)) {
        res.status(400).json({ error: 'مبلغ اختلافی را که تأیید می‌کنید ارسال کنید.' });
        return;
      }
      try {
        const result = executeIdempotentMutation(db, {
          businessId: s.businessId,
          idempotencyKey: req.header('Idempotency-Key') || (req.body?.idempotencyKey as string | undefined),
          method: req.method,
          path: req.path,
          execute: () => ({
            statusCode: 201,
            body: postInventoryLedgerCorrectionTx(
              db,
              { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role },
              { expectedGapRial }
            ),
          }),
        });
        res.status(result.statusCode).json(result.body);
      } catch (err) {
        const status = err instanceof HttpServiceError ? err.statusCode : 400;
        res.status(status).json({ error: err instanceof Error ? err.message : 'خطا در ثبت سند اصلاحی.' });
      }
    }
  );

  // 9. Payment Promises Tracking
  app.post(
    '/api/checks/promises',
    requireAuth,
    requireRole(['owner', 'accountant', 'salesperson']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { partyId, checkId, promisedDateIso = todayIsoDate(), amountRial, notes = '' } = req.body ?? {};
      const party = db
        .prepare('SELECT id, name FROM parties WHERE id = ? AND business_id = ?')
        .get(String(partyId), s.businessId) as { id: string; name: string } | undefined;
      if (!party) {
        res.status(400).json({ error: 'طرف‌حساب انتخاب‌شده یافت نشد.' });
        return;
      }
      const amt = Number(amountRial);
      if (!Number.isSafeInteger(amt) || amt <= 0) {
        res.status(400).json({ error: 'مبلغ قول پرداخت باید عدد صحیح مثبت (ریال) باشد.' });
        return;
      }

      const promise: PaymentPromise = {
        id: `prm_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        businessId: s.businessId,
        partyId: party.id,
        partyName: party.name,
        checkId: checkId ? String(checkId) : undefined,
        promisedDateIso: String(promisedDateIso),
        amountRial: amt,
        status: 'open',
        notes: String(notes).trim(),
        createdAt: new Date().toISOString(),
      };

      db.prepare(
        `INSERT INTO payment_promises (id, business_id, party_id, party_name, check_id, promised_date_iso, amount_rial, status, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`
      ).run(
        promise.id,
        promise.businessId,
        promise.partyId,
        promise.partyName,
        promise.checkId ?? null,
        promise.promisedDateIso,
        promise.amountRial,
        promise.notes ?? '',
        promise.createdAt
      );

      appendAuditLog({
        businessId: s.businessId,
        userId: s.userId,
        userName: s.name,
        userRole: s.role,
        action: 'ثبت قول پرداخت',
        targetType: 'promise',
        targetId: promise.id,
        summary: `قول پرداخت ${party.name} به مبلغ ${formatToman(amt)} تا ${promise.promisedDateIso}`,
      });

      res.json({ promise });
    }
  );

  app.post(
    '/api/checks/promises/:id/status',
    requireAuth,
    requireRole(['owner', 'accountant', 'salesperson']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { status } = req.body ?? {};
      const nextStatus: PaymentPromise['status'] =
        status === 'kept' ? 'kept' : status === 'broken' ? 'broken' : 'open';
      const existing = db
        .prepare('SELECT id, party_name FROM payment_promises WHERE id = ? AND business_id = ?')
        .get(String(req.params.id), s.businessId) as { id: string; party_name: string } | undefined;
      if (!existing) {
        res.status(404).json({ error: 'قول پرداخت یافت نشد.' });
        return;
      }

      db.prepare('UPDATE payment_promises SET status = ? WHERE id = ? AND business_id = ?').run(
        nextStatus,
        existing.id,
        s.businessId
      );

      appendAuditLog({
        businessId: s.businessId,
        userId: s.userId,
        userName: s.name,
        userRole: s.role,
        action: 'به‌روزرسانی قول پرداخت',
        targetType: 'promise',
        targetId: existing.id,
        summary: `تغییر وضعیت قول پرداخت ${existing.party_name} به ${nextStatus}`,
      });

      res.json({ ok: true, status: nextStatus });
    }
  );

  // 10. Mobile Stocktake / Cycle Count
  app.post(
    '/api/inventory/stocktake',
    requireAuth,
    requireRole(['owner', 'warehouse', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { warehouseId, counts, notes = 'انبارگردانی دوره‌ای' } = req.body ?? {};
      if (!Array.isArray(counts) || counts.length === 0) {
        res.status(400).json({ error: 'حداقل یک ردیف شمارش ارسال کنید.' });
        return;
      }

      try {
        const { updatedItems } = stocktakeTx(db, { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role }, { warehouseId, counts, notes: String(notes) });
        res.json({ ok: true, updatedItems });
      } catch (err) {
        if (err instanceof HttpServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(400).json({ error: err instanceof Error ? err.message : 'خطا در ثبت انبارگردانی.' });
      }
    }
  );

  // 11. Controlled Duplicate Party Merge (Atomic SQLite Transaction)
  app.post(
    '/api/parties/merge',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { primaryPartyId, duplicatePartyId } = req.body ?? {};
      if (!primaryPartyId || !duplicatePartyId || primaryPartyId === duplicatePartyId) {
        res.status(400).json({ error: 'دو طرف‌حساب متفاوت برای ادغام انتخاب کنید.' });
        return;
      }

      const primary = db
        .prepare('SELECT id, name FROM parties WHERE id = ? AND business_id = ?')
        .get(String(primaryPartyId), s.businessId) as { id: string; name: string } | undefined;
      const duplicate = db
        .prepare('SELECT id, name FROM parties WHERE id = ? AND business_id = ?')
        .get(String(duplicatePartyId), s.businessId) as { id: string; name: string } | undefined;

      if (!primary || !duplicate) {
        res.status(404).json({ error: 'یکی از طرف‌حساب‌ها یافت نشد.' });
        return;
      }

      try {
        mergePartiesTx(db, { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role }, primary, duplicate);
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'خطا در ادغام طرف‌حساب.' });
        return;
      }

      res.json({ ok: true, primaryPartyId: primary.id });
    }
  );

  // 12. HR & Payroll (Optional Module)
  app.post(
    '/api/hr/employees',
    requireAuth,
    requirePermission('hr.employee.manage'),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { fullName, roleTitle = 'کارمند', phone = '', baseSalaryRial, advancesRial = 0, hireDateIso = todayIsoDate() } =
        req.body ?? {};
      if (!fullName || String(fullName).trim().length < 2) {
        res.status(400).json({ error: 'نام و نام خانوادگی همکار الزامی است.' });
        return;
      }
      const salary = Number(baseSalaryRial);
      const advances = Number(advancesRial) || 0;
      if (!Number.isSafeInteger(salary) || salary < 0 || !Number.isSafeInteger(advances) || advances < 0) {
        res.status(400).json({ error: 'مبلغ حقوق و مساعده باید عدد صحیح نامنفی (ریال) باشد.' });
        return;
      }

      const emp: EmployeeRecord = {
        id: `emp_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        businessId: s.businessId,
        fullName: String(fullName).trim(),
        roleTitle: String(roleTitle).trim(),
        phone: String(phone).trim(),
        baseSalaryRial: salary,
        advancesRial: advances,
        hireDateIso: String(hireDateIso),
        status: 'active',
        createdAt: new Date().toISOString(),
      };

      db.prepare(
        `INSERT INTO employees (id, business_id, full_name, role_title, phone, base_salary_rial, advances_rial, hire_date_iso, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`
      ).run(
        emp.id,
        emp.businessId,
        emp.fullName,
        emp.roleTitle,
        emp.phone,
        emp.baseSalaryRial,
        emp.advancesRial,
        emp.hireDateIso,
        emp.createdAt
      );

      appendAuditLog({
        businessId: s.businessId,
        userId: s.userId,
        userName: s.name,
        userRole: s.role,
        action: 'ثبت پرونده همکار',
        targetType: 'employee',
        targetId: emp.id,
        summary: `افزودن ${emp.fullName} (${emp.roleTitle})`,
      });

      res.json({ employee: emp });
    }
  );

  app.post(
    '/api/hr/payslip-preview',
    requireAuth,
    requirePermission('hr.payroll.read'),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { employeeId, overtimeRial = 0, bonusRial = 0, deductionRial = 0, applyInsurance7Pct = true } =
        req.body ?? {};

      const emp = db
        .prepare('SELECT * FROM employees WHERE id = ? AND business_id = ?')
        .get(String(employeeId), s.businessId) as
        | {
            id: string;
            full_name: string;
            role_title: string;
            base_salary_rial: number;
            advances_rial: number;
          }
        | undefined;
      if (!emp) {
        res.status(404).json({ error: 'پرونده همکار یافت نشد.' });
        return;
      }

      const overtime = Math.max(0, Math.round(Number(overtimeRial) || 0));
      const bonus = Math.max(0, Math.round(Number(bonusRial) || 0));
      const deduction = Math.max(0, Math.round(Number(deductionRial) || 0));
      const grossRial = emp.base_salary_rial + overtime + bonus;
      const insuranceEmployeeRial = applyInsurance7Pct ? Math.round(emp.base_salary_rial * 0.07) : 0;
      const totalDeductionsRial = insuranceEmployeeRial + emp.advances_rial + deduction;
      const netPayableRial = Math.max(0, grossRial - totalDeductionsRial);

      res.json({
        preview: {
          employeeId: emp.id,
          fullName: emp.full_name,
          roleTitle: emp.role_title,
          baseSalaryRial: emp.base_salary_rial,
          overtimeRial: overtime,
          bonusRial: bonus,
          grossRial,
          insuranceEmployeeRial,
          advancesRial: emp.advances_rial,
          otherDeductionRial: deduction,
          netPayableRial,
          disclaimerFa:
            'این پیش‌نویس بر اساس فرمول پایه محاسبه شده و پیش از پرداخت نهایی باید با ضوابط بیمه تأمین اجتماعی و مالیات حقوق بررسی شود.',
        },
      });
    }
  );

  // 13. Fixed Assets & Loan Obligations
  app.post(
    '/api/assets',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const {
        assetCode,
        name,
        category = 'تجهیزات',
        purchaseDateIso = todayIsoDate(),
        purchaseCostRial,
        usefulLifeMonths = 60,
        salvageValueRial = 0,
      } = req.body ?? {};
      if (!name || String(name).trim().length < 2) {
        res.status(400).json({ error: 'نام دارایی ثابت الزامی است.' });
        return;
      }
      const cost = Number(purchaseCostRial);
      const life = Number(usefulLifeMonths);
      const salvage = Number(salvageValueRial) || 0;
      if (!Number.isSafeInteger(cost) || cost <= 0 || !Number.isSafeInteger(life) || life <= 0 || salvage < 0 || salvage > cost) {
        res.status(400).json({ error: 'بهای تمام‌شده، عمر مفید (ماه) و ارزش اسقاط معتبر وارد کنید.' });
        return;
      }

      const countRow = db
        .prepare('SELECT COUNT(*) as c FROM fixed_assets WHERE business_id = ?')
        .get(s.businessId) as { c: number };

      const asset: FixedAssetRecord = {
        id: `ast_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        businessId: s.businessId,
        assetCode: String(assetCode || `AST-${101 + countRow.c}`).trim(),
        name: String(name).trim(),
        category: String(category).trim(),
        purchaseDateIso: String(purchaseDateIso),
        purchaseCostRial: cost,
        usefulLifeMonths: life,
        salvageValueRial: salvage,
        status: 'active',
        createdAt: new Date().toISOString(),
      };

      db.prepare(
        `INSERT INTO fixed_assets (id, business_id, asset_code, name, category, purchase_date_iso, purchase_cost_rial, useful_life_months, salvage_value_rial, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`
      ).run(
        asset.id,
        asset.businessId,
        asset.assetCode,
        asset.name,
        asset.category,
        asset.purchaseDateIso,
        asset.purchaseCostRial,
        asset.usefulLifeMonths,
        asset.salvageValueRial,
        asset.createdAt
      );

      appendAuditLog({
        businessId: s.businessId,
        userId: s.userId,
        userName: s.name,
        userRole: s.role,
        action: 'ثبت دارایی ثابت',
        targetType: 'fixed_asset',
        targetId: asset.id,
        summary: `ثبت دارایی «${asset.name}» (${asset.assetCode}) به مبلغ ${formatToman(asset.purchaseCostRial)}`,
      });

      res.json({ asset });
    }
  );

  app.post(
    '/api/loans',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const {
        lenderName,
        principalRial,
        monthlyInstallmentRial,
        remainingInstallments,
        nextDueDateIso = todayIsoDate(),
        notes = '',
      } = req.body ?? {};
      if (!lenderName || String(lenderName).trim().length < 2) {
        res.status(400).json({ error: 'نام بانک یا وام‌دهنده الزامی است.' });
        return;
      }
      const principal = Number(principalRial);
      const installment = Number(monthlyInstallmentRial);
      const rem = Number(remainingInstallments);
      if (
        !Number.isSafeInteger(principal) ||
        principal <= 0 ||
        !Number.isSafeInteger(installment) ||
        installment <= 0 ||
        !Number.isSafeInteger(rem) ||
        rem <= 0
      ) {
        res.status(400).json({ error: 'اصل وام، مبلغ قسط و تعداد اقساط باقی‌مانده باید عدد صحیح مثبت باشند.' });
        return;
      }

      const loan: LoanObligation = {
        id: `lon_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        businessId: s.businessId,
        lenderName: String(lenderName).trim(),
        principalRial: principal,
        monthlyInstallmentRial: installment,
        remainingInstallments: rem,
        nextDueDateIso: String(nextDueDateIso),
        notes: String(notes).trim(),
        createdAt: new Date().toISOString(),
      };

      db.prepare(
        `INSERT INTO loans_obligations (id, business_id, lender_name, principal_rial, monthly_installment_rial, remaining_installments, next_due_date_iso, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        loan.id,
        loan.businessId,
        loan.lenderName,
        loan.principalRial,
        loan.monthlyInstallmentRial,
        loan.remainingInstallments,
        loan.nextDueDateIso,
        loan.notes ?? '',
        loan.createdAt
      );

      appendAuditLog({
        businessId: s.businessId,
        userId: s.userId,
        userName: s.name,
        userRole: s.role,
        action: 'ثبت تسهیلات و قسط',
        targetType: 'loan',
        targetId: loan.id,
        summary: `ثبت تسهیلات «${loan.lenderName}» (${loan.remainingInstallments} قسط ${formatToman(loan.monthlyInstallmentRial)})`,
      });

      res.json({ loan });
    }
  );

  // 14. Audio Morning Briefing TTS (Gemini 3.8 Flash Lite TTS with graceful fallback signal)
  app.post('/api/ai/tts', requireAuth, aiAgentLimiter, async (req: AuthenticatedRequest, res) => {
    const { text, lang } = req.body ?? {};
    if (!text || String(text).trim().length < 2) {
      res.status(400).json({ error: 'متنی برای خواندن ارسال نشده است.' });
      return;
    }
    const session = req.session!;
    const speechSources = aiSourcesFor(db, { businessId: session.businessId, userId: session.userId }).filter(canSpeak);
    if (!isGeminiConfigured() && speechSources.length === 0) {
      res.json({ fallbackToBrowser: true, reason: 'سرویس گفتار سرور در دسترس نیست' });
      return;
    }
    try {
      const audioBase64 = await speakForOwner(String(text), lang === 'en' ? 'en' : 'fa', speechSources);
      if (!audioBase64) {
        res.json({ fallbackToBrowser: true });
        return;
      }
      res.json({
        audioDataUrl: `data:audio/wav;base64,${audioBase64}`,
        provider: speechSources[0] ? `${speechSources[0].label}` : 'gemini-3.8-flash-lite-tts',
      });
    } catch {
      res.json({ fallbackToBrowser: true });
    }
  });

  // 15. Read-Only External Accountant Share Links (Create, List, Revoke, Public View)
  const sharePublicLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 40,
    message: 'تعداد درخواست‌های لینک گزارش حسابدار بیش از حد مجاز است.',
    db,
    bucketPrefix: 'share_public',
  });

  app.get(
    '/api/accountant/shares',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const rows = db
        .prepare(
          'SELECT id, token, label, expires_at, revoked, created_at FROM accountant_shares WHERE business_id = ? ORDER BY created_at DESC'
        )
        .all(s.businessId) as Array<{
        id: string;
        token: string;
        label: string;
        expires_at: string;
        revoked: number;
        created_at: string;
      }>;
      res.json({
        shares: rows.map((r) => ({
          id: r.id,
          token: r.token,
          label: r.label,
          expiresAt: r.expires_at,
          revoked: r.revoked === 1,
          createdAt: r.created_at,
        })),
      });
    }
  );

  app.post(
    '/api/accountant/shares',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const { label = 'لینک گزارش برای حسابدار رسمی', expiresInDays = 30 } = req.body ?? {};
      const days = Math.max(1, Math.min(90, Number(expiresInDays) || 30));
      const expiresAt = addDaysIso(todayIsoDate(), days);
      const id = `shr_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
      const token = crypto.randomBytes(24).toString('hex');
      const createdAt = new Date().toISOString();

      db.prepare(
        `INSERT INTO accountant_shares (id, token, business_id, label, expires_at, revoked, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?)`
      ).run(id, token, s.businessId, String(label).trim().slice(0, 80) || 'گزارش حسابدار', expiresAt, s.userId, createdAt);

      appendAuditLog({
        businessId: s.businessId,
        userId: s.userId,
        userName: s.name,
        userRole: s.role,
        action: 'ایجاد لینک اشتراک حسابدار',
        targetType: 'accountant_share',
        targetId: id,
        summary: `ایجاد لینک فقط‌خواندنی برای حسابدار (${String(label).trim()}) تا ${expiresAt}`,
      });

      res.json({
        share: {
          id,
          token,
          label: String(label).trim(),
          expiresAt,
          revoked: false,
          createdAt,
        },
      });
    }
  );

  app.delete(
    '/api/accountant/shares/:id',
    requireAuth,
    requireRole(['owner', 'accountant']),
    (req: AuthenticatedRequest, res) => {
      const s = req.session!;
      const existing = db
        .prepare('SELECT id, label FROM accountant_shares WHERE id = ? AND business_id = ?')
        .get(String(req.params.id), s.businessId) as { id: string; label: string } | undefined;
      if (!existing) {
        res.status(404).json({ error: 'لینک اشتراک یافت نشد.' });
        return;
      }
      db.prepare('UPDATE accountant_shares SET revoked = 1 WHERE id = ? AND business_id = ?').run(
        existing.id,
        s.businessId
      );
      appendAuditLog({
        businessId: s.businessId,
        userId: s.userId,
        userName: s.name,
        userRole: s.role,
        action: 'لغو لینک اشتراک حسابدار',
        targetType: 'accountant_share',
        targetId: existing.id,
        summary: `لغو دسترسی لینک «${existing.label}»`,
      });
      res.json({ ok: true });
    }
  );

  // Public Read-Only Shared Financial Report (no user credentials or private PII exposed)
  app.get('/api/accountant/shared/:token', sharePublicLimiter, (req, res) => {
    const token = String(req.params.token || '').trim();
    if (!token || token.length < 16) {
      res.status(404).json({ error: 'لینک گزارش نامعتبر است.' });
      return;
    }
    const share = db
      .prepare('SELECT * FROM accountant_shares WHERE token = ?')
      .get(token) as
      | {
          id: string;
          business_id: string;
          label: string;
          expires_at: string;
          revoked: number;
          created_at: string;
        }
      | undefined;

    if (!share) {
      res.status(404).json({ error: 'لینک گزارش یافت نشد.' });
      return;
    }
    if (share.revoked === 1) {
      res.status(410).json({ error: 'این لینک توسط مالک کسب‌وکار لغو شده است.' });
      return;
    }
    if (share.expires_at < todayIsoDate()) {
      res.status(410).json({ error: 'مهلت اعتبار این لینک به پایان رسیده است.' });
      return;
    }

    const payload = buildSharedAccountantReport(db, token, share, todayIsoDate());
    if (!payload) {
      res.status(404).json({ error: 'کسب‌وکار یافت نشد.' });
      return;
    }
    res.json(payload);
  });
}
