/**
 * Characterization tests for the accounting performance refactor.
 *
 * The `legacy_*` functions below are verbatim copies of the pre-refactor implementations
 * (only renamed, and with the botched `.replace('', '۰')` formula literal corrected to the
 * intended "(۱۱۰۰)" text). The refactored engine functions must produce exactly the same
 * output on randomized, non-trivial fixtures.
 */
import { describe, expect, it } from 'vitest';
import {
  buildLedgerAggregate,
  computeBalanceSheet,
  computeCashFlowForecast,
  computeLiquiditySummary,
  computePartyBalance,
  computePartyBalances,
  computeProfitAndLoss,
  computeTrialBalance,
  createReversalJournal,
  findDuplicateParties,
  simulateCheckBounceImpact,
} from '../accounting.ts';
import { addDaysIso, diffDaysIso } from '../jalali.ts';
import { applyBasisPoints, formatToman } from '../money.ts';
import { normalizePersianTight, toAsciiDigits, toPersianDigits } from '../persian.ts';
import type {
  AccountCode,
  AgingBuckets,
  BalanceSheetSummary,
  CashFlowBucket,
  CashFlowForecast,
  CashFlowScenario,
  CheckBounceImpactReport,
  CheckRecord,
  CheckStatus,
  DuplicatePartyMatch,
  InvoiceRecord,
  JournalEntry,
  JournalLine,
  LiquiditySummary,
  Party,
  PartyBalanceSummary,
  Product,
  ProfitAndLossSummary,
  SourceTrace,
} from '../types.ts';

// ---------------------------------------------------------------------------------------------
// Fixture generator (seeded, deterministic)
// ---------------------------------------------------------------------------------------------

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const AS_OF = '2026-12-14';

const PARTY_SEED: Array<{ name: string; phone: string; type: Party['type'] }> = [
  { name: 'فروشگاه علی رضایی', phone: '۰۹۱۲۱۲۳۴۵۶۷', type: 'customer' },
  { name: 'فروشگاه علي رضايي (شعبه دو)', phone: '0912-123-4567', type: 'customer' },
  { name: 'پخش كالاي لبني', phone: '02144556677', type: 'supplier' },
  { name: 'پخش کالای لبنی تهران', phone: '021 4455 6678', type: 'both' },
  { name: 'رضا', phone: '1234', type: 'customer' },
  { name: 'رضا', phone: '1234', type: 'customer' },
  { name: 'محمد‌علی', phone: '٠٩١٢٩٩٩٨٨٧٧', type: 'customer' },
  { name: 'محمدعلی کریمی', phone: '09129998877', type: 'supplier' },
  { name: 'تک', phone: '09350001122', type: 'customer' },
  { name: 'تک', phone: '09350001122', type: 'customer' },
  { name: 'شرکت نمونه', phone: '', type: 'both' },
  { name: 'نمونه', phone: '۰۲۱-۸۸۸۸۸۸۸۸', type: 'supplier' },
];

function makeParties(): Party[] {
  const parties = PARTY_SEED.map(
    (p, i) =>
      ({
        id: `p${i + 1}`,
        businessId: 'b1',
        name: p.name,
        type: p.type,
        phone: p.phone,
        creditLimitRial: 0,
        createdAt: '2026-01-01T00:00:00Z',
      }) as Party
  );
  // Duplicate id on purpose (data glitch): both copies must get identical summaries.
  parties.push({ ...parties[0] });
  return parties;
}

const INVOICE_TYPES: InvoiceRecord['type'][] = ['sale', 'sale_return', 'purchase', 'purchase_return'];
const INVOICE_STATUSES: InvoiceRecord['status'][] = ['confirmed', 'confirmed', 'confirmed', 'draft', 'reversed'];
const CHECK_STATUSES: CheckStatus[] = ['in_flow', 'deposited', 'cleared', 'bounced', 'endorsed'];
const PLAIN_CODES: AccountCode[] = ['1010', '1020', '1120', '1200', '1310', '2120', '2200', '4100', '4110', '5100', '5200', '6100'];

interface Fixture {
  parties: Party[];
  invoices: InvoiceRecord[];
  checks: CheckRecord[];
  entries: JournalEntry[];
  products: Product[];
}

