import { afterEach, describe, expect, it, vi } from 'vitest';
import { deflateRawSync } from 'node:zlib';

const calls: Array<{ model: string }> = [];

vi.mock('../config.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../config.ts')>();
  return {
    ...actual,
    getConfiguredGeminiApiKey: () => 'test-key',
    createGeminiClient: () => ({
      interactions: {
        create: (args: { model: string }) => {
          calls.push({ model: args.model });
          return new Promise(() => {}); // never resolves: only the timeout can end the attempt
        },
      },
    }),
    recordAiFallback: () => {},
    recordAiOnlineSuccess: () => {},
  };
});

import { analyzeWorkbookWithAi } from '../workbookIntelligence.ts';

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

afterEach(() => {
  vi.useRealTimers();
});

describe('analyzeWorkbookWithAi overall deadline', () => {
  it('gives up after ~90s in total, not 60s per model', async () => {
    vi.useFakeTimers();
    calls.length = 0;
    const started = Date.now();
    const promise = analyzeWorkbookWithAi(workbook, 'x.xlsx');
    const settled = promise.then(() => 'ok', (e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls.length).toBe(2); // first model timed out at 60s, second started with the remaining 30s
    await vi.advanceTimersByTimeAsync(30_000);
    const message = await settled;
    expect(Date.now() - started).toBe(90_000);
    expect(message).toMatch(/WORKBOOK_ANALYSIS_TIMEOUT_/);
  });
});

describe("analyzeWorkbookWithAi on a person's own account", () => {
  const answer = JSON.stringify({
    summaryFa: 'دفتر فروش',
    workbookPurpose: 'فروش',
    businessDomains: [],
    workflows: [],
    sheets: [],
    dataRisks: [],
    recommendedNextSteps: [],
    warnings: [],
  });
  const own = (generateJson: () => Promise<string>) =>
    ({
      kind: 'user',
      label: 'OpenAI (ChatGPT)',
      model: 'model-a',
      provider: {},
      transport: { generateJson },
    }) as never;

  it('answers from the account without asking the shared service', async () => {
    calls.length = 0;
    const generateJson = vi.fn(async () => answer);
    const result = await analyzeWorkbookWithAi(workbook, 'x.xlsx', [own(generateJson)]);
    expect(result.interpretation.summaryFa).toBe('دفتر فروش');
    expect(result.providerName).toContain('OpenAI');
    expect(result.modelId).toBe('model-a');
    expect(calls.length).toBe(0);
    // Only the masked structure of the workbook is sent, with the answer schema.
    const request = (generateJson.mock.calls[0] as unknown as [{ parts: Array<{ text: string }>; schema: unknown }])[0];
    expect(request.parts[0].text).toContain('Workbook');
    expect(request.schema).toBeTruthy();
  });

  it('goes on to the shared service when the account fails', async () => {
    vi.useFakeTimers();
    calls.length = 0;
    const settled = analyzeWorkbookWithAi(workbook, 'x.xlsx', [
      own(async () => {
        throw new Error('boom');
      }),
    ]).then(() => 'ok', (e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.length).toBe(1);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(await settled).toMatch(/WORKBOOK_ANALYSIS_TIMEOUT_/);
  });
});
