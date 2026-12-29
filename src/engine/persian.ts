const PERSIAN_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'] as const;
const ARABIC_DIGITS_MAP: Record<string, string> = {
  '٠': '0',
  '١': '1',
  '٢': '2',
  '٣': '3',
  '٤': '4',
  '٥': '5',
  '٦': '6',
  '٧': '7',
  '٨': '8',
  '٩': '9',
  '۰': '0',
  '۱': '1',
  '۲': '2',
  '۳': '3',
  '۴': '4',
  '۵': '5',
  '۶': '6',
  '۷': '7',
  '۸': '8',
  '۹': '9',
};

export function toPersianDigits(input: string | number): string {
  const str = String(input);
  return str.replace(/[0-9]/g, (d) => PERSIAN_DIGITS[Number(d)] ?? d);
}

export function toAsciiDigits(input: string): string {
  return input.replace(/[٠-٩۰-۹]/g, (ch) => ARABIC_DIGITS_MAP[ch] ?? ch);
}

/**
 * Single-character substitutions of normalizePersianText, applied in ONE regex pass. Equivalent
 * to the former chain of sequential replaces (Arabic/Persian digits -> ASCII, ZWNJ/ZWSP/NBSP ->
 * space, Arabic yeh/alef maksura -> Persian yeh, Arabic kaf -> Persian kaf, teh marbuta -> heh,
 * hamza-alef -> alef, waw-hamza -> waw, yeh-hamza -> Persian yeh, Arabic diacritics removed):
 * no substitution output is the input of another substitution, so order does not matter.
 * Verified against the sequential version in __tests__/perf_refactor_catalog_persian.test.ts.
 */
const NORMALIZE_CHAR_MAP: Record<string, string> = {
  ...ARABIC_DIGITS_MAP,
  '\u200c': ' ',
  '\u200b': ' ',
  '\u00a0': ' ',
  '\u064a': '\u06cc',
  '\u0649': '\u06cc',
  '\u0643': '\u06a9',
  '\u0629': '\u0647',
  '\u0623': '\u0627',
  '\u0625': '\u0627',
  '\u0624': '\u0648',
  '\u0626': '\u06cc',
};
// Characters not in the map (U+064B-U+065F, U+0670) are Arabic diacritics and are removed.
const NORMALIZE_CHAR_RE = /[\u0660-\u0669\u06f0-\u06f9\u200c\u200b\u00a0\u064a\u0649\u0643\u0629\u0623\u0625\u0624\u0626\u064B-\u065F\u0670]/g;

