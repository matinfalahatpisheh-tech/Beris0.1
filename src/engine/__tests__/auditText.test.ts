import { describe, expect, it } from 'vitest';
import { docKindLabelFa, humanizeAuditText, roleLabelFa } from '../auditText';

describe('audit text speaks the user\'s language', () => {
  it('names every role in Persian', () => {
    expect(roleLabelFa('owner')).toBe('مالک');
    expect(roleLabelFa('accountant')).toBe('حسابدار');
    expect(roleLabelFa('salesperson')).toBe('فروشنده');
    expect(roleLabelFa('warehouse')).toBe('انباردار');
    expect(roleLabelFa('buyer')).toBe('مسئول خرید');
    expect(roleLabelFa('hr')).toBe('منابع انسانی');
    expect(roleLabelFa('restricted')).toBe('دسترسی محدود');
  });

  it('keeps an unknown role as it is instead of hiding it', () => {
    expect(roleLabelFa('auditor')).toBe('auditor');
  });

  it('names every document kind in Persian', () => {
    expect(docKindLabelFa('invoice')).toBe('فاکتور');
    expect(docKindLabelFa('quote')).toBe('استعلام قیمت');
    expect(docKindLabelFa('proforma')).toBe('پیش‌فاکتور');
    expect(docKindLabelFa('order')).toBe('سفارش');
  });

  it('rewrites rows that were stored with internal codes', () => {
    expect(humanizeAuditText('علی‌رضا کریمی با نقش owner وارد شد')).toBe('علی‌رضا کریمی با نقش مالک وارد شد');
    expect(humanizeAuditText('ایجاد پیش‌نویس order')).toBe('ایجاد پیش‌نویس سفارش');
    expect(humanizeAuditText('افزودن «سارا» با نقش salesperson')).toBe('افزودن «سارا» با نقش فروشنده');
    expect(humanizeAuditText('تفویض نقش accountant (سقف 10) به «مریم»')).toBe('تفویض نقش حسابدار (سقف 10) به «مریم»');
  });

  it('leaves document numbers and other Latin text alone', () => {
    expect(humanizeAuditText('ORD-1021 برای بازرگانی برنج')).toBe('ORD-1021 برای بازرگانی برنج');
    expect(humanizeAuditText('فایل orders.csv وارد شد')).toBe('فایل orders.csv وارد شد');
  });
});
