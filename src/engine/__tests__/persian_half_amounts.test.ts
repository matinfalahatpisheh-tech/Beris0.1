import { describe, expect, it } from 'vitest';
import { parsePersianSpokenAmountToman } from '../persian.ts';

describe('spoken amounts with a half million', () => {
  it.each([
    ['یک و نیم میلیون', 1_500_000],
    ['هزینه پیک دو و نیم میلیون تومان', 2_500_000],
    ['۳ و نیم میلیون', 3_500_000],
    ['یک و نصف میلیون', 1_500_000],
    ['بیست و دو و نیم میلیون', 22_500_000],
    ['صد و پنجاه و نیم میلیون', 150_500_000],
  ])('%s', (text, toman) => {
    expect(parsePersianSpokenAmountToman(text)).toBe(toman);
  });

  it.each([
    ['نیم میلیون', 500_000],
    ['نصف میلیون تومان', 500_000],
    ['کرایه و نیم میلیون', 500_000],
    ['دو میلیون و نیم', 2_500_000],
  ])('%s keeps its value', (text, toman) => {
    expect(parsePersianSpokenAmountToman(text)).toBe(toman);
  });
});
