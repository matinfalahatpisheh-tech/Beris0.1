import type { DatabaseSync } from 'node:sqlite';
import { toJalali } from '../../src/engine/jalali.ts';
import type { JournalLine } from '../../src/engine/types.ts';
import { nameKey } from './workbookModel.ts';
import { LEFT_OUT_REASONS, TREATMENTS, type ImportResult, type LeftOutReason, type Treatment } from './workbookImporter.ts';

export interface StockDifference { name: string; app: number; workbook: number; difference: number; unexplained: number }
export interface PartyDifference { name: string; appRial: number; workbookRial: number; differenceRial: number; unexplainedRial: number }
export interface TotalPair { label: string; appRial: number; workbookRial: number }
export interface Differences {
  stock: StockDifference[];
  parties: PartyDifference[];
  /** Products and parties the workbook's own summary sheets do not cover. */
  notCompared: { products: number; parties: string[] };
  totals: TotalPair[];
  months: Array<{ month: string; salesApp: number; salesWorkbook: number; purchasesApp: number; purchasesWorkbook: number }>;
  cash: { appRial: number; workbookRial: number; unexplainedRial: number };
}

const tidy = (n: number) => Math.round(n * 1e4) / 1e4 + 0;

/** Sets the app's figures beside the workbook's own, and says how much of each gap the left-out rows account for. */
export function compareWithWorkbook(db: DatabaseSync, r: ImportResult): Differences {
  const byAccount = new Map<string, number>();
  const byParty = new Map<string, number>();
  const add = <K>(map: Map<K, number>, key: K, n: number) => map.set(key, (map.get(key) ?? 0) + n);
  for (const row of db.prepare('SELECT lines_json FROM journal_entries WHERE business_id = ?').all(r.businessId) as Array<{ lines_json: string }>) {
    for (const l of JSON.parse(row.lines_json) as JournalLine[]) {
      add(byAccount, l.accountCode, l.debitRial - l.creditRial);
      if (l.partyId && (l.accountCode === '1100' || l.accountCode === '2100')) add(byParty, l.partyId, l.debitRial - l.creditRial);
    }
  }

  const aliases = new Map(Object.entries(r.options.aliases ?? {}).map(([a, b]) => [nameKey(a), nameKey(b)]));
  const partyId = (name: string | undefined) => {
    const key = nameKey(name ?? '');
    return r.partyIds.get(aliases.get(key) ?? key);
  };
  const missingParty = new Map<string, number>();
  const missingStock = new Map<string, number>();
  let missingCash = 0;
  for (const l of r.leftOut) {
    const id = partyId(l.party);
    if (id && l.partyRial) add(missingParty, id, l.partyRial);
    if (l.product && l.qty) add(missingStock, nameKey(l.product), l.qty);
    missingCash += l.cashRial ?? 0;
  }
  for (const e of r.appOnly) {
    const id = partyId(e.party);
    if (id && e.partyRial) add(missingParty, id, -e.partyRial);
    missingCash -= e.cashRial ?? 0;
  }

  const names = new Map((db.prepare('SELECT id, name FROM parties WHERE business_id = ?').all(r.businessId) as Array<{ id: string; name: string }>).map((p) => [p.id, p.name]));
  const workbookParty = new Map<string, number>();
  for (const p of r.model.partyBalance) {
    const id = partyId(p.party);
    if (id) add(workbookParty, id, p.toman * 10);
  }
  const parties = [...workbookParty].map(([id, workbookRial]) => {
    const appRial = byParty.get(id) ?? 0;
    const differenceRial = tidy(appRial - workbookRial);
    return { name: names.get(id) ?? id, appRial, workbookRial, differenceRial, unexplainedRial: tidy(differenceRial + (missingParty.get(id) ?? 0)) };
  });

  const stockNow = new Map((db.prepare('SELECT id, stock_qty FROM products WHERE business_id = ?').all(r.businessId) as Array<{ id: string; stock_qty: number }>).map((p) => [p.id, p.stock_qty]));
  const stock: StockDifference[] = [];
  const counted = new Set<string>();
  // Two spellings of one product are two lines there and one product here.
  const workbookStock = new Map<string, { product: string; qty: number }>();
  for (const s of r.model.stockLevel) {
    const known = workbookStock.get(nameKey(s.product));
    if (known) known.qty += s.qty;
    else workbookStock.set(nameKey(s.product), { ...s });
  }
  for (const s of workbookStock.values()) {
    const product = r.products.get(nameKey(s.product));
    if (!product || product.service) continue;
    counted.add(product.id);
    const app = stockNow.get(product.id) ?? 0;
    const difference = tidy(app - s.qty);
    stock.push({ name: s.product, app, workbook: tidy(s.qty), difference, unexplained: tidy(difference + (missingStock.get(nameKey(s.product)) ?? 0)) });
  }

  const own = (name: string) => r.ownAccounts.has(nameKey(name));
  const cashWorkbook = r.model.money.reduce(
    (n, m) => n + (m.direction === 'ورود' && own(m.to) ? (m.toman ?? 0) : m.direction === 'خروج' && own(m.from) ? -(m.toman ?? 0) : 0), 0) * 10;
  const cashApp = (byAccount.get('1010') ?? 0) + (byAccount.get('1020') ?? 0);

  const month = (iso: string) => { const j = toJalali(iso); return `${j.jy}/${String(j.jm).padStart(2, '0')}`; };
  const months = new Map<string, Differences['months'][number]>();
  const at = (iso: string) => {
    const key = month(iso);
    let m = months.get(key);
    if (!m) months.set(key, (m = { month: key, salesApp: 0, salesWorkbook: 0, purchasesApp: 0, purchasesWorkbook: 0 }));
    return m;
  };
  let cogs = 0;
  let undatedSales = 0;
  for (const i of db.prepare(
    `SELECT type, issue_date_iso AS iso, json_extract(data_json, '$.grandTotalRial') AS total, json_extract(data_json, '$.cogsTotalRial') AS cogs
     FROM invoices WHERE business_id = ? AND status = 'confirmed'`).all(r.businessId) as Array<{ type: string; iso: string; total: number; cogs: number | null }>) {
    if (i.type === 'purchase') at(i.iso).purchasesApp += i.total;
    else at(i.iso).salesApp += i.type === 'sale_return' ? -i.total : i.total;
  }
  cogs = byAccount.get('5200') ?? 0;
  let cost = 0;
  for (const s of r.model.sales) {
    if (nameKey(s.status) !== nameKey('ارسال شده')) continue;
    cost += s.costToman ?? 0;
    if (s.date.iso) at(s.date.iso).salesWorkbook += (s.toman ?? 0) * 10;
    else undatedSales += (s.toman ?? 0) * 10;
  }
  for (const p of r.model.purchases) if (p.date.iso) at(p.date.iso).purchasesWorkbook += (p.toman ?? 0) * 10;
  const rows = [...months.values()].sort((a, b) => a.month.localeCompare(b.month));
  const sum = (key: 'salesApp' | 'salesWorkbook' | 'purchasesApp' | 'purchasesWorkbook') => rows.reduce((n, m) => n + m[key], 0);

  return {
    stock, parties,
    notCompared: {
      products: [...r.products.values()].filter((p) => !p.service && !counted.has(p.id)).length,
      parties: [...byParty].filter(([id, rial]) => rial !== 0 && !workbookParty.has(id)).map(([id]) => names.get(id) ?? id),
    },
    totals: [
      { label: 'جمع خرید', appRial: sum('purchasesApp'), workbookRial: sum('purchasesWorkbook') },
      { label: 'جمع فروش خالص (پس از برگشت و تخفیف)', appRial: sum('salesApp'), workbookRial: sum('salesWorkbook') + undatedSales },
      { label: 'بهای کالای فروش‌رفته', appRial: cogs, workbookRial: cost * 10 },
      { label: 'مانده نقد و بانک', appRial: cashApp, workbookRial: cashWorkbook },
      { label: 'جمع چک‌های دریافتی', appRial: (db.prepare('SELECT COALESCE(SUM(amount_rial), 0) AS s FROM checks WHERE business_id = ?').get(r.businessId) as { s: number }).s, workbookRial: r.model.cheques.reduce((n, c) => n + (c.toman ?? 0), 0) * 10 },
    ],
    months: rows,
    cash: { appRial: cashApp, workbookRial: tidy(cashWorkbook), unexplainedRial: tidy(cashApp - cashWorkbook + missingCash) },
  };
}

