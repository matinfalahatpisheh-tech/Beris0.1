import { addDaysIso, diffDaysIso, isIsoDate, toJalali } from './jalali.ts';
import {
  applyBasisPoints,
  assertIntegerRial,
  assertNonNegativeRial,
  formatToman,
} from './money.ts';
import { normalizePersianTight, toAsciiDigits, toPersianDigits } from './persian.ts';
import type {
  AccountBalanceRow,
  AccountCode,
  AgingBuckets,
  BalanceSheetSummary,
  CashFlowBucket,
  CashFlowForecast,
  CashFlowScenario,
  CashFlowStatementSummary,
  CheckBounceImpactReport,
  CheckRecord,
  CheckStatus,
  ComputedInvoice,
  ComputedInvoiceLine,
  DuplicatePartyMatch,
  ExpenseRecord,
  InvoiceInput,
  InvoiceRecord,
  JournalEntry,
  JournalLine,
  LiquiditySummary,
  MoadianPrepResult,
  Party,
  PartyBalanceSummary,
  PaymentType,
  Product,
  ProfitAndLossSummary,
  SettlementInput,
  SourceTrace,
  SupplierPriceDelta,
  ThreeWayMatchIssue,
} from './types.ts';

export const ACCOUNT_NAMES: Record<AccountCode, string> = {
  '1010': 'صندوق (نقد)',
  '1020': 'حساب بانکی',
  '1100': 'حساب‌های دریافتنی (بدهکاران)',
  '1120': 'اسناد دریافتنی (چک‌ها)',
  '1200': 'موجودی کالا',
  '1310': 'مالیات ارزش افزوده خرید (قابل تهاتر)',
  '2100': 'حساب‌های پرداختنی (بستانکاران)',
  '2120': 'اسناد پرداختنی (چک‌های صادرشده)',
  '2200': 'مالیات بر ارزش افزوده فروش',
  '3100': 'سرمایه و مانده افتتاحیه',
  '4100': 'درآمد فروش',
  '4110': 'تخفیفات و برگشت از فروش',
  '4200': 'درآمد خدمات',
  '5100': 'بهای خرید کالا',
  '5200': 'بهای تمام‌شده کالای فروش‌رفته',
  '5300': 'کسری و اضافی انبار',
  '6100': 'هزینه‌های عملیاتی',
};

/** The value of the period lock setting: a real YYYY-MM-DD date, or null for an open period. */
export function parsePeriodLock(value: unknown): string | null {
  if (value === null) return null;
  if (!isIsoDate(value)) throw new Error('تاریخ قفل دوره نامعتبر است؛ تاریخ باید به‌شکل YYYY-MM-DD باشد.');
  return value;
}

export function assertPeriodNotLocked(docDateIso: string, lockedUntilIso: string | null): void {
  // Dates are compared as text, which is only right for exact YYYY-MM-DD.
  if (!isIsoDate(docDateIso)) {
    throw new Error('تاریخ سند نامعتبر است؛ تاریخ باید به‌شکل YYYY-MM-DD باشد.');
  }
  if (!lockedUntilIso) return;
  if (!isIsoDate(lockedUntilIso)) {
    throw new Error('تاریخ قفل دوره مالی خوانا نیست؛ آن را در بخش حسابدار دوباره ثبت کنید.');
  }
  if (docDateIso <= lockedUntilIso) {
    throw new Error(
      `دوره مالی تا تاریخ ${lockedUntilIso} قفل شده است و ثبت یا تغییر سند در این تاریخ مجاز نیست.`
    );
  }
}

export function computeInvoiceTotals(input: InvoiceInput, documentId = 'پیش‌نویس'): ComputedInvoice {
  if (!input.lines || input.lines.length === 0) {
    throw new Error('فاکتور باید حداقل یک ردیف کالا یا خدمت داشته باشد.');
  }

  let grossTotalRial = 0;
  let lineDiscountTotalRial = 0;

  const computedLines: ComputedInvoiceLine[] = input.lines.map((line, index) => {
    if (!Number.isSafeInteger(line.qty) || line.qty <= 0) {
      throw new Error(`تعداد در ردیف ${toPersianDigits(index + 1)} باید عدد صحیح مثبت باشد.`);
    }
    const unitPriceRial = assertNonNegativeRial(line.unitPriceRial, `فی ردیف ${index + 1}`);
    const discountRial = assertNonNegativeRial(line.discountRial ?? 0, `تخفیف ردیف ${index + 1}`);
    const grossRial = line.qty * unitPriceRial;
    assertIntegerRial(grossRial, 'جمع ناخالص ردیف');
    if (discountRial > grossRial) {
      throw new Error(`تخفیف ردیف ${toPersianDigits(index + 1)} از جمع ناخالص بیشتر است.`);
    }
    const netRial = grossRial - discountRial;
    grossTotalRial += grossRial;
    lineDiscountTotalRial += discountRial;
    return {
      ...line,
      discountRial,
      grossRial,
      netRial,
    };
  });

  const subtotalAfterLineDiscounts = grossTotalRial - lineDiscountTotalRial;
  const invoiceDiscountRial = assertNonNegativeRial(
    input.invoiceDiscountRial ?? 0,
    'تخفیف کل فاکتور'
  );
  if (invoiceDiscountRial > subtotalAfterLineDiscounts) {
    throw new Error('تخفیف کل فاکتور نمی‌تواند بیشتر از مبلغ قابل پرداخت ردیف‌ها باشد.');
  }

  const taxableBaseRial = subtotalAfterLineDiscounts - invoiceDiscountRial;
  const taxRateBps = input.taxRateBps ?? 0;
  const taxTotalRial = applyBasisPoints(taxableBaseRial, taxRateBps);
  const grandTotalRial = taxableBaseRial + taxTotalRial;

  const paidCashRial = assertNonNegativeRial(input.paidCashRial ?? 0, 'پرداخت نقدی');
  const paidBankRial = assertNonNegativeRial(input.paidBankRial ?? 0, 'پرداخت بانکی');
  const paidCheckRial = assertNonNegativeRial(input.paidCheckRial ?? 0, 'پرداخت با چک');
  const paidTotalRial = paidCashRial + paidBankRial + paidCheckRial;

  if (paidTotalRial > grandTotalRial) {
    throw new Error('مجموع مبالغ دریافتی/پرداختی نمی‌تواند از جمع کل فاکتور بیشتر باشد.');
  }

  const remainingCreditRial = grandTotalRial - paidTotalRial;

  let paymentType: PaymentType = 'credit';
  const activeChannels = [
    paidCashRial > 0 ? 'cash' : null,
    paidBankRial > 0 ? 'bank' : null,
    paidCheckRial > 0 ? 'check' : null,
    remainingCreditRial > 0 ? 'credit' : null,
  ].filter(Boolean) as PaymentType[];

  if (activeChannels.length === 1) {
    paymentType = activeChannels[0];
  } else if (activeChannels.length > 1) {
    paymentType = 'mixed';
  }

  const trace: SourceTrace = {
    label: 'محاسبه قطعی جمع فاکتور',
    formula: 'جمع ناخالص − تخفیف ردیف‌ها − تخفیف فاکتور + مالیات = جمع کل',
    documentIds: [documentId],
    details: [
      `جمع ناخالص ردیف‌ها (${toPersianDigits(computedLines.length)} ردیف): ${formatToman(grossTotalRial)}`,
      `جمع تخفیف‌ها: ${formatToman(lineDiscountTotalRial + invoiceDiscountRial)}`,
      `مالیات (${toPersianDigits(Math.round(taxRateBps / 100))}٪): ${formatToman(taxTotalRial)}`,
      `جمع کل قطعی: ${formatToman(grandTotalRial)}`,
      `پرداخت‌شده: ${formatToman(paidTotalRial)} · مانده نسیه: ${formatToman(remainingCreditRial)}`,
    ],
  };

  return {
    lines: computedLines,
    grossTotalRial,
    lineDiscountTotalRial,
    invoiceDiscountRial,
    taxableBaseRial,
    taxRateBps,
    taxTotalRial,
    grandTotalRial,
    paidCashRial,
    paidBankRial,
    paidCheckRial,
    paidTotalRial,
    remainingCreditRial,
    paymentType,
    trace,
  };
}

export function assertJournalBalanced(lines: JournalLine[]): void {
  let totalDebit = 0;
  let totalCredit = 0;
  for (const line of lines) {
    assertNonNegativeRial(line.debitRial, 'بدهکار سند');
    assertNonNegativeRial(line.creditRial, 'بستانکار سند');
    totalDebit += line.debitRial;
    totalCredit += line.creditRial;
  }
  if (totalDebit === 0 || totalDebit !== totalCredit) {
    throw new Error(
      `سند حسابداری تراز نیست: جمع بدهکار (${totalDebit}) با بستانکار (${totalCredit}) برابر نیست.`
    );
  }
}

