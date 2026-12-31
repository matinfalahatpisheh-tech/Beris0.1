/**
 * The check on a model's figures.
 *
 * A model is told to write only figures its tools returned. This reads the answer it wrote and names
 * every figure of four digits or more that nothing it was given backs: not a tool result, not the
 * business profile or the memories in its prompt, not the person's own question. The answer is not
 * rewritten; the screen shows a plain caution beside it and the person checks.
 *
 * A figure is backed when the same amount is in what the model was given, in rial or in toman
 * (toman = rial / 10), or when it is a rounding of such an amount to the digits the model wrote
 * («۱۱۴ میلیون» for 113,960,000). An amount the tool gave in rial and the model wrote with «تومان»
 * after the same digits is not backed: that is ten times the recorded figure.
 *
 * False alarms cost trust, so anything that is not plainly an amount is left alone: dates, times,
 * years, phone numbers, percentages, and numbers that read as a document number or a serial.
 * A sum or a difference the model worked out itself is named, because it is not in the recorded data.
 */

export interface FigureCheckInput {
  /** The model's own wording. */
  reply: string;
  /** Everything the model was given: each tool result as the JSON text it received, its prompt, the question. */
  support: string[];
}

/** A caution names a few figures, not a list of them. */
export const FIGURE_CAUTION_MAX = 3;

type Currency = 'toman' | 'rial' | null;

interface Figure {
  value: number;
  currency: Currency;
  /** The figure as the text has it, with its unit: what a caution shows. */
  written: string;
  start: number;
  /** Where the first number ends, before any word such as «میلیون». */
  numberEnd: number;
  /** The digits of the first number, separators removed. */
  digits: string;
  /** Written with thousands separators, which a document number never has. */
  grouped: boolean;
  /** Carries a word such as «هزار» or «میلیون». */
  worded: boolean;
  /** Other ways the same characters can be read; they only ever add support. */
  otherReadings: number[];
}

interface Support {
  rial: number[];
  toman: number[];
  /** Numbers with no unit beside them: a count, or an amount whose unit is not said. */
  plain: number[];
}

const FA_LETTER = '\\u0621-\\u064A\\u066E-\\u06D3';
const GAP = '[\\s\\u200c]*';
const NUMBER = /(\d{1,3}(?:[,٬،]\d{3})+(?!\d)|\d{1,3}(?:\.\d{3}){2,}(?!\d)|\d+)(?:([.٫/])(\d+))?/g;
const MAGNITUDE = new RegExp(`^${GAP}(هزار\\s+میلیارد|میلیارد|میلیون|هزار|billion|million|thousand)(?:ی|ي)?(?![${FA_LETTER}A-Za-z])`, 'i');
const CURRENCY = new RegExp(`^${GAP}(تومان|تومن|ریال|tomans?|rials?|irr|irt)(?![A-Za-z])`, 'i');
const PERCENT = new RegExp(`^${GAP}(?:٪|%|درصد|percent)`, 'i');
const AND_MORE = new RegExp(`^${GAP}و${GAP}(\\d{1,3}(?:[,٬]\\d{3})+(?!\\d)|\\d+)(?:[.٫](\\d+))?`);

const DATE = /(?<![\d.,٬٫])\d{2,4}[/\-.]\d{1,2}[/\-.]\d{1,4}(?!\d)/g;
const TIME = /(?<!\d)\d{1,2}:\d{2}(?::\d{2})?(?!\d)/g;
const PHONE = /(?<![\d.,٬٫/])(?:(?:\+|00)98[\s-]?9|0)\d{1,3}[\s-]?\d{3,4}[\s-]?\d{3,4}(?!\d)/g;
/** A word after which a bare number is a number of something, not an amount. */
const IDENTIFIER_BEFORE = new RegExp(
  '(?:شماره|شمارۀ|فاکتور|سند|چک|کد|سریال|شناسه|رسید|حواله|سفارش|پیگیری|کارت|شبا|حساب|تلفن|موبایل|همراه|داخلی|صفحه|ردیف|پلاک|پستی|ملی|اقتصادی' +
    '|no\\.?|number|id|ref|code|invoice|order|cheque|check|serial)' +
    `(?:\\u200c?(?:ی|ي)|\\u0654|ٔ)?${GAP}[:#]?${GAP}$`,
  'i'
);

