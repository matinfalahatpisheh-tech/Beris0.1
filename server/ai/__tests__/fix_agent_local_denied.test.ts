import { describe, expect, it } from 'vitest';
import { runLocalDeterministicAgent } from '../agent.ts';
import type { WorkspaceSnapshot } from '../../../src/types/workspace.ts';

function makeSnapshot(permissions: string[]): WorkspaceSnapshot {
  return {
    business: { id: 'biz_t', name: 'تست', tradeSegment: 'general', settings: {} },
    authContext: { permissions },
    parties: [{ id: 'p1', businessId: 'biz_t', name: 'آقای رضایی', type: 'customer' }],
    products: [
      {
        id: 'pr1',
        name: 'شیر',
        sku: 'S1',
        unit: 'عدد',
        stockQty: 0,
        minStockThreshold: 5,
        unitPriceRial: 1000,
        costPriceRial: 500,
      },
    ],
    invoices: [],
    checks: [],
    expenses: [],
    batches: [],
    warehouses: [],
    journalEntries: [],
    reviewQueue: [],
    aiMemories: [],
    workTasks: [],
  } as unknown as WorkspaceSnapshot;
}

const session = { userId: 'u1', role: 'salesperson' as const, name: 'فروشنده' };

describe('local deterministic agent without permissions', () => {
  it.each([
    ['هشدارهای مهم چیست؟'],
    ['موجودی انبار چقدر است؟'],
    ['حساب آقای رضایی را بگو'],
    ['خلاصه مالی را بگو'],
    ['قیمت خرید شیر بالا رفته؟'],
    ['اگر چک پاس نشه چی میشه؟'],
  ])('answers politely instead of throwing: %s', (question) => {
    const res = runLocalDeterministicAgent(question, makeSnapshot([]), session, {}, 'fa');
    expect(res.reply).toContain('مجاز نیست');
    expect(res.suggestedActions.length).toBeGreaterThan(0);
  });
});
