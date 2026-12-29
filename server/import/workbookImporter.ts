import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AccountCode } from '../../src/engine/types.ts';
import { insertAuditLogRow } from '../db.ts';
import { createManualJournalTx } from '../routes/extensions.ts';
import { registerBusinessTx } from '../services/businessRegistrationService.ts';
import { changeCheckStatusTx } from '../services/checkService.ts';
import { createExpenseTx } from '../services/expenseService.ts';
import { adjustStockTx } from '../services/inventoryAdjustmentService.ts';
import {
  createInvoiceTx, getDefaultWarehouseId, HttpServiceError, type LifecycleActor,
} from '../services/invoiceLifecycleService.ts';
import { createPartyTx, logPartyActivityTx } from '../services/partyService.ts';
import { createProductTx } from '../services/productCatalogService.ts';
import { createMixedSettlementTx } from '../services/settlementService.ts';
import { runInTransaction } from '../services/transaction.ts';
import { validateSayadId } from '../../src/engine/accounting.ts';
import { classifyOutgoing, INTERNAL } from './moneyClasses.ts';
import {
  addJalaliMonths, dayBefore, nameKey, phonesIn, readWorkbookModel, splitPartyName,
  type ChequeRow, type DateCell, type MoneyRow, type PurchaseRow, type SaleRow, type WorkbookModel,
} from './workbookModel.ts';
import { readXlsx } from './xlsxReader.ts';

export interface ImportOwner { businessName: string; ownerName: string; phone: string; password: string; tradeSegment?: string }

/** Each of these changes how some rows are treated. Off by default: such rows are then left out and listed. */
export interface ImportOptions {
  /** Post an amount with a fraction of a rial as the nearest rial. */
  roundFractions?: boolean;
  /** Lend a sale the goods of the product's next purchase, and take them back on the day that purchase arrives. */
  advanceStock?: boolean;
  /** Post money rows dated 0 as opening entries, on the day before the first dated row of the workbook. */
  undatedAsOpening?: boolean;
  /** Names that are one party: the key is counted as the value. */
  aliases?: Record<string, string>;
}

export const LEFT_OUT_REASONS = {
  fraction_amount: 'مبلغ کسر ریال دارد',
  fraction_qty: 'تعداد عدد صحیح نیست',
  short_stock: 'موجودی در آن تاریخ کافی نیست',
  count_below_zero: 'کسری انبارگردانی از موجودی آن روز بیشتر است',
  no_party: 'طرف‌حساب ندارد',
  no_qty: 'تعداد ندارد',
  no_amount: 'مبلغ در ستون مبلغ نیامده است',
  zero_qty: 'تعداد صفر است؛ چیزی برای ثبت نیست',
  zero_amount: 'مبلغ صفر است',
  sign_conflict: 'علامت تعداد و مبلغ با هم نمی‌خواند',
  discount_without_lines: 'تخفیف از جمع ردیف‌های ثبت‌شده همان فاکتور بیشتر است',
  no_date: 'تاریخ ندارد (صفر یا خالی)',
  bad_date: 'تاریخ خوانده نمی‌شود',
  future_date: 'تاریخ در آینده است',
  bad_sayad: 'شناسه صیاد معتبر نیست',
  cheque_not_in_sheet: 'چک متناظر این ردیف در برگه Cheque پیدا نشد',
  cheque_left_out: 'چک متناظر این ردیف ثبت نشده است',
  no_direction: 'نوع انتقال (ورود یا خروج) ندارد',
  no_sides: 'نه حساب مشخص دارد و نه طرف‌حساب',
  refused: 'برنامه این سند را نپذیرفت',
} as const;
export type LeftOutReason = keyof typeof LEFT_OUT_REASONS;

export const TREATMENTS = {
  no_code: 'کد فاکتور در فایل خالی است؛ با شماره خود برنامه ثبت شد',
  rounded: 'مبلغ کسر ریال داشت و به نزدیک‌ترین ریال گرد شد',
  advance: 'کمبود موجودی از خرید بعدی همان کالا امانت گرفته و روز رسیدن آن خرید برگردانده شد (در گردش انبار: workbook_advance)',
  undated_opening: 'ردیف بدون تاریخ، به‌عنوان مانده افتتاحیه ثبت شد',
  party_correction: 'اصلاح مانده طرف‌حساب بدون حساب بانکی؛ سند دستی در برابر حساب 3100 یا تخفیفات (4110)',
  paid_elsewhere: 'پرداختی که حساب دیگری به جای ما انجام داده؛ هم دریافت از آن حساب و هم پرداخت به گیرنده ثبت شد',
  transfer: 'انتقال بین حساب‌های خودی؛ در برنامه همه بانک‌ها یک حساب‌اند و اثری ندارد',
  half_transfer: 'انتقال داخلی که طرف دومش در فایل نیست؛ در برابر حساب 3100 ثبت شد',
  other_in: 'ورود پول بدون طرف‌حساب (سود بانکی، قرض، واریز شخصی و مانند آن)؛ در برابر حساب 3100 ثبت شد',
  owner_draw: 'برداشت؛ از سرمایه (حساب 3100) کم شد',
  cash_correction: 'سند اصلاحی مانده حساب در خود فایل؛ در برابر حساب 3100 ثبت شد',
  other_out: 'سرمایه، قرض یا پول پیش؛ برنامه حساب جدا ندارد و در برابر حساب 3100 ثبت شد',
  no_purpose: 'خروج بدون شرح؛ هزینه با دسته «بدون شرح در فایل»',
  purchase_as_expense: 'خرید بدون تأمین‌کننده مشخص؛ هزینه با دسته «خرید متفرقه»',
  return_without_sale: 'برگشت از فروش که فاکتور فروش مشخصی برایش پیدا نشد؛ به بهای میانگین روز به انبار برگشت',
  cheque_date_assumed: 'روز وصول یا واگذاری چک در فایل نیست؛ تاریخ انتقال یا سررسید آن به کار رفت',
  cheque_status_unclear: 'وضعیت چک در برنامه معادلی ندارد یا گیرنده‌اش طرف‌حساب نیست؛ «در جریان» ماند',
  duplicate_sayad: 'شناسه صیاد این چک در فایل تکراری است',
  unallocated: 'دریافت یا پرداخت بدون تخصیص به فاکتور ثبت شد',
} as const;
export type Treatment = keyof typeof TREATMENTS;

