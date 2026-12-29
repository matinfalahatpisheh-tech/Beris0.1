import type { DatabaseSync } from 'node:sqlite';
import { assertPeriodNotLocked } from '../../src/engine/accounting.ts';
import { isIsoDate, todayIsoDate } from '../../src/engine/jalali.ts';
import { HttpServiceError } from './invoiceLifecycleService.ts';

/** Throws unless the business may post an entry on this date. */
export function assertPostingDateOpen(db: DatabaseSync, businessId: string, dateIso: string): void {
  const row = db.prepare('SELECT settings_json FROM businesses WHERE id = ?').get(businessId) as
    | { settings_json: string }
    | undefined;
  const settings = row ? (JSON.parse(row.settings_json) as { lockedUntilIso?: string | null }) : {};
  assertPeriodNotLocked(dateIso, settings.lockedUntilIso ?? null);
}

/** The day something happened: today, or the given earlier day when history is entered later. */
export function resolveActionDateIso(dateIso?: string): string {
  const today = todayIsoDate();
  if (dateIso === undefined) return today;
  if (!isIsoDate(dateIso)) throw new HttpServiceError(400, 'تاریخ باید به‌شکل YYYY-MM-DD باشد.');
  if (dateIso > today) throw new HttpServiceError(400, 'تاریخ این سند در آینده است.');
  return dateIso;
}
