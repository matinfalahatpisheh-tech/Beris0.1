import { describe, expect, it } from 'vitest';
import { fitReplyParts, readFigureCaution, readReplyParts, REPLY_LIMITS } from '../assistantReply.ts';

describe('reply parts read from a tool or from a stored message', () => {
  it('keeps a well-formed table, series and document list as they are', () => {
    const parts = readReplyParts([
      { kind: 'table', title: 'تراز', columns: [{ key: 'a', label: 'حساب' }, { key: 'b', label: 'مانده', format: 'money' }], rows: [{ a: 'بانک', b: 1_500_000 }], totalRows: 9 },
      { kind: 'series', title: 'فروش', unit: 'rial', points: [{ label: 'الف', value: 10 }] },
      { kind: 'documents', title: 'سندها', documents: [{ kind: 'invoice', id: 'i1', number: 'F-1', dateIso: '2026-12-01', amountRial: 5000, target: { section: 'business', subTab: 'sales' } }], totalCount: 4 },
    ]);
    expect(parts).toHaveLength(3);
    expect(parts[0]).toMatchObject({ kind: 'table', totalRows: 9, rows: [{ a: 'بانک', b: 1_500_000 }] });
    expect(parts[1]).toMatchObject({ kind: 'series', unit: 'rial', points: [{ label: 'الف', value: 10 }] });
    expect(parts[2]).toMatchObject({ kind: 'documents', totalCount: 4, documents: [{ id: 'i1', amountRial: 5000, target: { section: 'business', subTab: 'sales' } }] });
  });

  it('drops what is not a part and whatever a cell should not hold', () => {
    expect(readReplyParts('nope')).toEqual([]);
    expect(readReplyParts([null, 5, { kind: 'chart' }, { kind: 'table', columns: [], rows: [] }, { kind: 'series', points: [{ label: 'x', value: 'NaN' }] }])).toEqual([]);
    const [table] = readReplyParts([{ kind: 'table', title: 't', columns: [{ key: 'a', label: 'الف' }], rows: [{ a: { nested: true }, hidden: 'secret' }] }]);
    expect(table).toMatchObject({ rows: [{ a: null }] });
    expect(JSON.stringify(table)).not.toContain('secret');
    const [documents] = readReplyParts([{ kind: 'documents', title: 'd', documents: [{ kind: 'spaceship', id: 'x', number: '1' }, { kind: 'cheque', id: 'c1', number: '77' }] }]);
    expect(documents).toMatchObject({ documents: [{ kind: 'cheque', id: 'c1' }], totalCount: 1 });
  });

  it('cuts every list to its limit and the whole to what a message can store', () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({ a: `ردیف ${i}` }));
    const [table] = readReplyParts([{ kind: 'table', title: 't', columns: [{ key: 'a', label: 'الف' }], rows, totalRows: 50 }]);
    expect(table).toMatchObject({ totalRows: 50 });
    expect((table as { rows: unknown[] }).rows).toHaveLength(REPLY_LIMITS.tableRows);
    const many = Array.from({ length: 20 }, (_, i) => ({ kind: 'series', title: `s${i}`, unit: 'count', points: [{ label: 'x'.repeat(100), value: i }] }));
    expect(readReplyParts(many)).toHaveLength(REPLY_LIMITS.parts);
    const fitted = fitReplyParts(readReplyParts(many), 400);
    expect(JSON.stringify(fitted).length).toBeLessThanOrEqual(400);
    expect(fitted.length).toBeGreaterThan(0);
  });

  it('reads a caution only when it names figures', () => {
    expect(readFigureCaution({ figures: ['۱۲٬۵۰۰٬۰۰۰'] })).toEqual({ figures: ['۱۲٬۵۰۰٬۰۰۰'] });
    expect(readFigureCaution({ figures: [] })).toBeNull();
    expect(readFigureCaution(null)).toBeNull();
  });
});
