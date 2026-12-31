import { memo } from 'react';
import { AlertTriangle, ArrowUpLeft } from 'lucide-react';
import type {
  AgentFigureCaution,
  AgentReplyPart,
  ReplyDocumentsPart,
  ReplySeriesPart,
  ReplySourceKind,
  ReplyTableColumn,
  ReplyTablePart,
} from '../../engine/assistantReply.ts';
import { rialToToman } from '../../engine/money.ts';
import { useI18n } from '../../i18n/index.tsx';
import { MoreDetails } from '../os/MoreDetails.tsx';

interface ReplyEvidenceProps {
  parts?: AgentReplyPart[];
  caution?: AgentFigureCaution | null;
  /** `island` is the dark capsule of the inline assistant; `surface` is a page in either theme. */
  tone?: 'surface' | 'island';
  /** Opens the list a source document lives in. Without it the documents are shown without a link. */
  onOpen?: (section: string, subTab?: string) => void;
}

const SOURCE_KIND_LABEL: Record<ReplySourceKind, { fa: string; en: string }> = {
  invoice: { fa: 'فاکتور', en: 'Invoice' },
  cheque: { fa: 'چک', en: 'Cheque' },
  payment: { fa: '', en: '' },
  expense: { fa: 'هزینه', en: 'Expense' },
  journal: { fa: 'سند حسابداری', en: 'Journal entry' },
  goods_receipt: { fa: 'رسید کالا', en: 'Goods receipt' },
  purchase_order: { fa: 'سفارش خرید', en: 'Purchase order' },
  bank_line: { fa: 'ردیف بانک', en: 'Bank line' },
};

const isNumeric = (column: ReplyTableColumn) => column.format === 'money' || column.format === 'number' || column.format === 'percent';

/**
 * The evidence under an assistant answer: the figures as a compact table or bars, and the documents
 * they were read from behind one disclosure. Everything here was built by the server's tools from
 * recorded documents; nothing is parsed out of the model's wording.
 */
