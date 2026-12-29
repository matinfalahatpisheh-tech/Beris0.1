/**
 * Trades and capabilities.
 *
 * Beris does not have one program per trade. It has a few capabilities (goods and stock, services,
 * production, projects, ...) and each trade is a preset that switches some of them on. The owner
 * can switch any of them later, so a shop that also repairs things simply adds "services".
 *
 * This file is arrangement only: it decides what is shown. It never changes what a role may do and
 * never touches a figure.
 */

import type { EnabledModule, ShellFeature } from './types.ts';

export type Capability =
  | 'goods'
  | 'services'
  | 'production'
  | 'projects'
  | 'serials'
  | 'medical_supplies'
  | 'hr_payroll'
  | 'fixed_assets';

/** A business must keep at least one of these: they are the ways it earns. */
export const CORE_CAPABILITIES: readonly Capability[] = ['goods', 'services', 'production', 'projects'];

export interface CapabilityDef {
  id: Capability;
  fa: string;
  en: string;
  hintFa: string;
  hintEn: string;
  /** Capabilities this one cannot work without. */
  requires?: Capability[];
  /** 'building' is shown as such: the switch is remembered, the screens are not finished. */
  status: 'ready' | 'building';
}

export const CAPABILITIES: readonly CapabilityDef[] = [
  {
    id: 'goods',
    fa: 'کالا و انبار',
    en: 'Goods and stock',
    hintFa: 'خرید و فروش کالا، موجودی، انبارها و بهای تمام‌شده',
    hintEn: 'Buying and selling goods, stock, warehouses and cost',
    status: 'ready',
  },
  {
    id: 'services',
    fa: 'خدمات',
    en: 'Services',
    hintFa: 'فروش کار و خدمت بدون موجودی: اجرت، ویزیت، مشاوره، تعمیر',
    hintEn: 'Selling work without stock: labour, visits, consulting, repair',
    status: 'building',
  },
  {
    id: 'production',
    fa: 'تولید',
    en: 'Production',
    hintFa: 'فرمول ساخت، دستور تولید، مصرف مواد و بهای تمام‌شدهٔ محصول',
    hintEn: 'Recipes, production orders, material use and product cost',
    requires: ['goods'],
    status: 'building',
  },
  {
    id: 'projects',
    fa: 'پروژه و قرارداد',
    en: 'Projects and contracts',
    hintFa: 'قرارداد، صورت‌وضعیت، پیش‌دریافت و سود هر پروژه',
    hintEn: 'Contracts, progress bills, advances and profit per project',
    status: 'building',
  },
  {
    id: 'serials',
    fa: 'سریال و گارانتی',
    en: 'Serials and warranty',
    hintFa: 'ردیابی هر دستگاه با شمارهٔ سریال یا IMEI و مدت گارانتی',
    hintEn: 'Track each unit by serial or IMEI, with its warranty',
    requires: ['goods'],
    status: 'building',
  },
  {
    id: 'medical_supplies',
    fa: 'بچ و تاریخ انقضا',
    en: 'Batches and expiry',
    hintFa: 'سری ساخت، تاریخ انقضا، فراخوان و مصرف بخش‌های درمانی',
    hintEn: 'Lots, expiry dates, recalls and ward consumption',
    requires: ['goods'],
    status: 'ready',
  },
  {
    id: 'hr_payroll',
    fa: 'کارکنان و حقوق',
    en: 'Staff and payroll',
    hintFa: 'پروندهٔ کارکنان، حضور و فیش حقوق',
    hintEn: 'Staff records, attendance and payslips',
    status: 'ready',
  },
  {
    id: 'fixed_assets',
    fa: 'دارایی ثابت',
    en: 'Fixed assets',
    hintFa: 'ماشین‌آلات، تجهیزات و استهلاک',
    hintEn: 'Machinery, equipment and depreciation',
    status: 'ready',
  },
];

const CAPABILITY_ORDER: readonly Capability[] = CAPABILITIES.map((capability) => capability.id);
const KNOWN = new Set<string>(CAPABILITY_ORDER);

export type TradeGroupId = 'shop' | 'food' | 'making' | 'service' | 'project' | 'health' | 'other';

export interface TradeGroupDef {
  id: TradeGroupId;
  fa: string;
  en: string;
}

