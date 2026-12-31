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

  it('names the roles given in Settings and in the organisation chart, which carry their own codes', () => {
    expect(roleLabelFa('admin')).toBe('مدیر');
    expect(roleLabelFa('sales')).toBe('فروشنده');
    expect(roleLabelFa('medical_plugin')).toBe('تخصصی تجهیزات پزشکی');
    expect(roleLabelFa('support')).toBe('پشتیبانی');
    expect(roleLabelFa('quality')).toBe('کنترل کیفیت');
    expect(roleLabelFa('logistics')).toBe('لجستیک');
    // Rows already stored with those codes read the same way.
    expect(humanizeAuditText('افزودن «سارا» با نقش sales')).toBe('افزودن «سارا» با نقش فروشنده');
    expect(humanizeAuditText('تنظیم سیاست «علی» (نقش: admin، سقف: ۱۰ تومان)')).toBe('تنظیم سیاست «علی» (نقش: مدیر، سقف: ۱۰ تومان)');
    expect(humanizeAuditText('ایجاد سمت «انبار» (WH) با سطح دسترسی logistics')).toBe('ایجاد سمت «انبار» (WH) با سطح دسترسی لجستیک');
    expect(humanizeAuditText('مریم با نقش salesperson وارد شد')).toBe('مریم با نقش فروشنده وارد شد');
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
