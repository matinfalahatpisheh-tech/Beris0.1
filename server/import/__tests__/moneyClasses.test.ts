import { describe, expect, it } from 'vitest';
import { classifyOutgoing } from '../moneyClasses.ts';

describe('money that left for someone who is not a party', () => {
  it.each([
    ['هزینه حمل فاکتور', false, 'expense'], ['هزینه حمل فاکتور', true, 'expense'], ['پرداخت حقوق', true, 'expense'], ['', false, 'expense'],
    ['', true, 'equity'], ['برداشت شخصی', false, 'equity'], ['سند اصلاحی', false, 'equity'], ['واریزی داخلی', false, 'equity'], ['پول پیش دفتر', false, 'equity'],
  ])('%s (own account: %s) is %s', (text, own, kind) => {
    expect(classifyOutgoing(text, own).kind).toBe(kind);
  });
});