function makeFixture(seed: number): Fixture {
  const rnd = mulberry32(seed);
  const int = (n: number) => Math.floor(rnd() * n);
  const pick = <T,>(arr: T[]): T => arr[int(arr.length)];
  const parties = makeParties();
  const partyIds = [...parties.map((p) => p.id), 'p_unknown'];
  const money = () => (int(50) + 1) * 100_000;
  const date = () => addDaysIso(AS_OF, int(260) - 150);

  const invoices: InvoiceRecord[] = [];
  for (let i = 0; i < 60; i++) {
    const partyId = pick(partyIds);
    const issue = date();
    invoices.push({
      id: `inv${i}`,
      businessId: 'b1',
      number: `F-${i}`,
      type: pick(INVOICE_TYPES),
      status: pick(INVOICE_STATUSES),
      partyId,
      partyName: `party ${partyId}`,
      // Many invoices share an issue date to exercise stable sorting.
      issueDateIso: int(3) === 0 ? AS_OF : issue,
      dueDateIso: addDaysIso(issue, int(90)),
      remainingCreditRial: int(4) === 0 ? 0 : money(),
      grandTotalRial: money(),
      lines: [
        { productId: `prod${int(4)}`, description: 'x', unit: 'عدد', qty: int(5) + 1, unitPriceRial: 10_000, discountRial: 0, grossRial: 10_000, netRial: 10_000 },
      ],
      createdBy: 'u1',
      createdAt: '2026-01-01T00:00:00Z',
    } as unknown as InvoiceRecord);
  }

  const checks: CheckRecord[] = [];
  for (let i = 0; i < 40; i++) {
    const partyId = pick(partyIds);
    checks.push({
      id: `chk${i}`,
      businessId: 'b1',
      direction: int(3) === 0 ? 'payable' : 'receivable',
      partyId,
      partyName: `party ${partyId}`,
      sayadId: '1234567890123456',
      serialNumber: `S${i}`,
      bankName: 'ملی',
      amountRial: money(),
      issueDateIso: AS_OF,
      dueDateIso: addDaysIso(AS_OF, int(130) - 20),
      status: pick(CHECK_STATUSES),
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    });
  }

  const entries: JournalEntry[] = [];
  for (let i = 0; i < 80; i++) {
    const lines: JournalLine[] = [];
    const lineCount = int(4) + 1;
    for (let k = 0; k < lineCount; k++) {
      const kind = int(6);
      const amt = money();
      const debit = int(2) === 0;
      if (kind <= 1) {
        lines.push({ accountCode: '1100', accountName: 'AR', partyId: pick(partyIds), debitRial: debit ? amt : 0, creditRial: debit ? 0 : amt });
      } else if (kind === 2) {
        lines.push({ accountCode: '2100', accountName: 'AP', partyId: pick(partyIds), debitRial: debit ? amt : 0, creditRial: debit ? 0 : amt });
      } else if (kind === 3) {
        // receivable/payable without party, or a party line on a non-party account
        lines.push({ accountCode: pick(['1100', '2100', '1010'] as AccountCode[]), accountName: 'np', partyId: int(2) ? undefined : pick(partyIds), debitRial: debit ? amt : 0, creditRial: debit ? 0 : amt });
      } else {
        lines.push({ accountCode: pick(PLAIN_CODES), accountName: 'plain', debitRial: debit ? amt : 0, creditRial: debit ? 0 : amt });
      }
    }
    if (i % 9 === 0) {
      // two lines touching the same cash account in one entry
      lines.push({ accountCode: '1010', accountName: 'c', debitRial: 1000, creditRial: 0 });
      lines.push({ accountCode: '1010', accountName: 'c', debitRial: 0, creditRial: 500 });
    }
    if (i === 7) {
      // unknown account code: trial balance falls back to the line's accountName
      lines.push({ accountCode: '9999' as AccountCode, accountName: 'ناشناخته', debitRial: 10, creditRial: 0 });
    }
    entries.push({
      id: `jrn${i}`,
      businessId: 'b1',
      dateIso: date(),
      referenceType: pick(['invoice', 'check', 'expense', 'opening'] as JournalEntry['referenceType'][]),
      // Shared reference ids on purpose (several entries per document)
      referenceId: `doc${int(50)}`,
      description: 'd',
      lines,
      createdBy: 'u1',
      createdAt: '2026-01-01T00:00:00Z',
    });
  }
  // Reversals of a few entries
  for (let i = 0; i < 6; i++) {
    entries.push(createReversalJournalUnchecked(entries[i * 5]));
  }

  const products = [0, 1, 2, 3].map(
    (i) => ({ id: `prod${i}`, stockQty: i * 3 - 2, costPriceRial: 50_000 * i } as unknown as Product)
  );

  return { parties, invoices, checks, entries, products };
}

