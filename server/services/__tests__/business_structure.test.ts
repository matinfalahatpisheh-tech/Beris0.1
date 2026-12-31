import { describe, expect, it } from 'vitest';
import { addMember, BIZ, lastAudit, makeTeamDb, statusOf } from '../../__tests__/helpers/teamFixture.ts';
import { getBusinessStructure, saveBusinessStructureTx } from '../businessStructureService.ts';

const structure = () => ({
  offices: [
    { key: 'o1', name: 'دفتر مرکزی', location: 'تهران', activities: 'فروش و حسابداری' },
    { key: 'o2', name: 'شعبه کرج', location: 'کرج', activities: 'پخش' },
  ],
  warehouses: [
    { key: 'w1', name: 'انبار مرکزی', location: 'تهران، جاده قدیم', officeKey: 'o1' },
    { key: 'w2', name: 'سردخانه کرج', location: 'کرج', officeKey: 'o2' },
  ],
  people: [
    { name: 'سارا احمدی', duties: 'حسابدار', officeKeys: ['o1'], warehouseKeys: [] },
    { name: 'رضا نادری', duties: 'انباردار و راننده', officeKeys: ['o1', 'o2'], warehouseKeys: ['w1', 'w2'] },
  ],
});

describe('first-run setup: the structure of the business', () => {
  it('saves offices, warehouses and people with the links between them, and reads them back', () => {
    const db = makeTeamDb();
    const owner = addMember(db, { id: 'u_owner', role: 'admin' });
    const saved = saveBusinessStructureTx(db, owner, structure());

    expect(saved.offices.map((o) => [o.name, o.location, o.activities])).toEqual([
      ['دفتر مرکزی', 'تهران', 'فروش و حسابداری'],
      ['شعبه کرج', 'کرج', 'پخش'],
    ]);
    const karaj = saved.offices[1].id;
    const cold = saved.warehouses.find((w) => w.name === 'سردخانه کرج')!;
    expect(cold.officeId).toBe(karaj);
    expect(cold.location).toBe('کرج');

    // One person in two offices and two warehouses: the business is not limited to one of each.
    const reza = saved.people.find((p) => p.name === 'رضا نادری')!;
    expect(reza.duties).toBe('انباردار و راننده');
    expect(reza.officeIds).toHaveLength(2);
    expect(reza.warehouseIds).toHaveLength(2);
    expect(saved.people.find((p) => p.name === 'سارا احمدی')!.warehouseIds).toEqual([]);

    expect(getBusinessStructure(db, BIZ)).toEqual(saved);
    expect(lastAudit(db).action).toBe('ثبت ساختار کسب‌وکار');
  });

  it('keeps the warehouses the business already had, without an office until one is chosen', () => {
    const db = makeTeamDb();
    const before = getBusinessStructure(db, BIZ);
    expect(before.warehouses.map((w) => [w.name, w.officeId])).toEqual([
      ['انبار الف', null],
      ['انبار ب', null],
    ]);
    expect(before.offices).toEqual([]);
  });

  it('is the owner\'s to do', () => {
    const db = makeTeamDb();
    const sales = addMember(db, { id: 'u_sales', role: 'sales' });
    expect(statusOf(() => saveBusinessStructureTx(db, sales, structure()))).toBe(403);
    expect(getBusinessStructure(db, BIZ).offices).toEqual([]);
  });

  it('saves everything or nothing: a link to an office that is not in the form is refused', () => {
    const db = makeTeamDb();
    const owner = addMember(db, { id: 'u_owner', role: 'admin' });
    const broken = structure();
    broken.people[1].officeKeys = ['o1', 'nowhere'];
    expect(statusOf(() => saveBusinessStructureTx(db, owner, broken))).toBe(400);
    const after = getBusinessStructure(db, BIZ);
    expect(after.offices).toEqual([]);
    expect(after.people).toEqual([]);
    expect(after.warehouses).toHaveLength(2);
  });

  it('refuses an office, warehouse or person without a name', () => {
    const db = makeTeamDb();
    const owner = addMember(db, { id: 'u_owner', role: 'admin' });
    const nameless = structure();
    nameless.offices[0].name = '  ';
    expect(statusOf(() => saveBusinessStructureTx(db, owner, nameless))).toBe(400);
  });

  it('refuses a person whose offices or warehouses are not sent as a list, in plain words, and saves nothing', () => {
    const db = makeTeamDb();
    const owner = addMember(db, { id: 'u_owner', role: 'admin' });
    for (const links of [5, 'o1', { 0: 'o1' }]) {
      const odd = structure() as unknown as { people: Array<Record<string, unknown>> };
      odd.people[0].officeKeys = links;
      expect(statusOf(() => saveBusinessStructureTx(db, owner, odd as never))).toBe(400);
      odd.people[0].officeKeys = ['o1'];
      odd.people[0].warehouseKeys = links;
      expect(statusOf(() => saveBusinessStructureTx(db, owner, odd as never))).toBe(400);
    }
    expect(getBusinessStructure(db, BIZ).offices).toEqual([]);
  });

  it('makes the first warehouse the default one when the business had none', () => {
    const db = makeTeamDb();
    db.exec('DELETE FROM warehouses');
    const owner = addMember(db, { id: 'u_owner', role: 'admin' });
    saveBusinessStructureTx(db, owner, structure());
    const rows = db.prepare('SELECT name, is_default FROM warehouses ORDER BY rowid').all() as Array<{ name: string; is_default: number }>;
    expect(rows.map((r) => [r.name, r.is_default])).toEqual([
      ['انبار مرکزی', 1],
      ['سردخانه کرج', 0],
    ]);
  });
});
