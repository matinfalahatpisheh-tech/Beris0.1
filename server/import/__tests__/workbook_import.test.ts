import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../../migrations.ts';
import { importWorkbook, type ImportOptions, type ImportResult } from '../workbookImporter.ts';
import { compareWithWorkbook, renderDifferencesReport } from '../differencesReport.ts';
import { readXlsx } from '../xlsxReader.ts';
import { BANDAGE, CUSTOMER, HEAD_OFFICE, inventedWorkbook, SUPPLIER, SYRINGE, TAPE } from './invented_workbook.ts';

const OWNER = { businessName: 'فروشگاه آزمون', ownerName: 'مالک آزمون', phone: '09120000000', password: 'first-pass-1' };
const ALL: ImportOptions = { roundFractions: true, advanceStock: true, undatedAsOpening: true };

let db: DatabaseSync;
beforeEach(() => {
  db = new DatabaseSync(':memory:');
  runMigrations(db);
});
afterEach(() => db.close());

const run = (options: ImportOptions = {}, buffer = inventedWorkbook()) => importWorkbook(db, buffer, OWNER, options);
const all = <T>(sql: string, ...p: string[]) => db.prepare(sql).all(...p) as T[];
const left = (r: ImportResult, sheet: string) => r.leftOut.filter((i) => i.sheet === sheet).map((i) => [i.row, i.reason]);
const stock = (name: string) => all<{ q: number }>('SELECT stock_qty AS q FROM products WHERE name = ?', name)[0].q;
interface Inv { type: string; status: string; issue: string; due: string; total: number; notes: string; lines: number }
const invoices = (code: string) =>
  all<Inv>(
    `SELECT type, status, issue_date_iso AS issue, due_date_iso AS due, json_extract(data_json, '$.grandTotalRial') AS total,
            json_extract(data_json, '$.notes') AS notes, json_array_length(data_json, '$.lines') AS lines
     FROM invoices WHERE json_extract(data_json, '$.notes') LIKE ? ORDER BY rowid`, `%${code}%`
  );
/** Debit less credit of an account, over the whole ledger. */
const ledger = (account: string) => {
  let sum = 0;
  for (const { j } of all<{ j: string }>('SELECT lines_json AS j FROM journal_entries')) {
    for (const l of JSON.parse(j)) if (l.accountCode === account) sum += l.debitRial - l.creditRial;
  }
  return sum;
};

describe('readXlsx', () => {
  it('reads shared strings, numbers and gaps by row and column', () => {
    const account = readXlsx(inventedWorkbook()).get('Account')!;
    expect(account.get(3)!.get(7)).toBe(12000);
    expect(account.get(3)!.get(3)).toBe(CUSTOMER);
    expect(account.get(14)!.has(7)).toBe(false);
    expect(() => readXlsx(Buffer.from('not a workbook'))).toThrow(/xlsx/);
  });
});

