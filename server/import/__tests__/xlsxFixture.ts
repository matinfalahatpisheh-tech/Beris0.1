import { deflateRawSync } from 'node:zlib';

export type FixtureSheets = Record<string, Array<Array<string | number | null>>>;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const column = (i: number): string => (i < 26 ? '' : column(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26));

function zip(files: Array<[string, string]>): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of files) {
    const data = deflateRawSync(Buffer.from(text, 'utf8'));
    const nameBytes = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(8, 8);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt16LE(nameBytes.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(8, 10);
    dir.writeUInt32LE(data.length, 20);
    dir.writeUInt16LE(nameBytes.length, 28);
    dir.writeUInt32LE(offset, 42);
    local.push(head, nameBytes, data);
    central.push(dir, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

/** A small .xlsx with shared strings, the way Excel and Google Sheets write one. The first array is row 1. */
export function buildXlsx(sheets: FixtureSheets): Buffer {
  const strings: string[] = [];
  const cell = (v: string | number, ref: string) => {
    if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
    strings.push(`<si><t xml:space="preserve">${esc(v)}</t></si>`);
    return `<c r="${ref}" s="1" t="s"><v>${strings.length - 1}</v></c>`;
  };
  const names = Object.keys(sheets);
  const parts = names.map((name, i): [string, string] => [
    `xl/worksheets/sheet${i + 1}.xml`,
    `<worksheet><sheetData>${sheets[name]
      .map((row, r) => `<row r="${r + 1}">${row
        .map((v, c) => (v === null ? `<c r="${column(c)}${r + 1}" s="2"/>` : cell(v, `${column(c)}${r + 1}`)))
        .join('')}</row>`)
      .join('')}</sheetData></worksheet>`,
  ]);
  return zip([
    ['xl/workbook.xml', `<workbook><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<Relationships>${names.map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`],
    ...parts,
    ['xl/sharedStrings.xml', `<sst>${strings.join('')}</sst>`],
  ]);
}
