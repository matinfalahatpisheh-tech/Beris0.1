import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildHomeDataBundle } from '../../services/homeAggregation.ts';
import type { RoleId } from '../../engine/osContracts.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';

/**
 * Golden-output guard for buildHomeDataBundle.
 * The snapshot file was captured from the implementation BEFORE the lazy-per-role
 * refactor; every role/warehouse combination must keep producing identical output.
 */

const T = (toman: number) => toman * 10;

function invoice(over: Record<string, unknown>) {
  const total = (over.grandTotalRial as number) ?? T(1_000_000);
  return {
    businessId: 'biz_eq',
    lines: [],
    grossTotalRial: total,
    lineDiscountTotalRial: 0,
    invoiceDiscountRial: 0,
    taxableBaseRial: total,
    taxRateBps: 0,
    taxTotalRial: 0,
    grandTotalRial: total,
    paidCashRial: 0,
    paidBankRial: 0,
    paidCheckRial: 0,
    paidTotalRial: 0,
    remainingCreditRial: 0,
    paymentType: 'credit',
    createdBy: 'u_owner',
    createdAt: '2026-12-01T08:00:00.000Z',
    trace: { label: 'inv', formula: 'f', documentIds: [], details: [] },
    ...over,
  };
}

function createFixture(): WorkspaceSnapshot {
  return {
    business: {
      id: 'biz_eq',
      name: 'کسب‌وکار آزمون',
      ownerName: 'مدیر',
      tradeSegment: 'medical',
      createdAt: '2026-01-01',
      demoUnlocked: false,
      settings: {
        enableMoadianPrep: false,
        defaultTaxRateBps: 1000,
        lockedUntilIso: null,
        currencyDisplay: 'toman',
        language: 'fa',
        uiMode: 'pro',
        enabledModules: ['medical_supplies'],
      },
    },
    businesses: [],
    users: [
      { id: 'u_owner', businessId: 'biz_eq', name: 'مدیر', phoneOrEmail: '1', role: 'owner', createdAt: '2026-01-01' },
    ],
    parties: [
      { id: 'p_1', businessId: 'biz_eq', name: 'کلینیک نور', type: 'customer', phone: '1', creditLimitRial: T(50_000_000), createdAt: '2026-01-01' },
      { id: 'p_2', businessId: 'biz_eq', name: 'پخش مهر', type: 'supplier', phone: '2', creditLimitRial: 0, createdAt: '2026-01-01' },
      { id: 'p_3', businessId: 'biz_eq', name: 'داروخانه سینا', type: 'customer', phone: '3', creditLimitRial: 0, createdAt: '2026-01-01' },
    ],
    products: [
      { id: 'prd_1', businessId: 'biz_eq', sku: 'SKU-1', name: 'سرنگ', unit: 'بسته', unitPriceRial: T(200_000), costPriceRial: T(120_000), stockQty: 0, minStockThreshold: 10 },
      { id: 'prd_2', businessId: 'biz_eq', sku: 'SKU-2', name: 'دستکش', unit: 'جعبه', unitPriceRial: T(150_000), costPriceRial: T(100_000), stockQty: 50, minStockThreshold: 10 },
      { id: 'prd_3', businessId: 'biz_eq', sku: 'SKU-3', name: 'گاز', unit: 'بسته', unitPriceRial: T(50_000), costPriceRial: T(30_000), stockQty: 4, minStockThreshold: 5, reorderPoint: 8 },
    ],
    warehouses: [
      { id: 'wh_1', businessId: 'biz_eq', name: 'انبار مرکزی', code: 'MAIN', location: 'تهران', isDefault: true, createdAt: '2026-01-01' },
      { id: 'wh_2', businessId: 'biz_eq', name: 'انبار شعبه', code: 'BR', location: 'کرج', isDefault: false, createdAt: '2026-01-01' },
    ],
    batches: [
      { id: 'b_1', businessId: 'biz_eq', productId: 'prd_2', warehouseId: 'wh_1', lotNumber: 'L-1', mfgDateIso: '2026-01-01', expiryDateIso: '2027-01-05', qtyOnHand: 20, costPriceRial: T(100_000), recallStatus: 'active', createdAt: '2026-01-01' },
      { id: 'b_2', businessId: 'biz_eq', productId: 'prd_2', warehouseId: 'wh_2', lotNumber: 'L-2', mfgDateIso: '2026-01-01', expiryDateIso: '2027-01-30', qtyOnHand: 5, costPriceRial: T(100_000), recallStatus: 'quarantined', createdAt: '2026-01-01' },
      { id: 'b_3', businessId: 'biz_eq', productId: 'prd_1', warehouseId: 'wh_1', lotNumber: 'L-3', mfgDateIso: '2026-01-01', expiryDateIso: '2026-12-25', qtyOnHand: 3, costPriceRial: T(120_000), recallStatus: 'recalled', createdAt: '2026-01-01' },
      { id: 'b_4', businessId: 'biz_eq', productId: 'prd_3', warehouseId: 'wh_2', lotNumber: 'L-4', mfgDateIso: '2026-01-01', expiryDateIso: '2026-12-29', qtyOnHand: 9, costPriceRial: T(30_000), recallStatus: 'active', createdAt: '2026-01-01' },
    ],
    inventoryMovements: [],
    contracts: [],
    invoices: [
      invoice({ id: 'inv_d1', number: 'INV-101', type: 'sale', status: 'draft', partyId: 'p_1', partyName: 'کلینیک نور', issueDateIso: '2026-12-19', dueDateIso: '2026-12-25', warehouseId: 'wh_1', grandTotalRial: T(2_000_000), remainingCreditRial: T(2_000_000), lines: [{ productId: 'prd_2', description: 'دستکش', qty: 4, unit: 'جعبه', unitPriceRial: T(500_000), discountRial: 0, grossRial: T(2_000_000), netRial: T(2_000_000) }] }),
      invoice({ id: 'inv_s1', number: 'INV-102', type: 'sale', status: 'confirmed', partyId: 'p_1', partyName: 'کلینیک نور', issueDateIso: '2026-11-01', dueDateIso: '2026-11-10', warehouseId: 'wh_1', grandTotalRial: T(3_000_000), remainingCreditRial: T(3_000_000) }),
      invoice({ id: 'inv_s2', number: 'INV-103', type: 'sale', status: 'confirmed', partyId: 'p_3', partyName: 'داروخانه سینا', issueDateIso: '2026-12-10', dueDateIso: '2027-01-10', warehouseId: 'wh_2', grandTotalRial: T(1_500_000), remainingCreditRial: T(500_000) }),
      invoice({ id: 'inv_s3', number: 'INV-104', type: 'sale', status: 'confirmed', partyId: 'p_3', partyName: 'داروخانه سینا', issueDateIso: '2026-10-25', dueDateIso: '2026-10-25', grandTotalRial: T(900_000), remainingCreditRial: 0 }),
      invoice({ id: 'inv_p1', number: 'INV-201', type: 'purchase', status: 'confirmed', partyId: 'p_2', partyName: 'پخش مهر', issueDateIso: '2026-12-05', dueDateIso: '2027-01-05', warehouseId: 'wh_1', grandTotalRial: T(1_500_000), lines: [{ productId: 'prd_2', description: 'دستکش', qty: 10, unit: 'جعبه', unitPriceRial: T(150_000), discountRial: 0, grossRial: T(1_500_000), netRial: T(1_500_000) }] }),
      invoice({ id: 'inv_p2', number: 'INV-202', type: 'purchase', status: 'confirmed', partyId: 'p_2', partyName: 'پخش مهر', issueDateIso: '2026-12-05', dueDateIso: '2027-01-05', warehouseId: 'wh_1', grandTotalRial: T(1_500_000) }),
      invoice({ id: 'inv_p3', number: 'INV-203', type: 'purchase', status: 'draft', docKind: 'order', partyId: 'p_2', partyName: 'پخش مهر', issueDateIso: '2026-12-15', dueDateIso: '2026-12-30', warehouseId: 'wh_2', grandTotalRial: T(800_000), lines: [{ productId: 'prd_3', description: 'گاز', qty: 20, unit: 'بسته', unitPriceRial: T(40_000), discountRial: 0, grossRial: T(800_000), netRial: T(800_000) }] }),
    ],
    checks: [
      { id: 'chk_b1', businessId: 'biz_eq', direction: 'receivable', partyId: 'p_1', partyName: 'کلینیک نور', sayadId: '1', serialNumber: 'S-778', bankName: 'ملت', amountRial: T(5_000_000), issueDateIso: '2026-11-01', dueDateIso: '2026-12-10', status: 'bounced', createdAt: '2026-11-01', updatedAt: '2026-12-11' },
      { id: 'chk_d1', businessId: 'biz_eq', direction: 'payable', partyId: 'p_2', partyName: 'پخش مهر', sayadId: '2', serialNumber: 'S-900', bankName: 'ملی', amountRial: T(1_000_000), issueDateIso: '2026-12-01', dueDateIso: '2026-12-20', status: 'in_flow', createdAt: '2026-12-01', updatedAt: '2026-12-01' },
      { id: 'chk_d2', businessId: 'biz_eq', direction: 'receivable', partyId: 'p_3', partyName: 'داروخانه سینا', sayadId: '3', serialNumber: 'S-901', bankName: 'ملی', amountRial: T(700_000), issueDateIso: '2026-12-01', dueDateIso: '2026-12-19', status: 'deposited', createdAt: '2026-12-01', updatedAt: '2026-12-01' },
    ],
    expenses: [],
    journalEntries: [
      { id: 'j_1', businessId: 'biz_eq', dateIso: '2026-12-01', referenceType: 'opening', referenceId: 'OPEN-1', description: 'افتتاحیه', lines: [
        { accountCode: '1020', accountName: 'بانک', debitRial: T(20_000_000), creditRial: 0 },
        { accountCode: '1010', accountName: 'صندوق', debitRial: T(2_000_000), creditRial: 0 },
        { accountCode: '3100', accountName: 'سرمایه', debitRial: 0, creditRial: T(22_000_000) },
      ], createdBy: 'u_owner', createdAt: '2026-12-01T08:00:00.000Z' },
      { id: 'j_2', businessId: 'biz_eq', dateIso: '2026-11-01', referenceType: 'invoice', referenceId: 'inv_s1', description: 'فروش نسیه', lines: [
        { accountCode: '1100', accountName: 'دریافتنی', partyId: 'p_1', debitRial: T(3_000_000), creditRial: 0 },
        { accountCode: '4100', accountName: 'فروش', debitRial: 0, creditRial: T(3_000_000) },
      ], createdBy: 'u_owner', createdAt: '2026-11-01T08:00:00.000Z' },
      { id: 'j_3', businessId: 'biz_eq', dateIso: '2026-12-05', referenceType: 'invoice', referenceId: 'inv_p1', description: 'خرید نسیه', lines: [
        { accountCode: '1300', accountName: 'موجودی', debitRial: T(1_500_000), creditRial: 0 },
        { accountCode: '2100', accountName: 'پرداختنی', partyId: 'p_2', debitRial: 0, creditRial: T(1_500_000) },
      ], createdBy: 'u_owner', createdAt: '2026-12-05T08:00:00.000Z' },
    ],
    reviewQueue: [
      { id: 'rev_1', businessId: 'biz_eq', kind: 'invoice_photo', title: 'فاکتور خرید ۴۵', invoiceType: 'purchase', partyName: 'پخش مهر', issueDateIso: '2026-12-18', dueDateIso: '2026-12-28', lines: [], fields: [], status: 'pending', createdAt: '2026-12-18T10:00:00.000Z', providerName: 'local' },
      { id: 'rev_2', businessId: 'biz_eq', kind: 'invoice_photo', title: 'فاکتور قدیمی', invoiceType: 'sale', partyName: 'کلینیک نور', issueDateIso: '2026-12-01', dueDateIso: '2026-12-01', lines: [], fields: [], status: 'approved', createdAt: '2026-12-01T10:00:00.000Z', providerName: 'local' },
    ],
    auditLogs: [
      { id: 'log_1', businessId: 'biz_eq', userId: 'u_owner', userName: 'مدیر', userRole: 'owner', action: 'تغییر سیاست حقوق', targetType: 'payroll', targetId: 'pay_1', summary: 'محرمانه', timestampIso: '2026-12-18T09:00:00.000Z' },
      { id: 'log_2', businessId: 'biz_eq', userId: 'u_owner', userName: 'مدیر', userRole: 'owner', action: 'به‌روزرسانی موجودی کالا', targetType: 'product', targetId: 'prd_1', summary: 'شمارش انبار', timestampIso: '2026-12-18T11:00:00.000Z' },
      { id: 'log_3', businessId: 'biz_eq', userId: 'u_owner', userName: 'مدیر', userRole: 'owner', action: 'ثبت فاکتور فروش', targetType: 'invoice', targetId: 'inv_s2', summary: 'فروش', timestampIso: '2026-12-18T12:00:00.000Z' },
    ],
    messages: [],
    aiMemories: [],
    automations: [],
    paymentPromises: [
      { id: 'prom_1', businessId: 'biz_eq', partyId: 'p_1', partyName: 'کلینیک نور', promisedDateIso: '2026-12-12', amountRial: T(1_000_000), status: 'open', createdAt: '2026-12-05' },
      { id: 'prom_2', businessId: 'biz_eq', partyId: 'p_3', partyName: 'داروخانه سینا', promisedDateIso: '2026-12-30', amountRial: T(400_000), status: 'broken', createdAt: '2026-12-05' },
    ],
    employees: [],
    fixedAssets: [],
    loans: [],
    userPolicies: [],
    workPods: [
      {
        id: 'pod_1',
        nameFa: 'تأمین ↔ انبار',
        memberUserIds: ['u_owner'],
        allowedKinds: ['task'],
        autoDraftForTargetRole: true,
        pinnedNotes: [],
        items: [
          { id: 'hf_1', podId: 'pod_1', kind: 'task', titleFa: 'تحویل بار', stage: 'handed_off', createdByUserId: 'u_owner', assignedToUserId: 'u_owner', trace: { sourceType: 'manual', sourceId: 's', extractedAtJalali: '۱' }, lowConfidenceFields: [], createdAtJalali: '۱', updatedAtJalali: '۱' },
          { id: 'hf_2', podId: 'pod_1', kind: 'task', titleFa: 'تمام‌شده', stage: 'posted', createdByUserId: 'u_owner', assignedToUserId: 'u_owner', trace: { sourceType: 'manual', sourceId: 's', extractedAtJalali: '۱' }, lowConfidenceFields: [], createdAtJalali: '۱', updatedAtJalali: '۱' },
        ],
      },
    ],
  } as unknown as WorkspaceSnapshot;
}

const ROLES: RoleId[] = ['admin', 'accountant', 'buyer', 'warehouse', 'sales', 'hr', 'medical_plugin', 'restricted'];
const WAREHOUSES = ['all', 'wh_1', 'wh_2'];

describe('buildHomeDataBundle output equivalence (golden snapshot)', () => {
  beforeAll(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-19T09:30:00.000Z'));
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  for (const role of ROLES) {
    for (const wh of WAREHOUSES) {
      it(`role=${role} warehouse=${wh}`, () => {
        const bundle = buildHomeDataBundle(createFixture(), role, wh, '2026-12-19');
        expect(bundle).toMatchSnapshot();
      });
    }
  }

  it('role=admin on an empty workspace', () => {
    const ws = createFixture();
    ws.journalEntries = [];
    ws.invoices = [];
    ws.checks = [];
    ws.products = [];
    ws.batches = [];
    ws.parties = [];
    expect(buildHomeDataBundle(ws, 'admin', 'all', '2026-12-19')).toMatchSnapshot();
  });
});