/** Persian and Arabic digits as Latin ones, one for one, so a position means the same in both texts. */
function latinDigits(text: string): string {
  return text.replace(/[۰-۹٠-٩]/g, (digit) => {
    const persian = '۰۱۲۳۴۵۶۷۸۹'.indexOf(digit);
    return String(persian >= 0 ? persian : '٠١٢٣٤٥٦٧٨٩'.indexOf(digit));
  });
}

const blank = (text: string, pattern: RegExp) => text.replace(pattern, (found) => ' '.repeat(found.length));

function sizeOf(word: string): number {
  const w = word.toLowerCase();
  if (/هزار\s+میلیارد/.test(w)) return 1e12;
  if (w === 'میلیارد' || w === 'billion') return 1e9;
  if (w === 'میلیون' || w === 'million') return 1e6;
  return 1e3;
}

function trailingZeros(value: number): number {
  if (!Number.isInteger(value) || value === 0) return 0;
  let zeros = 0;
  for (let rest = value; rest % 10 === 0; rest /= 10) zeros += 1;
  return zeros;
}

/**
 * Every number in a text with the words that size it: «۲ میلیون و ۵۰۰ هزار تومان» is one figure of
 * 2,500,000 toman. `text` has Latin digits and is as long as `original`.
 */
function readFigures(original: string, text: string): Figure[] {
  const figures: Figure[] = [];
  NUMBER.lastIndex = 0;
  for (let found = NUMBER.exec(text); found; found = NUMBER.exec(text)) {
    const start = found.index;
    const digits = found[1].replace(/\D/g, '');
    let numberEnd = start + found[0].length;
    let fraction = found[3] ?? '';
    const otherReadings: number[] = [];
    if (found[2] === '/' && !MAGNITUDE.test(text.slice(numberEnd))) {
      // «۱۴۰۵/۱۰» is two numbers; only «۲/۵ میلیون» is two and a half.
      fraction = '';
      numberEnd = start + found[1].length;
      NUMBER.lastIndex = numberEnd;
    } else if (found[2] === '.' && fraction.length === 3) {
      // «12.500» is twelve and a half, or twelve thousand five hundred where a point groups thousands.
      otherReadings.push(Number(digits + fraction));
    }

    if (PERCENT.test(text.slice(numberEnd))) continue;

    let value = Number(fraction ? `${digits}.${fraction}` : digits);
    let cursor = numberEnd;
    let writtenEnd = numberEnd;
    let worded = false;
    const magnitude = MAGNITUDE.exec(text.slice(cursor));
    if (magnitude) {
      otherReadings.push(value);
      let size = sizeOf(magnitude[1]);
      value = Math.round(value * size);
      worded = true;
      writtenEnd = cursor + magnitude[0].indexOf(magnitude[1]) + magnitude[1].length;
      cursor += magnitude[0].length;
      // «… میلیون و … هزار»: each further part is smaller than the one before it.
      for (;;) {
        const more = AND_MORE.exec(text.slice(cursor));
        if (!more) break;
        const moreMagnitude = MAGNITUDE.exec(text.slice(cursor + more[0].length));
        if (!moreMagnitude) break;
        const moreSize = sizeOf(moreMagnitude[1]);
        const part = Math.round(Number(more[1].replace(/\D/g, '') + (more[2] ? '.' + more[2] : '')) * moreSize);
        if (moreSize >= size || part >= size) break;
        value += part;
        size = moreSize;
        const partEnd = cursor + more[0].length;
        writtenEnd = partEnd + moreMagnitude[0].indexOf(moreMagnitude[1]) + moreMagnitude[1].length;
        cursor = partEnd + moreMagnitude[0].length;
      }
    }
    let currency: Currency = null;
    const unit = CURRENCY.exec(text.slice(cursor));
    if (unit) {
      currency = /ریال|rial|irr/i.test(unit[1]) ? 'rial' : 'toman';
      writtenEnd = cursor + unit[0].length;
      cursor = writtenEnd;
    }
    NUMBER.lastIndex = Math.max(NUMBER.lastIndex, cursor);

    figures.push({
      value,
      currency,
      written: original.slice(start, writtenEnd).replace(/[\s\u200c]+/g, ' ').trim(),
      start,
      numberEnd,
      digits,
      grouped: found[1].length !== digits.length,
      worded,
      otherReadings,
    });
  }
  return figures;
}