export function generateJournalForInvoice(
  invoice: Pick<
    InvoiceRecord,
    | 'id'
    | 'businessId'
    | 'number'
    | 'type'
    | 'partyId'
    | 'partyName'
    | 'issueDateIso'
    | 'taxableBaseRial'
    | 'taxTotalRial'
    | 'grandTotalRial'
    | 'paidCashRial'
    | 'paidBankRial'
    | 'paidCheckRial'
    | 'remainingCreditRial'
    | 'createdBy'
    | 'cogsTotalRial'
    | 'stockCostRial'
  >,
  nowIso: string,
  options: { trackInventoryInLedger?: boolean; nonStockRial?: number; serviceSaleRial?: number } = {}
): JournalEntry {
  const lines: JournalLine[] = [];
  const cogsTotalRial =
    typeof invoice.cogsTotalRial === 'number' && Number.isSafeInteger(invoice.cogsTotalRial) && invoice.cogsTotalRial > 0
      ? invoice.cogsTotalRial
      : 0;
  const trackInventory = Boolean(options.trackInventoryInLedger) || cogsTotalRial > 0;
  // Purchase lines that bring in no goods are an expense of the period.
  const nonStockRial = trackInventory ? (options.nonStockRial ?? 0) : 0;
  const goodsRial = invoice.taxableBaseRial - nonStockRial;
  const purchaseAssetAccount: AccountCode = trackInventory ? '1200' : '5100';
  const purchaseVatAccount: AccountCode = trackInventory ? '1310' : '2200';

  if (invoice.type === 'sale') {
    if (invoice.paidCashRial > 0) {
      lines.push({
        accountCode: '1010',
        accountName: ACCOUNT_NAMES['1010'],
        debitRial: invoice.paidCashRial,
        creditRial: 0,
      });
    }
    if (invoice.paidBankRial > 0) {
      lines.push({
        accountCode: '1020',
        accountName: ACCOUNT_NAMES['1020'],
        debitRial: invoice.paidBankRial,
        creditRial: 0,
      });
    }
    if (invoice.paidCheckRial > 0) {
      lines.push({
        accountCode: '1120',
        accountName: ACCOUNT_NAMES['1120'],
        partyId: invoice.partyId,
        debitRial: invoice.paidCheckRial,
        creditRial: 0,
      });
    }
    if (invoice.remainingCreditRial > 0) {
      lines.push({
        accountCode: '1100',
        accountName: ACCOUNT_NAMES['1100'],
        partyId: invoice.partyId,
        debitRial: invoice.remainingCreditRial,
        creditRial: 0,
      });
    }
    const serviceSaleRial = options.serviceSaleRial ?? 0;
    const goodsSaleRial = invoice.taxableBaseRial - serviceSaleRial;
    if (goodsSaleRial > 0 || serviceSaleRial === 0) {
      lines.push({ accountCode: '4100', accountName: ACCOUNT_NAMES['4100'], debitRial: 0, creditRial: goodsSaleRial });
    }
    if (serviceSaleRial > 0) {
      lines.push({ accountCode: '4200', accountName: ACCOUNT_NAMES['4200'], debitRial: 0, creditRial: serviceSaleRial });
    }
    if (invoice.taxTotalRial > 0) {
      lines.push({
        accountCode: '2200',
        accountName: ACCOUNT_NAMES['2200'],
        debitRial: 0,
        creditRial: invoice.taxTotalRial,
      });
    }
    if (cogsTotalRial > 0) {
      lines.push({
        accountCode: '5200',
        accountName: ACCOUNT_NAMES['5200'],
        debitRial: cogsTotalRial,
        creditRial: 0,
      });
      lines.push({
        accountCode: '1200',
        accountName: ACCOUNT_NAMES['1200'],
        debitRial: 0,
        creditRial: cogsTotalRial,
      });
    }
  } else if (invoice.type === 'sale_return') {
    lines.push({
      accountCode: '4110',
      accountName: ACCOUNT_NAMES['4110'],
      debitRial: invoice.taxableBaseRial,
      creditRial: 0,
    });
    if (invoice.taxTotalRial > 0) {
      lines.push({
        accountCode: '2200',
        accountName: ACCOUNT_NAMES['2200'],
        debitRial: invoice.taxTotalRial,
        creditRial: 0,
      });
    }
    if (invoice.paidCashRial > 0) {
      lines.push({
        accountCode: '1010',
        accountName: ACCOUNT_NAMES['1010'],
        debitRial: 0,
        creditRial: invoice.paidCashRial,
      });
    }
    if (invoice.paidBankRial > 0) {
      lines.push({
        accountCode: '1020',
        accountName: ACCOUNT_NAMES['1020'],
        debitRial: 0,
        creditRial: invoice.paidBankRial,
      });
    }
    const creditAdjustment = invoice.remainingCreditRial + invoice.paidCheckRial;
    if (creditAdjustment > 0) {
      lines.push({
        accountCode: '1100',
        accountName: ACCOUNT_NAMES['1100'],
        partyId: invoice.partyId,
        debitRial: 0,
        creditRial: creditAdjustment,
      });
    }
    if (cogsTotalRial > 0) {
      lines.push({
        accountCode: '1200',
        accountName: ACCOUNT_NAMES['1200'],
        debitRial: cogsTotalRial,
        creditRial: 0,
      });
      lines.push({
        accountCode: '5200',
        accountName: ACCOUNT_NAMES['5200'],
        debitRial: 0,
        creditRial: cogsTotalRial,
      });
    }
  } else if (invoice.type === 'purchase') {
    if (goodsRial > 0 || nonStockRial === 0) {
      lines.push({
        accountCode: purchaseAssetAccount,
        accountName: ACCOUNT_NAMES[purchaseAssetAccount],
        debitRial: goodsRial,
        creditRial: 0,
      });
    }
    if (nonStockRial > 0) {
      lines.push({ accountCode: '6100', accountName: ACCOUNT_NAMES['6100'], debitRial: nonStockRial, creditRial: 0 });
    }
    if (invoice.taxTotalRial > 0) {
      lines.push({
        accountCode: purchaseVatAccount,
        accountName: ACCOUNT_NAMES[purchaseVatAccount],
        debitRial: invoice.taxTotalRial,
        creditRial: 0,
      });
    }
    if (invoice.paidCashRial > 0) {
      lines.push({
        accountCode: '1010',
        accountName: ACCOUNT_NAMES['1010'],
        debitRial: 0,
        creditRial: invoice.paidCashRial,
      });
    }
    if (invoice.paidBankRial > 0) {
      lines.push({
        accountCode: '1020',
        accountName: ACCOUNT_NAMES['1020'],
        debitRial: 0,
        creditRial: invoice.paidBankRial,
      });
    }
    if (invoice.paidCheckRial > 0) {
      lines.push({
        accountCode: '2120',
        accountName: ACCOUNT_NAMES['2120'],
        partyId: invoice.partyId,
        debitRial: 0,
        creditRial: invoice.paidCheckRial,
      });
    }
    if (invoice.remainingCreditRial > 0) {
      lines.push({
        accountCode: '2100',
        accountName: ACCOUNT_NAMES['2100'],
        partyId: invoice.partyId,
        debitRial: 0,
        creditRial: invoice.remainingCreditRial,
      });
    }
  } else {
    // purchase_return
    if (invoice.paidCashRial > 0) {
      lines.push({
        accountCode: '1010',
        accountName: ACCOUNT_NAMES['1010'],
        debitRial: invoice.paidCashRial,
        creditRial: 0,
      });
    }
    if (invoice.paidBankRial > 0) {
      lines.push({
        accountCode: '1020',
        accountName: ACCOUNT_NAMES['1020'],
        debitRial: invoice.paidBankRial,
        creditRial: 0,
      });
    }
    const payableAdjustment = invoice.remainingCreditRial + invoice.paidCheckRial;
    if (payableAdjustment > 0) {
      lines.push({
        accountCode: '2100',
        accountName: ACCOUNT_NAMES['2100'],
        partyId: invoice.partyId,
        debitRial: payableAdjustment,
        creditRial: 0,
      });
    }
    // Goods leave at their own cost; what the supplier credits more or less is a stock difference.
    const stockCostRial = trackInventory ? (invoice.stockCostRial ?? goodsRial) : goodsRial;
    if (stockCostRial > 0) {
      lines.push({
        accountCode: purchaseAssetAccount,
        accountName: ACCOUNT_NAMES[purchaseAssetAccount],
        debitRial: 0,
        creditRial: stockCostRial,
      });
    }
    const priceDifferenceRial = goodsRial - stockCostRial;
    if (priceDifferenceRial !== 0) {
      lines.push({
        accountCode: '5300',
        accountName: ACCOUNT_NAMES['5300'],
        debitRial: priceDifferenceRial < 0 ? -priceDifferenceRial : 0,
        creditRial: priceDifferenceRial > 0 ? priceDifferenceRial : 0,
      });
    }
    if (nonStockRial > 0) {
      lines.push({ accountCode: '6100', accountName: ACCOUNT_NAMES['6100'], debitRial: 0, creditRial: nonStockRial });
    }
    if (invoice.taxTotalRial > 0) {
      lines.push({
        accountCode: purchaseVatAccount,
        accountName: ACCOUNT_NAMES[purchaseVatAccount],
        debitRial: 0,
        creditRial: invoice.taxTotalRial,
      });
    }
  }

  assertJournalBalanced(lines);

  const labelMap = {
    sale: 'فاکتور فروش',
    sale_return: 'برگشت از فروش',
    purchase: 'فاکتور خرید',
    purchase_return: 'برگشت از خرید',
  };

  return {
    id: `jrn_${invoice.id}`,
    businessId: invoice.businessId,
    dateIso: invoice.issueDateIso,
    referenceType: 'invoice',
    referenceId: invoice.id,
    description: `${labelMap[invoice.type]} شماره ${invoice.number} — ${invoice.partyName}`,
    lines,
    createdBy: invoice.createdBy,
    createdAt: nowIso,
  };
}

const VALID_CHECK_TRANSITIONS: Record<CheckStatus, CheckStatus[]> = {
  in_flow: ['deposited', 'cleared', 'bounced', 'endorsed'],
  deposited: ['cleared', 'bounced'],
  cleared: [],
  bounced: ['deposited', 'cleared'], // re-presented check
  endorsed: [],
  cancelled: [],
};

export function assertValidCheckTransition(current: CheckStatus, next: CheckStatus): void {
  const allowed = VALID_CHECK_TRANSITIONS[current] ?? [];
  if (!allowed.includes(next)) {
    throw new Error(`تغییر وضعیت چک از «${current}» به «${next}» مجاز نیست.`);
  }
}

export function generateJournalForCheckReceipt(
  check: CheckRecord,
  userId: string,
  nowIso: string
): JournalEntry {
  const lines: JournalLine[] =
    check.direction === 'receivable'
      ? [
          {
            accountCode: '1120',
            accountName: ACCOUNT_NAMES['1120'],
            partyId: check.partyId,
            debitRial: check.amountRial,
            creditRial: 0,
          },
          {
            accountCode: '1100',
            accountName: ACCOUNT_NAMES['1100'],
            partyId: check.partyId,
            debitRial: 0,
            creditRial: check.amountRial,
          },
        ]
      : [
          {
            accountCode: '2100',
            accountName: ACCOUNT_NAMES['2100'],
            partyId: check.partyId,
            debitRial: check.amountRial,
            creditRial: 0,
          },
          {
            accountCode: '2120',
            accountName: ACCOUNT_NAMES['2120'],
            partyId: check.partyId,
            debitRial: 0,
            creditRial: check.amountRial,
          },
        ];

  assertJournalBalanced(lines);
  return {
    id: `jrn_chk_rcpt_${check.id}`,
    businessId: check.businessId,
    dateIso: check.issueDateIso,
    referenceType: 'check',
    referenceId: check.id,
    description: `${check.direction === 'receivable' ? 'دریافت چک' : 'صدور چک'} ${check.serialNumber} — ${check.partyName}`,
    lines,
    createdBy: userId,
    createdAt: nowIso,
  };
}

