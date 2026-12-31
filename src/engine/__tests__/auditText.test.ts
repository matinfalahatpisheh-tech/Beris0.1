import { describe, expect, it } from 'vitest';
import { assistantRunSummary, docKindLabelFa, humanizeAuditText, roleLabelFa, shiftText } from '../auditText';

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

  it('says what the assistant checked in words, never by a tool\'s internal name', () => {
    // Rows already stored with the names of the tools.
    expect(humanizeAuditText('ابزارهای فراخوانی‌شده: reconcile_stock_with_ledger، get_trial_balance')).toBe(
      'بررسی‌شده: انبار در برابر دفتر، تراز آزمایشی'
    );
    // A tool with no name on screen yet is a plain data check, and two of them are said once.
    expect(humanizeAuditText('ابزارهای فراخوانی‌شده: some_new_tool، another_new_tool')).toBe('بررسی‌شده: بررسی داده‌ها');
    expect(humanizeAuditText('ابزارهای فراخوانی‌شده: analyze_business')).toBe('بررسی‌شده: پرسش از داده‌ها');
    // Nothing else that happens to look like a code is touched.
    expect(humanizeAuditText('بارگذاری فایل stock_list_final.xlsx')).toBe('بارگذاری فایل stock_list_final.xlsx');
    // A row written in words already stays as it is.
    expect(humanizeAuditText('بررسی‌شده: تراز آزمایشی')).toBe('بررسی‌شده: تراز آزمایشی');
    expect(assistantRunSummary(['get_trial_balance', 'get_trial_balance', 'detect_anomalies'])).toBe('بررسی‌شده: تراز آزمایشی، هشدارها');
  });
});

describe('a shift is said in hours and a city, never by a zone code', () => {
  it('words the label the server sends', () => {
    expect(shiftText('08:00 – 20:00 (Asia/Tehran)')).toBe('شیفت: 08:00 تا 20:00 به وقت تهران');
    expect(shiftText('08:00 – 20:00 (Asia/Tehran)', 'en')).toBe('Shift: 08:00 – 20:00, Tehran time');
  });

  it('says a person with no shift is free of one, instead of showing the bare zone', () => {
    expect(shiftText('Asia/Tehran')).toBe('شیفت آزاد');
    expect(shiftText('')).toBe('شیفت آزاد');
    expect(shiftText('Asia/Tehran', 'en')).toBe('No fixed shift');
  });

  it('keeps a label it does not recognise', () => {
    expect(shiftText('شیفت صبح')).toBe('شیفت: شیفت صبح');
  });
});
