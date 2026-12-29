/**
 * Tests for the time-related refactor: cached Intl formatters in isWithinShiftWindow and a
 * Tehran-based todayIsoDate.
 */
import { describe, expect, it } from 'vitest';
import { todayIsoDate } from '../jalali.ts';
import { isWithinShiftWindow } from '../policies.ts';
import type { ShiftWindow } from '../osContracts.ts';

const WEEKDAY_TO_SAT_INDEX: Record<string, number> = { Sat: 0, Sun: 1, Mon: 2, Tue: 3, Wed: 4, Thu: 5, Fri: 6 };

function parseMinutes(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(':');
  const h = Math.max(0, Math.min(23, Number.parseInt(hStr || '0', 10) || 0));
  const m = Math.max(0, Math.min(59, Number.parseInt(mStr || '0', 10) || 0));
  return h * 60 + m;
}

/** Verbatim pre-refactor implementation (new formatter on every call). */
function legacyIsWithinShiftWindow(shift: ShiftWindow, nowDate: Date = new Date()): boolean {
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: shift.timezone || 'Asia/Tehran',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const parts = formatter.formatToParts(nowDate);
    const weekdayStr = parts.find((p) => p.type === 'weekday')?.value ?? 'Sat';
    const hourStr = parts.find((p) => p.type === 'hour')?.value ?? '12';
    const minStr = parts.find((p) => p.type === 'minute')?.value ?? '00';

    const dayIdx = WEEKDAY_TO_SAT_INDEX[weekdayStr] ?? 0;
    if (!shift.daysOfWeek.includes(dayIdx)) {
      return false;
    }
    const currentMin = (Number.parseInt(hourStr, 10) % 24) * 60 + (Number.parseInt(minStr, 10) || 0);
    const startMin = parseMinutes(shift.startTime);
    const endMin = parseMinutes(shift.endTime);
    if (endMin >= startMin) {
      return currentMin >= startMin && currentMin <= endMin;
    }
    return currentMin >= startMin || currentMin <= endMin;
  } catch {
    // The original answered true here; a shift that cannot be checked is now closed.
    return false;
  }
}

describe('perf refactor: isWithinShiftWindow with cached formatters', () => {
  it('matches the legacy implementation across timezones, windows and instants', () => {
    const timezones = ['Asia/Tehran', '', 'UTC', 'Europe/Berlin', 'America/New_York', 'Not/AZone'];
    const windows: Array<Pick<ShiftWindow, 'startTime' | 'endTime' | 'daysOfWeek'>> = [
      { startTime: '08:00', endTime: '17:00', daysOfWeek: [0, 1, 2, 3, 4] },
      { startTime: '22:00', endTime: '06:00', daysOfWeek: [0, 1, 2, 3, 4, 5, 6] },
      { startTime: '00:00', endTime: '23:59', daysOfWeek: [5] },
      { startTime: 'bad', endTime: '', daysOfWeek: [6] },
    ];
    const start = Date.UTC(2026, 2, 15, 0, 7);
    let trueCount = 0;
    let checked = 0;
    for (let k = 0; k < 64; k++) {
      const instant = new Date(start + k * 157 * 60_000); // every 2h37m over ~7 days
      for (const timezone of timezones) {
        for (const w of windows) {
          const shift = { ...w, timezone } as ShiftWindow;
          const expected = legacyIsWithinShiftWindow(shift, instant);
          expect(isWithinShiftWindow(shift, instant)).toBe(expected);
          if (expected) trueCount++;
          checked++;
        }
      }
    }
    expect(trueCount).toBeGreaterThan(0);
    expect(trueCount).toBeLessThan(checked);
  }, 30_000);

  it('fails closed for an invalid timezone on repeated calls', () => {
    const shift = { startTime: '08:00', endTime: '09:00', daysOfWeek: [], timezone: 'Invalid/Zone' } as unknown as ShiftWindow;
    expect(isWithinShiftWindow(shift, new Date())).toBe(false);
    expect(isWithinShiftWindow(shift, new Date())).toBe(false);
  });

  it('fails closed for a stored shift without working days', () => {
    const shift = { startTime: '00:00', endTime: '23:59', timezone: 'Asia/Tehran' } as unknown as ShiftWindow;
    expect(isWithinShiftWindow(shift, new Date())).toBe(false);
  });
});

describe('perf refactor: todayIsoDate uses Asia/Tehran', () => {
  it('rolls over at Tehran midnight, not host midnight', () => {
    // 2026-12-27 20:59 UTC = 2026-12-28 00:29 Tehran (UTC+03:30, no DST since 2022)
    expect(todayIsoDate(new Date('2026-12-27T20:59:00Z'))).toBe('2026-12-28');
    // 2026-12-27 20:29 UTC = 2026-12-27 23:59 Tehran
    expect(todayIsoDate(new Date('2026-12-27T20:29:00Z'))).toBe('2026-12-27');
    // 2026-12-31 23:00 UTC = 2027-01-01 02:30 Tehran (year boundary)
    expect(todayIsoDate(new Date('2026-12-31T23:00:00Z'))).toBe('2027-01-01');
    // mid-year
    expect(todayIsoDate(new Date('2026-06-15T12:00:00Z'))).toBe('2026-06-15');
  });

  it('defaults to now and returns an ISO date', () => {
    expect(todayIsoDate()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