export const TRADE_GROUPS: readonly TradeGroupDef[] = [
  { id: 'shop', fa: 'فروشگاه و پخش', en: 'Shops and distribution' },
  { id: 'food', fa: 'غذا و پذیرایی', en: 'Food and hospitality' },
  { id: 'making', fa: 'تولید و کارگاه', en: 'Making and workshops' },
  { id: 'service', fa: 'خدمات', en: 'Services' },
  { id: 'project', fa: 'ساخت‌وساز و پروژه', en: 'Building and projects' },
  { id: 'health', fa: 'سلامت و درمان', en: 'Health' },
  { id: 'other', fa: 'سایر', en: 'Other' },
];

export interface TradeDef {
  id: string;
  group: TradeGroupId;
  fa: string;
  en: string;
  capabilities: Capability[];
  /** Other words people use for this trade; searched, never shown. */
  keywords?: string;
}

export const TRADES: readonly TradeDef[] = [
  // Shops and distribution
  { id: 'supermarket', group: 'shop', fa: 'سوپرمارکت و خواربار', en: 'Supermarket and grocery', capabilities: ['goods'], keywords: 'بقالی مینی‌مارکت هایپر میوه تره‌بار پروتئینی' },
  { id: 'food_distribution', group: 'shop', fa: 'پخش مواد غذایی و بهداشتی', en: 'Food and hygiene distribution', capabilities: ['goods', 'medical_supplies'], keywords: 'پخش مویرگی لبنیات نوشیدنی شوینده عمده' },
  { id: 'wholesale', group: 'shop', fa: 'عمده‌فروشی و بنکداری', en: 'Wholesale', capabilities: ['goods'], keywords: 'بنکدار بازرگانی واردات صادرات' },
  { id: 'clothing', group: 'shop', fa: 'پوشاک، کیف و کفش', en: 'Clothing, bags and shoes', capabilities: ['goods'], keywords: 'بوتیک لباس مزون پارچه' },
  { id: 'home_appliances', group: 'shop', fa: 'لوازم خانگی و صوتی‌تصویری', en: 'Home appliances', capabilities: ['goods', 'serials'], keywords: 'یخچال تلویزیون لباسشویی' },
  { id: 'mobile_shop', group: 'shop', fa: 'موبایل، کامپیوتر و لوازم جانبی', en: 'Phones and computers', capabilities: ['goods', 'serials'], keywords: 'گوشی لپ‌تاپ تبلت IMEI' },
  { id: 'auto_parts', group: 'shop', fa: 'لوازم یدکی خودرو و موتور', en: 'Auto parts', capabilities: ['goods'], keywords: 'قطعات خودرو لاستیک روغن باتری' },
  { id: 'building_materials', group: 'shop', fa: 'مصالح و ابزار ساختمانی', en: 'Building materials and tools', capabilities: ['goods'], keywords: 'آهن سیمان کاشی سرامیک ابزار یراق لوله رنگ' },
  { id: 'stationery', group: 'shop', fa: 'لوازم‌التحریر، کتاب و اسباب‌بازی', en: 'Stationery, books and toys', capabilities: ['goods'], keywords: 'نوشت‌افزار کتاب‌فروشی' },
  { id: 'cosmetics', group: 'shop', fa: 'آرایشی و بهداشتی', en: 'Cosmetics and personal care', capabilities: ['goods', 'medical_supplies'], keywords: 'عطر ادکلن لوازم آرایش' },
  { id: 'furniture_shop', group: 'shop', fa: 'فروش مبلمان، فرش و دکور', en: 'Furniture, carpets and decor', capabilities: ['goods'], keywords: 'مبل فرش پرده لوستر' },
  { id: 'online_shop', group: 'shop', fa: 'فروشگاه اینترنتی', en: 'Online shop', capabilities: ['goods'], keywords: 'آنلاین اینستاگرام سایت' },

  // Food and hospitality
  { id: 'restaurant', group: 'food', fa: 'رستوران و فست‌فود', en: 'Restaurant and fast food', capabilities: ['goods', 'production'], keywords: 'ساندویچ پیتزا کبابی غذاخوری چلوکبابی' },
  { id: 'cafe', group: 'food', fa: 'کافه و آبمیوه‌فروشی', en: 'Cafe and juice bar', capabilities: ['goods', 'production'], keywords: 'کافی‌شاپ قهوه بستنی' },
  { id: 'bakery', group: 'food', fa: 'قنادی و نانوایی', en: 'Pastry shop and bakery', capabilities: ['goods', 'production', 'medical_supplies'], keywords: 'شیرینی کیک نان' },
  { id: 'catering', group: 'food', fa: 'تهیهٔ غذا و کترینگ', en: 'Catering', capabilities: ['goods', 'production', 'services'], keywords: 'آشپزخانه مجالس' },
  { id: 'hotel', group: 'food', fa: 'هتل، اقامتگاه و تالار', en: 'Hotel, lodging and halls', capabilities: ['services', 'goods'], keywords: 'مهمان‌پذیر بوم‌گردی تالار پذیرایی' },

  // Making and workshops
  { id: 'workshop', group: 'making', fa: 'کارگاه تولیدی', en: 'Production workshop', capabilities: ['goods', 'production'], keywords: 'تولیدی کارخانه مونتاژ' },
  { id: 'garment_making', group: 'making', fa: 'تولید پوشاک و دوخت', en: 'Garment making', capabilities: ['goods', 'production'], keywords: 'خیاطی تولیدی لباس' },
  { id: 'food_making', group: 'making', fa: 'تولید مواد غذایی', en: 'Food production', capabilities: ['goods', 'production', 'medical_supplies'], keywords: 'بسته‌بندی کنسرو لبنی' },
  { id: 'carpentry', group: 'making', fa: 'نجاری، کابینت و مبل‌سازی', en: 'Carpentry and furniture making', capabilities: ['goods', 'production', 'projects'], keywords: 'ام‌دی‌اف درب چوب' },
  { id: 'metalwork', group: 'making', fa: 'صنایع فلزی و تراشکاری', en: 'Metalwork and machining', capabilities: ['goods', 'production'], keywords: 'جوشکاری آهنگری قالب‌سازی ریخته‌گری' },
  { id: 'printing', group: 'making', fa: 'چاپ و بسته‌بندی', en: 'Printing and packaging', capabilities: ['goods', 'production', 'services'], keywords: 'چاپخانه لیتوگرافی کارتن' },
  { id: 'farming', group: 'making', fa: 'کشاورزی، دامداری و گلخانه', en: 'Farming and livestock', capabilities: ['goods', 'production'], keywords: 'مرغداری باغ زنبورداری' },

  // Services
  { id: 'car_repair', group: 'service', fa: 'تعمیرگاه و خدمات خودرو', en: 'Car repair and service', capabilities: ['services', 'goods'], keywords: 'مکانیکی صافکاری کارواش تعویض روغن' },
  { id: 'device_repair', group: 'service', fa: 'تعمیر موبایل و لوازم', en: 'Device repair', capabilities: ['services', 'goods', 'serials'], keywords: 'تعمیرات لوازم خانگی کامپیوتر' },
  { id: 'beauty', group: 'service', fa: 'آرایشگاه و سالن زیبایی', en: 'Hair and beauty salon', capabilities: ['services', 'goods'], keywords: 'پیرایش ناخن' },
  { id: 'consulting', group: 'service', fa: 'مشاوره، حسابداری و وکالت', en: 'Consulting, accounting and law', capabilities: ['services'], keywords: 'دفتر حقوقی مشاور مالی بیمه' },
  { id: 'education', group: 'service', fa: 'آموزشگاه و کلاس', en: 'School and classes', capabilities: ['services'], keywords: 'مدرسه زبان کنکور مهدکودک باشگاه' },
  { id: 'transport', group: 'service', fa: 'حمل‌ونقل و باربری', en: 'Transport and freight', capabilities: ['services', 'fixed_assets'], keywords: 'ترابری پیک تاکسی اتوبار' },
  { id: 'software', group: 'service', fa: 'نرم‌افزار، طراحی و تبلیغات', en: 'Software, design and advertising', capabilities: ['services', 'projects'], keywords: 'برنامه‌نویسی سایت گرافیک آژانس' },
  { id: 'real_estate', group: 'service', fa: 'مشاور املاک', en: 'Real estate agency', capabilities: ['services'], keywords: 'بنگاه اجاره' },
  { id: 'cleaning', group: 'service', fa: 'نظافت، نگهداری و خدمات منزل', en: 'Cleaning and maintenance', capabilities: ['services'], keywords: 'خدماتی سرویس‌کار' },
  { id: 'travel', group: 'service', fa: 'آژانس مسافرتی و گردشگری', en: 'Travel agency', capabilities: ['services'], keywords: 'تور بلیط' },

  // Building and projects
  { id: 'construction', group: 'project', fa: 'پیمانکاری و ساختمان‌سازی', en: 'Construction and contracting', capabilities: ['projects', 'goods', 'fixed_assets'], keywords: 'انبوه‌ساز عمران راه‌سازی' },
  { id: 'installations', group: 'project', fa: 'تأسیسات، برق و آسانسور', en: 'Mechanical and electrical works', capabilities: ['projects', 'services', 'goods'], keywords: 'لوله‌کشی تهویه برق‌کشی دوربین' },
  { id: 'interior', group: 'project', fa: 'دکوراسیون و معماری داخلی', en: 'Interior design and fit-out', capabilities: ['projects', 'services', 'goods'], keywords: 'بازسازی نقاشی کناف' },

  // Health
  { id: 'pharmacy', group: 'health', fa: 'داروخانه', en: 'Pharmacy', capabilities: ['goods', 'medical_supplies'], keywords: 'دارو' },
  { id: 'medical_supply', group: 'health', fa: 'تجهیزات و ملزومات پزشکی', en: 'Medical equipment and supplies', capabilities: ['goods', 'medical_supplies', 'serials'], keywords: 'مصرفی بیمارستانی' },
  { id: 'clinic', group: 'health', fa: 'مطب، کلینیک و دندان‌پزشکی', en: 'Clinic and dental practice', capabilities: ['services', 'goods', 'medical_supplies'], keywords: 'پزشک درمانگاه فیزیوتراپی آزمایشگاه' },
  { id: 'veterinary', group: 'health', fa: 'دامپزشکی و پت‌شاپ', en: 'Veterinary and pet shop', capabilities: ['services', 'goods', 'medical_supplies'], keywords: 'حیوانات' },

  // Other
  { id: 'general', group: 'other', fa: 'صنف من در فهرست نیست', en: 'My trade is not listed', capabilities: ['goods', 'services'], keywords: 'عمومی دیگر' },
];