export function generateJournalForCheckStatusChange(
  check: CheckRecord,
  previousStatus: CheckStatus,
  nextStatus: CheckStatus,
  actionDateIso: string,
  userId: string,
  nowIso: string
): JournalEntry | null {
  assertValidCheckTransition(previousStatus, nextStatus);

  if (nextStatus === 'deposited' && previousStatus !== 'bounced') {
    // Memo transition: check is placed at bank for collection, not yet cleared
    return null;
  }
  if (nextStatus === 'endorsed') {
    if (check.direction !== 'receivable') {
      throw new Error('فقط چک دریافتی قابل واگذاری (ظهرنویسی) است.');
    }
    if (!check.endorsedToPartyId) {
      throw new Error('برای واگذاری چک، طرف‌حساب گیرنده را انتخاب کنید.');
    }
  }

  let lines: JournalLine[] = [];

  if (check.direction === 'receivable') {
    if (nextStatus === 'cleared') {
      const creditAccount: AccountCode = previousStatus === 'bounced' ? '1100' : '1120';
      lines = [
        {
          accountCode: '1020',
          accountName: ACCOUNT_NAMES['1020'],
          debitRial: check.amountRial,
          creditRial: 0,
        },
        {
          accountCode: creditAccount,
          accountName: ACCOUNT_NAMES[creditAccount],
          partyId: check.partyId,
          debitRial: 0,
          creditRial: check.amountRial,
        },
      ];
    } else if (nextStatus === 'deposited') {
      // Re-presented after a bounce: the bounce moved the amount back to 1100, so undo that.
      lines = [
        {
          accountCode: '1120',
          accountName: ACCOUNT_NAMES['1120'],
          partyId: check.partyId,
          debitRial: check.amountRial,
          creditRial: 0,
        },
        {
          accountCode: '1100',
          accountName: ACCOUNT_NAMES['1100'],
          partyId: check.partyId,
          debitRial: 0,
          creditRial: check.amountRial,
        },
      ];
    } else if (nextStatus === 'bounced') {
      lines = [
        {
          accountCode: '1100',
          accountName: ACCOUNT_NAMES['1100'],
          partyId: check.partyId,
          debitRial: check.amountRial,
          creditRial: 0,
        },
        {
          accountCode: '1120',
          accountName: ACCOUNT_NAMES['1120'],
          partyId: check.partyId,
          debitRial: 0,
          creditRial: check.amountRial,
        },
      ];
    } else if (nextStatus === 'endorsed') {
      lines = [
        {
          accountCode: '2100',
          accountName: ACCOUNT_NAMES['2100'],
          partyId: check.endorsedToPartyId ?? check.partyId,
          debitRial: check.amountRial,
          creditRial: 0,
        },
        {
          accountCode: '1120',
          accountName: ACCOUNT_NAMES['1120'],
          partyId: check.partyId,
          debitRial: 0,
          creditRial: check.amountRial,
        },
      ];
    }
  } else {
    // payable check
    if (nextStatus === 'cleared') {
      const debitAccount: AccountCode = previousStatus === 'bounced' ? '2100' : '2120';
      lines = [
        {
          accountCode: debitAccount,
          accountName: ACCOUNT_NAMES[debitAccount],
          partyId: check.partyId,
          debitRial: check.amountRial,
          creditRial: 0,
        },
        {
          accountCode: '1020',
          accountName: ACCOUNT_NAMES['1020'],
          debitRial: 0,
          creditRial: check.amountRial,
        },
      ];
    } else if (nextStatus === 'deposited') {
      lines = [
        {
          accountCode: '2100',
          accountName: ACCOUNT_NAMES['2100'],
          partyId: check.partyId,
          debitRial: check.amountRial,
          creditRial: 0,
        },
        {
          accountCode: '2120',
          accountName: ACCOUNT_NAMES['2120'],
          partyId: check.partyId,
          debitRial: 0,
          creditRial: check.amountRial,
        },
      ];
    } else if (nextStatus === 'bounced') {
      lines = [
        {
          accountCode: '2120',
          accountName: ACCOUNT_NAMES['2120'],
          partyId: check.partyId,
          debitRial: check.amountRial,
          creditRial: 0,
        },
        {
          accountCode: '2100',
          accountName: ACCOUNT_NAMES['2100'],
          partyId: check.partyId,
          debitRial: 0,
          creditRial: check.amountRial,
        },
      ];
    }
  }

  if (lines.length === 0) return null;
  assertJournalBalanced(lines);

  const statusFa: Record<CheckStatus, string> = {
    in_flow: 'در جریان',
    deposited: 'خوابانده به بانک',
    cleared: 'وصول شده',
    bounced: 'برگشتی',
    endorsed: 'واگذار شده (ظهرنویسی)',
    cancelled: 'باطل‌شده',
  };

  return {
    id: `jrn_chk_${check.id}_${nextStatus}_${Date.now()}`,
    businessId: check.businessId,
    dateIso: actionDateIso,
    referenceType: 'check',
    referenceId: check.id,
    description: `تغییر وضعیت چک ${check.serialNumber} به «${statusFa[nextStatus]}» — ${check.partyName}`,
    lines,
    createdBy: userId,
    createdAt: nowIso,
  };
}

export function generateJournalForExpense(
  expense: ExpenseRecord,
  userId: string,
  nowIso: string
): JournalEntry {
  const creditAccount: AccountCode = expense.paymentSource === 'cash' ? '1010' : '1020';
  const lines: JournalLine[] = [
    {
      accountCode: '6100',
      accountName: ACCOUNT_NAMES['6100'],
      debitRial: expense.amountRial,
      creditRial: 0,
    },
    {
      accountCode: creditAccount,
      accountName: ACCOUNT_NAMES[creditAccount],
      debitRial: 0,
      creditRial: expense.amountRial,
    },
  ];
  assertJournalBalanced(lines);
  return {
    id: `jrn_exp_${expense.id}`,
    businessId: expense.businessId,
    dateIso: expense.dateIso,
    referenceType: 'expense',
    referenceId: expense.id,
    description: `ثبت هزینه: ${expense.title}`,
    lines,
    createdBy: userId,
    createdAt: nowIso,
  };
}

export function createReversalJournal(
  original: JournalEntry,
  reason: string,
  userId: string,
  dateIso: string,
  nowIso: string
): JournalEntry {
  const reversedLines: JournalLine[] = original.lines.map((l) => ({
    ...l,
    debitRial: l.creditRial,
    creditRial: l.debitRial,
  }));
  assertJournalBalanced(reversedLines);
  return {
    id: `jrn_rev_${original.id}`,
    businessId: original.businessId,
    dateIso,
    referenceType: 'reversal',
    referenceId: original.referenceId,
    description: `برگردان سند (${reason}): ${original.description}`,
    lines: reversedLines,
    createdBy: userId,
    createdAt: nowIso,
    isReversal: true,
    reversesEntryId: original.id,
  };
}

export function computeTrialBalance(entries: JournalEntry[]): AccountBalanceRow[] {
  const map = new Map<AccountCode, AccountBalanceRow>();

  for (const entry of entries) {
    for (const line of entry.lines) {
      const existing = map.get(line.accountCode) ?? {
        accountCode: line.accountCode,
        accountName: ACCOUNT_NAMES[line.accountCode] ?? line.accountName,
        debitTotalRial: 0,
        creditTotalRial: 0,
        netBalanceRial: 0,
      };
      existing.debitTotalRial += line.debitRial;
      existing.creditTotalRial += line.creditRial;
      existing.netBalanceRial = existing.debitTotalRial - existing.creditTotalRial;
      map.set(line.accountCode, existing);
    }
  }

  return Array.from(map.values()).sort((a, b) => a.accountCode.localeCompare(b.accountCode));
}

/** Per-party receivable (1100) / payable (2100) ledger totals. */
export interface PartyLedgerTotals {
  receivableDebitRial: number;
  receivableCreditRial: number;
  payableDebitRial: number;
  payableCreditRial: number;
  /** Reference ids of entries that touched the party's 1100/2100 lines, in first-seen order. */
  documentIds: Set<string>;
}

/**
 * Everything the report functions need from the journal, built in ONE pass over all lines.
 * Build it once per render/request with `buildLedgerAggregate(entries)` and pass it as the
 * optional last argument to computeLiquiditySummary, computeProfitAndLoss, computeBalanceSheet,
 * computeCashFlowForecast, simulateCheckBounceImpact, computePartyBalances and computePartyBalance.
 * Treat it as read-only; it must be rebuilt whenever the entries change.
 */
export interface LedgerAggregate {
  /** Identical to computeTrialBalance(entries). */
  readonly trialBalance: readonly AccountBalanceRow[];
  readonly accounts: ReadonlyMap<string, AccountBalanceRow>;
  /** entries.map((e) => e.referenceId) */
  readonly referenceIds: readonly string[];
  /** Per account code: referenceId of each entry having at least one line on that account (entry order). */
  readonly referenceIdsByAccount: ReadonlyMap<string, readonly string[]>;
  /** Keyed by line.partyId; only 1100/2100 lines contribute. */
  readonly partyTotals: ReadonlyMap<string | undefined, PartyLedgerTotals>;
}

function addPartyLine(
  totalsByParty: Map<string | undefined, PartyLedgerTotals>,
  line: JournalLine,
  referenceId: string
): void {
  const isReceivable = line.accountCode === '1100';
  if (!isReceivable && line.accountCode !== '2100') return;
  let totals = totalsByParty.get(line.partyId);
  if (!totals) {
    totals = {
      receivableDebitRial: 0,
      receivableCreditRial: 0,
      payableDebitRial: 0,
      payableCreditRial: 0,
      documentIds: new Set<string>(),
    };
    totalsByParty.set(line.partyId, totals);
  }
  if (isReceivable) {
    totals.receivableDebitRial += line.debitRial;
    totals.receivableCreditRial += line.creditRial;
  } else {
    totals.payableDebitRial += line.debitRial;
    totals.payableCreditRial += line.creditRial;
  }
  totals.documentIds.add(referenceId);
}

