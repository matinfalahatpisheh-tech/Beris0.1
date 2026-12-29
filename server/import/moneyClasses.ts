import type { Treatment } from './workbookImporter.ts';

export const INTERNAL = /داخلی|انباشت|بودجه/;

/** The workbook sorts its office costs by these words in the description; the first that fits wins. */
const CATEGORIES: Array<[RegExp, string]> = [
  [/حقوق|پورسانت|کمیسیون/, 'حقوق و پورسانت'],
  [/حمل/, 'هزینه حمل'],
  [/انتقال/, 'هزینه انتقال'],
  [/نهار|ناهار/, 'نهار'],
  [/(^|\s)شام(\s|$)/, 'شام'],
  [/صبحانه/, 'صبحانه'],
  [/اداری/, 'ملزومات اداری'],
  [/مصرفی|ملزومات/, 'ملزومات مصرفی'],
  [/غذا/, 'مواد غذایی'],
  [/اجاره/, 'اجاره'],
  [/قبض|قبوض|شارژ ساختمان/, 'قبوض'],
];

export type OutgoingClass =
  | { kind: 'expense'; category: string; treatment?: Treatment }
  | { kind: 'equity'; treatment: Treatment };

/** Money that left an account for someone who is not a party: a cost, or something that only moves capital. */
export function classifyOutgoing(text: string, toOwnAccount: boolean): OutgoingClass {
  if (!/حقوق/.test(text)) {
    if (/برداشت/.test(text)) return { kind: 'equity', treatment: 'owner_draw' };
    if (/سند\s*(اصلاح|مغایرت)/.test(text)) return { kind: 'equity', treatment: 'cash_correction' };
    if (/سرمایه|قرض|پول پیش|پیش اجاره/.test(text)) return { kind: 'equity', treatment: 'other_out' };
    if (INTERNAL.test(text)) return { kind: 'equity', treatment: 'half_transfer' };
  }
  const category = CATEGORIES.find(([word]) => word.test(text))?.[1];
  // Freight or lunch paid back to a colleague's account is still freight or lunch.
  if (toOwnAccount && !category) return { kind: 'equity', treatment: 'half_transfer' };
  if (!text) return { kind: 'expense', category: 'بدون شرح در فایل', treatment: 'no_purpose' };
  if (category) return { kind: 'expense', category };
  if (/خرید|فاکتور/.test(text)) return { kind: 'expense', category: 'خرید متفرقه', treatment: 'purchase_as_expense' };
  return { kind: 'expense', category: 'سایر' };
}