/** Sheets the importer does not post, and why. */
const NOT_LOADED: Array<[string, string]> = [
  ['Targets', 'هدف ماهانه برای سه گروه مشتری است؛ برنامه فقط یک هدف ثابت برای هر همکار دارد و جایی برای این جدول ندارد.'],
  ['Reconciliation', 'نسخه قدیمی‌تر برگه Sheet29 است؛ همان انبارگردانی‌ها دو بار شمرده می‌شد.'],
  ['Stock Level و DebitCredit', 'نتیجه محاسبه‌اند؛ برای مقایسه در همین گزارش به کار رفتند.'],
  ['Formulla، Rec و Ordering', 'برگه محاسبه و پیش‌نویس‌اند و سندی ندارند.'],
];

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (n: number) => n.toLocaleString('fa-IR', { maximumFractionDigits: 2 });
const toman = (rial: number) => num(rial / 10);
const table = (head: string[], rows: Array<Array<string | number>>) =>
  rows.length === 0
    ? '<p>موردی نیست.</p>'
    : `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows
        .map((r) => `<tr>${r.map((c) => (typeof c === 'number' ? `<td class="n">${num(c)}</td>` : `<td>${esc(c)}</td>`)).join('')}</tr>`)
        .join('')}</tbody></table>`;
