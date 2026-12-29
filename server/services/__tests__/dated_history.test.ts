import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addMember, BIZ, makeTeamDb, type TeamActor } from '../../__tests__/helpers/teamFixture.ts';
import { changeCheckStatusTx, createCheckTx } from '../checkService.ts';
import { adjustStockTx } from '../inventoryAdjustmentService.ts';

/** History typed in later keeps its own dates: a stock count of last spring is not today's variance. */
describe('documents entered later on their own date', () => {
  let db: DatabaseSync;
  let owner: TeamActor;
  beforeEach(() => {
    db = makeTeamDb();
    owner = addMember(db, { id: 'u_owner', role: 'admin' });
  });
  afterEach(() => db.close());

  const count = (dateIso?: string) =>
    adjustStockTx(db, owner, {
      productId: 'prd_x', warehouseId: 'wh_a', delta: 5, movementType: 'adjustment', referenceType: 'manual_adjust',
      referenceId: 'count_1', notes: 'شمارش', dateIso,
    });
  const dates = () =>
    (db.prepare('SELECT date_iso FROM journal_entries ORDER BY rowid').all() as Array<{ date_iso: string }>).map((r) => r.date_iso);
  const lock = (iso: string) =>
    db.prepare(`UPDATE businesses SET settings_json = json_set(settings_json, '$.lockedUntilIso', ?) WHERE id = ?`).run(iso, BIZ);

  it('posts a stock correction, its layer and its movement on the given day', () => {
    count('2025-05-10');
    expect(dates()).toEqual(['2025-05-10']);
    const layer = db.prepare(`SELECT acquired_date_iso AS d FROM stock_valuation_layers WHERE source_id = 'count_1'`).get();
    expect(layer).toEqual({ d: '2025-05-10' });
  });

  it('refuses a day that is not a date, is still to come, or lies in a closed period', () => {
    expect(() => count('1404/02/20')).toThrow(/تاریخ/);
    expect(() => count('2999-01-01')).toThrow(/آینده/);
    lock('2025-06-01');
    expect(() => count('2025-05-10')).toThrow();
    expect(dates()).toEqual([]);
  });

  it('collects a cheque on the day it was collected, inside the same period rules', () => {
    const check = createCheckTx(db, owner, {
      partyId: 'pty_mine', sayadId: '1234567890123456', serialNumber: '12', bankName: 'بانک آزمون',
      amountRial: 5_000_000, issueDateIso: '2025-04-01', dueDateIso: '2025-05-01',
    });
    changeCheckStatusTx(db, owner, { checkId: check.id, nextStatus: 'cleared', dateIso: '2025-05-03' });
    expect(dates()).toEqual(['2025-04-01', '2025-05-03']);

    expect(() => changeCheckStatusTx(db, owner, { checkId: check.id, nextStatus: 'bounced', dateIso: '2999-01-01' })).toThrow(/آینده/);
  });
});
