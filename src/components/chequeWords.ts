import { formatToman } from '../engine/money.ts';
import type { CheckRecord } from '../engine/types.ts';

/** Which way the money moves is the thing to check before a cheque is marked as cleared. */
export function chequeClearedQuestion(check: Pick<CheckRecord, 'direction' | 'amountRial'>): string {
  return check.direction === 'receivable'
    ? `${formatToman(check.amountRial)} به حساب بانک شما اضافه می‌شود. وصول شده است؟`
    : `${formatToman(check.amountRial)} از حساب بانک شما کم می‌شود. وصول شده است؟`;
}