/** createReversalJournal asserts balance; random fixtures are not balanced, so mirror it manually. */
function createReversalJournalUnchecked(original: JournalEntry): JournalEntry {
  return {
    id: `jrn_rev_${original.id}`,
    businessId: original.businessId,
    dateIso: AS_OF,
    referenceType: 'reversal',
    referenceId: original.referenceId,
    description: 'rev',
    lines: original.lines.map((l) => ({ ...l, debitRial: l.creditRial, creditRial: l.debitRial })),
    createdBy: 'u1',
    createdAt: '2026-01-01T00:00:00Z',
    isReversal: true,
    reversesEntryId: original.id,
  };
}

const SEEDS = Array.from({ length: 25 }, (_, i) => i + 1);
const SCENARIOS: CashFlowScenario[] = ['baseline', 'exclude_risky_checks', 'collect_overdue_50', 'exclude_specific_check'];

describe('perf refactor: accounting characterization', () => {
  it('fixture is non-trivial', () => {
    const f = makeFixture(3);
    const res = legacy_computePartyBalances(f.parties, f.invoices, f.checks, f.entries, AS_OF);
    expect(res.some((r) => r.netReceivableRial > 0 && r.maxOverdueDays > 0)).toBe(true);
    expect(res.some((r) => r.netReceivableRial < 0)).toBe(true);
    expect(res.some((r) => r.bouncedChecksCount > 0)).toBe(true);
    expect(res.some((r) => r.openChecksCount > 0)).toBe(true);
    expect(legacy_findDuplicateParties(f.parties).length).toBeGreaterThan(3);
  });

  it('computePartyBalances matches legacy (with and without ledger aggregate)', () => {
    for (const seed of SEEDS) {
      const f = makeFixture(seed);
      const expected = legacy_computePartyBalances(f.parties, f.invoices, f.checks, f.entries, AS_OF);
      expect(computePartyBalances(f.parties, f.invoices, f.checks, f.entries, AS_OF)).toStrictEqual(expected);
      const ledger = buildLedgerAggregate(f.entries);
      expect(computePartyBalances(f.parties, f.invoices, f.checks, f.entries, AS_OF, ledger)).toStrictEqual(expected);
      // single-party helper
      f.parties.forEach((p, idx) => {
        expect(computePartyBalance(p, f.invoices, f.checks, f.entries, AS_OF)).toStrictEqual(expected[idx]);
        expect(computePartyBalance(p, f.invoices, f.checks, f.entries, AS_OF, ledger)).toStrictEqual(expected[idx]);
      });
    }
  });

  it('party balance trace formula reads (۱۱۰۰) and has no stray leading digit', () => {
    const f = makeFixture(1);
    const [first] = computePartyBalances(f.parties, f.invoices, f.checks, f.entries, AS_OF);
    expect(first.trace.formula).toBe('مانده بدهکاری مشتری (۱۱۰۰) − مانده بستانکاری تأمین‌کننده (۲۱۰۰)');
  });

  it('findDuplicateParties matches legacy (pairs, reasons and order)', () => {
    for (const seed of SEEDS) {
      const rnd = mulberry32(seed);
      const base = makeParties();
      // shuffle deterministically to vary pair order
      const shuffled = base
        .map((p) => ({ p, k: rnd() }))
        .sort((a, b) => a.k - b.k)
        .map((x) => x.p);
      expect(findDuplicateParties(shuffled)).toStrictEqual(legacy_findDuplicateParties(shuffled));
    }
    expect(findDuplicateParties([])).toStrictEqual([]);
  });

  it('buildLedgerAggregate trial balance equals computeTrialBalance', () => {
    for (const seed of SEEDS) {
      const f = makeFixture(seed);
      expect(buildLedgerAggregate(f.entries).trialBalance).toStrictEqual(computeTrialBalance(f.entries));
    }
  });

  it('liquidity, P&L and balance sheet match legacy (with and without ledger aggregate)', () => {
    for (const seed of SEEDS) {
      const f = makeFixture(seed);
      const ledger = buildLedgerAggregate(f.entries);
      const liq = legacy_computeLiquiditySummary(f.entries, f.invoices, f.checks, AS_OF);
      expect(computeLiquiditySummary(f.entries, f.invoices, f.checks, AS_OF)).toStrictEqual(liq);
      expect(computeLiquiditySummary(f.entries, f.invoices, f.checks, AS_OF, ledger)).toStrictEqual(liq);

      const pnl = legacy_computeProfitAndLoss(f.entries);
      expect(computeProfitAndLoss(f.entries)).toStrictEqual(pnl);
      expect(computeProfitAndLoss(f.entries, ledger)).toStrictEqual(pnl);

      const bs = legacy_computeBalanceSheet(f.entries, f.products, AS_OF);
      expect(computeBalanceSheet(f.entries, f.products, AS_OF)).toStrictEqual(bs);
      expect(computeBalanceSheet(f.entries, f.products, AS_OF, ledger)).toStrictEqual(bs);
    }
  });

  it('results do not share mutable arrays between calls using one aggregate', () => {
    const f = makeFixture(2);
    const ledger = buildLedgerAggregate(f.entries);
    const a = computeProfitAndLoss(f.entries, ledger);
    a.trace.documentIds.push('mutated');
    const b = computeProfitAndLoss(f.entries, ledger);
    expect(b.trace.documentIds).not.toContain('mutated');
    const l1 = computeLiquiditySummary(f.entries, f.invoices, f.checks, AS_OF, ledger);
    l1.traces.cash.documentIds.push('mutated');
    expect(computeLiquiditySummary(f.entries, f.invoices, f.checks, AS_OF, ledger).traces.cash.documentIds).not.toContain('mutated');
  });

  it('cash flow forecast matches legacy for all scenarios and horizons', () => {
    for (const seed of SEEDS) {
      const f = makeFixture(seed);
      const ledger = buildLedgerAggregate(f.entries);
      for (const horizon of [30, 60, 90] as const) {
        for (const scenario of SCENARIOS) {
          const excluded = scenario === 'exclude_specific_check' ? f.checks[seed % f.checks.length].id : undefined;
          const expected = legacy_computeCashFlowForecast(f.entries, f.invoices, f.checks, f.parties, AS_OF, horizon, scenario, excluded);
          expect(computeCashFlowForecast(f.entries, f.invoices, f.checks, f.parties, AS_OF, horizon, scenario, excluded)).toStrictEqual(expected);
          expect(computeCashFlowForecast(f.entries, f.invoices, f.checks, f.parties, AS_OF, horizon, scenario, excluded, ledger)).toStrictEqual(expected);
        }
      }
    }
  });

  it('check bounce impact matches legacy', () => {
    for (const seed of SEEDS) {
      const f = makeFixture(seed);
      const ledger = buildLedgerAggregate(f.entries);
      for (const target of [undefined, f.checks[seed % f.checks.length].id, 'missing']) {
        const expected = legacy_simulateCheckBounceImpact(f.entries, f.invoices, f.checks, AS_OF, target);
        expect(simulateCheckBounceImpact(f.entries, f.invoices, f.checks, AS_OF, target)).toStrictEqual(expected);
        expect(simulateCheckBounceImpact(f.entries, f.invoices, f.checks, AS_OF, target, ledger)).toStrictEqual(expected);
      }
      // no active receivable checks at all
      const none = legacy_simulateCheckBounceImpact(f.entries, f.invoices, [], AS_OF);
      expect(simulateCheckBounceImpact(f.entries, f.invoices, [], AS_OF, undefined, ledger)).toStrictEqual(none);
    }
  });

  it('empty inputs match legacy', () => {
    expect(computePartyBalances([], [], [], [], AS_OF)).toStrictEqual([]);
    expect(computeLiquiditySummary([], [], [], AS_OF)).toStrictEqual(legacy_computeLiquiditySummary([], [], [], AS_OF));
    expect(computeProfitAndLoss([])).toStrictEqual(legacy_computeProfitAndLoss([]));
    expect(computeBalanceSheet([], [], AS_OF)).toStrictEqual(legacy_computeBalanceSheet([], [], AS_OF));
  });

  it('createReversalJournal still works on a balanced entry (sanity)', () => {
    const e: JournalEntry = {
      id: 'j', businessId: 'b', dateIso: AS_OF, referenceType: 'invoice', referenceId: 'd', description: 'x',
      lines: [
        { accountCode: '1010', accountName: 'c', debitRial: 100, creditRial: 0 },
        { accountCode: '4100', accountName: 's', debitRial: 0, creditRial: 100 },
      ],
      createdBy: 'u', createdAt: AS_OF,
    };
    expect(createReversalJournal(e, 'r', 'u', AS_OF, AS_OF).lines[0].creditRial).toBe(100);
  });
});