export function buildLedgerAggregate(entries: JournalEntry[]): LedgerAggregate {
  const accounts = new Map<string, AccountBalanceRow>();
  const referenceIds: string[] = new Array(entries.length);
  const referenceIdsByAccount = new Map<string, string[]>();
  const lastEntryIndexByAccount = new Map<string, number>();
  const partyTotals = new Map<string | undefined, PartyLedgerTotals>();

  for (let entryIndex = 0; entryIndex < entries.length; entryIndex++) {
    const entry = entries[entryIndex];
    referenceIds[entryIndex] = entry.referenceId;
    for (const line of entry.lines) {
      const code = line.accountCode;
      let row = accounts.get(code);
      if (!row) {
        row = {
          accountCode: code,
          accountName: ACCOUNT_NAMES[code] ?? line.accountName,
          debitTotalRial: 0,
          creditTotalRial: 0,
          netBalanceRial: 0,
        };
        accounts.set(code, row);
      }
      row.debitTotalRial += line.debitRial;
      row.creditTotalRial += line.creditRial;
      row.netBalanceRial = row.debitTotalRial - row.creditTotalRial;

      if (lastEntryIndexByAccount.get(code) !== entryIndex) {
        lastEntryIndexByAccount.set(code, entryIndex);
        const ids = referenceIdsByAccount.get(code);
        if (ids) ids.push(entry.referenceId);
        else referenceIdsByAccount.set(code, [entry.referenceId]);
      }

      addPartyLine(partyTotals, line, entry.referenceId);
    }
  }

  const trialBalance = Array.from(accounts.values()).sort((a, b) => a.accountCode.localeCompare(b.accountCode));
  return { trialBalance, accounts, referenceIds, referenceIdsByAccount, partyTotals };
}

function buildPartyTotalsOnly(entries: JournalEntry[]): Map<string | undefined, PartyLedgerTotals> {
  const partyTotals = new Map<string | undefined, PartyLedgerTotals>();
  for (const entry of entries) {
    for (const line of entry.lines) addPartyLine(partyTotals, line, entry.referenceId);
  }
  return partyTotals;
}

function isOpenCheckStatus(status: CheckStatus): boolean {
  return status === 'in_flow' || status === 'deposited';
}

/** Confirmed sales less returns in the Jalali month of `asOfIso`; one person's when `createdBy` is given. */
export function monthlyNetSalesRial(invoices: InvoiceRecord[], asOfIso: string, createdBy?: string): number {
  const { jy, jm } = toJalali(asOfIso);
  const sellerOf = new Map(invoices.map((i) => [i.id, i.createdBy]));
  let total = 0;
  for (const inv of invoices) {
    if (inv.status !== 'confirmed' || (inv.type !== 'sale' && inv.type !== 'sale_return')) continue;
    const date = toJalali(inv.issueDateIso);
    if (date.jy !== jy || date.jm !== jm) continue;
    // A return lowers the figure of whoever made the sale, not of whoever typed the return in.
    const seller = (inv.originalInvoiceId && sellerOf.get(inv.originalInvoiceId)) || inv.createdBy;
    if (createdBy && seller !== createdBy) continue;
    total += inv.type === 'sale' ? inv.grandTotalRial : -inv.grandTotalRial;
  }
  return total;
}

/** Unpaid part of an invoice now. `remainingCreditRial` is what was unpaid on the day it was issued. */
export function invoiceOpenBalanceRial(inv: Pick<InvoiceRecord, 'openBalanceRial' | 'remainingCreditRial'>): number {
  return inv.openBalanceRial ?? inv.remainingCreditRial;
}

export type ReturnOffsetInvoice = Pick<
  InvoiceRecord,
  'id' | 'type' | 'status' | 'originalInvoiceId' | 'remainingCreditRial' | 'confirmedAt'
>;

/**
 * A sale return that names its sale first covers what that sale still owes; only the rest is owed back
 * to the customer. Gives, for each sale and return involved, the amount to take off its open balance.
 * `settledRial` says what settlements have already paid of an invoice.
 */
export function computeReturnOffsets(
  invoices: ReturnOffsetInvoice[],
  settledRial: (invoiceId: string) => number
): Map<string, number> {
  const byId = new Map(invoices.map((i) => [i.id, i]));
  const returnsBySale = new Map<string, ReturnOffsetInvoice[]>();
  for (const inv of invoices) {
    if (inv.type !== 'sale_return' || inv.status !== 'confirmed' || !inv.originalInvoiceId) continue;
    const sale = byId.get(inv.originalInvoiceId);
    if (!sale || sale.type !== 'sale' || sale.status !== 'confirmed') continue;
    const list = returnsBySale.get(sale.id);
    if (list) list.push(inv);
    else returnsBySale.set(sale.id, [inv]);
  }
  const offsets = new Map<string, number>();
  for (const [saleId, returns] of returnsBySale) {
    let left = Math.max(0, byId.get(saleId)!.remainingCreditRial - settledRial(saleId));
    // Earlier returns are served first; the id only makes the order the same everywhere.
    returns.sort((a, b) => (a.confirmedAt ?? '').localeCompare(b.confirmedAt ?? '') || a.id.localeCompare(b.id));
    for (const ret of returns) {
      const used = Math.min(left, Math.max(0, ret.remainingCreditRial - settledRial(ret.id)));
      if (used <= 0) continue;
      left -= used;
      offsets.set(ret.id, used);
      offsets.set(saleId, (offsets.get(saleId) ?? 0) + used);
    }
  }
  return offsets;
}

function isAgingSaleInvoice(inv: InvoiceRecord): boolean {
  return inv.status === 'confirmed' && inv.type === 'sale' && invoiceOpenBalanceRial(inv) > 0;
}

/**
 * Spreads an open balance over the unpaid invoices behind it by how late each is, the newest invoice
 * first; what no invoice explains counts as not yet due. `unpaid` is sorted in place (stable, idempotent).
 */
export function ageOpenBalance(
  openRial: number,
  unpaid: Array<Pick<InvoiceRecord, 'issueDateIso' | 'dueDateIso' | 'openBalanceRial' | 'remainingCreditRial'>> | undefined,
  asOfIso: string
): { aging: AgingBuckets; maxOverdueDays: number } {
  const aging: AgingBuckets = {
    currentRial: 0,
    days1To30Rial: 0,
    days31To60Rial: 0,
    days61To90Rial: 0,
    over90DaysRial: 0,
  };
  let maxOverdueDays = 0;
  if (openRial <= 0) return { aging, maxOverdueDays };

  let remainingToAllocate = openRial;
  const newestFirst = unpaid ? unpaid.sort((a, b) => b.issueDateIso.localeCompare(a.issueDateIso)) : [];
  for (const inv of newestFirst) {
    if (remainingToAllocate <= 0) break;
    const portion = Math.min(remainingToAllocate, invoiceOpenBalanceRial(inv));
    remainingToAllocate -= portion;
    const overdue = diffDaysIso(inv.dueDateIso, asOfIso);
    if (overdue <= 0) {
      aging.currentRial += portion;
    } else if (overdue <= 30) {
      aging.days1To30Rial += portion;
    } else if (overdue <= 60) {
      aging.days31To60Rial += portion;
    } else if (overdue <= 90) {
      aging.days61To90Rial += portion;
    } else {
      aging.over90DaysRial += portion;
    }
    if (overdue > maxOverdueDays) maxOverdueDays = overdue;
  }
  if (remainingToAllocate > 0) aging.currentRial += remainingToAllocate;
  return { aging, maxOverdueDays };
}

/**
 * Builds one party summary.
 * `agingSales` = the party's confirmed sale invoices with remaining credit, in input order
 * (sorted here, in place; sorting is stable and idempotent).
 */
function summarizePartyBalance(
  party: Party,
  totals: PartyLedgerTotals | undefined,
  agingSales: InvoiceRecord[] | undefined,
  openChecksCount: number,
  bouncedChecksCount: number,
  asOfIso: string
): PartyBalanceSummary {
  const receivableDebit = totals?.receivableDebitRial ?? 0;
  const receivableCredit = totals?.receivableCreditRial ?? 0;
  const payableDebit = totals?.payableDebitRial ?? 0;
  const payableCredit = totals?.payableCreditRial ?? 0;

  {
    // Positive means party owes the business; negative means business owes the party
    const netReceivableRial = (receivableDebit - receivableCredit) - (payableCredit - payableDebit);

    const { aging, maxOverdueDays } = ageOpenBalance(netReceivableRial, agingSales, asOfIso);

    // Deterministic Risk Score (0-100) based purely on bounced checks & overdue days
    const bouncedPenalty = Math.min(60, bouncedChecksCount * 30);
    const delayPenalty = Math.min(40, Math.max(0, Math.floor(maxOverdueDays / 2)));
    const riskScore = Math.min(100, bouncedPenalty + delayPenalty);
    const riskLevel: 'کم' | 'متوسط' | 'بالا' =
      riskScore >= 55 ? 'بالا' : riskScore >= 25 ? 'متوسط' : 'کم';

    const trace: SourceTrace = {
      label: `تراز حساب ${party.name}`,
      formula: 'مانده بدهکاری مشتری (۱۱۰۰) − مانده بستانکاری تأمین‌کننده (۲۱۰۰)',
      documentIds: totals ? Array.from(totals.documentIds) : [],
      details: [
        `خالص حساب: ${formatToman(Math.abs(netReceivableRial))} (${netReceivableRial >= 0 ? 'بدهکار به شما' : 'طلبکار از شما'})`,
        `چک‌های در جریان: ${toPersianDigits(openChecksCount)} فقره · چک برگشتی: ${toPersianDigits(bouncedChecksCount)} فقره`,
        `حداکثر تأخیر سررسید: ${toPersianDigits(maxOverdueDays)} روز`,
      ],
    };

    return {
      partyId: party.id,
      partyName: party.name,
      partyType: party.type,
      netReceivableRial,
      openChecksCount,
      bouncedChecksCount,
      maxOverdueDays,
      aging,
      riskScore,
      riskLevel,
      trace,
    };
  }
}

export function computePartyBalances(
  parties: Party[],
  invoices: InvoiceRecord[],
  checks: CheckRecord[],
  entries: JournalEntry[],
  asOfIso: string,
  ledger?: LedgerAggregate
): PartyBalanceSummary[] {
  if (parties.length === 0) return [];
  const totalsByParty = ledger ? ledger.partyTotals : buildPartyTotalsOnly(entries);

  const agingSalesByParty = new Map<string, InvoiceRecord[]>();
  for (const inv of invoices) {
    if (!isAgingSaleInvoice(inv)) continue;
    const bucket = agingSalesByParty.get(inv.partyId);
    if (bucket) bucket.push(inv);
    else agingSalesByParty.set(inv.partyId, [inv]);
  }

  const checkCountsByParty = new Map<string, { open: number; bounced: number }>();
  for (const c of checks) {
    if (c.direction !== 'receivable') continue;
    let counts = checkCountsByParty.get(c.partyId);
    if (!counts) {
      counts = { open: 0, bounced: 0 };
      checkCountsByParty.set(c.partyId, counts);
    }
    if (isOpenCheckStatus(c.status)) counts.open += 1;
    else if (c.status === 'bounced') counts.bounced += 1;
  }

  return parties.map((party) => {
    const counts = checkCountsByParty.get(party.id);
    return summarizePartyBalance(
      party,
      totalsByParty.get(party.id),
      agingSalesByParty.get(party.id),
      counts?.open ?? 0,
      counts?.bounced ?? 0,
      asOfIso
    );
  });
}

