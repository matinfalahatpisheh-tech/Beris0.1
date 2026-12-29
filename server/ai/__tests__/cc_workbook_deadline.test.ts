import { afterEach, describe, expect, it, vi } from 'vitest';
import { deflateRawSync } from 'node:zlib';

import { analyzeWorkbookWithAi } from '../workbookIntelligence.ts';
import { NO_MODEL_FA } from '../sources.ts';

function zip(entries: Array<{ name: string; text: string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let localOffset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.from(entry.text, 'utf8');
    const compressed = deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    localParts.push(local, name, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(localOffset, 42);
    centralParts.push(central, name);
    localOffset += local.length + name.length + compressed.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(localOffset, 16);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

const workbook = zip([
  { name: 'xl/workbook.xml', text: '<workbook xmlns:r="x"><sheets><sheet name="A" sheetId="1" r:id="rId1"/></sheets></workbook>' },
  { name: 'xl/_rels/workbook.xml.rels', text: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml" Type="worksheet"/></Relationships>' },
  { name: 'xl/worksheets/sheet1.xml', text: '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c><c r="B1" t="inlineStr"><is><t>b</t></is></c></row></sheetData></worksheet>' },
]);

const answer = JSON.stringify({
  summaryFa: 'دفتر فروش', workbookPurpose: 'فروش', businessDomains: [], workflows: [], sheets: [],
  dataRisks: [], recommendedNextSteps: [], warnings: [],
});
const model = (generateJson: (request: { parts: Array<{ text: string }>; schema: unknown }) => Promise<string>) =>
  ({ label: 'هوش مصنوعی بریس', model: 'model-a', provider: {}, transport: { generateJson } }) as never;

afterEach(() => vi.restoreAllMocks());

describe('analyzeWorkbookWithAi on the local model', () => {
  it('sends only the masked structure, with the answer schema', async () => {
    const generateJson = vi.fn(async (_request: { parts: Array<{ text: string }>; schema: unknown }) => answer);
    const result = await analyzeWorkbookWithAi(workbook, 'x.xlsx', model(generateJson));
    expect(result.interpretation.summaryFa).toBe('دفتر فروش');
    expect(result.modelId).toBe('model-a');
    expect(generateJson.mock.calls[0][0].parts[0].text).toContain('Workbook');
    expect(generateJson.mock.calls[0][0].schema).toBeTruthy();
  });

  it('says so when no model is connected or the model fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(analyzeWorkbookWithAi(workbook, 'x.xlsx', null)).rejects.toThrow(NO_MODEL_FA);
    const failing = model(async () => {
      throw new Error('TIMEOUT_model-a');
    });
    await expect(analyzeWorkbookWithAi(workbook, 'x.xlsx', failing)).rejects.toThrow(/به‌موقع/);
  });

  it('gives a large workbook in a shorter form instead of refusing it, and still names every sheet', async () => {
    const columns = Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i));
    const cell = (column: string, row: number, text: string) => `<c r="${column}${row}" t="inlineStr"><is><t>${text}</t></is></c>`;
    const sheetXml = `<worksheet><sheetData>${Array.from(
      { length: 12 },
      (_, r) => `<row r="${r + 1}">${columns.map((column) => cell(column, r + 1, r === 0 ? `ستون بلند شمارهٔ ${column}` : `نمونهٔ دادهٔ بلند ${column} ${r}`)).join('')}</row>`
    ).join('')}</sheetData></worksheet>`;
    const names = Array.from({ length: 18 }, (_, i) => `Sheet${i + 1}`);
    const large = zip([
      { name: 'xl/workbook.xml', text: `<workbook xmlns:r="x"><sheets>${names.map((name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>` },
      { name: 'xl/_rels/workbook.xml.rels', text: `<Relationships>${names.map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml" Type="worksheet"/>`).join('')}</Relationships>` },
      ...names.map((_, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, text: sheetXml })),
    ]);
    const generateJson = vi.fn(async (_request: { parts: Array<{ text: string }>; schema: unknown }) => answer);
    await analyzeWorkbookWithAi(large, 'large.xlsx', model(generateJson));
    const sent = generateJson.mock.calls[0][0].parts[0].text;
    expect(sent.length).toBeLessThan(50_000);
    for (const name of names) expect(sent).toContain(`"${name}"`);
  });
});
