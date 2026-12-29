import { addDaysIso, jalaliMonthLength, jalaliToIsoDate, toJalali } from '../../src/engine/jalali.ts';
import { normalizePersianText, toAsciiDigits } from '../../src/engine/persian.ts';
import type { CellValue, SheetRows } from './xlsxReader.ts';

/** Reads the distributor's workbook as typed rows. Nothing here decides how a row is posted. */

export interface BaseRow { row: number }
export interface PurchaseRow extends BaseRow { code: string; product: string; date: DateCell; supplier: string; qty: number | null; toman: number | null }
export interface SaleRow extends BaseRow {
  code: string; status: string; date: DateCell; delivery: DateCell; customer: string; terms: string; seller: string;
  group: string; product: string; qty: number | null; toman: number | null; costToman: number | null; unitToman: number | null;
}
export interface PriceRow extends BaseRow { group: string; product: string; date: number; buy: number | null; sell: number | null }
export interface CountRow extends BaseRow { date: DateCell; kind: string; product: string; qty: number | null }
export interface MoneyRow extends BaseRow {
  date: DateCell; direction: string; from: string; to: string; payee: string; toman: number | null; text: string; spare: number | null;
}
export interface ChequeRow extends BaseRow {
  received: DateCell; issuer: string; ownerName: string; number: string; sayad: string; toman: number | null;
  due: DateCell; transferred: DateCell; receiver: string; status: string;
}
export interface LeadRow extends BaseRow {
  sheet: string; name: string; phones: string[]; contact: string; manager: string; address: string; status: string; notes: string; followUp: DateCell; expert: string;
}
/** `iso` is null when the cell does not hold a real date; `raw` is what it holds. */
export interface DateCell { iso: string | null; raw: string }

export interface WorkbookModel {
  purchases: PurchaseRow[]; sales: SaleRow[]; prices: PriceRow[]; counts: CountRow[]; money: MoneyRow[]; cheques: ChequeRow[]; leads: LeadRow[];
  /** The workbook's own answers, to compare with. It shows zero on both sides for the parties it leaves out. */
  stockLevel: Array<{ product: string; qty: number }>;
  partyBalance: Array<{ party: string; toman: number }>;
}

const A = (letters: string) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