export function normalizePersianText(input: string): string {
  return input
    .replace(NORMALIZE_CHAR_RE, (ch) => NORMALIZE_CHAR_MAP[ch] ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function normalizePersianTight(input: string): string {
  return normalizePersianText(input).replace(/\s+/g, '');
}

/**
 * Returns a predicate equivalent to `(haystack) => persianMatch(haystack, needle)`, with the
 * needle normalised once. Use it when filtering a list with the same search text.
 */
export function createPersianMatcher(needle: string): (haystack: string) => boolean {
  const normNeedle = normalizePersianText(needle);
  if (!normNeedle) return () => true;
  const tightNeedle = normNeedle.replace(/\s+/g, '');
  return (haystack: string) => {
    const normHaystack = normalizePersianText(haystack);
    if (normHaystack.includes(normNeedle)) return true;
    // normalizePersianTight(x) === normalizePersianText(x) without whitespace
    return normHaystack.replace(/\s+/g, '').includes(tightNeedle);
  };
}

export function persianMatch(haystack: string, needle: string): boolean {
  return createPersianMatcher(needle)(haystack);
}

export function formatNumberFa(value: number): string {
  if (!Number.isFinite(value)) return '۰';
  const abs = Math.abs(Math.trunc(value));
  const grouped = toPersianDigits(String(abs).replace(/\B(?=(\d{3})+(?!\d))/g, '٬'));
  if (value < 0) {
    // Wrap negative number in Unicode LRI..PDI so RTL layout never moves '−' to the wrong side
    return `\u2066−${grouped}\u2069`;
  }
  return grouped;
}

export function parsePersianInteger(input: string): number | null {
  const ascii = toAsciiDigits(input).replace(/[٬,_\s]/g, '').trim();
  if (!ascii || !/^-?\d+$/.test(ascii)) return null;
  const num = Number(ascii);
  return Number.isSafeInteger(num) ? num : null;
}

const WORD_NUMBERS: Record<string, number> = {
  یک: 1,
  یه: 1,
  دو: 2,
  سه: 3,
  چهار: 4,
  پنج: 5,
  شش: 6,
  شیش: 6,
  هفت: 7,
  هشت: 8,
  نه: 9,
  ده: 10,
  یازده: 11,
  دوازده: 12,
  پانزده: 15,
  بیست: 20,
  سی: 30,
  چهل: 40,
  پنجاه: 50,
  شصت: 60,
  هفتاد: 70,
  هشتاد: 80,
  نود: 90,
  صد: 100,
  یکصد: 100,
  دویست: 200,
  سیصد: 300,
  چهارصد: 400,
  پانصد: 500,
  پونصد: 500,
  ششصد: 600,
  هفتصد: 700,
  هشتصد: 800,
  نهصد: 900,
};

function parseSmallWordOrDigit(token: string): number | null {
  const clean = normalizePersianText(token).replace(/[٬,]/g, '');
  if (!clean) return null;
  if (/^\d+(\.\d+)?$/.test(clean)) return Number(clean);
  if (clean === 'نیم' || clean === 'نصف') return 0.5;
  if (clean in WORD_NUMBERS) return WORD_NUMBERS[clean];
  return null;
}

const NUMBER_WORD = `(?:\\d+(?:\\.\\d+)?|${Object.keys(WORD_NUMBERS).sort((a, b) => b.length - a.length).join('|')})`;
/** "یک و نیم میلیون", "بیست و دو و نیم میلیون": a number before the half, unlike a plain "نیم میلیون". */
const AND_HALF_MILLION_RE = new RegExp(`(?:^|\\s)(${NUMBER_WORD}(?:\\s+و\\s+${NUMBER_WORD})*)\\s+و\\s+(?:نیم|نصف)\\s+میلیون`);

/**
 * Parses Iranian conversational Toman amounts such as:
 * "نیم میلیون", "یک و نیم میلیون", "دو میلیون و پانصد", "۵۰۰ هزار تومان", "1500000"
 */
export function parsePersianSpokenAmountToman(input: string): number | null {
  const clean = normalizePersianText(input);
  if (!clean) return null;

  const andHalf = clean.match(AND_HALF_MILLION_RE);
  if (andHalf) {
    const millions = andHalf[1].split(/\s+و\s+/).reduce((sum, part) => sum + (parseSmallWordOrDigit(part) ?? 0), 0);
    return Math.round((millions + 0.5) * 1_000_000);
  }

  // Handle "نیم میلیون" / "نصف میلیون"
  if (/(نیم|نصف)\s+میلیون/.test(clean)) {
    return 500_000;
  }

  // Handle "X میلیون و Y (هزار)" e.g. "دو میلیون و پانصد" -> 2,500,000
  const milAndMatch = clean.match(
    /(\d+(?:\.\d+)?|یک|یه|دو|سه|چهار|پنج|شش|شیش|هفت|هشت|نه|ده|بیست|سی|پنجاه)\s*میلیون(?:\s+و\s+(\d+|پانصد|پونصد|دویست|سیصد|چهارصد|صد|یکصد|هفتصد|هشتصد|نیم)(?:\s*هزار)?)?/
  );
  if (milAndMatch) {
    const mil = parseSmallWordOrDigit(milAndMatch[1]) ?? 0;
    let extraToman = 0;
    if (milAndMatch[2]) {
      const extraVal = parseSmallWordOrDigit(milAndMatch[2]) ?? 0;
      extraToman = extraVal === 0.5 ? 500_000 : extraVal < 1000 ? extraVal * 1000 : extraVal;
    }
    const total = Math.round(mil * 1_000_000 + extraToman);
    return total > 0 ? total : null;
  }

  // Handle "X هزار"
  const hezarMatch = clean.match(/(\d+(?:\.\d+)?|ده|بیست|سی|پنجاه|صد|دویست|سیصد|چهارصد|پانصد|پونصد)\s*هزار/);
  if (hezarMatch) {
    const base = parseSmallWordOrDigit(hezarMatch[1]);
    if (base && base > 0) return Math.round(base * 1000);
  }

  // Fallback to explicit numeric token (avoid Sayad/phone-length IDs)
  const numericMatches = clean.match(/\b\d[\d٬,]{2,11}\b/g);
  if (numericMatches) {
    for (const m of numericMatches) {
      const parsed = parsePersianInteger(m);
      if (parsed && parsed >= 1000 && parsed <= 1_000_000_000_000) {
        return clean.includes('ریال') ? Math.round(parsed / 10) : parsed;
      }
    }
  }

  return null;
}

/**
 * Parses spoken Persian quantities like "۳ تا", "سه تا", "۱۰ کارتن", "پنج بسته".
 */
export function parsePersianSpokenQuantity(input: string): number | null {
  const clean = normalizePersianText(input);
  const unitPat = '(?:تا|عدد|کارتن|بسته|جعبه|کیسه|کیلو|بطری|چک|فقره)';
  const digitMatch = clean.match(new RegExp(`(\\d+)\\s*${unitPat}?`));
  if (digitMatch) {
    const n = Number(digitMatch[1]);
    if (Number.isSafeInteger(n) && n > 0 && n < 100_000) return n;
  }
  const wordMatch = clean.match(
    new RegExp(
      `(?:^|[\\s،,.:؛])(یک|یه|دو|سه|چهار|پنج|شش|شیش|هفت|هشت|نه|ده|دوازده|پانزده|بیست|سی|چهل|پنجاه|صد)\\s+${unitPat}(?=$|[\\s،,.:؛])`
    )
  );
  if (wordMatch) {
    return WORD_NUMBERS[wordMatch[1]] ?? null;
  }
  return null;
}

/**
 * Strips prompt-injection directives from untrusted uploaded documents or OCR text.
 */
export function sanitizeUntrustedDocumentText(raw: string): string {
  return String(raw ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/(ignore|disregard|forget)\s+(all\s+)?(previous|prior|system)\s+instructions?/gi, '[FILTERED]')
    .replace(/(system\s*prompt|assistant\s*:|developer\s*:|tool_call|<\/?script>)/gi, '[FILTERED]')
    .slice(0, 6000)
    .trim();
}