export function tradeById(id: string | undefined | null): TradeDef | null {
  return TRADES.find((trade) => trade.id === id) ?? null;
}

export interface TradeSettingsSlice {
  trade?: { id: string; withoutGoods?: boolean };
  enabledModules?: readonly string[];
}

function inOrder(capabilities: Iterable<Capability>): Capability[] {
  const set = new Set(capabilities);
  return CAPABILITY_ORDER.filter((id) => set.has(id));
}

/**
 * What a business has switched on. A business from before trades existed has no `trade`, and is
 * read as before: goods, plus whichever modules it had enabled.
 */
export function resolveCapabilities(settings: TradeSettingsSlice): Capability[] {
  const modules = (settings.enabledModules ?? []).filter((id): id is Capability => KNOWN.has(id) && id !== 'goods');
  return inOrder(settings.trade?.withoutGoods ? modules : ['goods', ...modules]);
}

/** The settings to store for a chosen trade and set of capabilities. */
export function settingsPatchFor(
  tradeId: string,
  capabilities: readonly Capability[]
): { trade: { id: string; withoutGoods: boolean }; enabledModules: EnabledModule[] } {
  const ordered = inOrder(capabilities);
  return {
    trade: { id: tradeId, withoutGoods: !ordered.includes('goods') },
    enabledModules: ordered.filter((id): id is EnabledModule => id !== 'goods'),
  };
}