/** Same result as `computePartyBalances([party], …)[0]`, for callers that need one party only. */
export function computePartyBalance(
  party: Party,
  invoices: InvoiceRecord[],
  checks: CheckRecord[],
  entries: JournalEntry[],
  asOfIso: string,
  ledger?: LedgerAggregate
): PartyBalanceSummary {
  let totals: PartyLedgerTotals | undefined;
  if (ledger) {
    totals = ledger.partyTotals.get(party.id);
  } else {
    const own = new Map<string | undefined, PartyLedgerTotals>();
    for (const entry of entries) {
      for (const line of entry.lines) {
        if (line.partyId === party.id) addPartyLine(own, line, entry.referenceId);
      }
    }
    totals = own.get(party.id);
  }
  const agingSales = invoices.filter((inv) => inv.partyId === party.id && isAgingSaleInvoice(inv));
  let open = 0;
  let bounced = 0;
  for (const c of checks) {
    if (c.partyId !== party.id || c.direction !== 'receivable') continue;
    if (isOpenCheckStatus(c.status)) open += 1;
    else if (c.status === 'bounced') bounced += 1;
  }
  return summarizePartyBalance(party, totals, agingSales, open, bounced, asOfIso);
}

export function computeLiquiditySummary(
  entries: JournalEntry[],
  invoices: InvoiceRecord[],
  checks: CheckRecord[],
  asOfIso: string,
  ledger: LedgerAggregate = buildLedgerAggregate(entries)
): LiquiditySummary {
  const cashRow = ledger.accounts.get('1010');
  const bankRow = ledger.accounts.get('1020');

  const cashBalanceRial = cashRow ? cashRow.netBalanceRial : 0;
  const bankBalanceRial = bankRow ? bankRow.netBalanceRial : 0;

  let receivablesDue7DaysRial = 0;
  const rec7DocIds: string[] = [];
  let payablesDue7DaysRial = 0;
  const pay7DocIds: string[] = [];
  let checksDue7DaysRial = 0;

  for (const inv of invoices) {
    if (inv.status !== 'confirmed' || invoiceOpenBalanceRial(inv) <= 0) continue;
    const daysUntilDue = diffDaysIso(asOfIso, inv.dueDateIso);
    if (daysUntilDue <= 7) {
      if (inv.type === 'sale') {
        receivablesDue7DaysRial += invoiceOpenBalanceRial(inv);
        rec7DocIds.push(inv.id);
      } else if (inv.type === 'purchase') {
        payablesDue7DaysRial += invoiceOpenBalanceRial(inv);
        pay7DocIds.push(inv.id);
      }
    }
  }

  for (const chk of checks) {
    if (chk.status !== 'in_flow' && chk.status !== 'deposited') continue;
    const daysUntilDue = diffDaysIso(asOfIso, chk.dueDateIso);
    if (daysUntilDue <= 7) {
      if (chk.direction === 'receivable') {
        receivablesDue7DaysRial += chk.amountRial;
        checksDue7DaysRial += chk.amountRial;
        rec7DocIds.push(chk.id);
      } else {
        payablesDue7DaysRial += chk.amountRial;
        pay7DocIds.push(chk.id);
      }
    }
  }

  return {
    cashBalanceRial,
    bankBalanceRial,
    totalLiquidRial: cashBalanceRial + bankBalanceRial,
    receivablesDue7DaysRial,
    payablesDue7DaysRial,
    checksDue7DaysRial,
    traces: {
      cash: {
        label: 'موجودی صندوق (حساب ۱۰۱۰)',
        formula: 'جمع بدهکار صندوق − جمع بستانکار صندوق از دفتر روزنامه',
        documentIds: ledger.referenceIdsByAccount.get('1010')?.slice() ?? [],
        details: [`مانده قطعی صندوق: ${formatToman(cashBalanceRial)}`],
      },
      bank: {
        label: 'موجودی بانک (حساب ۱۰۲۰)',
        formula: 'جمع بدهکار بانک − جمع بستانکار بانک از دفتر روزنامه',
        documentIds: ledger.referenceIdsByAccount.get('1020')?.slice() ?? [],
        details: [`مانده قطعی بانک: ${formatToman(bankBalanceRial)}`],
      },
      receivables7d: {
        label: 'دریافتنی‌های ۷ روز آینده',
        formula: 'فاکتورهای فروش سررسید تا ۷ روز + چک‌های دریافتنی سررسید تا ۷ روز',
        documentIds: rec7DocIds,
        details: [
          `تعداد اسناد و چک‌های پیش‌رو: ${toPersianDigits(rec7DocIds.length)} مورد`,
          `جمع دریافتنی پیش‌رو: ${formatToman(receivablesDue7DaysRial)}`,
        ],
      },
      payables7d: {
        label: 'پرداختنی‌های ۷ روز آینده',
        formula: 'فاکتورهای خرید سررسید تا ۷ روز + چک‌های پرداختنی سررسید تا ۷ روز',
        documentIds: pay7DocIds,
        details: [
          `تعداد اسناد پرداختنی پیش‌رو: ${toPersianDigits(pay7DocIds.length)} مورد`,
          `جمع تعهدات پیش‌رو: ${formatToman(payablesDue7DaysRial)}`,
        ],
      },
    },
  };
}

export function getCheckReminderStage(dueDateIso: string, asOfIso: string): 7 | 3 | 1 | 0 | 'overdue' | null {
  const days = diffDaysIso(asOfIso, dueDateIso);
  if (days < 0) return 'overdue';
  if (days === 0) return 0;
  if (days === 1) return 1;
  if (days <= 3) return 3;
  if (days <= 7) return 7;
  return null;
}

export function validateSayadId(raw: string): { valid: boolean; normalized: string; message?: string } {
  const normalized = toAsciiDigits(raw).replace(/[\s-]/g, '');
  if (!/^\d{16}$/.test(normalized)) {
    return {
      valid: false,
      normalized,
      message: 'شناسه صیاد باید دقیقاً ۱۶ رقم باشد.',
    };
  }
  return { valid: true, normalized };
}

export function validateMoadianReadiness(
  invoice: Pick<InvoiceRecord, 'type' | 'taxRateBps' | 'grandTotalRial'>,
  party: Pick<Party, 'name' | 'nationalOrEconomicId'>
): MoadianPrepResult {
  const issues: string[] = [];
  if (!party.nationalOrEconomicId || !/^\d{10,14}$/.test(toAsciiDigits(party.nationalOrEconomicId))) {
    issues.push(`شناسه ملی / کد اقتصادی خریدار (${party.name}) ثبت نشده یا معتبر نیست.`);
  }
  if (invoice.grandTotalRial <= 0) {
    issues.push('مبلغ کل فاکتور باید بزرگ‌تر از صفر باشد.');
  }
  if (invoice.type === 'sale' && invoice.taxRateBps < 0) {
    issues.push('نرخ مالیات بر ارزش افزوده نامعتبر است.');
  }
  return {
    ready: issues.length === 0,
    issues,
  };
}

export function generateJournalForSettlement(
  settlement: SettlementInput,
  userId: string,
  nowIso: string
): JournalEntry {
  const amt = assertNonNegativeRial(settlement.amountRial, 'مبلغ تسویه');
  if (amt <= 0) {
    throw new Error('مبلغ دریافت یا پرداخت باید بزرگ‌تر از صفر باشد.');
  }
  const cashOrBank: AccountCode = settlement.channel === 'cash' ? '1010' : '1020';
  const lines: JournalLine[] =
    settlement.direction === 'receive'
      ? [
          {
            accountCode: cashOrBank,
            accountName: ACCOUNT_NAMES[cashOrBank],
            debitRial: amt,
            creditRial: 0,
          },
          {
            accountCode: '1100',
            accountName: ACCOUNT_NAMES['1100'],
            partyId: settlement.partyId,
            debitRial: 0,
            creditRial: amt,
          },
        ]
      : [
          {
            accountCode: '2100',
            accountName: ACCOUNT_NAMES['2100'],
            partyId: settlement.partyId,
            debitRial: amt,
            creditRial: 0,
          },
          {
            accountCode: cashOrBank,
            accountName: ACCOUNT_NAMES[cashOrBank],
            debitRial: 0,
            creditRial: amt,
          },
        ];

  assertJournalBalanced(lines);
  return {
    id: `jrn_stl_${settlement.id}`,
    businessId: settlement.businessId,
    dateIso: settlement.dateIso,
    referenceType: 'invoice',
    referenceId: settlement.id,
    description: `${settlement.direction === 'receive' ? 'دریافت وجه از' : 'پرداخت وجه به'} ${settlement.partyName}`,
    lines,
    createdBy: userId,
    createdAt: nowIso,
  };
}

/** Both ends included; a missing end is open. Dates are compared by their day (YYYY-MM-DD). */
export interface DateRangeIso {
  fromIso?: string;
  toIso?: string;
}

/**
 * Profit and loss of the whole books, or of the entries dated inside `range` when one is given.
 * A ledger passed in covers the whole books, so it is used only when no range is asked for.
 */
