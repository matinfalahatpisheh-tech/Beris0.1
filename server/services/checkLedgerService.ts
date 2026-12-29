import type { DatabaseSync } from 'node:sqlite';
import { generateJournalForCheckStatusChange } from '../../src/engine/accounting.ts';
import type { CheckRecord, JournalEntry } from '../../src/engine/types.ts';

export function insertCheckJournalRow(db: DatabaseSync, journal: JournalEntry): void {
  db.prepare(
    `INSERT INTO journal_entries (id, business_id, date_iso, reference_type, reference_id, description, lines_json, created_by, created_at, is_reversal, reverses_entry_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)`
  ).run(
    journal.id,
    journal.businessId,
    journal.dateIso,
    journal.referenceType,
    journal.referenceId,
    journal.description,
    JSON.stringify(journal.lines),
    journal.createdBy,
    journal.createdAt
  );
}

/**
 * Cheques re-deposited after a bounce by an older version have no entry for the re-deposit: the
 * cheque says `deposited` while the ledger still says `bounced`. Before such a cheque changes
 * status again, post the missing entry (dated today, not back-dated) so the next entry starts
 * from the right balance. Does nothing for every other cheque.
 */
export function postMissingRepresentationTx(
  db: DatabaseSync,
  check: CheckRecord,
  actionDateIso: string,
  userId: string,
  nowIso: string
): JournalEntry | null {
  if (check.status !== 'deposited') return null;
  const last = db
    .prepare(
      `SELECT id FROM journal_entries
       WHERE business_id = ? AND reference_type = 'check' AND reference_id = ?
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(check.businessId, check.id) as { id: string } | undefined;
  if (!last?.id.startsWith(`jrn_chk_${check.id}_bounced_`)) return null;
  const journal = generateJournalForCheckStatusChange(check, 'bounced', 'deposited', actionDateIso, userId, nowIso);
  if (journal) insertCheckJournalRow(db, journal);
  return journal;
}
