/**
 * First-run setup, the free-text way in: the owner describes the business in a sentence or two and this
 * reads what it can (trade, number of offices, warehouses and people). It only proposes: the owner sees
 * every value in the setup form and corrects it before anything is saved. What it could not read is
 * returned in `missing`, so the form asks for exactly that and nothing else.
 */
import { normalizePersianText, toAsciiDigits } from './persian.ts';
import { TRADES } from './trades.ts';

export type SetupQuestion = 'trade' | 'offices' | 'warehouses' | 'people';

export interface BusinessDescriptionReading {
  tradeId?: string;
  offices?: number;
  warehouses?: number;
  people?: number;
  missing: SetupQuestion[];
}

const NUMBER_WORDS: Record<string, number> = {
  یک: 1, یه: 1, دو: 2, سه: 3, چهار: 4, پنج: 5, شش: 6, شیش: 6, هفت: 7, هشت: 8, نه: 9, ده: 10,
  یازده: 11, دوازده: 12, سیزده: 13, چهارده: 14, پانزده: 15, شانزده: 16, هفده: 17, هجده: 18, هیجده: 18, نوزده: 19,
  بیست: 20, سی: 30, چهل: 40, پنجاه: 50, شصت: 60, هفتاد: 70, هشتاد: 80, نود: 90,
};
/** «بیست و پنج»: the tens word before «و» belongs to the number, it is not left out. */
const TENS_WORDS = 'بیست|سی|چهل|پنجاه|شصت|هفتاد|هشتاد|نود';
/** Branches, warehouses and staff of a small business; a larger figure next to the word is something else. */
const MAX_COUNT = 500;

const OFFICE_WORDS = 'شعبه|شعبات|دفتر|دفاتر|فروشگاه|مغازه|نمایندگی';
const WAREHOUSE_WORDS = 'انبار|سردخانه';
const PEOPLE_WORDS = 'کارمند|کارمندان|پرسنل|نیرو|نفر|کارگر|همکار';

function countBefore(text: string, nouns: string): number | undefined {
  const number = `(?:(${TENS_WORDS})\\s+و\\s+)?(\\d+|${Object.keys(NUMBER_WORDS).join('|')})`;
  // "۲ شعبه", "دو تا انبار", "۱۲ نفر کارمند", "بیست و پنج کارمند"
  const match = text.match(new RegExp(`(?:^|\\s)${number}\\s*(?:تا\\s+|عدد\\s+|نفر\\s+|باب\\s+)?(?:${nouns})`));
  if (!match) return undefined;
  const [, tens, last] = match;
  let value = /^\d+$/.test(last) ? Number(last) : NUMBER_WORDS[last];
  if (tens) {
    // Only a tens word with a word from one to nine after it is one number; anything else is not guessed.
    if (/^\d+$/.test(last) || value > 9) return undefined;
    value += NUMBER_WORDS[tens];
  }
  return value >= 1 && value <= MAX_COUNT ? value : undefined;
}

/**
 * Words that say nothing about the trade: too general, or the setup's own words for offices, warehouses
 * and staff, which nearly every description holds.
 */
const NOT_A_TRADE = new Set(
  normalizePersianText(`فروش لوازم خدمات ${OFFICE_WORDS} ${WAREHOUSE_WORDS} ${PEOPLE_WORDS}`.replace(/\|/g, ' ')).split(' ')
);
/** A word of at least this length also matches with an ending after it («لبنیاتی», «رستوران‌ها»). */
const MIN_STEM = 4;

function findTrade(text: string): string | undefined {
  // Whole words only: «بار» inside «انبار» or «کار» inside «کارمند» is not a trade. A compound is
  // compared as one word however it was typed («تره‌بار», «تره بار», «ترهبار»).
  const tokens = text.split(/\s+/).filter(Boolean);
  const pairs = tokens.slice(1).map((token, i) => tokens[i] + token);
  let best: { id: string; length: number } | undefined;
  for (const trade of TRADES) {
    if (trade.id === 'general') continue;
    const words = normalizePersianText(`${trade.fa} ${trade.keywords ?? ''}`.replace(/\u200c/g, ''))
      .split(/[\s،,]+/)
      .filter((word) => word.length >= 3 && !NOT_A_TRADE.has(word));
    for (const word of words) {
      if (best && word.length <= best.length) continue;
      const found =
        pairs.includes(word) ||
        tokens.some((token) => token === word || (word.length >= MIN_STEM && token.startsWith(word) && !NOT_A_TRADE.has(token)));
      if (found) best = { id: trade.id, length: word.length };
    }
  }
  return best?.id;
}

export function readBusinessDescription(input: string): BusinessDescriptionReading {
  const text = normalizePersianText(toAsciiDigits(input ?? '')).replace(/[.،,؛;!؟?]/g, ' ');
  const reading: BusinessDescriptionReading = {
    tradeId: text.trim() ? findTrade(text) : undefined,
    offices: countBefore(text, OFFICE_WORDS),
    warehouses: countBefore(text, WAREHOUSE_WORDS),
    people: countBefore(text, PEOPLE_WORDS),
    missing: [],
  };
  if (!reading.tradeId) reading.missing.push('trade');
  if (reading.offices === undefined) reading.missing.push('offices');
  if (reading.warehouses === undefined) reading.missing.push('warehouses');
  if (reading.people === undefined) reading.missing.push('people');
  return reading;
}
