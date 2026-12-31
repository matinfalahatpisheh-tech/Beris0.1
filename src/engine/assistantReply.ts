/**
 * The parts of an assistant reply that carry evidence: a table, a short series for bars, and the
 * documents the figures were read from.
 *
 * Only the server's deterministic tools build these, from stored documents. The model's own text is
 * never turned into a part, so what a person sees in a table or a bar is always a recorded figure.
 * Money is integer rial; the screen decides how to show it.
 */

export type ReplyCellFormat = 'text' | 'money' | 'number' | 'date' | 'percent';

export interface ReplyTableColumn {
  key: string;
  /** What a person reads at the head of the column; never an internal code. */
  label: string;
  format?: ReplyCellFormat;
}

export interface ReplyTablePart {
  kind: 'table';
  title: string;
  columns: ReplyTableColumn[];
  rows: Array<Record<string, string | number | null>>;
  /** How many rows the tool found; `rows` may hold only the first few. */
  totalRows: number;
  note?: string;
}

export interface ReplySeriesPart {
  kind: 'series';
  title: string;
  unit: 'rial' | 'count' | 'percent';
  points: Array<{ label: string; value: number }>;
}

export type ReplySourceKind =
  | 'invoice'
  | 'cheque'
  | 'payment'
  | 'expense'
  | 'journal'
  | 'goods_receipt'
  | 'purchase_order'
  | 'bank_line';

export interface ReplySourceDocument {
  kind: ReplySourceKind;
  id: string;
  /** The number a person knows the document by. */
  number: string;
  dateIso?: string;
  amountRial?: number;
  partyName?: string;
  /** The screen that lists this kind of document, when the person may open it. */
  target?: { section: string; subTab?: string };
}

export interface ReplyDocumentsPart {
  kind: 'documents';
  title: string;
  documents: ReplySourceDocument[];
  /** How many documents stand behind the answer; `documents` may hold only the first few. */
  totalCount: number;
}

export type AgentReplyPart = ReplyTablePart | ReplySeriesPart | ReplyDocumentsPart;

/** Figures in the model's wording that no tool result supports; the screen says so under the reply. */
export interface AgentFigureCaution {
  figures: string[];
}

export const REPLY_LIMITS = {
  parts: 6,
  tableRows: 8,
  tableColumns: 6,
  seriesPoints: 12,
  documents: 12,
  text: 120,
} as const;

const SOURCE_KINDS: readonly ReplySourceKind[] = [
  'invoice', 'cheque', 'payment', 'expense', 'journal', 'goods_receipt', 'purchase_order', 'bank_line',
];
const CELL_FORMATS: readonly ReplyCellFormat[] = ['text', 'money', 'number', 'date', 'percent'];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number = REPLY_LIMITS.text): string => (typeof value === 'string' ? value.slice(0, max) : '');
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function readTable(raw: Record<string, unknown>): ReplyTablePart | null {
  if (!Array.isArray(raw.columns) || !Array.isArray(raw.rows)) return null;
  const columns: ReplyTableColumn[] = [];
  for (const column of raw.columns.slice(0, REPLY_LIMITS.tableColumns)) {
    if (!isRecord(column) || !text(column.key) || !text(column.label)) continue;
    const format = CELL_FORMATS.includes(column.format as ReplyCellFormat) ? (column.format as ReplyCellFormat) : 'text';
    columns.push({ key: text(column.key), label: text(column.label), format });
  }
  if (columns.length === 0) return null;
  const rows = raw.rows.slice(0, REPLY_LIMITS.tableRows).filter(isRecord).map((row) => {
    const cells: Record<string, string | number | null> = {};
    for (const column of columns) {
      const value = row[column.key];
      cells[column.key] = finite(value) ? value : typeof value === 'string' ? value.slice(0, REPLY_LIMITS.text) : null;
    }
    return cells;
  });
  return {
    kind: 'table',
    title: text(raw.title),
    columns,
    rows,
    totalRows: finite(raw.totalRows) ? Math.max(rows.length, Math.trunc(raw.totalRows)) : rows.length,
    ...(text(raw.note, 240) ? { note: text(raw.note, 240) } : {}),
  };
}

function readSeries(raw: Record<string, unknown>): ReplySeriesPart | null {
  if (!Array.isArray(raw.points)) return null;
  const points = raw.points
    .slice(0, REPLY_LIMITS.seriesPoints)
    .filter((point): point is Record<string, unknown> => isRecord(point) && finite(point.value) && Boolean(text(point.label)))
    .map((point) => ({ label: text(point.label), value: point.value as number }));
  if (points.length === 0) return null;
  const unit = raw.unit === 'count' || raw.unit === 'percent' ? raw.unit : 'rial';
  return { kind: 'series', title: text(raw.title), unit, points };
}

function readDocuments(raw: Record<string, unknown>): ReplyDocumentsPart | null {
  if (!Array.isArray(raw.documents)) return null;
  const documents: ReplySourceDocument[] = [];
  for (const item of raw.documents.slice(0, REPLY_LIMITS.documents)) {
    if (!isRecord(item) || !SOURCE_KINDS.includes(item.kind as ReplySourceKind) || !text(item.id) || !text(item.number)) continue;
    const target = isRecord(item.target) && text(item.target.section, 40)
      ? { section: text(item.target.section, 40), ...(text(item.target.subTab, 40) ? { subTab: text(item.target.subTab, 40) } : {}) }
      : undefined;
    documents.push({
      kind: item.kind as ReplySourceKind,
      id: text(item.id),
      number: text(item.number),
      ...(text(item.dateIso, 10) ? { dateIso: text(item.dateIso, 10) } : {}),
      ...(finite(item.amountRial) ? { amountRial: Math.trunc(item.amountRial) } : {}),
      ...(text(item.partyName) ? { partyName: text(item.partyName) } : {}),
      ...(target ? { target } : {}),
    });
  }
  if (documents.length === 0) return null;
  return {
    kind: 'documents',
    title: text(raw.title),
    documents,
    totalCount: finite(raw.totalCount) ? Math.max(documents.length, Math.trunc(raw.totalCount)) : documents.length,
  };
}

/**
 * Reads reply parts from anything: a tool's output on the server, or stored message metadata on the
 * screen. What does not have the right shape is dropped, and every list is cut to its limit, so a
 * reply can never grow past what the message store keeps.
 */
export function readReplyParts(raw: unknown): AgentReplyPart[] {
  if (!Array.isArray(raw)) return [];
  const parts: AgentReplyPart[] = [];
  for (const item of raw) {
    if (parts.length >= REPLY_LIMITS.parts) break;
    if (!isRecord(item)) continue;
    const part = item.kind === 'table' ? readTable(item) : item.kind === 'series' ? readSeries(item) : item.kind === 'documents' ? readDocuments(item) : null;
    if (part) parts.push(part);
  }
  return parts;
}

export function readFigureCaution(raw: unknown): AgentFigureCaution | null {
  if (!isRecord(raw) || !Array.isArray(raw.figures)) return null;
  const figures = raw.figures.filter((figure): figure is string => typeof figure === 'string' && figure.length > 0).map((figure) => figure.slice(0, 40)).slice(0, 5);
  return figures.length > 0 ? { figures } : null;
}

/** Keeps the parts that fit the room a stored message has for them; later parts go first. */
export function fitReplyParts(parts: AgentReplyPart[], maxChars = 12_000): AgentReplyPart[] {
  const kept = parts.slice(0, REPLY_LIMITS.parts);
  while (kept.length > 0 && JSON.stringify(kept).length > maxChars) kept.pop();
  return kept;
}
