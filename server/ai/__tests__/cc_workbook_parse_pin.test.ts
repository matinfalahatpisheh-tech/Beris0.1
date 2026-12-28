import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { extractWorkbookEvidence } from '../workbookIntelligence.ts';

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

function workbook(): Buffer {
  const sst =
    '<sst><si><t>نام</t></si><si><t xml:space="preserve">مبلغ</t></si><si><r><t>سرنگ </t></r><r><t>&amp; سوزن</t></r></si><si><t>شرکت آوا</t></si></sst>';
  const wb =
    '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
    '<sheet name="A" sheetId="1" r:id="rId1"/></sheets><workbookPr date1904="0"/>' +
    '<definedNames><definedName name="Total">A!$B$2</definedName></definedNames></workbook>';
  const rels = '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml" Type="worksheet"/></Relationships>';
  const sheet =
    '<worksheet><sheetData>' +
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><t>توضیح</t></is></c></row>' +
    '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>125000</v></c><c r="C2" t="inlineStr"><is><t>a &lt; b</t></is></c></row>' +
    '<row r="3"><c r="A3" t="s"><v>3</v></c><c r="B3"><f>SUM(B2:B2)*2</f><v>250000</v></c><c r="C3" t="b"><v>1</v></c><c r="D3"/></row>' +
    '<row r="4"><c r="B4"><f>B2+&quot;x&quot;</f></c><c r="C4" t="e"><v>#REF!</v></c><c r="E4"><f t="shared" si="0"/></c></row>' +
    '</sheetData></worksheet>';
  return zip([
    { name: 'xl/workbook.xml', text: wb },
    { name: 'xl/_rels/workbook.xml.rels', text: rels },
    { name: 'xl/sharedStrings.xml', text: sst },
    { name: 'xl/worksheets/sheet1.xml', text: sheet },
  ]);
}

// Captured from the implementation before the regex/perf refactor; must stay byte-identical.
const EXPECTED = readFileSync(new URL('./cc_workbook_parse_pin.expected.json', import.meta.url), 'utf8');

describe('workbook XML parsing output is pinned', () => {
  it('produces the same evidence for shared/inline strings, formulas and numbers', () => {
    const json = JSON.stringify(extractWorkbookEvidence(workbook(), 'pin.xlsx'));
    expect(json).toBe(EXPECTED);
  });
});
