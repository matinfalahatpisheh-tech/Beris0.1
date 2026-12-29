import type { DatabaseSync } from 'node:sqlite';
import { assertPeriodNotLocked } from '../../src/engine/accounting.ts';

/** Throws unless the business may post an entry on this date. */
export function assertPostingDateOpen(db: DatabaseSync, businessId: string, dateIso: string): void {
  const row = db.prepare('SELECT settings_json FROM businesses WHERE id = ?').get(businessId) as
    | { settings_json: string }
    | undefined;
  const settings = row ? (JSON.parse(row.settings_json) as { lockedUntilIso?: string | null }) : {};
  assertPeriodNotLocked(dateIso, settings.lockedUntilIso ?? null);
}
