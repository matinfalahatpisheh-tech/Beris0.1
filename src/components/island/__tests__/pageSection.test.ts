import { describe, expect, it } from 'vitest';
import { pickActiveSection, sectionLabel, type SectionMark } from '../pageSection.ts';

const mark = (label: string, top: number, bottom = top + 28, kind: SectionMark['kind'] = 'section'): SectionMark => ({
  label,
  top,
  bottom,
  kind,
});

describe('the part of the page the island names', () => {
  it('names nothing while the page title is still on screen', () => {
    expect(pickActiveSection([mark('فروش', 120, 150, 'title'), mark('فهرست فاکتورها', 400)], 64)).toBeNull();
  });

  it('names the page once its title has gone under the header', () => {
    expect(pickActiveSection([mark('فروش', 20, 50, 'title'), mark('فهرست فاکتورها', 400)], 64)).toBe('فروش');
  });

  it('names the last section that has passed the header line', () => {
    const marks = [mark('فروش', -600, -570, 'title'), mark('نبض مالی', -300), mark('آخرین فعالیت', 10), mark('پرسش از داده', 500)];
    expect(pickActiveSection(marks, 64)).toBe('آخرین فعالیت');
  });

  it('takes the leading one of two sections that sit side by side', () => {
    const marks = [mark('عنوان', -500, -470, 'title'), mark('ستون اول', 12), mark('ستون دوم', 12)];
    expect(pickActiveSection(marks, 64)).toBe('ستون اول');
    const uneven = [mark('عنوان', -500, -470, 'title'), mark('ستون اول', 9), mark('ستون دوم', 12)];
    expect(pickActiveSection(uneven, 64)).toBe('ستون اول');
  });

  it('names nothing on a page without marks', () => {
    expect(pickActiveSection([], 64)).toBeNull();
  });

  it('keeps a label short and on one line', () => {
    expect(sectionLabel('  نبض   مالی\n و نقدینگی ')).toBe('نبض مالی و نقدینگی');
    expect(sectionLabel('')).toBeNull();
    expect(sectionLabel('الف'.repeat(40))!.length).toBeLessThanOrEqual(41);
  });
});