export function computeProfitAndLoss(
  entries: JournalEntry[],
  wholeLedger?: LedgerAggregate,
  range?: DateRangeIso
): ProfitAndLossSummary {
  const from = range?.fromIso?.slice(0, 10);
  const to = range?.toIso?.slice(0, 10);
  const ledger =
    from || to
      ? buildLedgerAggregate(
          entries.filter((entry) => {
            const day = entry.dateIso.slice(0, 10);
            return (!from || day >= from) && (!to || day <= to);
          })
        )
      : (wholeLedger ?? buildLedgerAggregate(entries));
  const byCode = (code: AccountCode) => ledger.accounts.get(code);

  // Revenue has credit balance (credit - debit)
  const salesRow = byCode('4100');
  const serviceRow = byCode('4200');
  const serviceRevenueRial = serviceRow ? serviceRow.creditTotalRial - serviceRow.debitTotalRial : 0;
  const salesRevenueRial = Math.max(
    0,
    (salesRow ? salesRow.creditTotalRial - salesRow.debitTotalRial : 0) + serviceRevenueRial
  );

  const retRow = byCode('4110');
  const salesReturnsRial = retRow ? Math.max(0, retRow.debitTotalRial - retRow.creditTotalRial) : 0;

  const netSalesRial = salesRevenueRial - salesReturnsRial;

  const cogsRow = byCode('5200');
  const cogsRial = cogsRow ? Math.max(0, cogsRow.debitTotalRial - cogsRow.creditTotalRial) : 0;

  const purRow = byCode('5100');
  const purchasesRial = purRow ? Math.max(0, purRow.debitTotalRial - purRow.creditTotalRial) : 0;

  const grossProfitRial = netSalesRial - cogsRial - purchasesRial;

  const expRow = byCode('6100');
  const expensesRial = expRow ? Math.max(0, expRow.debitTotalRial - expRow.creditTotalRial) : 0;

  const varianceRow = byCode('5300');
  const inventoryVarianceRial = varianceRow ? varianceRow.debitTotalRial - varianceRow.creditTotalRial : 0;

  const operatingProfitRial = grossProfitRial - expensesRial - inventoryVarianceRial;

  return {
    salesRevenueRial,
    ...(serviceRevenueRial !== 0 ? { serviceRevenueRial } : {}),
    salesReturnsRial,
    netSalesRial,
    cogsRial,
    purchasesRial,
    grossProfitRial,
    expensesRial,
    ...(inventoryVarianceRial !== 0 ? { inventoryVarianceRial } : {}),
    operatingProfitRial,
    trace: {
      label: 'صورت سود و زیان عملیاتی',
      formula: `فروش خالص (۴۱۰۰${serviceRevenueRial !== 0 ? ' + ۴۲۰۰' : ''} − ۴۱۱۰) − بهای تمام‌شده کالای فروش‌رفته (۵۲۰۰) − خرید دوره‌ای (۵۱۰۰) − هزینه‌های عملیاتی (۶۱۰۰)${
        inventoryVarianceRial !== 0 ? ' − کسری خالص انبار (۵۳۰۰)' : ''
      }`,
      documentIds: ledger.referenceIds.slice(),
      details: [
        `فروش ناخالص: ${formatToman(salesRevenueRial)}`,
        ...(serviceRevenueRial !== 0 ? [`از این مبلغ، درآمد خدمات: ${formatToman(serviceRevenueRial)}`] : []),
        `برگشت از فروش: ${formatToman(salesReturnsRial)}`,
        `بهای تمام‌شده کالای فروش‌رفته (COGS): ${formatToman(cogsRial)}`,
        ...(purchasesRial > 0 ? [`خرید دوره‌ای ثبت‌شده: ${formatToman(purchasesRial)}`] : []),
        `سود ناخالص: ${formatToman(grossProfitRial)}`,
        `هزینه‌های عملیاتی: ${formatToman(expensesRial)}`,
        ...(inventoryVarianceRial !== 0
          ? [`${inventoryVarianceRial > 0 ? 'کسری' : 'اضافی'} انبار: ${formatToman(Math.abs(inventoryVarianceRial))}`]
          : []),
        `سود (زیان) عملیاتی: ${formatToman(operatingProfitRial)}`,
      ],
    },
  };
}

export function computeCashFlowForecast(
  entries: JournalEntry[],
  invoices: InvoiceRecord[],
  checks: CheckRecord[],
  parties: Party[],
  asOfIso: string,
  horizonDays: 30 | 60 | 90,
  scenario: CashFlowScenario = 'baseline',
  excludedCheckId?: string,
  ledger: LedgerAggregate = buildLedgerAggregate(entries)
): CashFlowForecast {
  const liquidity = computeLiquiditySummary(entries, invoices, checks, asOfIso, ledger);
  const startingLiquidRial = liquidity.totalLiquidRial;
  // Party risk only matters for the "exclude risky checks" scenario.
  const highRiskPartyIds =
    scenario === 'exclude_risky_checks'
      ? new Set(
          computePartyBalances(parties, invoices, checks, entries, asOfIso, ledger)
            .filter((p) => p.riskLevel === 'بالا')
            .map((p) => p.partyId)
        )
      : new Set<string>();

  // Build 30-day or 15-day buckets depending on horizon
  const stepDays = horizonDays === 30 ? 10 : horizonDays === 60 ? 15 : 30;
  const bucketCount = Math.ceil(horizonDays / stepDays);
  const bucketInflows = new Array<number>(bucketCount).fill(0);
  const bucketOutflows = new Array<number>(bucketCount).fill(0);
  const docIds: string[] = [];

  const assignToBucket = (daysAhead: number): number | null => {
    if (daysAhead > horizonDays) return null;
    if (daysAhead <= 0) return 0; // overdue expected in near bucket if applicable
    const idx = Math.min(bucketCount - 1, Math.floor((daysAhead - 1) / stepDays));
    return idx;
  };

  for (const chk of checks) {
    if (chk.status !== 'in_flow' && chk.status !== 'deposited') continue;
    if (scenario === 'exclude_specific_check' && excludedCheckId && chk.id === excludedCheckId) continue;
    if (scenario === 'exclude_risky_checks' && chk.direction === 'receivable' && highRiskPartyIds.has(chk.partyId)) {
      continue;
    }

    const daysAhead = diffDaysIso(asOfIso, chk.dueDateIso);
    if (daysAhead < 0) continue; // already overdue check isn't counted as automatic future inflow
    const bIdx = assignToBucket(daysAhead);
    if (bIdx === null) continue;

    docIds.push(chk.id);
    if (chk.direction === 'receivable') {
      bucketInflows[bIdx] += chk.amountRial;
    } else {
      bucketOutflows[bIdx] += chk.amountRial;
    }
  }

  for (const inv of invoices) {
    if (inv.status !== 'confirmed' || invoiceOpenBalanceRial(inv) <= 0) continue;
    const daysAhead = diffDaysIso(asOfIso, inv.dueDateIso);

    if (inv.type === 'sale') {
      if (daysAhead < 0) {
        if (scenario === 'collect_overdue_50') {
          bucketInflows[0] += applyBasisPoints(invoiceOpenBalanceRial(inv), 5000); // 50% integer calc
          docIds.push(inv.id);
        }
        continue;
      }
      const bIdx = assignToBucket(daysAhead);
      if (bIdx !== null) {
        bucketInflows[bIdx] += invoiceOpenBalanceRial(inv);
        docIds.push(inv.id);
      }
    } else if (inv.type === 'purchase') {
      const bIdx = assignToBucket(Math.max(0, daysAhead));
      if (bIdx !== null) {
        bucketOutflows[bIdx] += invoiceOpenBalanceRial(inv);
        docIds.push(inv.id);
      }
    }
  }

  let running = startingLiquidRial;
  let totalInflowRial = 0;
  let totalOutflowRial = 0;
  let lowestProjectedRial = startingLiquidRial;

  const buckets: CashFlowBucket[] = [];
  for (let i = 0; i < bucketCount; i++) {
    const startDay = i * stepDays + 1;
    const endDay = Math.min(horizonDays, (i + 1) * stepDays);
    const inflow = bucketInflows[i];
    const outflow = bucketOutflows[i];
    totalInflowRial += inflow;
    totalOutflowRial += outflow;
    running = running + inflow - outflow;
    if (running < lowestProjectedRial) lowestProjectedRial = running;

    buckets.push({
      label: `روز ${toPersianDigits(startDay)} تا ${toPersianDigits(endDay)}`,
      inflowRial: inflow,
      outflowRial: outflow,
      projectedBalanceRial: running,
    });
  }

  const scenarioLabels: Record<CashFlowScenario, string> = {
    baseline: 'حالت پایه (بر اساس سررسید چک‌ها و فاکتورها)',
    exclude_risky_checks: 'سناریوی احتیاطی (عدم وصول چک مشتریان پرریسک)',
    collect_overdue_50: 'سناریوی پیگیری (وصول ۵۰٪ مطالبات معوق)',
    exclude_specific_check: 'سناریوی آزمایشی (حذف چک انتخاب‌شده)',
  };

  return {
    horizonDays,
    scenario,
    startingLiquidRial,
    totalInflowRial,
    totalOutflowRial,
    endingProjectedRial: running,
    lowestProjectedRial,
    buckets,
    trace: {
      label: `پیش‌بینی جریان نقد ${toPersianDigits(horizonDays)} روزه`,
      formula: 'موجودی نقد و بانک فعلی + ورودی چک‌ها و مطالبات سررسید پیش‌رو − خروجی تعهدات',
      documentIds: Array.from(new Set(docIds)),
      details: [
        `سناریو: ${scenarioLabels[scenario]}`,
        `نقد و بانک فعلی: ${formatToman(startingLiquidRial)}`,
        `ورودی پیش‌بینی‌شده: ${formatToman(totalInflowRial)}`,
        `خروجی پیش‌بینی‌شده: ${formatToman(totalOutflowRial)}`,
        `مانده نقدینگی پایان دوره: ${formatToman(running)}`,
      ],
    },
  };
}

export function computeBalanceSheet(
  entries: JournalEntry[],
  products: Product[],
  asOfDateIso: string,
  ledger: LedgerAggregate = buildLedgerAggregate(entries)
): BalanceSheetSummary {
  const netDebit = (code: AccountCode) => {
    const row = ledger.accounts.get(code);
    return row ? row.debitTotalRial - row.creditTotalRial : 0;
  };
  const netCredit = (code: AccountCode) => {
    const row = ledger.accounts.get(code);
    return row ? row.creditTotalRial - row.debitTotalRial : 0;
  };

  const cashRial = netDebit('1010');
  const bankRial = netDebit('1020');
  const accountsReceivableRial = netDebit('1100');
  const notesReceivableRial = netDebit('1120');
  const ledgerInventoryRial = netDebit('1200');
  const inputVatCreditRial = netDebit('1310');
  const catalogInventoryValuationRial = products.reduce(
    (sum, p) => sum + Math.max(0, p.stockQty) * Math.max(0, p.costPriceRial),
    0
  );

  const totalAssetsRial =
    cashRial +
    bankRial +
    accountsReceivableRial +
    notesReceivableRial +
    ledgerInventoryRial +
    inputVatCreditRial;

  const accountsPayableRial = netCredit('2100');
  const notesPayableRial = netCredit('2120');
  const vatPayableRial = netCredit('2200');
  const totalLiabilitiesRial = accountsPayableRial + notesPayableRial + vatPayableRial;

  const pnl = computeProfitAndLoss(entries, ledger);
  const retainedOperatingEarningsRial = pnl.operatingProfitRial;
  const openingEquityRial = netCredit('3100');
  const openingAndCapitalImbalanceRial =
    totalAssetsRial - totalLiabilitiesRial - retainedOperatingEarningsRial - openingEquityRial;
  const totalEquityRial = retainedOperatingEarningsRial + openingEquityRial + openingAndCapitalImbalanceRial;

  return {
    asOfDateIso,
    assets: {
      cashRial,
      bankRial,
      accountsReceivableRial,
      notesReceivableRial,
      inventoryCostRial: ledgerInventoryRial,
      inputVatCreditRial,
      totalAssetsRial,
    },
    liabilities: {
      accountsPayableRial,
      notesPayableRial,
      vatPayableRial,
      totalLiabilitiesRial,
    },
    equity: {
      retainedOperatingEarningsRial,
      ...(openingEquityRial !== 0 ? { openingEquityRial } : {}),
      openingAndCapitalImbalanceRial,
      totalEquityRial,
    },
    balanced: openingAndCapitalImbalanceRial === 0,
    trace: {
      label: 'ترازنامه (Balance Sheet)',
      formula: 'دارایی‌ها = بدهی‌ها + حقوق صاحبان سرمایه (سود انباشته عملیاتی)',
      documentIds: ledger.referenceIds.slice(),
      details: [
        `مجموع دارایی‌ها: ${formatToman(totalAssetsRial)} (ارزش دفتری انبار: ${formatToman(ledgerInventoryRial)} · کاتالوگ: ${formatToman(catalogInventoryValuationRial)})`,
        `مجموع بدهی‌ها: ${formatToman(totalLiabilitiesRial)}`,
        `حقوق صاحبان سرمایه و سود انباشته: ${formatToman(totalEquityRial)}`,
      ],
    },
  };
}

