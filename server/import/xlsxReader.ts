import { inflateRawSync } from 'node:zlib';

export type CellValue = string | number | null;
/** Row number (as Excel shows it) to column index (A = 0) to value. Empty cells and error values are absent. */
export type SheetRows = Map<number, Map<number, CellValue>>;

const MAX_PART_BYTES = 512 * 1024 * 1024;

/** The parts of a zip file, by name. Enough for .xlsx: stored and deflated entries, no encryption. */
function readZip(buf: Buffer): Map<string, () => string> {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error('این فایل، فایل اکسل xlsx نیست.');
  const parts = new Map<string, () => string>();
  let at = buf.readUInt32LE(end + 16);
  for (let i = buf.readUInt16LE(end + 10); i > 0; i -= 1) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('فهرست داخلی فایل اکسل خراب است.');
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const nameLength = buf.readUInt16LE(at + 28);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLength);
    parts.set(name, () => {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + size);
      if (method === 0) return data.toString('utf8');
      if (method === 8) return inflateRawSync(data, { maxOutputLength: MAX_PART_BYTES }).toString('utf8');
      throw new Error(`روش فشرده‌سازی ${method} در فایل اکسل پشتیبانی نمی‌شود.`);
    });
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return parts;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = (text: string) =>
  text.includes('&')
    ? text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, code: string) =>
        code[0] === '#'
          ? String.fromCodePoint(code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1)))
          : (ENTITIES[code] ?? whole))
    : text;

const attr = (tag: string, name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1];

/** All text runs of a string item, without the phonetic guides. */
const textOf = (xml: string) => {
  let out = '';
  for (const m of xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) out += m[1];
  return unescapeXml(out);
};

function columnIndex(ref: string): number {
  let n = 0;
  for (let i = 0; i < ref.length; i += 1) {
    const c = ref.charCodeAt(i) - 64;
    if (c < 1 || c > 26) break;
    n = n * 26 + c;
  }
  return n - 1;
}

function readSheet(xml: string, shared: string[]): SheetRows {
  const rows: SheetRows = new Map();
  for (const row of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const cells = new Map<number, CellValue>();
    for (const cell of row[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const body = cell[2];
      if (!body) continue;
      const type = attr(cell[1], 't') ?? 'n';
      let value: CellValue = null;
      if (type === 'inlineStr') value = textOf(body);
      else {
        const raw = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(body)?.[1];
        if (raw === undefined || type === 'e') continue;
        if (type === 's') value = shared[Number(raw)] ?? null;
        else if (type === 'str') value = unescapeXml(raw);
        else value = Number(raw);
      }
      if (value === null || value === '' || (typeof value === 'number' && !Number.isFinite(value))) continue;
      cells.set(columnIndex(attr(cell[1], 'r') ?? ''), value);
    }
    if (cells.size > 0) rows.set(Number(attr(row[1], 'r')), cells);
  }
  return rows;
}

/** Reads the values of every sheet of an .xlsx file. Formulas give the result Excel last saved. */
export function readXlsx(buf: Buffer): Map<string, SheetRows> {
  const parts = readZip(buf);
  const read = (name: string) => {
    const part = parts.get(name);
    if (!part) throw new Error(`بخش ${name} در فایل اکسل نیست.`);
    return part();
  };
  const shared = parts.has('xl/sharedStrings.xml')
    ? [...read('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map((m) => textOf(m[1] ?? ''))
    : [];
  const targets = new Map<string, string>();
  for (const [, tag] of read('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b([^>]*)>/g)) {
    const target = attr(tag, 'Target') ?? '';
    targets.set(attr(tag, 'Id') ?? '', target.startsWith('/') ? target.slice(1) : `xl/${target}`);
  }
  const sheets = new Map<string, SheetRows>();
  for (const [, tag] of read('xl/workbook.xml').matchAll(/<sheet\b([^>]*)>/g)) {
    const part = targets.get(attr(tag, 'r:id') ?? '');
    if (part && parts.has(part)) sheets.set(unescapeXml(attr(tag, 'name') ?? ''), readSheet(read(part), shared));
  }
  return sheets;
}