/** Whether a bare number in an answer reads as a year, a serial or a document number rather than an amount. */
function readsAsIdentifier(figure: Figure, text: string): boolean {
  if (figure.worded || figure.currency) return false;
  if (figure.digits.startsWith('0')) return true;
  const before = text[figure.start - 1] ?? '';
  const after = text[figure.numberEnd] ?? '';
  if (/[A-Za-z_#]/.test(before) || /[A-Za-z_]/.test(after)) return true;
  if (before === '-' && /[A-Za-z0-9]/.test(text[figure.start - 2] ?? '')) return true;
  if (figure.grouped) return false;
  if (figure.digits.length === 4 && ((figure.value >= 1300 && figure.value <= 1499) || (figure.value >= 1900 && figure.value <= 2100))) return true;
  if (figure.digits.length >= 12) return true;
  return IDENTIFIER_BEFORE.test(text.slice(Math.max(0, figure.start - 24), figure.start));
}

function addText(support: Support, raw: string): void {
  for (const figure of readFigures(raw, latinDigits(raw))) {
    (figure.currency === 'rial' ? support.rial : figure.currency === 'toman' ? support.toman : support.plain).push(figure.value);
    support.plain.push(...figure.otherReadings);
  }
}

/** A tool result keeps its money under keys that say the unit; a number under any other key has no unit. */
function addJson(support: Support, value: unknown, key: string): void {
  if (typeof value === 'number' && Number.isFinite(value)) {
    (/rial/i.test(key) ? support.rial : /toman/i.test(key) ? support.toman : support.plain).push(Math.abs(value));
  } else if (typeof value === 'string') {
    addText(support, value);
  } else if (Array.isArray(value)) {
    for (const item of value) addJson(support, item, key);
  } else if (value && typeof value === 'object') {
    for (const [childKey, child] of Object.entries(value)) addJson(support, child, childKey);
  }
}

function collectSupport(texts: string[]): Support {
  const support: Support = { rial: [], toman: [], plain: [] };
  for (const text of texts) {
    const trimmed = text.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        addJson(support, JSON.parse(trimmed), '');
        continue;
      } catch {
        // Not JSON after all: read it as text.
      }
    }
    addText(support, text);
  }
  return support;
}

function isBacked(figure: Figure, support: Support): boolean {
  const zeros = trailingZeros(figure.value);
  /** `convert` turns the figure into the unit of the numbers it is compared with. */
  const near = (pool: number[], convert: (amount: number) => number = (amount) => amount) => {
    const value = convert(figure.value);
    if (pool.includes(value)) return true;
    if (zeros < 3) return false;
    // A round figure stands for any amount that rounds or cuts to it at the digits written, within 3%.
    const step = convert(10 ** zeros);
    return pool.some((known) => Math.abs(known - value) < step && Math.abs(known - value) <= value * 0.03);
  };
  const tomanAsRial = (amount: number) => amount * 10;
  const rialAsToman = (amount: number) => amount / 10;
  if (figure.currency === 'toman') {
    return near(support.rial, tomanAsRial) || near(support.plain, tomanAsRial) || near(support.toman) || near(support.plain);
  }
  if (figure.currency === 'rial') return near(support.rial) || near(support.plain) || near(support.toman, rialAsToman);
  // No unit written: the amount may be either, so either reading backs it.
  return (
    near(support.rial) || near(support.toman) || near(support.plain) ||
    near(support.rial, tomanAsRial) || near(support.plain, tomanAsRial) || near(support.toman, rialAsToman)
  );
}

/** The figures of four digits or more in a model's answer that nothing it was given backs, as it wrote them. */
export function findUnsupportedFigures(input: FigureCheckInput): string[] {
  if (!input.reply.trim()) return [];
  const text = blank(blank(blank(latinDigits(input.reply), DATE), TIME), PHONE);
  const candidates = readFigures(input.reply, text).filter((figure) => figure.value >= 1000 && !readsAsIdentifier(figure, text));
  if (candidates.length === 0) return [];

  const support = collectSupport(input.support);
  const named: string[] = [];
  for (const figure of candidates) {
    if (isBacked(figure, support)) continue;
    const written = figure.written.slice(0, 40);
    if (!named.includes(written)) named.push(written);
    if (named.length === FIGURE_CAUTION_MAX) break;
  }
  return named;
}