describe('importing the workbook, strict', () => {
  it('posts purchases and sales on their own dates with exact totals', () => {
    run();
    expect(invoices('PO-0001')).toMatchObject([{ type: 'purchase', status: 'confirmed', issue: '2024-05-21', total: 600_000, lines: 2 }]);
    // Goods, a delivery charge and the workbook's discount line; due one Jalali month later.
    expect(invoices('TO-0001')).toMatchObject([{ type: 'sale', issue: '2024-05-22', due: '2024-06-22', total: 245_000, lines: 2 }]);
    expect(invoices('TO-0003')).toMatchObject([{ type: 'sale_return', total: 30_000 }]);
    expect(invoices('TO-0004')).toMatchObject([{ status: 'draft', total: 6_000 }]);
  });

  it('leaves out what cannot be posted as it stands, and says why', () => {
    const r = run();
    expect(left(r, 'PO')).toEqual([[5, 'fraction_amount']]);
    expect(left(r, 'TO')).toEqual([[5, 'short_stock'], [9, 'fraction_qty'], [10, 'short_stock']]);
    expect(left(r, 'Sheet29')).toEqual([[4, 'count_below_zero']]);
    expect(left(r, 'Cheque')).toEqual([[5, 'bad_sayad']]);
    expect(left(r, 'Account')).toEqual([[2, 'no_date'], [14, 'no_amount'], [16, 'bad_date']]);
    // The rest of a sale with one short line is still a sale.
    expect(invoices('TO-0002')).toMatchObject([{ total: 40_000, lines: 1 }]);
    for (const s of Object.values(r.sheets)) expect(s.loaded + s.leftOut).toBe(s.rows);
  });

  it('posts a purchase whose code is missing on its own, and says so', () => {
    const r = run();
    expect(invoices('بدون کد در فایل')).toMatchObject([{ total: 1_000 }]);
    expect(r.treated.filter((t) => t.treatment === 'no_code').map((t) => [t.sheet, t.row])).toEqual([['PO', 6]]);
  });

  it('gives every product its price from the latest price list and no invented opening stock', () => {
    run();
    expect(all('SELECT unit_price_rial AS p, category AS c, min_stock_threshold AS m FROM products WHERE name = ?', SYRINGE))
      .toEqual([{ p: 7000, c: 'مصرفی', m: 0 }]);
    expect(stock(SYRINGE)).toBe(150 - 40 + 5);
    expect(stock(TAPE)).toBe(3 - 1 + 2 - 1);
    expect(all(`SELECT kind FROM products WHERE name = 'هزینه حمل'`)).toEqual([{ kind: 'service' }]);
  });

  it('books each money row on the side the workbook names', () => {
    run();
    // In: 12000 + 5000 + 8000 (cheque). Out: 30000 + 500 + 700 + 50. The transfer between own accounts nets to nothing.
    expect(ledger('1020') + ledger('1010')).toBe((25_000 - 31_250) * 10);
    expect(ledger('6100')).toBe(5_500);
    expect(all('SELECT title, category, amount_rial AS a, date_iso AS d FROM expenses ORDER BY rowid')).toEqual([
      { title: 'هزینه حمل کالا', category: 'هزینه حمل', a: 5000, d: '2024-05-28' },
      { title: 'خروج بدون شرح در فایل', category: 'بدون شرح در فایل', a: 500, d: '2024-05-30' },
    ]);
    // What the head office paid for the business is a debt to it, not cash.
    const office = all<{ total: number }>('SELECT SUM(total_amount_rial) AS total FROM settlement_payments WHERE party_name = ?', HEAD_OFFICE);
    expect(office[0].total).toBe(70_000);
    expect(ledger('1120')).toBe(100_000);
  });

  it('carries cheques through their status on the day of the matching money row', () => {
    run();
    expect(all('SELECT serial_number AS n, status AS s, endorsed_to_party_name AS e FROM checks ORDER BY serial_number')).toEqual([
      { n: 'A-1', s: 'in_flow', e: null },
      { n: 'A-2', s: 'endorsed', e: 'پخش نمونه' },
      { n: 'A-3', s: 'cleared', e: null },
    ]);
    const days = all<{ d: string }>(`SELECT date_iso AS d FROM journal_entries WHERE reference_type = 'check' ORDER BY d`);
    expect(days.map((x) => x.d)).toEqual(['2024-05-31', '2024-06-01']);
  });

  it('applies a receipt to the oldest open invoice', () => {
    run();
    const [first] = all<{ a: number; n: string }>(
      `SELECT a.allocated_amount_rial AS a, json_extract(i.data_json, '$.notes') AS n FROM settlement_allocations a
       JOIN invoices i ON i.id = a.invoice_id WHERE i.type = 'sale' ORDER BY a.rowid`
    );
    // TO-0001 is older but has a month to pay.
    expect(first.a).toBe(40_000);
    expect(first.n).toContain('TO-0002');
    expect(all<{ s: number }>(`SELECT SUM(a.allocated_amount_rial) AS s FROM settlement_allocations a JOIN invoices i ON i.id = a.invoice_id WHERE i.type = 'purchase'`)[0].s)
      .toBe(320_000);
  });

  it('adds leads as parties and their follow-ups as activities, joined to a customer of the same name', () => {
    run();
    expect(all(`SELECT phone, address FROM parties WHERE name = 'کلینیک سرنخ'`)).toEqual([{ phone: '09120000003', address: 'خیابان نمونه' }]);
    expect(all(`SELECT p.name, a.title, a.notes, a.date_iso AS d FROM party_activities a JOIN parties p ON p.id = a.party_id ORDER BY a.date_iso`)).toEqual([
      { name: 'کلینیک سرنخ', title: 'پیگیری مجدد', notes: 'نیاز به نمونه کالا', d: '2025-06-20' },
      { name: 'درمانگاه نمونه', title: 'مشتری فعال', notes: null, d: '2025-07-30' },
    ]);
    expect(all(`SELECT phone, contact_person AS c FROM parties WHERE name = 'درمانگاه نمونه'`)).toEqual([{ phone: '09120000002', c: 'خانم ب' }]);
  });

  it('reads every customer sheet whoever it is named after, telling its layout by its header', () => {
    run({}, inventedWorkbook((sheets) => {
      sheets['Customers-الف'] = [
        ['نام مرکز', 'آدرس', 'لوکیشن', 'تلفن', 'شخص رابط (شماره تلفن)', 'مدیر کلینیک (شماره تلفن)', 'وضعیت', 'تاریخ پیگیری'],
        ['مرکز برگه یک', 'کوچه یک', null, '9120000004', null, null, 'پیگیری مجدد', 14040401],
      ];
      sheets['Customers-ب'] = [
        ['نام مرکز', 'تلفن', 'شخص رابط (شماره تلفن)', 'مدیر کلینیک (شماره تلفن)', 'وضعیت', 'توضیحات', 'تاریخ پیگیری', 'آدرس', 'لوکیشن'],
        ['مرکز برگه دو', '9120000005', null, null, 'پیگیری مجدد', null, 14040402, 'کوچه دو', null],
      ];
    }));
    expect(all(`SELECT name, phone, address FROM parties WHERE name LIKE 'مرکز برگه%' ORDER BY name`)).toEqual([
      { name: 'مرکز برگه دو', phone: '09120000005', address: 'کوچه دو' },
      { name: 'مرکز برگه یک', phone: '09120000004', address: 'کوچه یک' },
    ]);
  });

  it('refuses a second run and leaves the first as it was', () => {
    run();
    const before = all('SELECT COUNT(*) AS c FROM journal_entries');
    expect(() => run()).toThrow(/قبلاً/);
    expect(() => importWorkbook(db, inventedWorkbook(), { ...OWNER, businessName: 'نام دیگر' }, {})).toThrow(/قبلاً/);
    expect(all('SELECT COUNT(*) AS c FROM journal_entries')).toEqual(before);
    expect(all('SELECT COUNT(*) AS c FROM businesses')).toEqual([{ c: 1 }]);
  });

  it('writes nothing when a sheet it needs is missing', () => {
    expect(() => run({}, inventedWorkbook((s) => { delete s.TO; }))).toThrow(/TO/);
    expect(all('SELECT COUNT(*) AS c FROM businesses')).toEqual([{ c: 0 }]);
  });
});

