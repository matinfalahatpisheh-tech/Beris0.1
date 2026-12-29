import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../../migrations.ts';
import type { CheckRecord, JournalLine } from '../../../src/engine/types.ts';
import { generateJournalForCheckReceipt, generateJournalForCheckStatusChange } from '../../../src/engine/accounting.ts';
import { insertCheckJournalRow, postMissingRepresentationTx } from '../checkLedgerService.ts';

const NOW = '2026-12-10T10:00:00.000Z';

function legacyCheque(status: CheckRecord['status']): CheckRecord {
  return {
    id: 'chk_1',
    businessId: 'biz_1',
    direction: 'receivable',
    partyId: 'party_1',
    partyName: 'مشتری',
    sayadId: '1234567890123456',
    serialNumber: '1',
    bankName: 'ملت',
    amountRial: 1000,
    issueDateIso: '2026-12-01',
    dueDateIso: '2026-12-05',
    status,
    notes: '',
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function balance(db: DatabaseSync, code: string): number {
  return (db.prepare('SELECT lines_json FROM journal_entries').all() as Array<{ lines_json: string }>)
    .flatMap((r) => JSON.parse(r.lines_json) as JournalLine[])
    .filter((l) => l.accountCode === code)
    .reduce((s, l) => s + l.debitRial - l.creditRial, 0);
}

describe('cheques re-deposited before the re-deposit was posted', () => {
  it('posts the missing entry once, so clearing leaves nothing on 1120', () => {
    const db = new DatabaseSync(':memory:');
    runMigrations(db);
    const cheque = legacyCheque('deposited');
    insertCheckJournalRow(db, generateJournalForCheckReceipt(cheque, 'u1', NOW));
    insertCheckJournalRow(db, generateJournalForCheckStatusChange(cheque, 'in_flow', 'bounced', '2026-12-06', 'u1', NOW)!);

    expect(postMissingRepresentationTx(db, cheque, '2026-12-10', 'u1', NOW)).not.toBeNull();
    expect(postMissingRepresentationTx(db, cheque, '2026-12-10', 'u1', NOW)).toBeNull();
    insertCheckJournalRow(db, generateJournalForCheckStatusChange(cheque, 'deposited', 'cleared', '2026-12-10', 'u1', NOW)!);

    expect(balance(db, '1120')).toBe(0);
    expect(balance(db, '1100')).toBe(-1000);
  });

  it('leaves a cheque that never bounced alone', () => {
    const db = new DatabaseSync(':memory:');
    runMigrations(db);
    const cheque = legacyCheque('deposited');
    insertCheckJournalRow(db, generateJournalForCheckReceipt(cheque, 'u1', NOW));
    expect(postMissingRepresentationTx(db, cheque, '2026-12-10', 'u1', NOW)).toBeNull();
  });
});
