/**
 * Characterization tests for the catalog / Persian-matching performance refactor.
 * `legacy*` functions are verbatim copies of the pre-refactor implementations.
 */
import { describe, expect, it } from 'vitest';
import { computeProductCatalogMetrics, computeProductCatalogMetricsMap, type ProductCatalogMetrics } from '../catalog.ts';
import {
  createPersianMatcher,
  normalizePersianText,
  normalizePersianTight,
  persianMatch,
} from '../persian.ts';
import type { InvoiceRecord, Product, ProductBatch } from '../types.ts';

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------------------------
// Legacy Persian normaliser / matcher (sequential replaces), written with explicit escapes
// ---------------------------------------------------------------------------------------------
function legacyToAsciiDigits(input: string): string {
  return input.replace(/[٠-٩۰-۹]/g, (ch) => {
    const code = ch.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  });
}

function legacyNormalizePersianText(input: string): string {
  return legacyToAsciiDigits(input)
    .replace(/[‌​ ]/g, ' ')
    .replace(/[يیى]/g, 'ی')
    .replace(/[كک]/g, 'ک')
    .replace(/[ةه]/g, 'ه')
    .replace(/[أإ]/g, 'ا')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ی')
    .replace(/[ً-ٰٟ]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function legacyNormalizePersianTight(input: string): string {
  return legacyNormalizePersianText(input).replace(/\s+/g, '');
}

function legacyPersianMatch(haystack: string, needle: string): boolean {
  const normNeedle = legacyNormalizePersianText(needle);
  if (!normNeedle) return true;
  const normHaystack = legacyNormalizePersianText(haystack);
  if (normHaystack.includes(normNeedle)) return true;
  return legacyNormalizePersianTight(haystack).includes(legacyNormalizePersianTight(needle));
}

const CHAR_POOL: string[] = [
  // Persian / Arabic letters and their variants
  ...'ابپتثجچحخدذرزژسشصضطظعغفقکگلمنوهیيىكةأإؤئآءۀ',
  // around the mapped ranges
  'ى', 'ي', 'ً', 'ِ', 'ٟ', '٠', '٩', 'ٰ', 'ٱ', '۰', '۹', 'ۺ',
  // digits
  ...'0123456789', ...'۰۱۲۳۴۵۶۷۸۹', ...'٠١٢٣٤٥٦٧٨٩',
  // whitespace and invisible characters
  ' ', ' ', ' ', '\t', '\n', ' ', '‌', '​', '‍', ' ', '　', '﻿',
  // Latin, punctuation, special casing, surrogate pair
  ...'abcXYZ', 'İ', 'Σ', 'ß', '-', '(', ')', '٬', '،', '.', '🙂',
];

function randomString(rnd: () => number, maxLen: number): string {
  const len = Math.floor(rnd() * maxLen);
  let s = '';
  for (let i = 0; i < len; i++) s += CHAR_POOL[Math.floor(rnd() * CHAR_POOL.length)];
  return s;
}

const FIXED_STRINGS = [
  '',
  '   ',
  'كريمى‌پور',
  'محمد‌علی رضایی',
  'كالاي لبني',
  'شير  پاستوريزه ۱ ليتري',
  'مُحَمَّد',
  'مؤسسه رئيس إمام أحمد',
  'Phone: ۰۹۱۲-١٢٣-4567',
  'ABC ÄÖÜ İstanbul',
  ' ​ leading and trailing ‌\t',
];

describe('perf refactor: Persian normaliser and matcher', () => {
  it('normalizePersianText / Tight match the legacy sequential implementation', () => {
    for (const s of FIXED_STRINGS) {
      expect(normalizePersianText(s)).toBe(legacyNormalizePersianText(s));
      expect(normalizePersianTight(s)).toBe(legacyNormalizePersianTight(s));
    }
    const rnd = mulberry32(42);
    for (let i = 0; i < 5000; i++) {
      const s = randomString(rnd, 30);
      expect(normalizePersianText(s)).toBe(legacyNormalizePersianText(s));
    }
    // every pool character on its own, and in a sandwich
    for (const ch of CHAR_POOL) {
      expect(normalizePersianText(ch)).toBe(legacyNormalizePersianText(ch));
      expect(normalizePersianText(`a ${ch} ${ch}b`)).toBe(legacyNormalizePersianText(`a ${ch} ${ch}b`));
    }
  });

  it('persianMatch and createPersianMatcher match legacy semantics', () => {
    const rnd = mulberry32(7);
    const pairs: Array<[string, string]> = [];
    for (const h of FIXED_STRINGS) for (const n of FIXED_STRINGS) pairs.push([h, n]);
    pairs.push(['محمد‌علی رضایی', 'محمدعلی'], ['كالاي لبني', 'کالای'], ['abc', 'A B'], ['x', 'ً']);
    for (let i = 0; i < 3000; i++) {
      const h = randomString(rnd, 25);
      // half the needles are taken from the haystack so that matches actually happen
      const n = rnd() < 0.5 && h.length > 2 ? h.slice(1, 1 + Math.floor(rnd() * (h.length - 1))) : randomString(rnd, 6);
      pairs.push([h, n]);
    }
    let matched = 0;
    for (const [h, n] of pairs) {
      const expected = legacyPersianMatch(h, n);
      if (expected) matched++;
      expect(persianMatch(h, n)).toBe(expected);
      expect(createPersianMatcher(n)(h)).toBe(expected);
    }
    expect(matched).toBeGreaterThan(500);
    expect(matched).toBeLessThan(pairs.length);
  });

  it('a matcher can be reused across haystacks', () => {
    const m = createPersianMatcher('علي');
    expect(['علی رضایی', 'رضا', 'ALI علی'].map(m)).toEqual([true, false, true]);
    expect(createPersianMatcher('  ')('anything')).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// Legacy catalog metrics
// ---------------------------------------------------------------------------------------------
function legacyComputeProductCatalogMetrics(
  product: Product,
  invoices: InvoiceRecord[],
  batches: ProductBatch[]
): ProductCatalogMetrics {
  const grossMarginRial = product.unitPriceRial - product.costPriceRial;
  const grossMarginPct =
    product.unitPriceRial > 0 ? Math.round((grossMarginRial / product.unitPriceRial) * 1000) / 10 : 0;

  const wholesaleMarginPct =
    product.wholesalePriceRial && product.wholesalePriceRial > 0
      ? Math.round(((product.wholesalePriceRial - product.costPriceRial) / product.wholesalePriceRial) * 1000) / 10
      : null;
  const institutionalMarginPct =
    product.institutionalPriceRial && product.institutionalPriceRial > 0
      ? Math.round(((product.institutionalPriceRial - product.costPriceRial) / product.institutionalPriceRial) * 1000) / 10
      : null;

  let totalSoldQty = 0;
  let totalSoldRevenueRial = 0;
  let totalPurchasedQty = 0;
  let totalPurchasedCostRial = 0;
  let lastSaleDateIso: string | null = null;
  let lastPurchaseDateIso: string | null = null;
  let lastPurchaseUnitCostRial: number | null = null;

  const sortedInvoices = [...invoices]
    .filter((i) => i.status === 'confirmed')
    .sort((a, b) => a.issueDateIso.localeCompare(b.issueDateIso));

  for (const inv of sortedInvoices) {
    for (const line of inv.lines) {
      if (line.productId !== product.id) continue;
      if (inv.type === 'sale') {
        totalSoldQty += line.qty;
        totalSoldRevenueRial += line.netRial;
        lastSaleDateIso = inv.issueDateIso;
      } else if (inv.type === 'sale_return') {
        totalSoldQty -= line.qty;
        totalSoldRevenueRial -= line.netRial;
      } else if (inv.type === 'purchase') {
        totalPurchasedQty += line.qty;
        totalPurchasedCostRial += line.netRial;
        lastPurchaseDateIso = inv.issueDateIso;
        lastPurchaseUnitCostRial = line.unitPriceRial;
      } else if (inv.type === 'purchase_return') {
        totalPurchasedQty -= line.qty;
        totalPurchasedCostRial -= line.netRial;
      }
    }
  }

  const productBatches = batches.filter((b) => b.productId === product.id);
  const activeBatchQty = productBatches
    .filter((b) => b.recallStatus === 'active')
    .reduce((s, b) => s + b.qtyOnHand, 0);
  const quarantinedOrRecalledQty = productBatches
    .filter((b) => b.recallStatus !== 'active')
    .reduce((s, b) => s + b.qtyOnHand, 0);

  const totalUnitsInCarton =
    product.unitsPerBox && product.boxesPerCarton
      ? product.unitsPerBox * product.boxesPerCarton
      : product.unitsPerBox ?? null;

  return {
    productId: product.id,
    grossMarginRial,
    grossMarginPct,
    wholesaleMarginPct,
    institutionalMarginPct,
    totalSoldQty: Math.max(0, totalSoldQty),
    totalSoldRevenueRial: Math.max(0, totalSoldRevenueRial),
    totalPurchasedQty: Math.max(0, totalPurchasedQty),
    totalPurchasedCostRial: Math.max(0, totalPurchasedCostRial),
    lastSaleDateIso,
    lastPurchaseDateIso,
    lastPurchaseUnitCostRial,
    totalUnitsInCarton,
    activeBatchQty,
    quarantinedOrRecalledQty,
  };
}

function makeCatalogFixture(seed: number) {
  const rnd = mulberry32(seed);
  const int = (n: number) => Math.floor(rnd() * n);
  const products: Product[] = Array.from({ length: 8 }, (_, i) => ({
    id: `prod${i}`,
    name: `کالا ${i}`,
    unitPriceRial: int(4) === 0 ? 0 : (int(100) + 1) * 1000,
    costPriceRial: (int(80) + 1) * 1000,
    wholesalePriceRial: int(2) ? (int(90) + 1) * 1000 : undefined,
    institutionalPriceRial: int(3) === 0 ? 0 : (int(90) + 1) * 1000,
    unitsPerBox: int(3) ? int(12) + 1 : undefined,
    boxesPerCarton: int(2) ? int(6) + 1 : undefined,
  } as unknown as Product));
  const productIds = [...products.map((p) => p.id), 'prod_unknown', undefined];
  const types: InvoiceRecord['type'][] = ['sale', 'sale_return', 'purchase', 'purchase_return'];
  const statuses: InvoiceRecord['status'][] = ['confirmed', 'confirmed', 'draft', 'reversed'];
  const invoices: InvoiceRecord[] = Array.from({ length: 70 }, (_, i) => ({
    id: `inv${i}`,
    type: types[int(4)],
    status: statuses[int(4)],
    // few distinct dates so stable sort ties matter for lastPurchaseUnitCostRial
    issueDateIso: `2026-0${int(3) + 1}-1${int(3)}`,
    lines: Array.from({ length: int(4) + 1 }, () => ({
      productId: productIds[int(productIds.length)],
      description: 'x',
      unit: 'عدد',
      qty: int(10) + 1,
      unitPriceRial: (int(50) + 1) * 1000,
      netRial: (int(500) + 1) * 1000,
    })),
  } as unknown as InvoiceRecord));
  const recall: ProductBatch['recallStatus'][] = ['active', 'active', 'quarantined', 'recalled'] as ProductBatch['recallStatus'][];
  const batches: ProductBatch[] = Array.from({ length: 30 }, (_, i) => ({
    id: `b${i}`,
    productId: productIds[int(productIds.length - 1)] as string,
    recallStatus: recall[int(4)],
    qtyOnHand: int(40),
  } as unknown as ProductBatch));
  return { products, invoices, batches };
}

describe('perf refactor: product catalog metrics', () => {
  it('computeProductCatalogMetricsMap and computeProductCatalogMetrics match legacy per product', () => {
    let nonTrivial = 0;
    for (let seed = 1; seed <= 25; seed++) {
      const { products, invoices, batches } = makeCatalogFixture(seed);
      const map = computeProductCatalogMetricsMap(products, invoices, batches);
      expect(map.size).toBe(products.length);
      for (const p of products) {
        const expected = legacyComputeProductCatalogMetrics(p, invoices, batches);
        if (expected.totalSoldQty > 0 && expected.lastPurchaseUnitCostRial !== null && expected.activeBatchQty > 0) nonTrivial++;
        expect(map.get(p.id)).toStrictEqual(expected);
        expect(computeProductCatalogMetrics(p, invoices, batches)).toStrictEqual(expected);
        expect(computeProductCatalogMetrics(p, invoices, batches, [])).toStrictEqual(expected);
      }
    }
    expect(nonTrivial).toBeGreaterThan(20);
  });

  it('does not reorder the caller invoice array', () => {
    const { products, invoices, batches } = makeCatalogFixture(3);
    const before = invoices.map((i) => i.id);
    computeProductCatalogMetricsMap(products, invoices, batches);
    expect(invoices.map((i) => i.id)).toEqual(before);
  });

  it('handles empty inputs', () => {
    expect(computeProductCatalogMetricsMap([], [], []).size).toBe(0);
    const { products } = makeCatalogFixture(1);
    expect(computeProductCatalogMetrics(products[0], [], [])).toStrictEqual(
      legacyComputeProductCatalogMetrics(products[0], [], [])
    );
  });
});