class Row {
  readonly row: number;
  readonly #cells: Map<number, CellValue>;
  constructor(row: number, cells: Map<number, CellValue>) {
    this.row = row;
    this.#cells = cells;
  }
  raw(col: string): CellValue { return this.#cells.get(A(col)) ?? null; }
  text(col: string): string {
    const text = String(this.raw(col) ?? '').replace(/\s+/g, ' ').trim();
    return /^-+$/.test(text) ? '' : text;
  }
  lines(col: string): string { return String(this.raw(col) ?? '').trim(); }
  number(col: string): number | null {
    const v = this.raw(col);
    if (typeof v === 'number') return v;
    const text = toAsciiDigits(this.text(col)).replace(/,/g, '');
    return text !== '' && Number.isFinite(Number(text)) ? Number(text) : null;
  }
  /** A quantity: 200.00000000000003 is what a spreadsheet makes of 200. */
  qty(col: string): number | null {
    const v = this.number(col);
    return v !== null && Math.abs(v - Math.round(v)) < 1e-6 ? Math.round(v) : v;
  }
  date(col: string): DateCell { return parseJalaliCell(this.raw(col)); }
}

/** 14030231, "14030231" and "1404/05/08" are dates; a day the calendar does not have is not. */
export function parseJalaliCell(value: CellValue): DateCell {
  const raw = toAsciiDigits(String(value ?? '')).trim();
  const m = /^(1[34]\d\d)[/-]?(\d{2})[/-]?(\d{2})$/.exec(raw) ?? /^(1[34]\d\d)[/-](\d{1,2})[/-](\d{1,2})$/.exec(raw);
  if (!m) return { iso: null, raw };
  const [jy, jm, jd] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (jm < 1 || jm > 12 || jd < 1 || jd > jalaliMonthLength(jy, jm)) return { iso: null, raw };
  return { iso: jalaliToIsoDate(jy, jm, jd), raw };
}

export function addJalaliMonths(iso: string, months: number): string {
  const { jy, jm, jd } = toJalali(iso);
  const at = jy * 12 + (jm - 1) + months;
  const [y, m] = [Math.floor(at / 12), (at % 12) + 1];
  return jalaliToIsoDate(y, m, Math.min(jd, jalaliMonthLength(y, m)));
}

export const dayBefore = (iso: string) => addDaysIso(iso, -1);

/** Two spellings of one name: Excel compares without case, and people mix Arabic and Persian letters. */
export const nameKey = (name: string) => normalizePersianText(name);

export interface NameParts { name: string; contact: string; phones: string[] }

/** Splits "کلینیک الف (خانم ب: 0912...)" into the name, the person and the phone numbers. */
export function splitPartyName(full: string): NameParts {
  const inside = [...full.matchAll(/\(([^)]*)\)?/g)].map((m) => m[1]).join(' ');
  const name = full.replace(/\([^)]*\)?/g, ' ').replace(/\s*:\s*\d[\d\s-]*$/, '').replace(/\s+/g, ' ').trim();
  const contact = inside.replace(/[\d۰-۹,،:;+-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return { name: name || full, contact, phones: phonesIn(full) };
}

/** Phone numbers in a cell. Excel drops the leading zero of a number typed as a number. */
export function phonesIn(text: string): string[] {
  const found = toAsciiDigits(text).match(/\d{8,12}/g) ?? [];
  return [...new Set(found.map((p) => (p.length === 10 && p[0] !== '0' ? `0${p}` : p)))];
}

const REQUIRED: Record<string, Array<[string, string]>> = {
  PO: [['A', 'کد فاکتور'], ['B', 'شرح کالا'], ['D', 'تأمین کننده'], ['F', 'خرید به تومان']],
  TO: [['C', 'تاریخ سفارش'], ['E', 'سفارش دهنده'], ['J', 'شرح کالا'], ['K', 'تعداد'], ['N', 'فروش ناخالص (تومان)']],
  Pricing: [['B', 'شرح کالا'], ['E', 'قیمت فروش']],
  Sheet29: [['A', 'تاریخ انبارگردانی'], ['C', 'نام کالا'], ['D', 'تعداد مغایرت']],
  'Stock Level': [['A', 'شرح کالا'], ['G', 'کل موجودی تعدادی']],
  Account: [['A', 'تاریخ'], ['D', 'نام صاحب حساب مبدا'], ['G', 'دریافت کننده'], ['H', 'مبلغ']],
  DebitCredit: [['A', 'نام مشتری'], ['D', 'مانده']],
  Cheque: [['B', 'صادر کننده'], ['F', 'شناسه صیاد'], ['G', 'مبلغ'], ['K', 'وضعیت']],
};

export function readWorkbookModel(sheets: Map<string, SheetRows>): WorkbookModel {
  for (const [sheet, columns] of Object.entries(REQUIRED)) {
    const header = sheets.get(sheet)?.get(1);
    if (!header) throw new Error(`برگه «${sheet}» در فایل نیست.`);
    for (const [col, title] of columns) {
      if (nameKey(String(header.get(A(col)) ?? '')) !== nameKey(title)) {
        throw new Error(`ستون ${col} برگه «${sheet}» باید «${title}» باشد؛ چیدمان فایل عوض شده است.`);
      }
    }
  }
  const rows = (sheet: string, keep: (r: Row) => boolean): Row[] =>
    [...(sheets.get(sheet) ?? new Map<number, Map<number, CellValue>>())]
      .filter(([n]) => n > 1)
      .sort(([a], [b]) => a - b)
      .map(([n, cells]) => new Row(n, cells))
      .filter(keep);

  return {
    purchases: rows('PO', (r) => Boolean(r.text('B') || r.text('A'))).map((r) => ({
      row: r.row, code: r.text('A'), product: r.text('B'), date: r.date('C'), supplier: r.text('D'), qty: r.qty('E'), toman: r.number('F'),
    })),
    sales: rows('TO', (r) => Boolean(r.text('J') || r.text('E'))).map((r) => ({
      row: r.row, code: r.text('A'), status: r.text('B'), date: r.date('C'), delivery: r.date('D'), customer: r.text('E'), terms: r.text('F'),
      seller: r.text('G'), group: r.text('I'), product: r.text('J'), qty: r.qty('K'), toman: r.number('N'), costToman: r.number('L'), unitToman: r.number('O'),
    })),
    prices: rows('Pricing', (r) => Boolean(r.text('B'))).map((r) => ({
      row: r.row, group: r.text('A'), product: r.text('B'), date: r.number('C') ?? 0, buy: r.number('D'), sell: r.number('E'),
    })),
    counts: rows('Sheet29', (r) => Boolean(r.text('C'))).map((r) => ({
      row: r.row, date: r.date('A'), kind: r.text('B'), product: r.text('C'), qty: r.qty('D'),
    })),
    money: rows('Account', (r) => r.raw('A') !== null || Boolean(r.text('B'))).map((r) => ({
      row: r.row, date: r.date('A'), direction: r.text('B'), from: r.text('D'), to: r.text('F'), payee: r.text('G'), toman: r.number('H'),
      text: r.text('I'), spare: r.number('J'),
    })),
    cheques: rows('Cheque', (r) => Boolean(r.text('B'))).map((r) => ({
      row: r.row, received: r.date('A'), issuer: r.text('B'), ownerName: r.text('C'), number: r.text('E'), sayad: r.text('F'), toman: r.number('G'),
      due: r.date('H'), transferred: r.date('I'), receiver: r.text('J'), status: r.text('K'),
    })),
    leads: [
      // One sheet per salesperson, named after them. The two layouts differ in column B: an address or a phone number.
      ...[...sheets.keys()].filter((sheet) => sheet.startsWith('Customers-')).flatMap((sheet) => {
        const addressFirst = nameKey(String(sheets.get(sheet)?.get(1)?.get(A('B')) ?? '')) === nameKey('آدرس');
        const columns = addressFirst
          ? { name: 'A', address: 'B', phones: 'D', contact: 'E', manager: 'F', status: 'G', follow: 'H' }
          : { name: 'A', phones: 'B', contact: 'C', manager: 'D', status: 'E', notes: 'F', follow: 'G', address: 'H' };
        return rows(sheet, (r) => Boolean(r.text('A'))).map((r) => lead(sheet, r, columns));
      }),
      ...rows('Clinic', (r) => Boolean(r.text('C'))).map((r) => lead('Clinic', r, { name: 'C', expert: 'B', address: 'D', manager: 'E', contact: 'F', phones: 'GHI', status: 'J', follow: 'K', notes: 'L' })),
      ...rows('Technicion', (r) => Boolean(r.text('A') || r.text('C'))).map((r) => {
        const row = lead('Technicion', r, { name: 'C', phones: 'B', follow: 'D', status: 'E', notes: 'F' });
        // Most technicians have no name in the sheet; they are saved under a code.
        return row.name ? row : { ...row, name: `تکنسین ${r.text('A')}` };
      }),
    ],
    stockLevel: rows('Stock Level', (r) => Boolean(r.text('A')) && r.number('G') !== null).map((r) => ({ product: r.text('A'), qty: r.number('G')! })),
    partyBalance: rows('DebitCredit', (r) => Boolean(r.text('A')) && r.number('D') !== null && Boolean(r.number('B') || r.number('C'))).map((r) => ({ party: r.text('A'), toman: r.number('D')! })),
  };
}

function lead(
  sheet: string,
  r: Row,
  c: { name: string; phones: string; address?: string; contact?: string; manager?: string; status: string; notes?: string; follow: string; expert?: string }
): LeadRow {
  const text = (col?: string) => (col ? r.text(col) : '');
  return {
    sheet, row: r.row, name: text(c.name), phones: [...c.phones].flatMap((col) => phonesIn(r.lines(col))),
    contact: text(c.contact), manager: text(c.manager), address: text(c.address), status: text(c.status), notes: text(c.notes),
    followUp: r.date(c.follow), expert: text(c.expert),
  };
}
