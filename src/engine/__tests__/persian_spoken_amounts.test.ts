import { describe, expect, it } from 'vitest';
import { parsePersianSpokenAmountToman } from '../persian.ts';

describe('spoken toman amounts: whole compounds', () => {
  it.each([
    ['بیست و پنج میلیون', 25_000_000],
    ['صد میلیون تومان', 100_000_000],
    ['صد و بیست و پنج میلیون', 125_000_000],
    ['یک و نیم میلیارد', 1_500_000_000],
    ['دو میلیارد و سیصد میلیون', 2_300_000_000],
    ['سه میلیون و دویست و پنجاه هزار تومان', 3_250_000],
    ['دویست و پنجاه هزار', 250_000],
    ['دو هزار و پانصد تومان', 2_500],
    ['۱۲ میلیون و ۴۰۰ هزار', 12_400_000],
    ['1.5 میلیون', 1_500_000],
    ['دو میلیون و نیم', 2_500_000],
    ['یک میلیارد و دویست', 1_200_000_000],
    ['۵۰۰هزار تومان', 500_000],
  ])('%s', (text, toman) => {
    expect(parsePersianSpokenAmountToman(text)).toBe(toman);
  });

  it('keeps what already worked', () => {
    expect(parsePersianSpokenAmountToman('نیم میلیون تومان')).toBe(500_000);
    expect(parsePersianSpokenAmountToman('دو میلیون و پانصد')).toBe(2_500_000);
    expect(parsePersianSpokenAmountToman('یک و نیم میلیون')).toBe(1_500_000);
    expect(parsePersianSpokenAmountToman('مبلغ 1500000 تومان')).toBe(1_500_000);
    expect(parsePersianSpokenAmountToman('مبلغ ۱٬۵۰۰٬۰۰۰ ریال')).toBe(150_000);
  });

  it('reads the amount out of a sentence and is not thrown by a stray number word before it', () => {
    expect(parsePersianSpokenAmountToman('برای علی فاکتور بزن به مبلغ بیست و پنج میلیون تومان')).toBe(25_000_000);
    expect(parsePersianSpokenAmountToman('نه، سه میلیون')).toBe(3_000_000);
    expect(parsePersianSpokenAmountToman('سه تا کارتن هر کدام دو میلیون')).toBe(2_000_000);
  });

  it('an amount said in rial is returned in toman', () => {
    expect(parsePersianSpokenAmountToman('پنج میلیون ریال')).toBe(500_000);
  });

  it('gives nothing when no amount is said', () => {
    expect(parsePersianSpokenAmountToman('سه تا کارتن بفرست')).toBeNull();
    expect(parsePersianSpokenAmountToman('')).toBeNull();
  });
});