const details = (title: string, body: string) => `<details><summary>${esc(title)}</summary>${body}</details>`;

/** A self-contained Persian page: opens in any browser, needs no network. Amounts are in toman, like the workbook. */
export function renderDifferencesReport(r: ImportResult, d: Differences): string {
  const byReason = new Map<LeftOutReason, ImportResult['leftOut']>();
  for (const l of r.leftOut) byReason.set(l.reason, [...(byReason.get(l.reason) ?? []), l]);
  const byTreatment = new Map<Treatment, ImportResult['treated']>();
  for (const t of r.treated) {
    const list = byTreatment.get(t.treatment);
    if (list) list.push(t);
    else byTreatment.set(t.treatment, [t]);
  }
  const partyGaps = d.parties.filter((p) => Math.abs(p.differenceRial) >= 10).sort((a, b) => Math.abs(b.differenceRial) - Math.abs(a.differenceRial));
  const stockGaps = d.stock.filter((s) => s.difference !== 0).sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference));

  return `<!doctype html>
<html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>مغایرت‌های ورود فایل اکسل</title>
<style>
:root{color-scheme:light dark}
body{font:15px/1.9 Vazirmatn,Tahoma,sans-serif;max-width:1100px;margin:2rem auto;padding:0 1rem}
h1{font-size:1.5rem}h2{font-size:1.15rem;margin-top:2.5rem}
table{border-collapse:collapse;width:100%;margin:.75rem 0}
th,td{border-bottom:1px solid #8884;padding:.35rem .6rem;text-align:start;vertical-align:top}
th{font-weight:600}.n{font-variant-numeric:tabular-nums;white-space:nowrap}
summary{cursor:pointer;padding:.4rem 0}
</style></head><body>
<h1>مغایرت‌های ورود فایل اکسل — ${esc(r.businessName)}</h1>
<p>مبلغ‌ها به تومان است. «برنامه» عدد حساب‌شده در برنامه است و «فایل» عدد خود فایل اکسل. شماره ردیف، شماره ردیف همان برگه در اکسل است.</p>

<h2>چند ردیف ثبت شد</h2>
${table(['برگه', 'ردیف', 'ثبت‌شده', 'کنار گذاشته'], Object.entries(r.sheets).map(([s, v]) => [s, v.rows, v.loaded, v.leftOut]))}

<h2>جمع‌ها</h2>
${table(['', 'برنامه', 'فایل', 'اختلاف'], d.totals.map((t) => [t.label, t.appRial / 10, t.workbookRial / 10, (t.appRial - t.workbookRial) / 10]))}
${details('ماه به ماه', table(['ماه', 'فروش برنامه', 'فروش فایل', 'خرید برنامه', 'خرید فایل'], d.months.map((m) => [m.month, m.salesApp / 10, m.salesWorkbook / 10, m.purchasesApp / 10, m.purchasesWorkbook / 10])))}

<h2>مانده طرف‌حساب‌ها در برابر برگه DebitCredit</h2>
<p>از ${num(d.parties.length)} طرف‌حساب، مانده ${num(d.parties.length - partyGaps.length)} نفر با فایل یکی است. مثبت یعنی به ما بدهکار است. ستون آخر، بخشی از اختلاف است که ردیف‌های کنار گذاشته یا چک‌های پایین توضیحش نمی‌دهند.</p>
${table(['طرف‌حساب', 'برنامه', 'فایل', 'اختلاف', 'بدون توضیح'], partyGaps.map((p) => [p.name, p.appRial / 10, p.workbookRial / 10, p.differenceRial / 10, Math.abs(p.unexplainedRial) < 10 ? 0 : p.unexplainedRial / 10]))}
${d.notCompared.parties.length > 0 ? `<p>این‌ها مانده دارند ولی برگه DebitCredit حسابشان نکرده است: ${d.notCompared.parties.map(esc).join('، ')}</p>` : ''}

<h2>موجودی کالا در برابر برگه Stock Level</h2>
<p>از ${num(d.stock.length)} کالا، موجودی ${num(d.stock.length - stockGaps.length)} کالا با فایل یکی است.</p>
${table(['کالا', 'برنامه', 'فایل', 'اختلاف', 'بدون توضیح'], stockGaps.map((s) => [s.name, s.app, s.workbook, s.difference, s.unexplained]))}

<h2>ردیف‌هایی که ثبت نشد</h2>
${[...byReason].sort((a, b) => b[1].length - a[1].length).map(([reason, list]) => details(
    `${LEFT_OUT_REASONS[reason]} — ${num(list.length)} ردیف`,
    table(['برگه', 'ردیف', 'شرح', 'مبلغ', 'توضیح'], list.map((l) => [l.sheet, String(l.row), l.what, l.toman ?? '', l.detail ?? '']))
  )).join('\n') || '<p>موردی نیست.</p>'}

<h2>ردیف‌هایی که ثبت شد و بهتر است ببینید</h2>
${[...byTreatment].map(([treatment, list]) => details(
    `${TREATMENTS[treatment]} — ${num(list.length)} ردیف، جمع ${toman(list.reduce((n, t) => n + (t.rial ?? 0), 0))}`,
    table(['برگه', 'ردیف', 'شرح', 'مبلغ', 'تعداد'], list.map((t) => [t.sheet, String(t.row), t.what, t.rial === null ? '' : t.rial / 10, t.qty ?? '']))
  )).join('\n') || '<p>موردی نیست.</p>'}
${r.appOnly.length > 0 ? details(`در برنامه حساب شده ولی در جمع‌های فایل نیست — ${num(r.appOnly.length)} مورد`, table(['شرح', 'مبلغ'], r.appOnly.map((e) => [e.what, (e.partyRial ?? e.cashRial ?? 0) / 10]))) : ''}

<h2>برگه‌هایی که ثبت نشد</h2>
${table(['برگه', 'چرا'], NOT_LOADED)}
</body></html>
`;
}