export const ReplyEvidence = memo(function ReplyEvidence({ parts, caution, tone = 'surface', onOpen }: ReplyEvidenceProps) {
  const { t, lang, currencyDisplay, formatNum, formatDate } = useI18n();
  const shown = parts ?? [];
  if (shown.length === 0 && !caution) return null;

  const unit = currencyDisplay === 'rial' ? t('ریال', 'IRR') : t('تومان', 'Toman');
  /** Amounts without the unit; the unit is written once, at the head of the column or of the chart. */
  const amount = (rial: number) => formatNum(currencyDisplay === 'rial' ? Math.trunc(rial) : rialToToman(Math.trunc(rial)));
  const cell = (value: string | number | null | undefined, column: ReplyTableColumn): string => {
    if (value === null || value === undefined || value === '') return '—';
    if (typeof value === 'number') {
      if (column.format === 'money') return amount(value);
      if (column.format === 'percent') return formatNum(value) + (lang === 'en' ? '%' : '٪');
      return formatNum(value);
    }
    return column.format === 'date' && /^\d{4}-\d{2}-\d{2}/.test(value) ? formatDate(value) : value;
  };

  const tables = shown.filter((part): part is ReplyTablePart => part.kind === 'table');
  const series = shown.filter((part): part is ReplySeriesPart => part.kind === 'series');
  const documents = shown.filter((part): part is ReplyDocumentsPart => part.kind === 'documents');
  const documentCount = documents.reduce((sum, part) => sum + part.totalCount, 0);

  return (
    <div className={`reply-evidence ${tone === 'island' ? 'reply-evidence-island' : ''}`} data-testid="reply-evidence">
      {caution && caution.figures.length > 0 && (
        <p className="reply-evidence-caution" role="note">
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>
            {caution.figures.length === 1
              ? t(
                  `رقم ${caution.figures[0]} در داده‌های ثبت‌شده پیدا نشد. پیش از تکیه بر آن، خودتان بررسی کنید.`,
                  `The figure ${caution.figures[0]} was not found in the recorded data. Check it yourself before relying on it.`
                )
              : t(
                  `رقم‌های ${caution.figures.join(' و ')} در داده‌های ثبت‌شده پیدا نشدند. پیش از تکیه بر آن‌ها، خودتان بررسی کنید.`,
                  `The figures ${caution.figures.join(' and ')} were not found in the recorded data. Check them yourself before relying on them.`
                )}
          </span>
        </p>
      )}

      {series.map((part) => {
        const max = Math.max(1, ...part.points.map((point) => Math.abs(point.value)));
        const show = (value: number) =>
          part.unit === 'rial' ? amount(value) : part.unit === 'percent' ? formatNum(value) + (lang === 'en' ? '%' : '٪') : formatNum(value);
        return (
          <figure key={'series_' + part.title} className="reply-evidence-block">
            <figcaption className="reply-evidence-title">
              {part.title}
              {part.unit === 'rial' ? ` (${unit})` : ''}
            </figcaption>
            <ul className="reply-evidence-bars">
              {part.points.map((point, index) => (
                <li key={index} title={`${point.label}: ${show(point.value)}${part.unit === 'rial' ? ' ' + unit : ''}`}>
                  <span className="reply-evidence-bar-label">{point.label}</span>
                  <span className="reply-evidence-bar-track" aria-hidden="true">
                    <span className="reply-evidence-bar-fill" style={{ inlineSize: `${Math.max(2, Math.round((Math.abs(point.value) / max) * 100))}%` }} />
                  </span>
                  <span className="reply-evidence-bar-value">{show(point.value)}</span>
                </li>
              ))}
            </ul>
          </figure>
        );
      })}

      {tables.map((part) => (
        <div key={'table_' + part.title} className="reply-evidence-block">
          <div className="reply-evidence-table-wrap">
            <table className="reply-evidence-table">
              <caption className="reply-evidence-title">{part.title}</caption>
              <thead>
                <tr>
                  {part.columns.map((column) => (
                    <th key={column.key} scope="col" className={isNumeric(column) ? 'is-number' : undefined}>
                      {column.label}
                      {column.format === 'money' ? ` (${unit})` : ''}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {part.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {part.columns.map((column) => (
                      <td key={column.key} className={isNumeric(column) ? 'is-number' : undefined}>
                        {cell(row[column.key], column)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {(part.totalRows > part.rows.length || part.note) && (
            <p className="reply-evidence-note">
              {part.totalRows > part.rows.length
                ? t(
                    `${formatNum(part.rows.length)} ردیف از ${formatNum(part.totalRows)} ردیف. `,
                    `${part.rows.length} of ${part.totalRows} rows. `
                  )
                : ''}
              {part.note ?? ''}
            </p>
          )}
        </div>
      ))}

      {documents.length > 0 && (
        <MoreDetails
          pageId="assistant.sources"
          className="reply-evidence-sources"
          hint={t(`${formatNum(documentCount)} سند مبنای این پاسخ`, `${documentCount} source documents behind this answer`)}
        >
          {documents.map((part) => (
            <div key={'documents_' + part.title} className="reply-evidence-block">
              <div className="reply-evidence-title">{part.title}</div>
              <ul className="reply-evidence-documents">
                {part.documents.map((document) => {
                  const kind = SOURCE_KIND_LABEL[document.kind];
                  const kindLabel = lang === 'en' ? kind.en : kind.fa;
                  const target = document.target;
                  return (
                    <li key={document.kind + '_' + document.id}>
                      <span className="reply-evidence-document-text">
                        <span className="reply-evidence-document-name">
                          {kindLabel ? kindLabel + ' ' : ''}
                          <bdi>{document.number}</bdi>
                        </span>
                        <span className="reply-evidence-document-meta">
                          {[
                            document.partyName,
                            document.dateIso ? formatDate(document.dateIso) : '',
                            typeof document.amountRial === 'number' ? `${amount(document.amountRial)} ${unit}` : '',
                          ].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      {target && onOpen && (
                        <button
                          type="button"
                          className="reply-evidence-open"
                          onClick={() => onOpen(target.section, target.subTab)}
                          aria-label={t(
                            `دیدن ${kindLabel} ${document.number} در فهرست`,
                            `See ${kindLabel} ${document.number} in its list`
                          )}
                        >
                          {t('دیدن در فهرست', 'See in list')}
                          <ArrowUpLeft className="w-3 h-3" aria-hidden="true" />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
              {part.totalCount > part.documents.length && (
                <p className="reply-evidence-note">
                  {t(
                    `${formatNum(part.documents.length)} سند از ${formatNum(part.totalCount)} سند.`,
                    `${part.documents.length} of ${part.totalCount} documents.`
                  )}
                </p>
              )}
            </div>
          ))}
        </MoreDetails>
      )}
    </div>
  );
});