export function computeCashFlowStatement(entries: JournalEntry[]): CashFlowStatementSummary {
  let openingAndCapitalRial = 0;
  let operatingCashInRial = 0;
  let operatingCashOutRial = 0;
  const docIds: string[] = [];

  for (const entry of entries) {
    let touched = false;
    // Net per document, so moving money between the cash box and the bank is neither money in nor out.
    let cashNetRial = 0;
    let equityNetRial = 0;
    for (const line of entry.lines) {
      if (line.accountCode === '1010' || line.accountCode === '1020') {
        cashNetRial += line.debitRial - line.creditRial;
        touched = true;
      } else if (line.accountCode === '3100') {
        equityNetRial += line.creditRial - line.debitRial;
      }
    }
    if (!touched) continue;
    docIds.push(entry.referenceId);
    // The part of this document's cash that the opening balance or the owners account for is not operations.
    const fromOwnersRial =
      Math.sign(cashNetRial) === Math.sign(equityNetRial)
        ? Math.sign(cashNetRial) * Math.min(Math.abs(cashNetRial), Math.abs(equityNetRial))
        : 0;
    const operatingRial = cashNetRial - fromOwnersRial;
    openingAndCapitalRial += fromOwnersRial;
    if (operatingRial > 0) operatingCashInRial += operatingRial;
    else operatingCashOutRial -= operatingRial;
  }

  const netOperatingCashFlowRial = operatingCashInRial - operatingCashOutRial;
  const endingCashAndBankRial = openingAndCapitalRial + netOperatingCashFlowRial;

  return {
    openingAndCapitalRial,
    operatingCashInRial,
    operatingCashOutRial,
    netOperatingCashFlowRial,
    endingCashAndBankRial,
    trace: {
      label: 'صورت جریان وجوه نقد',
      formula:
        'ورودی و خروجی نقد و بانک (۱۰۱۰ و ۱۰۲۰) در هر سند، جدا از بخشی که طرف آن سرمایه و مانده افتتاحیه (۳۱۰۰) است؛ جابه‌جایی میان صندوق و بانک شمرده نمی‌شود',
      documentIds: Array.from(new Set(docIds)),
      details: [
        `مانده افتتاحیه و سرمایه: ${formatToman(openingAndCapitalRial)}`,
        `ورودی نقد عملیاتی: ${formatToman(operatingCashInRial)}`,
        `خروجی نقد عملیاتی: ${formatToman(operatingCashOutRial)}`,
        `خالص جریان نقد عملیاتی: ${formatToman(netOperatingCashFlowRial)}`,
        `مانده نقد و بانک: ${formatToman(endingCashAndBankRial)}`,
      ],
    },
  };
}

/**
 * Simulates the deterministic cash & shortfall impact if a specific receivable check
 * (or the soonest active receivable check, e.g. tomorrow's check) bounces instead of clearing.
 */
export function simulateCheckBounceImpact(
  entries: JournalEntry[],
  invoices: InvoiceRecord[],
  checks: CheckRecord[],
  asOfIso: string,
  targetCheckId?: string,
  ledger?: LedgerAggregate
): CheckBounceImpactReport {
  const liquidity = computeLiquiditySummary(entries, invoices, checks, asOfIso, ledger);
  const tomorrowIso = addDaysIso(asOfIso, 1);

  const activeReceivables = checks
    .filter((c) => c.direction === 'receivable' && (c.status === 'in_flow' || c.status === 'deposited'))
    .sort((a, b) => a.dueDateIso.localeCompare(b.dueDateIso));

  const target =
    (targetCheckId ? activeReceivables.find((c) => c.id === targetCheckId) : undefined) ??
    activeReceivables.find((c) => c.dueDateIso === tomorrowIso) ??
    activeReceivables[0];

  const projected7dLiquidBeforeRial =
    liquidity.totalLiquidRial + liquidity.receivablesDue7DaysRial - liquidity.payablesDue7DaysRial;

  if (!target) {
    return {
      dueDateIso: tomorrowIso,
      checkAmountRial: 0,
      currentLiquidRial: liquidity.totalLiquidRial,
      projected7dLiquidBeforeRial,
      projected7dLiquidIfBouncedRial: projected7dLiquidBeforeRial,
      shortfallRiskRial: projected7dLiquidBeforeRial < 0 ? Math.abs(projected7dLiquidBeforeRial) : 0,
      summaryFa: 'در حال حاضر چک دریافتنی فعالی در جریان نیست تا ریسک برگشت آن نقدینگی ۷ روزه را تغییر دهد.',
      trace: liquidity.traces.receivables7d,
    };
  }

  const dueDiff = diffDaysIso(asOfIso, target.dueDateIso);
  const wasCountedIn7d = dueDiff <= 7;
  const projected7dLiquidIfBouncedRial = wasCountedIn7d
    ? projected7dLiquidBeforeRial - target.amountRial
    : projected7dLiquidBeforeRial;
  const shortfallRiskRial =
    projected7dLiquidIfBouncedRial < 0 ? Math.abs(projected7dLiquidIfBouncedRial) : 0;

  const summaryFa =
    shortfallRiskRial > 0
      ? `اگر چک ${target.partyName} (سررسید ${toPersianDigits(target.dueDateIso)}، مبلغ ${formatToman(
          target.amountRial
        )}) پاس نشود، نقدینگی ۷ روز آینده با کسری ${formatToman(shortfallRiskRial)} مواجه می‌شود.`
      : `در صورت برگشت چک ${target.partyName} به مبلغ ${formatToman(
          target.amountRial
        )}، تراز نقدینگی پیش‌بینی‌شده ۷ روزه همچنان مثبت و برابر ${formatToman(
          projected7dLiquidIfBouncedRial
        )} خواهد بود.`;

  return {
    targetCheckId: target.id,
    targetCheckSerial: target.serialNumber,
    partyName: target.partyName,
    dueDateIso: target.dueDateIso,
    checkAmountRial: target.amountRial,
    currentLiquidRial: liquidity.totalLiquidRial,
    projected7dLiquidBeforeRial,
    projected7dLiquidIfBouncedRial,
    shortfallRiskRial,
    summaryFa,
    trace: {
      label: `تحلیل ریسک برگشت چک ${target.serialNumber}`,
      formula: 'موجودی نقد و بانک + ورودی‌های ۷ روزه − پرداختنی‌های ۷ روزه − مبلغ چک مشکوک',
      documentIds: [target.id, ...liquidity.traces.payables7d.documentIds],
      details: [
        `نقد و بانک فعلی: ${formatToman(liquidity.totalLiquidRial)}`,
        `پیش‌بینی خالص ۷ روزه با وصول چک: ${formatToman(projected7dLiquidBeforeRial)}`,
        `پیش‌بینی ۷ روزه در صورت برگشت چک: ${formatToman(projected7dLiquidIfBouncedRial)}`,
      ],
    },
  };
}

/**
 * Detects potential duplicate customers/suppliers using normalized Persian names & phone numbers.
 */
export function findDuplicateParties(parties: Party[]): DuplicatePartyMatch[] {
  const matches: DuplicatePartyMatch[] = [];
  const seenPairs = new Set<string>();
  const count = parties.length;

  // Normalise once per party (was re-done for every pair).
  const phones: string[] = new Array(count);
  const names: string[] = new Array(count);
  // Indices (ascending) of parties sharing each matchable phone number.
  const indicesByPhone = new Map<string, number[]>();
  for (let i = 0; i < count; i++) {
    const p = parties[i];
    phones[i] = toAsciiDigits(p.phone).replace(/\D/g, '');
    names[i] = normalizePersianTight(p.name.replace(/\([^)]*\)/g, ''));
    if (phones[i].length >= 8) {
      const group = indicesByPhone.get(phones[i]);
      if (group) group.push(i);
      else indicesByPhone.set(phones[i], [i]);
    }
  }

  const record = (i: number, j: number, reason: string) => {
    const a = parties[i];
    const b = parties[j];
    const key = `${a.id}:${b.id}`;
    if (seenPairs.has(key)) return;
    seenPairs.add(key);
    matches.push({
      primaryPartyId: a.id,
      primaryPartyName: a.name,
      duplicatePartyId: b.id,
      duplicatePartyName: b.name,
      reason,
    });
  };

  for (let i = 0; i < count; i++) {
    const phoneA = phones[i];
    const nameA = names[i];
    const phoneMatchable = phoneA.length >= 8;

    if (nameA.length >= 4) {
      // Name containment cannot be indexed; scan later parties with pre-normalised values.
      for (let j = i + 1; j < count; j++) {
        if (phoneMatchable && phoneA === phones[j]) {
          record(i, j, 'شماره تماس یکسان');
        } else {
          const nameB = names[j];
          if (nameA === nameB || nameA.includes(nameB) || nameB.includes(nameA)) {
            record(i, j, 'نام مشابه در سیستم');
          }
        }
      }
    } else if (phoneMatchable) {
      // Short name: only a same-phone partner can match, so look it up instead of scanning.
      const group = indicesByPhone.get(phoneA);
      if (!group || group.length < 2) continue;
      for (const j of group) {
        if (j > i) record(i, j, 'شماره تماس یکسان');
      }
    }
  }
  return matches;
}