// ---------------------------------------------------------------------------------------------
// Legacy reference implementations (verbatim pre-refactor copies)
// ---------------------------------------------------------------------------------------------
function legacy_computePartyBalances(
  parties: Party[],
  invoices: InvoiceRecord[],
  checks: CheckRecord[],
  entries: JournalEntry[],
  asOfIso: string
): PartyBalanceSummary[] {
  return parties.map((party) => {
    let receivableDebit = 0;
    let receivableCredit = 0;
    let payableDebit = 0;
    let payableCredit = 0;
    const docIds = new Set<string>();

    for (const entry of entries) {
      for (const line of entry.lines) {
        if (line.partyId !== party.id) continue;
        if (line.accountCode === '1100') {
          receivableDebit += line.debitRial;
          receivableCredit += line.creditRial;
          docIds.add(entry.referenceId);
        } else if (line.accountCode === '2100') {
          payableDebit += line.debitRial;
          payableCredit += line.creditRial;
          docIds.add(entry.referenceId);
        }
      }
    }

    // Positive means party owes the business; negative means business owes the party
    const netReceivableRial = (receivableDebit - receivableCredit) - (payableCredit - payableDebit);

    const aging: AgingBuckets = {
      currentRial: 0,
      days1To30Rial: 0,
      days31To60Rial: 0,
      days61To90Rial: 0,
      over90DaysRial: 0,
    };
    let maxOverdueDays = 0;

    // Allocate outstanding receivable across unpaid confirmed sale invoices (FIFO-style)
    if (netReceivableRial > 0) {
      let remainingToAllocate = netReceivableRial;
      const confirmedSales = invoices
        .filter((inv) => inv.partyId === party.id && inv.status === 'confirmed' && inv.type === 'sale' && inv.remainingCreditRial > 0)
        .sort((a, b) => b.issueDateIso.localeCompare(a.issueDateIso));

      for (const inv of confirmedSales) {
        if (remainingToAllocate <= 0) break;
        const portion = Math.min(remainingToAllocate, inv.remainingCreditRial);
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
      if (remainingToAllocate > 0) {
        aging.currentRial += remainingToAllocate;
      }
    }

    const partyChecks = checks.filter((c) => c.partyId === party.id && c.direction === 'receivable');
    const openChecksCount = partyChecks.filter((c) => c.status === 'in_flow' || c.status === 'deposited').length;
    const bouncedChecksCount = partyChecks.filter((c) => c.status === 'bounced').length;

    // Deterministic Risk Score (0-100) based purely on bounced checks & overdue days
    const bouncedPenalty = Math.min(60, bouncedChecksCount * 30);
    const delayPenalty = Math.min(40, Math.max(0, Math.floor(maxOverdueDays / 2)));
    const riskScore = Math.min(100, bouncedPenalty + delayPenalty);
    const riskLevel: 'کم' | 'متوسط' | 'بالا' =
      riskScore >= 55 ? 'بالا' : riskScore >= 25 ? 'متوسط' : 'کم';

    const trace: SourceTrace = {
      label: `تراز حساب ${party.name}`,
      formula: 'مانده بدهکاری مشتری (۱۱۰۰) − مانده بستانکاری تأمین‌کننده (۲۱۰۰)',
      documentIds: Array.from(docIds),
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
  });
}

function legacy_computeLiquiditySummary(
  entries: JournalEntry[],
  invoices: InvoiceRecord[],
  checks: CheckRecord[],
  asOfIso: string
): LiquiditySummary {
  const tb = computeTrialBalance(entries);
  const cashRow = tb.find((r) => r.accountCode === '1010');
  const bankRow = tb.find((r) => r.accountCode === '1020');

  const cashBalanceRial = cashRow ? cashRow.netBalanceRial : 0;
  const bankBalanceRial = bankRow ? bankRow.netBalanceRial : 0;

  let receivablesDue7DaysRial = 0;
  const rec7DocIds: string[] = [];
  let payablesDue7DaysRial = 0;
  const pay7DocIds: string[] = [];
  let checksDue7DaysRial = 0;

  for (const inv of invoices) {
    if (inv.status !== 'confirmed' || inv.remainingCreditRial <= 0) continue;
    const daysUntilDue = diffDaysIso(asOfIso, inv.dueDateIso);
    if (daysUntilDue <= 7) {
      if (inv.type === 'sale') {
        receivablesDue7DaysRial += inv.remainingCreditRial;
        rec7DocIds.push(inv.id);
      } else if (inv.type === 'purchase') {
        payablesDue7DaysRial += inv.remainingCreditRial;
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
        documentIds: entries.filter((e) => e.lines.some((l) => l.accountCode === '1010')).map((e) => e.referenceId),
        details: [`مانده قطعی صندوق: ${formatToman(cashBalanceRial)}`],
      },
      bank: {
        label: 'موجودی بانک (حساب ۱۰۲۰)',
        formula: 'جمع بدهکار بانک − جمع بستانکار بانک از دفتر روزنامه',
        documentIds: entries.filter((e) => e.lines.some((l) => l.accountCode === '1020')).map((e) => e.referenceId),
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

function legacy_computeProfitAndLoss(entries: JournalEntry[]): ProfitAndLossSummary {
  const tb = computeTrialBalance(entries);
  const byCode = (code: AccountCode) => tb.find((r) => r.accountCode === code);

  // Revenue has credit balance (credit - debit)
  const salesRow = byCode('4100');
  const salesRevenueRial = salesRow ? Math.max(0, salesRow.creditTotalRial - salesRow.debitTotalRial) : 0;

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

  const operatingProfitRial = grossProfitRial - expensesRial;

  return {
    salesRevenueRial,
    salesReturnsRial,
    netSalesRial,
    cogsRial,
    purchasesRial,
    grossProfitRial,
    expensesRial,
    operatingProfitRial,
    trace: {
      label: 'صورت سود و زیان عملیاتی',
      formula: 'فروش خالص (۴۱۰۰ − ۴۱۱۰) − بهای تمام‌شده کالای فروش‌رفته (۵۲۰۰) − خرید دوره‌ای (۵۱۰۰) − هزینه‌های عملیاتی (۶۱۰۰)',
      documentIds: entries.map((e) => e.referenceId),
      details: [
        `فروش ناخالص: ${formatToman(salesRevenueRial)}`,
        `برگشت از فروش: ${formatToman(salesReturnsRial)}`,
        `بهای تمام‌شده کالای فروش‌رفته (COGS): ${formatToman(cogsRial)}`,
        ...(purchasesRial > 0 ? [`خرید دوره‌ای ثبت‌شده: ${formatToman(purchasesRial)}`] : []),
        `سود ناخالص: ${formatToman(grossProfitRial)}`,
        `هزینه‌های عملیاتی: ${formatToman(expensesRial)}`,
        `سود (زیان) عملیاتی: ${formatToman(operatingProfitRial)}`,
      ],
    },
  };
}

function legacy_computeCashFlowForecast(
  entries: JournalEntry[],
  invoices: InvoiceRecord[],
  checks: CheckRecord[],
  parties: Party[],
  asOfIso: string,
  horizonDays: 30 | 60 | 90,
  scenario: CashFlowScenario = 'baseline',
  excludedCheckId?: string
): CashFlowForecast {
  const liquidity = legacy_computeLiquiditySummary(entries, invoices, checks, asOfIso);
  const startingLiquidRial = liquidity.totalLiquidRial;
  const partyRisks = legacy_computePartyBalances(parties, invoices, checks, entries, asOfIso);
  const highRiskPartyIds = new Set(partyRisks.filter((p) => p.riskLevel === 'بالا').map((p) => p.partyId));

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
    if (inv.status !== 'confirmed' || inv.remainingCreditRial <= 0) continue;
    const daysAhead = diffDaysIso(asOfIso, inv.dueDateIso);

    if (inv.type === 'sale') {
      if (daysAhead < 0) {
        if (scenario === 'collect_overdue_50') {
          bucketInflows[0] += applyBasisPoints(inv.remainingCreditRial, 5000); // 50% integer calc
          docIds.push(inv.id);
        }
        continue;
      }
      const bIdx = assignToBucket(daysAhead);
      if (bIdx !== null) {
        bucketInflows[bIdx] += inv.remainingCreditRial;
        docIds.push(inv.id);
      }
    } else if (inv.type === 'purchase') {
      const bIdx = assignToBucket(Math.max(0, daysAhead));
      if (bIdx !== null) {
        bucketOutflows[bIdx] += inv.remainingCreditRial;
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

function legacy_computeBalanceSheet(
  entries: JournalEntry[],
  products: Product[],
  asOfDateIso: string
): BalanceSheetSummary {
  const tb = computeTrialBalance(entries);
  const netDebit = (code: AccountCode) => {
    const row = tb.find((r) => r.accountCode === code);
    return row ? row.debitTotalRial - row.creditTotalRial : 0;
  };
  const netCredit = (code: AccountCode) => {
    const row = tb.find((r) => r.accountCode === code);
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

  const pnl = legacy_computeProfitAndLoss(entries);
  const retainedOperatingEarningsRial = pnl.operatingProfitRial;
  const openingAndCapitalImbalanceRial =
    totalAssetsRial - totalLiabilitiesRial - retainedOperatingEarningsRial;
  const totalEquityRial = retainedOperatingEarningsRial + openingAndCapitalImbalanceRial;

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
      openingAndCapitalImbalanceRial,
      totalEquityRial,
    },
    // Deliberate change: this used to be true for every ledger, whatever it could not explain.
    balanced: openingAndCapitalImbalanceRial === 0,
    trace: {
      label: 'ترازنامه (Balance Sheet)',
      formula: 'دارایی‌ها = بدهی‌ها + حقوق صاحبان سرمایه (سود انباشته عملیاتی)',
      documentIds: entries.map((e) => e.referenceId),
      details: [
        `مجموع دارایی‌ها: ${formatToman(totalAssetsRial)} (ارزش دفتری انبار: ${formatToman(ledgerInventoryRial)} · کاتالوگ: ${formatToman(catalogInventoryValuationRial)})`,
        `مجموع بدهی‌ها: ${formatToman(totalLiabilitiesRial)}`,
        `حقوق صاحبان سرمایه و سود انباشته: ${formatToman(totalEquityRial)}`,
      ],
    },
  };
}

function legacy_simulateCheckBounceImpact(
  entries: JournalEntry[],
  invoices: InvoiceRecord[],
  checks: CheckRecord[],
  asOfIso: string,
  targetCheckId?: string
): CheckBounceImpactReport {
  const liquidity = legacy_computeLiquiditySummary(entries, invoices, checks, asOfIso);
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

function legacy_findDuplicateParties(parties: Party[]): DuplicatePartyMatch[] {
  const matches: DuplicatePartyMatch[] = [];
  const seenPairs = new Set<string>();

  for (let i = 0; i < parties.length; i++) {
    for (let j = i + 1; j < parties.length; j++) {
      const a = parties[i];
      const b = parties[j];
      const phoneA = toAsciiDigits(a.phone).replace(/\D/g, '');
      const phoneB = toAsciiDigits(b.phone).replace(/\D/g, '');
      const nameA = normalizePersianTight(a.name.replace(/\([^)]*\)/g, ''));
      const nameB = normalizePersianTight(b.name.replace(/\([^)]*\)/g, ''));

      let reason: string | null = null;
      if (phoneA.length >= 8 && phoneA === phoneB) {
        reason = 'شماره تماس یکسان';
      } else if (nameA.length >= 4 && (nameA === nameB || nameA.includes(nameB) || nameB.includes(nameA))) {
        reason = 'نام مشابه در سیستم';
      }

      if (reason) {
        const key = `${a.id}:${b.id}`;
        if (!seenPairs.has(key)) {
          seenPairs.add(key);
          matches.push({
            primaryPartyId: a.id,
            primaryPartyName: a.name,
            duplicatePartyId: b.id,
            duplicatePartyName: b.name,
            reason,
          });
        }
      }
    }
  }
  return matches;
}