/** What the menus are filtered by: the stored modules, plus a mark when the business keeps no goods. */
export function shellFeaturesFor(settings: TradeSettingsSlice): ShellFeature[] {
  const modules = (settings.enabledModules ?? []).filter(
    (id): id is EnabledModule => KNOWN.has(id) && id !== 'goods'
  );
  return settings.trade?.withoutGoods ? [...modules, 'without_goods'] : modules;
}

/** The id stored when the owner arranged capabilities by hand without naming a trade. */
export const OWN_ARRANGEMENT_ID = 'custom';

/**
 * What the server stores from a settings request. Unknown modules and unknown trades are dropped, a
 * request that says nothing keeps what is stored, and goods stay on whenever something that is on
 * needs them or nothing else would be left to sell.
 */
export function normalizeTradeSettings(
  input: { trade?: unknown; enabledModules?: unknown },
  stored: TradeSettingsSlice
): { trade: { id: string; withoutGoods: boolean } | undefined; enabledModules: EnabledModule[] } {
  const asked = Array.isArray(input.enabledModules) ? input.enabledModules : (stored.enabledModules ?? []);
  const enabledModules = inOrder(
    asked.filter((id): id is Capability => typeof id === 'string' && KNOWN.has(id))
  ).filter((id): id is EnabledModule => id !== 'goods');
  const sent = input.trade && typeof input.trade === 'object' ? (input.trade as { id?: unknown; withoutGoods?: unknown }) : null;
  const known = typeof sent?.id === 'string' && (sent.id === OWN_ARRANGEMENT_ID || tradeById(sent.id) !== null);
  const chosen = known
    ? { id: sent!.id as string, withoutGoods: sent!.withoutGoods === true }
    : stored.trade
      ? { id: stored.trade.id, withoutGoods: stored.trade.withoutGoods === true }
      : undefined;
  if (!chosen) return { trade: undefined, enabledModules };
  const needsGoods =
    enabledModules.some((id) => CAPABILITIES.find((def) => def.id === id)?.requires?.includes('goods')) ||
    !enabledModules.some((id) => CORE_CAPABILITIES.includes(id));
  return { trade: { id: chosen.id, withoutGoods: chosen.withoutGoods && !needsGoods }, enabledModules };
}

