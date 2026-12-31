import { describe, expect, it } from 'vitest';
import { readBusinessDescription } from '../businessDescription';

describe('reading what an owner says about the business', () => {
  it('finds the trade and the counts in a plain sentence', () => {
    const read = readBusinessDescription('ما پخش لبنیات هستیم، ۲ شعبه داریم در تهران و کرج، سه انبار و ۱۲ کارمند.');
    expect(read.tradeId).toBe('food_distribution');
    expect(read.offices).toBe(2);
    expect(read.warehouses).toBe(3);
    expect(read.people).toBe(12);
    expect(read.missing).toEqual([]);
  });

  it('counts a single office or warehouse named without a number', () => {
    const read = readBusinessDescription('یک رستوران دارم با یک انبار کوچک، خودم و ۴ نفر نیرو');
    expect(read.tradeId).toBe('restaurant');
    expect(read.warehouses).toBe(1);
    expect(read.people).toBe(4);
  });

  it('asks only for what the sentence did not say', () => {
    const read = readBusinessDescription('سوپرمارکت دارم');
    expect(read.tradeId).toBe('supermarket');
    expect(read.missing).toEqual(['offices', 'warehouses', 'people']);
  });

  it('understands nothing from an empty or unrelated text, and says so', () => {
    expect(readBusinessDescription('   ').missing).toEqual(['trade', 'offices', 'warehouses', 'people']);
    expect(readBusinessDescription('سلام خوبی').tradeId).toBeUndefined();
  });

  it('does not take the words for warehouses, staff and offices as the trade', () => {
    // These are the very words the setup asks for, so they say nothing about what the business sells.
    for (const sentence of [
      'سه انبار و ده کارمند داریم',
      'یک دفتر مرکزی و دو شعبه داریم با ۸ نفر کارمند',
      'شرکت خدمات فنی هستیم با پنج نفر پرسنل',
    ]) {
      const read = readBusinessDescription(sentence);
      expect(read.tradeId, sentence).toBeUndefined();
      expect(read.missing, sentence).toContain('trade');
    }
  });

  it('still finds the trade when it is named beside those words, however a compound word is spaced', () => {
    expect(readBusinessDescription('نانوایی داریم با یک انبار و ۳ کارمند').tradeId).toBe('bakery');
    expect(readBusinessDescription('مطب دندانپزشکی با سه نفر پرسنل').tradeId).toBe('clinic');
    expect(readBusinessDescription('میوه و تره بار می‌فروشیم، دو انبار داریم').tradeId).toBe('supermarket');
    expect(readBusinessDescription('لبنیاتی داریم با یک کارمند').tradeId).toBe('food_distribution');
  });

  it('reads a number said in two words, and the numbers between ten and twenty', () => {
    expect(readBusinessDescription('بیست و پنج کارمند داریم').people).toBe(25);
    expect(readBusinessDescription('سی و دو نفر پرسنل و سیزده انبار').people).toBe(32);
    expect(readBusinessDescription('سی و دو نفر پرسنل و سیزده انبار').warehouses).toBe(13);
    expect(readBusinessDescription('خودم و پنج کارمند').people).toBe(5);
  });

  it('never invents a count that is too large to be a number of branches', () => {
    expect(readBusinessDescription('فروش ماهانه ۵۰۰۰ شعبه').offices).toBeUndefined();
  });
});