describe('the named treatments', () => {
  it('rounds a fractional amount to the nearest rial only when asked', () => {
    const r = run({ roundFractions: true });
    expect(invoices('PO-0003')).toMatchObject([{ total: 12_346 }]);
    expect(r.treated.filter((t) => t.treatment === 'rounded').map((t) => t.row)).toEqual([5]);
    // The bandage row without a code is posted too.
    expect(stock(BANDAGE)).toBe(11);
  });

  it('lends a short sale the stock of the next purchase and takes it back that day, labelled', () => {
    const r = run({ advanceStock: true });
    expect(invoices('TO-0002')).toMatchObject([{ total: 580_000, lines: 2 }]);
    // 500 is more than all that ever comes in, so that line stays out.
    expect(left(r, 'TO')).toEqual([[9, 'fraction_qty'], [10, 'short_stock']]);
    expect(all(`SELECT qty_delta AS q, reference_id AS ref FROM inventory_movements WHERE reference_type = 'workbook_advance' ORDER BY rowid`))
      .toEqual([{ q: 30, ref: 'adv_TO_5' }, { q: -30, ref: 'adv_TO_5' }]);
    const days = all<{ d: string }>(`SELECT date_iso AS d FROM journal_entries WHERE reference_id = 'adv_TO_5' ORDER BY rowid`);
    expect(days.map((x) => x.d)).toEqual(['2024-05-24', '2024-05-30']);
    expect(stock(SYRINGE)).toBe(150 - 40 - 90 + 5);
  });

  it('posts undated rows as opening entries on the day before the first dated row', () => {
    run({ undatedAsOpening: true });
    const opening = all<{ d: string; l: string }>(`SELECT date_iso AS d, lines_json AS l FROM journal_entries WHERE description LIKE '%ردیف 2 %'`);
    expect(opening[0].d).toBe('2024-05-20');
    expect(JSON.parse(opening[0].l).map((l: { accountCode: string; debitRial: number }) => [l.accountCode, l.debitRial])).toEqual([['2100', 70_000], ['3100', 0]]);
  });

  it('counts one name as another when told they are the same', () => {
    run({ aliases: { [HEAD_OFFICE]: CUSTOMER } });
    expect(all('SELECT COUNT(*) AS c FROM parties WHERE name = ?', HEAD_OFFICE)).toEqual([{ c: 0 }]);
  });
});

describe('the differences report', () => {
  it('explains every difference in stock and party balance by the rows left out', () => {
    for (const options of [{}, ALL]) {
      db.close();
      db = new DatabaseSync(':memory:');
      runMigrations(db);
      const r = run(options);
      const d = compareWithWorkbook(db, r);
      expect(d.stock.map((s) => ({ name: s.name, unexplained: s.unexplained }))).toEqual(
        d.stock.map((s) => ({ name: s.name, unexplained: 0 }))
      );
      for (const p of d.parties) expect(Math.abs(p.unexplainedRial)).toBeLessThan(10);
      expect(d.cash.unexplainedRial).toBe(0);
    }
  });

  it('is a readable Persian page that names each row and escapes what the workbook says', () => {
    const r = run({}, inventedWorkbook((s) => { s.TO[5][9] = '<b>کالا</b>'; }));
    const html = renderDifferencesReport(r, compareWithWorkbook(db, r));
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('&#60;b&#62;کالا&#60;/b&#62;');
    expect(html).not.toContain('<b>کالا</b>');
    expect(html).toContain(SUPPLIER.split(' (')[0]);
  });
});