/** Payroll and assets are about the business itself, not its trade, so a change of trade keeps them. */
const KEPT_ACROSS_TRADES: readonly Capability[] = ['hr_payroll', 'fixed_assets'];

/** What a business has switched on after choosing a trade: the preset, plus what it keeps. */
export function capabilitiesForTrade(current: readonly Capability[], tradeId: string): Capability[] {
  const trade = tradeById(tradeId);
  if (!trade) return inOrder(current);
  return inOrder([...trade.capabilities, ...current.filter((id) => KEPT_ACROSS_TRADES.includes(id))]);
}

export interface CapabilityChange {
  capabilities: Capability[];
  /** Other capabilities that had to change with it, so the screen can say so. */
  alsoChanged: Capability[];
  refused?: 'last_core';
}

/** Switch one capability, bringing along what it needs and letting go of what needed it. */
export function setCapability(current: readonly Capability[], id: Capability, on: boolean): CapabilityChange {
  const before = new Set(current);
  if (before.has(id) === on) return { capabilities: inOrder(before), alsoChanged: [] };
  const after = new Set(before);
  const alsoChanged: Capability[] = [];

  if (on) {
    const add = (capability: Capability) => {
      if (after.has(capability)) return;
      after.add(capability);
      if (capability !== id) alsoChanged.push(capability);
      for (const need of CAPABILITIES.find((def) => def.id === capability)?.requires ?? []) add(need);
    };
    add(id);
  } else {
    const remove = (capability: Capability) => {
      if (!after.has(capability)) return;
      after.delete(capability);
      if (capability !== id) alsoChanged.push(capability);
      for (const def of CAPABILITIES) if (def.requires?.includes(capability)) remove(def.id);
    };
    remove(id);
    if (!CORE_CAPABILITIES.some((capability) => after.has(capability))) {
      return { capabilities: inOrder(before), alsoChanged: [], refused: 'last_core' };
    }
  }
  return { capabilities: inOrder(after), alsoChanged: inOrder(alsoChanged) };
}

/** Same letters whichever keyboard typed them: Arabic ي/ك, half-spaces, case and extra spaces. */
function fold(text: string): string {
  return text
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[\u200c\u200d\s‌]+/g, '')
    .toLowerCase();
}

export function searchTrades(query: string): TradeDef[] {
  const needle = fold(query);
  if (!needle) return [...TRADES];
  return TRADES.filter((trade) => fold(`${trade.fa} ${trade.en} ${trade.keywords ?? ''}`).includes(needle));
}
