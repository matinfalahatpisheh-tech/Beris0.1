import { describe, expect, it } from 'vitest';
import {
  buildLedgerAggregate,
  computeCashFlowForecast,
  computeLiquiditySummary,
  computeProfitAndLoss,
  generateJournalForInvoice,
} from '../accounting.ts';
import { digitalTwinBaseFromBooks } from '../inventory.ts';
import type { InvoiceRecord } from '../types.ts';

const TODAY = '2026-12-14';

const invoice = (over: Partial<InvoiceRecord>): InvoiceRecord =>
  ({
    id: 'inv', businessId: 'b1', number: '1', type: 'sale', status: 'confirmed', partyId: 'p1', partyName: 'مشتری',
    issueDateIso: TODAY, dueDateIso: TODAY, lines: [], taxableBaseRial: 0, taxTotalRial: 0, grandTotalRial: 0,
    paidCashRial: 0, paidBankRial: 0, paidCheckRial: 0, remainingCreditRial: 0, createdBy: 'u1', createdAt: TODAY,
    ...over,
  }) as InvoiceRecord;

// Goods sold on credit for 10,000,000 that cost 6,000,000, to be paid in 20 days.
const sale = invoice({ id: 'sale', taxableBaseRial: 10_000_000, grandTotalRial: 10_000_000, remainingCreditRial: 10_000_000, cogsTotalRial: 6_000_000, dueDateIso: '2027-01-03' });
// Stock bought on credit for 4,000,000, to be paid in 25 days. With stock kept in the ledger it is an asset, not a cost.
const purchase = invoice({ id: 'buy', type: 'purchase', partyId: 's1', taxableBaseRial: 4_000_000, grandTotalRial: 4_000_000, remainingCreditRial: 4_000_000, dueDateIso: '2027-01-08' });

const entries = [
  generateJournalForInvoice(sale, TODAY),
  generateJournalForInvoice(purchase, TODAY, { trackInventoryInLedger: true }),
];
const ledger = buildLedgerAggregate(entries);
const pnl = computeProfitAndLoss(entries, ledger);
const liquidity = computeLiquiditySummary(entries, [sale, purchase], [], TODAY, ledger);
const forecast = computeCashFlowForecast(entries, [sale, purchase], [], [], TODAY, 30, 'baseline', undefined, ledger);

describe('the simulator starts from what the books say', () => {
  it('takes the cost of the goods that were sold, not the purchases of the period', () => {
    expect(pnl.cogsRial).toBe(6_000_000);
    expect(pnl.purchasesRial).toBe(0);
    expect(digitalTwinBaseFromBooks(pnl, liquidity.totalLiquidRial, forecast).baseCostOfGoodsRial).toBe(6_000_000);
  });

  it('adds purchases booked as a cost of the period, for books that keep no stock account', () => {
    // Without a stock account the purchase is posted to the period's cost.
    const periodic = computeProfitAndLoss([generateJournalForInvoice({ ...sale, cogsTotalRial: undefined }, TODAY), generateJournalForInvoice(purchase, TODAY)]);
    expect(periodic).toMatchObject({ cogsRial: 0, purchasesRial: 4_000_000 });
    expect(digitalTwinBaseFromBooks(periodic, 0, forecast).baseCostOfGoodsRial).toBe(4_000_000);
    // Both together give the same cost the profit and loss statement takes off net sales.
    const both = { ...periodic, cogsRial: 6_000_000 };
    expect(digitalTwinBaseFromBooks(both, 0, forecast).baseCostOfGoodsRial).toBe(10_000_000);
  });

  it('reads what falls due in thirty days from the thirty-day forecast, not from twice the seven-day figure', () => {
    // Nothing falls due within a week, so doubling the weekly figure gives nothing at all.
    expect(liquidity.receivablesDue7DaysRial * 2).toBe(0);
    expect(liquidity.payablesDue7DaysRial * 2).toBe(0);
    const base = digitalTwinBaseFromBooks(pnl, liquidity.totalLiquidRial, forecast);
    expect(base.baseReceivables30dRial).toBe(10_000_000);
    expect(base.basePayables30dRial).toBe(4_000_000);
  });

  it('carries revenue, expenses and cash over unchanged, and never starts from a revenue of zero', () => {
    expect(digitalTwinBaseFromBooks(pnl, 7_000_000, forecast)).toMatchObject({ baseRevenueRial: 10_000_000, baseExpensesRial: 0, baseLiquidRial: 7_000_000 });
    expect(digitalTwinBaseFromBooks({ ...pnl, netSalesRial: 0 }, 0, forecast).baseRevenueRial).toBe(1);
  });

  it('refuses a forecast of another length', () => {
    const sixty = computeCashFlowForecast(entries, [sale, purchase], [], [], TODAY, 60, 'baseline', undefined, ledger);
    expect(() => digitalTwinBaseFromBooks(pnl, 0, sixty)).toThrow();
  });
});