export function computeCustomerLtv(
  parties: Party[],
  invoices: InvoiceRecord[]
): Array<{ partyId: string; partyName: string; totalNetSalesRial: number; orderCount: number }> {
  const stats = new Map<string, { sum: number; count: number }>();
  for (const inv of invoices) {
    if (inv.status !== 'confirmed' || inv.docKind === 'quote' || inv.docKind === 'proforma') continue;
    if (inv.type === 'sale') {
      const cur = stats.get(inv.partyId) ?? { sum: 0, count: 0 };
      cur.sum += inv.grandTotalRial;
      cur.count += 1;
      stats.set(inv.partyId, cur);
    } else if (inv.type === 'sale_return') {
      const cur = stats.get(inv.partyId) ?? { sum: 0, count: 0 };
      cur.sum -= inv.grandTotalRial;
      stats.set(inv.partyId, cur);
    }
  }
  return parties
    .filter((p) => p.type === 'customer' || p.type === 'both')
    .map((p) => {
      const s = stats.get(p.id) ?? { sum: 0, count: 0 };
      return {
        partyId: p.id,
        partyName: p.name,
        totalNetSalesRial: Math.max(0, s.sum),
        orderCount: s.count,
      };
    })
    .sort((a, b) => b.totalNetSalesRial - a.totalNetSalesRial);
}

/**
 * Tracks purchase unit price movements per product across supplier invoices.
 */
export function analyzeSupplierPriceHistory(
  invoices: InvoiceRecord[],
  products: Product[]
): SupplierPriceDelta[] {
  const prodMap = new Map(products.map((p) => [p.id, p]));
  const historyByProd = new Map<
    string,
    Array<{ dateIso: string; unitCostRial: number; supplierName: string }>
  >();

  const purchases = invoices
    .filter((i) => i.type === 'purchase' && i.status === 'confirmed')
    .sort((a, b) => a.issueDateIso.localeCompare(b.issueDateIso));

  for (const inv of purchases) {
    for (const line of inv.lines) {
      if (!line.productId) continue;
      const arr = historyByProd.get(line.productId) ?? [];
      arr.push({
        dateIso: inv.issueDateIso,
        unitCostRial: line.unitPriceRial,
        supplierName: inv.partyName,
      });
      historyByProd.set(line.productId, arr);
    }
  }

  const deltas: SupplierPriceDelta[] = [];
  for (const [productId, pts] of historyByProd.entries()) {
    const prod = prodMap.get(productId);
    if (!prod) continue;
    const latest = pts[pts.length - 1];
    const previous = pts.length >= 2 ? pts[pts.length - 2].unitCostRial : prod.costPriceRial;
    const deltaRial = latest.unitCostRial - previous;
    const deltaPct = previous > 0 ? Math.round((deltaRial / previous) * 100) : 0;
    deltas.push({
      productId,
      productName: prod.name,
      latestSupplierName: latest.supplierName,
      previousUnitCostRial: previous,
      latestUnitCostRial: latest.unitCostRial,
      deltaRial,
      deltaPct,
      latestDateIso: latest.dateIso,
    });
  }

  return deltas.sort((a, b) => Math.abs(b.deltaPct) - Math.abs(a.deltaPct));
}

/**
 * Three-way purchasing & invoice anomaly check:
 * flags duplicate supplier/sales invoices and >10% price variance vs catalog/order baseline.
 */
export function performThreeWayMatch(
  invoices: InvoiceRecord[],
  products: Product[]
): ThreeWayMatchIssue[] {
  const issues: ThreeWayMatchIssue[] = [];
  const prodMap = new Map(products.map((p) => [p.id, p]));
  const seenSignatures = new Map<string, InvoiceRecord>();

  for (const inv of invoices) {
    // A converted quote or order is closed: the invoice made from it carries the same figures.
    if (inv.status === 'reversed' || inv.status === 'converted') continue;
    const sig = `${inv.type}:${inv.partyId}:${inv.issueDateIso}:${inv.grandTotalRial}`;
    const prior = seenSignatures.get(sig);
    if (prior) {
      issues.push({
        invoiceId: inv.id,
        invoiceNumber: inv.number,
        partyName: inv.partyName,
        issueType: 'duplicate_suspected',
        description: `احتمال سند تکراری با ${prior.number} (${inv.partyName}، مبلغ ${formatToman(inv.grandTotalRial)})`,
        varianceRial: inv.grandTotalRial,
      });
    } else {
      seenSignatures.set(sig, inv);
    }

    if (inv.type === 'purchase' && inv.status === 'confirmed') {
      for (const line of inv.lines) {
        if (!line.productId) continue;
        const prod = prodMap.get(line.productId);
        if (!prod || prod.costPriceRial <= 0) continue;
        const diffPerUnit = line.unitPriceRial - prod.costPriceRial;
        if (Math.abs(diffPerUnit) > Math.round(prod.costPriceRial * 0.1)) {
          issues.push({
            invoiceId: inv.id,
            invoiceNumber: inv.number,
            partyName: inv.partyName,
            issueType: 'price_variance',
            description: `اختلاف قیمت خرید «${line.description}» در ${inv.number} نسبت به نرخ پایه انبار`,
            varianceRial: diffPerUnit * line.qty,
          });
        }
      }
    }
  }
  return issues;
}

export interface InvoiceImpactSimulation {
  subtotalRial: number;
  discountRial: number;
  grandTotalRial: number;
  /** `null` in this and the next three: a line has no known product, so its cost is not known either. */
  estimatedCostRial: number | null;
  grossProfitRial: number | null;
  grossMarginPct: number | null;
  marginBeforeDiscountPct: number | null;
  liquidDeltaNowRial: number;
  deferredReceivableRial: number;
  projectedLiquidAfterRial: number;
  marginWarning: boolean;
  alternativeSuggestionFa?: string;
}

/**
 * Deterministic digital-twin simulator for an invoice draft:
 * computes instant profit-margin and cash-flow impact plus a profit-preserving alternative.
 */
export function simulateInvoiceImpact(params: {
  type: InvoiceInput['type'];
  lines: InvoiceInput['lines'];
  products: Product[];
  discountRial?: number;
  paymentMode: 'credit' | 'cash' | 'bank' | 'check';
  dueDays: number;
  currentLiquidRial: number;
  minHealthyMarginPct?: number;
}): InvoiceImpactSimulation {
  const {
    type,
    lines,
    products,
    discountRial = 0,
    paymentMode,
    dueDays,
    currentLiquidRial,
    minHealthyMarginPct = 12,
  } = params;

  const prodMap = new Map(products.map((p) => [p.id, p]));
  let subtotalRial = 0;
  let estimatedCostRial: number | null = 0;

  for (const l of lines) {
    const qty = Math.max(0, Math.trunc(l.qty));
    const unitPrice = Math.max(0, Math.trunc(l.unitPriceRial));
    subtotalRial += qty * unitPrice;
    const prod = l.productId ? prodMap.get(l.productId) : undefined;
    if (!prod) estimatedCostRial = null;
    else if (estimatedCostRial !== null) estimatedCostRial += qty * (prod.kind === 'service' ? 0 : Math.max(0, prod.costPriceRial));
  }

  const safeDiscount = Math.min(subtotalRial, Math.max(0, Math.trunc(discountRial)));
  const grandTotalRial = Math.max(0, subtotalRial - safeDiscount);
  const profitOn = (revenueRial: number): number | null =>
    type === 'purchase' ? 0 : estimatedCostRial === null ? null : revenueRial - estimatedCostRial;
  const marginOn = (revenueRial: number): number | null => {
    const profitRial = profitOn(revenueRial);
    if (profitRial === null) return null;
    return type === 'purchase' || revenueRial <= 0 ? 0 : Math.round((profitRial / revenueRial) * 1000) / 10;
  };
  const grossProfitRial = profitOn(grandTotalRial);
  const marginBeforeDiscountPct = marginOn(subtotalRial);
  const grossMarginPct = marginOn(grandTotalRial);

  const isImmediate = paymentMode === 'cash' || paymentMode === 'bank';
  const sign = type === 'purchase' ? -1 : 1;
  const liquidDeltaNowRial = isImmediate ? sign * grandTotalRial : 0;
  const deferredReceivableRial = isImmediate ? 0 : sign * grandTotalRial;
  const projectedLiquidAfterRial = currentLiquidRial + liquidDeltaNowRial;

  const marginWarning = type === 'sale' && grossMarginPct !== null && grossMarginPct < minHealthyMarginPct;
  let alternativeSuggestionFa: string | undefined;

  if (type === 'sale' && safeDiscount > 0 && marginWarning && estimatedCostRial !== null) {
    const minPriceForTarget =
      minHealthyMarginPct < 100
        ? Math.ceil(estimatedCostRial / (1 - minHealthyMarginPct / 100))
        : subtotalRial;
    const maxSafeDiscount = Math.max(0, subtotalRial - minPriceForTarget);
    const maxSafePct = subtotalRial > 0 ? Math.floor((maxSafeDiscount / subtotalRial) * 100) : 0;
    alternativeSuggestionFa =
      maxSafeDiscount > 0
        ? `به‌جای تخفیف فعلی، سقف تخفیف را روی ${toPersianDigits(maxSafePct)}٪ (${formatToman(maxSafeDiscount)}) نگه دارید تا حاشیه سود بالای ${toPersianDigits(minHealthyMarginPct)}٪ بماند و مابقی را به‌صورت مهلت تسویه ${toPersianDigits(Math.max(15, dueDays))} روزه با چک صیادی بدهید.`
        : `حاشیه سود این کالا پایین‌تر از ${toPersianDigits(minHealthyMarginPct)}٪ است؛ به‌جای تخفیف نقدی، پیشنهاد تسویه مرحله‌ای با چک صیادی یا افزودن کالای مکمل با حاشیه سود بالاتر را بررسی کنید.`;
  } else if (type === 'sale' && !isImmediate && dueDays >= 45) {
    alternativeSuggestionFa = `مدت تسویه ${toPersianDigits(dueDays)} روزه فشار نقدینگی ایجاد می‌کند؛ دریافت ۳۰٪ نقد و مابقی با چک صیادی ۳۰ روزه نقدینگی فوری را متعادل‌تر می‌کند.`;
  }

  return {
    subtotalRial,
    discountRial: safeDiscount,
    grandTotalRial,
    estimatedCostRial,
    grossProfitRial,
    grossMarginPct,
    marginBeforeDiscountPct,
    liquidDeltaNowRial,
    deferredReceivableRial,
    projectedLiquidAfterRial,
    marginWarning,
    alternativeSuggestionFa,
  };
}