export interface LeftOutRow {
  sheet: string; row: number; reason: LeftOutReason; what: string; toman: number | null; detail?: string;
  /** What the workbook counts for this row, in its own direction: party balance, stock and cash. */
  party?: string; partyRial?: number; product?: string; qty?: number; cashRial?: number;
}
export interface TreatedRow { sheet: string; row: number; treatment: Treatment; what: string; rial: number | null; qty?: number }
/** Something the app counts and the workbook's own totals do not. */
export interface AppOnlyEffect { party?: string; partyRial?: number; cashRial?: number; what: string }

export interface ImportResult {
  businessId: string;
  businessName: string;
  sheets: Record<string, { rows: number; loaded: number; leftOut: number }>;
  documents: Record<string, number>;
  leftOut: LeftOutRow[];
  treated: TreatedRow[];
  appOnly: AppOnlyEffect[];
  model: WorkbookModel;
  /** The workbook's names to the app's records. */
  partyIds: Map<string, string>;
  products: Map<string, { id: string; service: boolean }>;
  ownAccounts: Set<string>;
  options: ImportOptions;
}

interface Profile { full: string; key: string; supplier: boolean; customer: boolean; phones: string[]; contact: string; address: string; notes: string[]; name: string }
interface Inbound { event: number; free: number; giveBack: Array<{ ref: string; qty: number; productKey: string }> }
interface Event { date: string; order: number; run: () => void; inbound?: Array<{ productKey: string; qty: number }>; given?: Inbound[] }

const ORDER = { opening: 0, purchase: 1, goodsIn: 2, sale: 3, goodsOut: 4, money: 5, chequeStatus: 6 };
const DISCOUNT = nameKey('تخفیف');
const SHIPPED = nameKey('ارسال شده');
const TERM_MONTHS: Record<string, number> = { 'یک ماه': 1, 'دو ماه': 2, 'سه ماه': 3 };
const IMPORT_ACTION = 'ورود کل سابقه از فایل اکسل';
const isCheques = (name: string) => /چک/.test(name);
const isCashBox = (name: string) => /نقد|تنخواه|صندوق/.test(name);
const source = (sheet: string, rows: number | number[]) =>
  `برگه ${sheet} ردیف ${[rows].flat().join('، ')} فایل اکسل`;

/** Loads the whole workbook into one new business, in one transaction: all of it, or nothing. */
export function importWorkbook(db: DatabaseSync, file: Buffer, owner: ImportOwner, options: ImportOptions = {}): ImportResult {
  const model = readWorkbookModel(readXlsx(file));
  const fileHash = createHash('sha256').update(file).digest('hex');
  return runInTransaction(db, () => {
    const sameName = db.prepare('SELECT 1 FROM businesses WHERE name = ?').get(owner.businessName.trim());
    const sameFile = db.prepare('SELECT 1 FROM audit_logs WHERE action = ? AND target_id = ?').get(IMPORT_ACTION, fileHash);
    if (sameName || sameFile) {
      throw new Error(sameFile ? 'این فایل قبلاً در این پایگاه داده وارد شده است.' : 'کسب‌وکاری با این نام قبلاً ساخته شده است.');
    }
    const registered = registerBusinessTx(db, {
      businessName: owner.businessName, ownerName: owner.ownerName, phoneOrEmail: owner.phone, password: owner.password, tradeSegment: owner.tradeSegment,
    });
    const actor: LifecycleActor = { userId: registered.userId, businessId: registered.businessId, name: registered.name, role: 'owner' };
    const result = new Importer(db, actor, model, options).run();
    insertAuditLogRow(db, {
      businessId: actor.businessId, userId: actor.userId, userName: actor.name, userRole: 'owner',
      action: IMPORT_ACTION, targetType: 'business', targetId: fileHash,
      summary: `${Object.values(result.sheets).reduce((n, s) => n + s.loaded, 0)} ردیف ثبت و ${result.leftOut.length} ردیف کنار گذاشته شد`,
    });
    return { ...result, businessName: owner.businessName.trim() };
  });
}

class Importer {
  readonly #db: DatabaseSync;
  readonly #actor: LifecycleActor;
  readonly #model: WorkbookModel;
  readonly #options: ImportOptions;
  readonly #today = new Date().toISOString().slice(0, 10);
  readonly #sheets: ImportResult['sheets'] = {};
  readonly #documents: Record<string, number> = {};
  readonly #leftOut: LeftOutRow[] = [];
  readonly #treated: TreatedRow[] = [];
  readonly #appOnly: AppOnlyEffect[] = [];
  readonly #profiles = new Map<string, Profile>();
  readonly #partyIds = new Map<string, string>();
  readonly #aliases: Map<string, string>;
  readonly #products = new Map<string, { id: string; service: boolean; name: string }>();
  readonly #stock = new Map<string, number>();
  readonly #inbound = new Map<string, Inbound[]>();
  readonly #events: Event[] = [];
  readonly #open = new Map<string, Array<{ id: string; due: string; left: number }>>();
  readonly #own = new Set<string>();
  readonly #payers = new Set<string>();
  readonly #warehouseId: string;
  #at = 0;

  constructor(db: DatabaseSync, actor: LifecycleActor, model: WorkbookModel, options: ImportOptions) {
    this.#db = db;
    this.#actor = actor;
    this.#model = model;
    this.#options = options;
    this.#aliases = new Map(Object.entries(options.aliases ?? {}).map(([a, b]) => [nameKey(a), b]));
    this.#warehouseId = getDefaultWarehouseId(db, actor.businessId);
    for (const [sheet, rows] of Object.entries({
      PO: model.purchases, TO: model.sales, Sheet29: model.counts, Account: model.money, Cheque: model.cheques, Pricing: model.prices,
    })) this.#sheets[sheet] = { rows: rows.length, loaded: rows.length, leftOut: 0 };
    for (const l of model.leads) {
      const s = (this.#sheets[l.sheet] ??= { rows: 0, loaded: 0, leftOut: 0 });
      s.rows += 1;
      s.loaded += 1;
    }
  }

  run(): Omit<ImportResult, 'businessName'> {
    this.#findAccounts();
    this.#createParties();
    this.#createProducts();
    this.#planPurchases();
    this.#planSales();
    this.#planCounts();
    this.#planMoneyAndCheques();
    this.#post();
    const inFileOrder = (a: { sheet: string; row: number }, b: { sheet: string; row: number }) => a.sheet.localeCompare(b.sheet) || a.row - b.row;
    this.#leftOut.sort(inFileOrder);
    this.#treated.sort(inFileOrder);
    return {
      businessId: this.#actor.businessId, sheets: this.#sheets, documents: this.#documents, leftOut: this.#leftOut, treated: this.#treated,
      appOnly: this.#appOnly, model: this.#model, partyIds: this.#partyIds, products: this.#products, ownAccounts: this.#own, options: this.#options,
    };
  }

  // ---- bookkeeping of rows

  #leave(row: Omit<LeftOutRow, 'what'> & { what?: string }): void {
    this.#leftOut.push({ what: '', ...row });
    this.#sheets[row.sheet].loaded -= 1;
    this.#sheets[row.sheet].leftOut += 1;
  }

  #note(sheet: string, row: number, treatment: Treatment, what: string, rial: number | null, qty?: number): void {
    this.#treated.push({ sheet, row, treatment, what, rial, ...(qty === undefined ? {} : { qty }) });
  }

  #count(kind: string): void {
    this.#documents[kind] = (this.#documents[kind] ?? 0) + 1;
  }

  /** Document ids hold the clock and three random characters; at this speed two can meet, and then the next one will not. */
  #posting<T>(fn: () => T): T {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return runInTransaction(this.#db, fn);
      } catch (err) {
        if (attempt >= 5 || !/UNIQUE constraint failed: \w+\.id/.test(String((err as Error).message))) throw err;
      }
    }
  }

  /** Whole rials, or null with the reason noted by the caller. Rounds only when the owner chose that. */
  #rial(toman: number): { rial: number; exact: boolean } {
    const exact = toman * 10;
    const rial = Math.sign(exact) * Math.round(Math.abs(exact));
    return { rial, exact: Math.abs(exact - rial) < 0.001 };
  }

  #dateProblem(date: DateCell): LeftOutReason | null {
    if (!date.iso) return date.raw === '' || date.raw === '0' || date.raw === '-' ? 'no_date' : 'bad_date';
    return date.iso > this.#today ? 'future_date' : null;
  }

  // ---- parties and products

  #resolve(name: string): string {
    return this.#aliases.get(nameKey(name)) ?? name;
  }

  #partyId(name: string): string | undefined {
    return name ? this.#partyIds.get(nameKey(this.#resolve(name))) : undefined;
  }

  /** Our own accounts receive money and pay it out. A payer that never receives is someone who pays for us. */
  #findAccounts(): void {
    const parties = new Set([
      ...this.#model.purchases.map((r) => nameKey(r.supplier)), ...this.#model.sales.map((r) => nameKey(r.customer)), ...this.#model.cheques.map((r) => nameKey(r.issuer)),
    ]);
    const receives = new Set(this.#model.money.filter((r) => r.direction === 'ورود').map((r) => nameKey(r.to)));
    for (const r of this.#model.money) {
      const key = nameKey(r.from);
      if (r.direction !== 'خروج' || !key || isCheques(r.from)) continue;
      // A colleague whose card is used may also be a customer.
      if (receives.has(key)) this.#own.add(key);
      else if (!parties.has(key) && !this.#payers.has(key)) {
        this.#payers.add(key);
        this.#profile(r.from).customer = true;
      }
    }
  }

  #profile(fullName: string): Profile {
    const full = this.#resolve(fullName);
    const key = nameKey(full);
    let p = this.#profiles.get(key);
    if (!p) {
      const parts = splitPartyName(full);
      p = { full, key, name: parts.name, contact: parts.contact, phones: parts.phones, supplier: false, customer: false, address: '', notes: [] };
      this.#profiles.set(key, p);
    }
    return p;
  }

  #createParties(): void {
    for (const r of this.#model.purchases) if (r.supplier) this.#profile(r.supplier).supplier = true;
    for (const r of this.#model.sales) if (r.customer) this.#profile(r.customer).customer = true;
    for (const r of this.#model.cheques) if (r.issuer) this.#profile(r.issuer).customer = true;

    const byShortName = new Map<string, Profile | null>();
    for (const p of this.#profiles.values()) {
      const key = nameKey(p.name);
      byShortName.set(key, byShortName.has(key) ? null : p);
    }
    // Two parties that differ only in the brackets keep their full names.
    for (const p of this.#profiles.values()) if (byShortName.get(nameKey(p.name)) === null) p.name = p.full;

    const activities: Array<{ profile: Profile; date: string; title: string; notes: string }> = [];
    for (const l of this.#model.leads) {
      const short = splitPartyName(l.name);
      const p = this.#profiles.get(nameKey(l.name)) ?? byShortName.get(nameKey(short.name)) ?? this.#profile(l.name);
      if (!byShortName.has(nameKey(short.name))) byShortName.set(nameKey(short.name), p);
      if (!p.supplier && !p.customer) p.customer = true;
      p.phones = [...new Set([...p.phones, ...l.phones, ...phonesIn(l.contact), ...phonesIn(l.manager)])];
      const person = splitPartyName(l.contact || l.manager);
      p.contact ||= person.name.replace(/\d{8,}/g, '').trim();
      p.address ||= l.address;
      p.notes.push([source(l.sheet, l.row), l.expert && `کارشناس: ${l.expert}`, l.manager && `مدیر: ${l.manager}`].filter(Boolean).join(' — '));
      if (l.followUp.iso && l.followUp.iso <= this.#today) {
        activities.push({ profile: p, date: l.followUp.iso, title: l.status || 'پیگیری', notes: l.notes });
      } else if (l.status || l.notes) p.notes.push([l.status, l.notes].filter(Boolean).join(': '));
    }

    for (const p of this.#profiles.values()) {
      const id = createPartyTx(this.#db, this.#actor, {
        name: p.name.length < 2 ? `${p.name} (نام در فایل)` : p.name,
        type: p.supplier && p.customer ? 'both' : p.supplier ? 'supplier' : 'customer',
        phone: p.phones[0] ?? '', secondaryPhone: p.phones[1] ?? '', contactPerson: p.contact, address: p.address, notes: p.notes.join('\n'),
      });
      this.#partyIds.set(p.key, id);
      this.#count('parties');
    }
    for (const a of activities.sort((x, y) => x.date.localeCompare(y.date))) {
      logPartyActivityTx(this.#db, this.#actor, this.#partyIds.get(a.profile.key)!, {
        activityType: 'follow_up', title: a.title.length < 2 ? `وضعیت: ${a.title}` : a.title, notes: a.notes, dateIso: a.date,
      });
      this.#count('activities');
    }
  }

  #createProducts(): void {
    const names = new Map<string, string>();
    const add = (name: string) => { if (name && nameKey(name) !== DISCOUNT && !names.has(nameKey(name))) names.set(nameKey(name), name); };
    for (const list of [this.#model.purchases, this.#model.sales, this.#model.counts, this.#model.prices]) for (const r of list) add(r.product);
    const whole = (toman: number | null | undefined) => {
      if (typeof toman !== 'number' || toman < 0) return null;
      const { rial, exact } = this.#rial(toman);
      return exact ? rial : null;
    };
    const price = new Map<string, { group: string; date: number; buy: number | null; sell: number | null }>();
    for (const p of this.#model.prices) {
      const key = nameKey(p.product);
      const known = price.get(key);
      if (!known || p.date >= known.date) {
        price.set(key, { group: p.group || known?.group || '', date: p.date, buy: whole(p.buy) ?? known?.buy ?? null, sell: whole(p.sell) ?? known?.sell ?? null });
      }
    }
    const lastSale = new Map<string, number>();
    for (const r of this.#model.sales) {
      const unit = r.qty && r.qty > 0 ? whole(r.unitToman) : null;
      if (unit) lastSale.set(nameKey(r.product), unit);
    }
    const firstBuy = new Map<string, number>();
    for (const r of this.#model.purchases) {
      const key = nameKey(r.product);
      if (!firstBuy.has(key) && r.qty && r.qty > 0 && r.toman !== null && r.toman >= 0) firstBuy.set(key, this.#rial(r.toman / r.qty).rial);
    }
    for (const [key, name] of names) {
      const p = price.get(key);
      const service = /^هزینه(\s|$)/.test(key);
      const { id } = this.#posting(() => createProductTx(this.#db, this.#actor, {
        name, kind: service ? 'service' : 'goods', category: p?.group ?? '', minStockThreshold: 0,
        unitPriceRial: p?.sell ?? lastSale.get(key) ?? 0,
        // The first purchase replaces it; until then it values goods lent to an earlier sale.
        costPriceRial: firstBuy.get(key) ?? p?.buy ?? 0,
      }));
      this.#products.set(key, { id, service, name });
      this.#stock.set(key, 0);
      this.#count('products');
    }
  }

  // ---- planning: every row either joins an event or is left out here

  #planPurchases(): void {
    const groups = new Map<string, PurchaseRow[]>();
    for (const r of this.#model.purchases) {
      const base = {
        sheet: 'PO', row: r.row, what: `${r.code} ${r.product}`.trim(), toman: r.toman,
        party: r.supplier, partyRial: r.supplier ? -(r.toman ?? 0) * 10 : 0, product: r.product, qty: r.qty ?? 0,
      };
      const reason: LeftOutReason | null = this.#dateProblem(r.date) ?? (
        !r.supplier ? 'no_party'
          : r.qty === null ? 'no_qty'
              : r.toman === null ? 'no_amount'
                : r.qty === 0 ? 'zero_qty'
                  : !Number.isInteger(r.qty) ? 'fraction_qty'
                    : r.qty < 0 || r.toman < 0 ? 'sign_conflict'
                      : this.#fraction(r.toman) ? 'fraction_amount' : null);
      if (reason) this.#leave({ ...base, reason });
      else push(groups, `${this.#code('PO', r)}|${r.date.iso}|${nameKey(this.#resolve(r.supplier))}`, r);
    }
    for (const rows of groups.values()) {
      const inbound = rows.filter((r) => !this.#product(r.product).service).map((r) => ({ productKey: nameKey(r.product), qty: r.qty! }));
      this.#events.push({
        date: rows[0].date.iso!, order: ORDER.purchase, inbound,
        run: () => {
          const { invoice } = this.#posting(() => createInvoiceTx(this.#db, {
            actor: this.#actor, type: 'purchase', partyId: this.#partyId(rows[0].supplier)!, issueDateIso: rows[0].date.iso!,
            lines: rows.map((r) => this.#line(r.product, r.qty!, this.#money('PO', r.row, r.product, r.toman!))),
            notes: `${rows[0].code || 'بدون کد در فایل'} — ${source('PO', rows.map((r) => r.row))}`, confirmNow: true, taxRateBps: 0,
          }));
          for (const i of inbound) this.#move(i.productKey, i.qty);
          this.#openInvoice('pay', rows[0].supplier, invoice);
          this.#count('purchase invoices');
        },
      });
    }
  }

  /** What groups rows into one invoice. A row without a code stands alone: nothing says what it belongs to. */
  #code(sheet: string, r: PurchaseRow | SaleRow): string {
    if (r.code) return r.code;
    this.#note(sheet, r.row, 'no_code', r.product, this.#rial(r.toman!).rial);
    return `row ${r.row}`;
  }

  #planSales(): void {
    const groups = new Map<string, SaleRow[]>();
    for (const r of this.#model.sales) {
      const shipped = nameKey(r.status) === SHIPPED;
      const isReturn = (r.qty ?? 0) < 0;
      const reason: LeftOutReason | null = this.#dateProblem(r.date) ?? (
        !r.customer ? 'no_party'
          : r.qty === null ? 'no_qty'
              : r.toman === null ? 'no_amount'
                : r.qty === 0 ? 'zero_qty'
                  : !Number.isInteger(r.qty) ? 'fraction_qty'
                    : nameKey(r.product) !== DISCOUNT && (isReturn ? r.toman > 0 : r.toman < 0) ? 'sign_conflict'
                      : this.#fraction(r.toman) ? 'fraction_amount' : null);
      if (reason) this.#leaveSale(r, reason);
      else push(groups, `${this.#code('TO', r)}|${r.date.iso}|${nameKey(this.#resolve(r.customer))}|${shipped}|${isReturn}`, r);
    }
    for (const rows of groups.values()) {
      const date = rows[0].date.iso!;
      if (rows[0].qty! < 0) {
        const inbound = rows.filter((r) => !this.#product(r.product).service).map((r) => ({ productKey: nameKey(r.product), qty: -r.qty! }));
        this.#events.push({ date, order: ORDER.goodsIn, inbound, run: () => this.#postReturn(rows, inbound) });
      } else this.#events.push({ date, order: ORDER.sale, run: () => this.#postSale(rows) });
    }
  }

  #leaveSale(r: SaleRow, reason: LeftOutReason, detail?: string): void {
    const shipped = nameKey(r.status) === SHIPPED;
    this.#leave({
      sheet: 'TO', row: r.row, reason, detail, what: `${r.code} ${r.product}`.trim(), toman: r.toman, party: r.customer,
      partyRial: shipped ? (r.toman ?? 0) * 10 : 0, product: r.product, qty: shipped ? -(r.qty ?? 0) : 0,
    });
  }

  #postSale(rows: SaleRow[]): void {
    const confirmNow = nameKey(rows[0].status) === SHIPPED;
    const date = rows[0].date.iso!;
    const kept: SaleRow[] = [];
    for (const r of rows.filter((x) => nameKey(x.product) !== DISCOUNT)) {
      const key = nameKey(r.product);
      if (confirmNow && !this.#product(r.product).service) {
        const short = r.qty! - this.#stock.get(key)!;
        if (short > 0 && !(this.#options.advanceStock && this.#lend(r, key, short, date))) {
          this.#leaveSale(r, 'short_stock', `موجودی ${this.#stock.get(key)}، نیاز ${r.qty}`);
          continue;
        }
        this.#move(key, -r.qty!);
      }
      kept.push(r);
    }
    const discounts = rows.filter((x) => nameKey(x.product) === DISCOUNT);
    const total = kept.reduce((n, r) => n + this.#rial(r.toman!).rial, 0);
    let discountRial = 0;
    for (const d of discounts) {
      const rial = Math.abs(this.#rial(d.toman!).rial);
      if (discountRial + rial > total || kept.length === 0) this.#leaveSale(d, 'discount_without_lines');
      else discountRial += this.#money('TO', d.row, d.product, Math.abs(d.toman!));
    }
    if (kept.length === 0) return;
    const months = TERM_MONTHS[rows[0].terms] ?? 0;
    const deliveries = [...new Set(rows.map((r) => r.delivery.iso).filter((d) => d && d !== date))].sort();
    const { invoice } = this.#posting(() => createInvoiceTx(this.#db, {
      actor: this.#actor, type: 'sale', partyId: this.#partyId(rows[0].customer)!, issueDateIso: date, dueDateIso: months ? addJalaliMonths(date, months) : date,
      lines: kept.map((r) => this.#line(r.product, r.qty!, this.#money('TO', r.row, r.product, r.toman!))),
      invoiceDiscountRial: discountRial, confirmNow, taxRateBps: 0,
      notes: [
        `${rows[0].code || 'بدون کد در فایل'} — ${source('TO', rows.map((r) => r.row))}`,
        rows[0].terms && `تسویه: ${rows[0].terms}`,
        rows[0].seller && `کارشناس فروش: ${rows[0].seller}`,
        deliveries.length > 0 && `تحویل: ${deliveries.join('، ')}`,
      ].filter(Boolean).join(' — '),
    }));
    if (confirmNow) this.#openInvoice('receive', rows[0].customer, invoice);
    this.#count(confirmNow ? 'sale invoices' : 'draft sales');
  }

  #postReturn(rows: SaleRow[], inbound: Array<{ productKey: string; qty: number }>): void {
    const params = {
      actor: this.#actor, type: 'sale_return' as const, partyId: this.#partyId(rows[0].customer)!, issueDateIso: rows[0].date.iso!,
      lines: rows.map((r) => this.#line(r.product, -r.qty!, this.#money('TO', r.row, r.product, -r.toman!))),
      notes: `${rows[0].code || 'بدون کد در فایل'} — ${source('TO', rows.map((r) => r.row))}`, confirmNow: true, taxRateBps: 0,
    };
    let invoice;
    try {
      ({ invoice } = this.#posting(() => createInvoiceTx(this.#db, params)));
    } catch (err) {
      if (!(err instanceof HttpServiceError) || err.statusCode !== 409) throw err;
      ({ invoice } = this.#posting(() => createInvoiceTx(this.#db, { ...params, withoutOriginalInvoice: true })));
    }
    if (invoice.originalInvoiceId) {
      const original = this.#open.get(`receive|${invoice.partyId}`)?.find((o) => o.id === invoice.originalInvoiceId);
      if (original) original.left = Math.max(0, original.left - invoice.grandTotalRial);
    } else for (const r of rows) this.#note('TO', r.row, 'return_without_sale', `${r.code} ${r.product}`, Math.abs(this.#rial(r.toman!).rial), -r.qty!);
    for (const i of inbound) this.#move(i.productKey, i.qty);
    this.#count('sale returns');
  }

  #planCounts(): void {
    for (const r of this.#model.counts) {
      const base = { sheet: 'Sheet29', row: r.row, what: `${r.kind} ${r.product}`.trim(), toman: null, product: r.product, qty: r.qty ?? 0 };
      const reason: LeftOutReason | null = this.#dateProblem(r.date) ?? (r.qty === null ? 'no_qty' : r.qty === 0 ? 'zero_qty' : Number.isInteger(r.qty) ? null : 'fraction_qty');
      if (reason) {
        this.#leave({ ...base, reason });
        continue;
      }
      const key = nameKey(r.product);
      const qty = r.qty!;
      this.#events.push({
        date: r.date.iso!, order: qty > 0 ? ORDER.goodsIn : ORDER.goodsOut, inbound: qty > 0 ? [{ productKey: key, qty }] : undefined,
        run: () => {
          if (this.#stock.get(key)! + qty < 0) {
            this.#leave({ ...base, reason: 'count_below_zero', detail: `موجودی ${this.#stock.get(key)}، کسری ${-qty}` });
            return;
          }
          this.#adjust(key, qty, r.date.iso!, 'workbook_count', `count_${r.row}`, `انبارگردانی${r.kind ? ` (${r.kind})` : ''} — ${source('Sheet29', r.row)}`);
          this.#count('stock counts');
        },
      });
    }
  }

  // ---- stock

  #product(name: string) {
    return this.#products.get(nameKey(name))!;
  }

  #move(key: string, qty: number): void {
    this.#stock.set(key, this.#stock.get(key)! + qty);
  }

  #adjust(key: string, delta: number, dateIso: string, referenceType: string, referenceId: string, notes: string): void {
    this.#posting(() => adjustStockTx(this.#db, this.#actor, {
      productId: this.#products.get(key)!.id, warehouseId: this.#warehouseId, delta, movementType: 'adjustment', referenceType, referenceId, notes, dateIso,
    }));
    this.#move(key, delta);
  }

  /** Covers a short sale from goods that arrive later. All of the shortage, or none of it. */
  #lend(r: SaleRow, key: string, short: number, date: string): boolean {
    const later = (this.#inbound.get(key) ?? []).filter((i) => i.event > this.#at && i.free > 0);
    if (later.reduce((n, i) => n + i.free, 0) < short) return false;
    const ref = `adv_TO_${r.row}`;
    let left = short;
    for (const i of later) {
      const qty = Math.min(left, i.free);
      if (qty <= 0) break;
      i.free -= qty;
      i.giveBack.push({ ref, qty, productKey: key });
      left -= qty;
    }
    this.#adjust(key, short, date, 'workbook_advance', ref, `امانت از خرید بعدی برای ${r.code} — ${source('TO', r.row)}`);
    this.#note('TO', r.row, 'advance', `${r.code} ${r.product}`, null, short);
    return true;
  }

  // ---- money

  #fraction(toman: number): boolean {
    return !this.#options.roundFractions && !this.#rial(toman).exact;
  }

  #money(sheet: string, row: number, what: string, toman: number): number {
    const { rial, exact } = this.#rial(toman);
    if (!exact) this.#note(sheet, row, 'rounded', what, rial);
    return rial;
  }

  /** The exact line total as a whole unit price and the few rials it is over by. */
  #line(product: string, qty: number, totalRial: number) {
    const { id, name } = this.#product(product);
    const unitPriceRial = Math.ceil(totalRial / qty);
    return { productId: id, description: name, qty, unit: 'عدد', unitPriceRial, discountRial: unitPriceRial * qty - totalRial };
  }

  #openInvoice(direction: 'receive' | 'pay', party: string, invoice: { id: string; dueDateIso: string; grandTotalRial: number }): void {
    const list = getOr(this.#open, `${direction}|${this.#partyId(party)}`, () => []);
    let at = list.length;
    while (at > 0 && list[at - 1].due > invoice.dueDateIso) at -= 1;
    list.splice(at, 0, { id: invoice.id, due: invoice.dueDateIso, left: invoice.grandTotalRial });
  }

  #settle(
    direction: 'receive' | 'pay', partyId: string, rial: number, dateIso: string, sheet: string, row: number, text: string,
    instrument: { kind: 'cash' | 'bank_transfer'; bankAccountLabel?: string } | { kind: 'cheque'; sayadId: string; serialNumber: string; bankName: string; dueDateIso: string }
  ): string {
    const list = (this.#open.get(`${direction}|${partyId}`) ?? []).filter((o) => o.left > 0);
    this.#open.set(`${direction}|${partyId}`, list);
    const allocations: Array<{ invoiceId: string; amountRial: number }> = [];
    let left = rial;
    for (const o of list) {
      if (left <= 0) break;
      const amountRial = Math.min(left, o.left);
      allocations.push({ invoiceId: o.id, amountRial });
      left -= amountRial;
    }
    const params = {
      direction, partyId, dateIso, instruments: [{ ...instrument, amountRial: rial }], referenceNumber: `${sheet}-${row}`,
      bankAccountLabel: instrument.kind === 'cheque' ? undefined : instrument.bankAccountLabel,
      notes: [text, source(sheet, row)].filter(Boolean).join(' — '),
    };
    let id: string;
    try {
      ({ id } = this.#posting(() => createMixedSettlementTx(this.#db, this.#actor, { ...params, allocations })));
      for (const a of allocations) list.find((o) => o.id === a.invoiceId)!.left -= a.amountRial;
    } catch (err) {
      if (!(err instanceof HttpServiceError) || allocations.length === 0) throw err;
      ({ id } = this.#posting(() => createMixedSettlementTx(this.#db, this.#actor, params)));
      this.#note(sheet, row, 'unallocated', err.message, rial);
    }
    this.#count(direction === 'receive' ? 'receipts' : 'payments');
    return id;
  }

  /** A dated two-line entry; `rial` below zero swaps the sides. */
  #journal(dateIso: string, rial: number, debit: Side, credit: Side, row: number, text: string): void {
    const [dr, cr] = rial > 0 ? [debit, credit] : [credit, debit];
    const amount = Math.abs(rial);
    createManualJournalTx(this.#db, this.#actor, {
      dateIso, description: `${text || 'بدون شرح'} — ${source('Account', row)}`,
      lines: [{ ...dr, debitRial: amount, creditRial: 0 }, { ...cr, debitRial: 0, creditRial: amount }],
    });
    this.#count('manual entries');
  }

  #planMoneyAndCheques(): void {
    const { money, cheques } = this.#model;
    const byCheque = new Map<number, MoneyRow>();
    const byRow = new Map<number, ChequeRow>();
    const pair = (r: MoneyRow, status: string, fits: (c: ChequeRow) => boolean) => {
      const day = r.date.iso ?? '';
      const match = cheques
        .filter((c) => !byCheque.has(c.row) && nameKey(c.status) === nameKey(status) && c.toman === r.toman && fits(c))
        .sort((a, b) => daysApart(a.due.iso, day) - daysApart(b.due.iso, day))[0];
      if (match) {
        byCheque.set(match.row, r);
        byRow.set(r.row, match);
      }
    };
    for (const r of money) {
      if (r.direction === 'خروج' && isCheques(r.from)) pair(r, 'خرج شده', (c) => shortKey(c.receiver) === shortKey(r.payee));
      else if (r.direction === 'ورود' && (isCheques(r.from) || /وصول چک/.test(r.text))) pair(r, 'وصول شده', () => true);
    }
    const loadedCheques = this.#planCheques(byCheque);
    const twins = this.#pairTransfers(money.filter((r) => !byRow.has(r.row)));
    const firstDate = [...this.#model.purchases, ...this.#model.sales, ...money].map((r) => r.date.iso).filter((d): d is string => d !== null).sort()[0];

    for (const r of money) {
      const cheque = byRow.get(r.row);
      if (cheque) {
        // The cheque's own status change carries this money.
        if (!loadedCheques.has(cheque.row)) this.#leaveMoney(r, 'cheque_left_out');
        continue;
      }
      let date = r.date.iso;
      let problem = this.#dateProblem(r.date);
      const undated = problem === 'no_date' && r.date.raw === '0' && Boolean(this.#options.undatedAsOpening && firstDate);
      if (undated) [date, problem] = [dayBefore(firstDate), null];
      const reason: LeftOutReason | null = r.toman === null ? 'no_amount' : problem ?? (
        r.toman === 0 ? 'zero_amount'
          : r.direction !== 'ورود' && r.direction !== 'خروج' ? 'no_direction'
            : this.#fraction(r.toman) ? 'fraction_amount'
              : isCheques(r.from) ? 'cheque_not_in_sheet' : null);
      const post = reason ? null : this.#moneyPosting(r, date!, twins.get(r.row));
      if (!post) {
        this.#leaveMoney(r, reason ?? 'no_sides');
        continue;
      }
      if (undated) this.#note('Account', r.row, 'undated_opening', r.payee || r.from, this.#rial(r.toman!).rial);
      this.#events.push({ date: date!, order: undated ? ORDER.opening : ORDER.money, run: post });
    }
  }

  #leaveMoney(r: MoneyRow, reason: LeftOutReason): void {
    const rial = (r.toman ?? 0) * 10;
    const party = r.direction === 'خروج' ? r.payee : r.direction === 'ورود' ? r.from : '';
    this.#leave({
      sheet: 'Account', row: r.row, reason, toman: r.toman ?? r.spare, what: [r.direction, r.payee || r.from, r.text].filter(Boolean).join(' — '),
      party, partyRial: r.direction === 'خروج' ? rial : -rial, cashRial: this.#cashEffect(r) * 10,
      ...(reason === 'no_amount' && r.spare !== null ? { detail: `عدد ${r.spare} در ستون J آمده که جزو جمع‌های فایل نیست` } : {}),
    });
  }

  /** What the workbook's account balances count for this row, in toman. */
  #cashEffect(r: MoneyRow): number {
    if (r.direction === 'ورود') return this.#own.has(nameKey(r.to)) ? (r.toman ?? 0) : 0;
    if (r.direction === 'خروج') return this.#own.has(nameKey(r.from)) ? -(r.toman ?? 0) : 0;
    return 0;
  }

  /** A move between two of our accounts is written twice, once out and once in. */
  #pairTransfers(money: MoneyRow[]): Map<number, 'twin'> {
    const paired = new Map<number, 'twin'>();
    const own = (name: string) => this.#own.has(nameKey(name));
    // Money of a colleague who is also a customer stays on their account, as in the workbook.
    const incoming = money.filter((r) => r.direction === 'ورود' && own(r.from) && own(r.to) && !this.#partyId(r.from));
    for (const out of money) {
      const to = own(out.to) ? out.to : out.payee;
      if (out.direction !== 'خروج' || !own(out.from) || !own(to) || this.#partyId(out.payee)) continue;
      const twin = incoming.find((r) =>
        !paired.has(r.row) && r.toman === out.toman && nameKey(r.from) === nameKey(out.from) && nameKey(r.to) === nameKey(to) && daysApart(r.date.iso, out.date.iso) <= 3);
      if (twin) {
        paired.set(twin.row, 'twin');
        paired.set(out.row, 'twin');
      }
    }
    return paired;
  }

  #moneyPosting(r: MoneyRow, date: string, twin: 'twin' | undefined): (() => void) | null {
    const isOwn = (name: string) => this.#own.has(nameKey(name));
    const ledger = (name: string): Side => ({ accountCode: isCashBox(name) ? '1010' : '1020' });
    const instrument = (name: string) => ({ kind: isCashBox(name) ? ('cash' as const) : ('bank_transfer' as const), bankAccountLabel: name });
    const equity: Side = { accountCode: '3100' };
    const correction: Side = { accountCode: /تخفیف/.test(r.text) ? '4110' : '3100' };
    const partySide = (id: string, name: string): Side => ({ accountCode: this.#profiles.get(nameKey(this.#resolve(name)))?.customer ? '1100' : '2100', partyId: id });
    const rialOf = () => this.#money('Account', r.row, r.payee || r.from, r.toman!);
    const note = (t: Treatment) => this.#note('Account', r.row, t, r.text || r.payee || r.from || r.to, this.#rial(r.toman!).rial);

    if (r.direction === 'ورود') {
      const payer = this.#partyId(r.from);
      if (payer && isOwn(r.to) && r.toman! > 0) return () => { this.#settle('receive', payer, rialOf(), date, 'Account', r.row, r.text, instrument(r.to)); };
      if (payer) {
        return () => {
          if (!isOwn(r.to) && r.date.iso) note('party_correction');
          this.#journal(date, rialOf(), isOwn(r.to) ? ledger(r.to) : correction, partySide(payer, r.from), r.row, r.text);
        };
      }
      if (!isOwn(r.to)) return null;
      if (twin) return () => this.#postTransfer(r, date, false, note);
      return () => {
        note(isOwn(r.from) || INTERNAL.test(r.text) ? 'half_transfer' : /سند\s*(اصلاح|مغایرت)/.test(r.text) ? 'cash_correction' : 'other_in');
        this.#journal(date, rialOf(), ledger(r.to), equity, r.row, [r.text, r.from].filter(Boolean).join(' — '));
      };
    }

    const payee = this.#partyId(r.payee);
    const forUs = this.#payers.has(nameKey(r.from)) ? this.#partyId(r.from) : undefined;
    if (!isOwn(r.from) && !forUs) {
      if (!payee) return null;
      return () => {
        if (r.date.iso) note('party_correction');
        this.#journal(date, rialOf(), partySide(payee, r.payee), correction, r.row, r.text);
      };
    }
    if (twin) return () => this.#postTransfer(r, date, true, note);
    if (r.toman! < 0) {
      return () => this.#journal(date, rialOf(), payee ? partySide(payee, r.payee) : equity, forUs ? partySide(forUs, r.from) : ledger(r.from), r.row, r.text);
    }
    return () => {
      const rial = rialOf();
      if (forUs) {
        note('paid_elsewhere');
        this.#settle('receive', forUs, rial, date, 'Account', r.row, `پرداخت به ${r.payee || 'گیرنده نامشخص'} از طرف ما`, instrument(r.from));
      }
      if (payee) {
        this.#settle('pay', payee, rial, date, 'Account', r.row, r.text, instrument(r.from));
        return;
      }
      const toOwn = isOwn(r.to) || isOwn(r.payee);
      const c = classifyOutgoing(r.text, toOwn);
      if (c.treatment) note(c.treatment);
      if (c.kind === 'equity') {
        this.#journal(date, rial, equity, ledger(r.from), r.row, r.text);
        return;
      }
      this.#posting(() => createExpenseTx(this.#db, this.#actor, {
        title: r.text || 'خروج بدون شرح در فایل', category: c.category, amountRial: rial, dateIso: date,
        paymentSource: isCashBox(r.from) ? 'cash' : 'bank',
        notes: [r.payee && `گیرنده: ${r.payee}`, `از حساب ${r.from}`, source('Account', r.row)].filter(Boolean).join(' — '),
      }));
      this.#count('expenses');
    };
  }

  #postTransfer(r: MoneyRow, date: string, outgoing: boolean, note: (t: Treatment) => void): void {
    note('transfer');
    const to = this.#own.has(nameKey(r.to)) ? r.to : r.payee;
    if (outgoing && isCashBox(r.from) !== isCashBox(to)) {
      const side = (name: string): Side => ({ accountCode: isCashBox(name) ? '1010' : '1020' });
      this.#journal(date, this.#rial(r.toman!).rial, side(to), side(r.from), r.row, `انتقال از ${r.from} به ${to}`);
    }
  }

  // ---- cheques

  #planCheques(byCheque: Map<number, MoneyRow>): Set<number> {
    const loaded = new Set<number>();
    const seen = new Set<string>();
    const shortNames = new Map<string, string | null>();
    for (const p of this.#profiles.values()) shortNames.set(shortKey(p.full), shortNames.has(shortKey(p.full)) ? null : p.full);
    for (const c of this.#model.cheques) {
      const what = `چک ${c.number || 'بدون شماره'}`;
      const sayad = validateSayadId(c.sayad);
      const reason: LeftOutReason | null = this.#dateProblem(c.received) ?? (
        !c.due.iso ? 'bad_date'
          : c.toman === null ? 'no_amount'
            : c.toman <= 0 ? 'zero_amount'
              : this.#fraction(c.toman) ? 'fraction_amount'
                : !sayad.valid ? 'bad_sayad' : null);
      if (reason) {
        this.#leave({ sheet: 'Cheque', row: c.row, reason, what: `${what} — ${c.issuer}`, toman: c.toman, party: c.issuer, partyRial: -(c.toman ?? 0) * 10 });
        continue;
      }
      loaded.add(c.row);
      if (seen.has(sayad.normalized)) this.#note('Cheque', c.row, 'duplicate_sayad', what, this.#rial(c.toman!).rial);
      seen.add(sayad.normalized);

      let chequeId = '';
      this.#events.push({
        date: c.received.iso!, order: ORDER.money,
        run: () => {
          const paymentId = this.#settle('receive', this.#partyId(c.issuer)!, this.#money('Cheque', c.row, what, c.toman!), c.received.iso!, 'Cheque', c.row, [what, c.ownerName && `صاحب چک: ${c.ownerName}`].filter(Boolean).join(' — '), {
            kind: 'cheque', sayadId: c.sayad, serialNumber: c.number || 'بدون شماره در فایل', bankName: 'نام بانک در فایل نیست', dueDateIso: c.due.iso!,
          });
          chequeId = (this.#db.prepare('SELECT id FROM checks WHERE settlement_payment_id = ?').get(paymentId) as { id: string }).id;
          this.#count('cheques');
        },
      });
      this.#planChequeStatus(c, byCheque.get(c.row), what, () => chequeId, shortNames);
    }
    return loaded;
  }

  #planChequeStatus(c: ChequeRow, moneyRow: MoneyRow | undefined, what: string, id: () => string, shortNames: Map<string, string | null>): void {
    const status = nameKey(c.status);
    const rial = this.#rial(c.toman!).rial;
    if (status === nameKey('در انتظار وصول')) return;
    const receiver = this.#partyId(c.receiver) ? c.receiver : (shortNames.get(shortKey(c.receiver)) ?? '');
    const collected = status === nameKey('وصول شده');
    if (!collected && !(status === nameKey('خرج شده') && receiver)) {
      this.#note('Cheque', c.row, 'cheque_status_unclear', `${what} — ${c.status || 'بدون وضعیت'}`, rial);
      return;
    }
    const known = moneyRow?.date.iso;
    const day = [known ?? c.transferred.iso ?? c.due.iso!, c.received.iso!].sort()[1];
    if (day > this.#today) {
      this.#note('Cheque', c.row, 'cheque_status_unclear', `${what} — ${c.status}، تاریخ در آینده`, rial);
      return;
    }
    if (!known) this.#note('Cheque', c.row, 'cheque_date_assumed', `${what} — ${c.status}`, rial);
    // The workbook's balances take the money and the payment from the Account sheet, so without a row there they miss it.
    if (collected && !(moneyRow && this.#cashEffect(moneyRow))) this.#appOnly.push({ cashRial: rial, what: `وصول ${what} (برگه Cheque ردیف ${c.row}) که در برگه Account نیست` });
    if (!collected && nameKey(moneyRow?.payee ?? '') !== nameKey(receiver)) {
      this.#appOnly.push({ party: receiver, partyRial: rial, what: `واگذاری ${what} (برگه Cheque ردیف ${c.row}) که در برگه Account نیست` });
    }
    this.#events.push({
      date: day, order: ORDER.chequeStatus,
      run: () => {
        this.#posting(() => changeCheckStatusTx(this.#db, this.#actor, {
          checkId: id(), dateIso: day, ...(collected ? { nextStatus: 'cleared' } : { nextStatus: 'endorsed', endorsedToPartyId: this.#partyId(receiver) }),
        }));
        this.#count(collected ? 'cheques collected' : 'cheques endorsed');
      },
    });
  }

  // ---- posting, in date order

  #post(): void {
    const order = this.#events.map((e, i) => ({ e, i }));
    order.sort((a, b) => (a.e.date < b.e.date ? -1 : a.e.date > b.e.date ? 1 : a.e.order - b.e.order || a.i - b.i));
    order.forEach(({ e }, at) => {
      e.given = (e.inbound ?? []).map(({ productKey, qty }) => {
        const entry: Inbound = { event: at, free: qty, giveBack: [] };
        getOr(this.#inbound, productKey, () => []).push(entry);
        return entry;
      });
    });
    order.forEach(({ e }, at) => {
      this.#at = at;
      e.run();
      for (const given of e.given ?? []) {
        for (const g of given.giveBack) this.#adjust(g.productKey, -g.qty, e.date, 'workbook_advance', g.ref, `بازگرداندن امانت — ${g.ref}`);
      }
    });
  }
}

type Side = { accountCode: AccountCode; partyId?: string };

const shortKey = (name: string) => nameKey(splitPartyName(name).name);

function daysApart(a: string | null, b: string | null): number {
  return a && b ? Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000 : Number.MAX_SAFE_INTEGER;
}

function getOr<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  let value = map.get(key);
  if (value === undefined) map.set(key, (value = make()));
  return value;
}

function push<T>(map: Map<string, T[]>, key: string, item: T): void {
  getOr(map, key, () => []).push(item);
}
