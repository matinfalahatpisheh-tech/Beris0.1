/**
 * "Ask your data": the dashboard's analyst. The owner types a question or picks a ready one. The answer is
 * one sentence first, then one chart; the same figures as a table, the comparison and the documents the
 * figure is made of wait behind one disclosure. Everything is computed from posted documents by
 * `src/engine/biQuery.ts`; this file only draws it. One series per chart, so it wears the accent and needs
 * no legend.
 */
import { ChevronDown } from 'lucide-react';
import { useId, useMemo, useState, type FormEvent } from 'react';
import {
  answerBusinessQuestion,
  BI_QUERY_CATALOGUE,
  biStartersFor,
  type BiAccess,
  type BiData,
  type BiQueryAnswer,
  type BiSeries,
  type BiSource,
  type BiUnit,
} from '../../engine/biQuery.ts';
import { jalaliDateLabel } from '../../engine/jalali.ts';
import { formatToman } from '../../engine/money.ts';
import { formatNumberFa, toPersianDigits } from '../../engine/persian.ts';
import './askYourData.css';

interface AskYourDataProps {
  data: BiData;
  /** What the signed-in person may see. Anything not stated is closed, and such a question is refused. */
  access?: Partial<BiAccess>;
  isEn: boolean;
  formatMoney: (rial: number) => string;
  /** Opens an invoice from the list of source documents. Without it they are listed, not linked. */
  onOpenInvoice?: (invoiceId: string) => void;
}

type Format = (value: number, unit: BiUnit) => string;

const STARTERS_SHOWN = 5;
const LINE_W = 560;
const LINE_H = 150;

const SOURCE_WORDS: Record<BiSource['kind'], [string, string]> = {
  sale: ['فاکتور فروش', 'Sale invoice'],
  sale_return: ['برگشت از فروش', 'Sale return'],
  purchase: ['فاکتور خرید', 'Purchase invoice'],
  purchase_return: ['برگشت از خرید', 'Purchase return'],
  expense: ['هزینه', 'Expense'],
  cheque_in: ['چک دریافتنی', 'Cheque to collect'],
  cheque_out: ['چک پرداختنی', 'Cheque to pay'],
};
const OPENS_AS_INVOICE: ReadonlySet<BiSource['kind']> = new Set(['sale', 'sale_return', 'purchase', 'purchase_return']);

function LineChart({ series, label, format }: { series: BiSeries; label: string; format: Format }) {
  const [hover, setHover] = useState<number | null>(null);
  const values = series.rows.map((row) => row.value);
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const x = (i: number) => (i / (values.length - 1)) * LINE_W;
  const y = (value: number) => 8 + (1 - (value - min) / (max - min || 1)) * (LINE_H - 16);
  const path = values.map((value, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)} ${y(value).toFixed(1)}`).join(' ');
  const active = hover !== null && hover < values.length ? hover : values.length - 1;
  return (
    <div className="ask-line" dir="ltr">
      <svg viewBox={`0 0 ${LINE_W} ${LINE_H}`} preserveAspectRatio="none" role="img" aria-label={label} onMouseLeave={() => setHover(null)}>
        <line className="ask-grid" x1="0" x2={LINE_W} y1={y(0)} y2={y(0)} />
        <path className="ask-line-path" d={path} />
        <line className="ask-crosshair" x1={x(active)} x2={x(active)} y1="0" y2={LINE_H} />
        <circle className="ask-line-dot" cx={x(active)} cy={y(values[active])} r="4.5" />
        {values.map((_, i) => (
          <rect key={i} x={x(i) - LINE_W / values.length / 2} y="0" width={LINE_W / values.length} height={LINE_H} fill="transparent" onMouseEnter={() => setHover(i)} />
        ))}
      </svg>
      {/* Time runs left to right like the line; the end labels sit under their ends. */}
      <div className="ask-line-axis tabular-nums" aria-hidden="true">
        <span>{series.rows[0].label}</span>
        <span>{series.rows.at(-1)!.label}</span>
      </div>
      <p className="ask-readout tabular-nums" dir="rtl" aria-live="polite">
        <span>{series.rows[active].label}</span>
        <strong>{format(series.rows[active].value, series.unit)}</strong>
      </p>
    </div>
  );
}

function BarList({ series, format }: { series: BiSeries; format: Format }) {
  const max = Math.max(...series.rows.map((row) => row.value), 1);
  return (
    <ul className="ask-bars">
      {series.rows.map((row, i) => (
        <li key={i} className="ask-bar-row" title={`${row.label}: ${format(row.value, series.unit)}`}>
          <span className="ask-bar-label">{row.label}</span>
          <span className="ask-bar-track" aria-hidden="true">
            <span className="ask-bar-fill" style={{ inlineSize: `${row.value > 0 ? Math.max(1.5, (row.value / max) * 100) : 0}%` }} />
          </span>
          <span className="ask-bar-value tabular-nums">{format(row.value, series.unit)}</span>
        </li>
      ))}
    </ul>
  );
}

export function AskYourData({ data, access, isEn, formatMoney, onOpenInvoice }: AskYourDataProps) {
  const tr = (fa: string, en: string) => (isEn ? en : fa);
  const format: Format = (value, unit) =>
    unit === 'rial' ? (isEn ? formatMoney(value) : formatToman(value)) : isEn ? value.toLocaleString('en-US') : formatNumberFa(value);
  const count = (value: number) => format(value, 'count');
  // A change carries its sign; in Persian the sign is kept on the side of its number.
  const signed = (value: number, unit: BiUnit) =>
    isEn
      ? `${value > 0 ? '+' : ''}${format(value, unit)}`
      : unit === 'rial'
        ? formatToman(value, { signed: true })
        : value > 0 ? `\u2066+${formatNumberFa(value)}\u2069` : formatNumberFa(value);
  const percent = (pct: number) => (isEn ? `${Math.abs(pct)}%` : `${toPersianDigits(String(Math.abs(pct)).replace('.', '٫'))}٪`);
  const date = (iso: string) => (isEn ? iso : jalaliDateLabel(iso));
  const baseId = useId();
  const [question, setQuestion] = useState('');
  const [asked, setAsked] = useState<string | null>(null);
  const [moreQuestions, setMoreQuestions] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const result = useMemo(() => (asked ? answerBusinessQuestion(asked, data, { access }) : null), [asked, data, access]);
  const answer = result?.kind === 'answer' ? result : null;
  const refusal = result?.kind === 'refusal' ? result : null;

  // Only what this person may ask is offered: a few to start from, the rest behind one quiet control.
  const { starters, further } = useMemo(() => {
    const allowed = BI_QUERY_CATALOGUE.measures.filter(
      (measure) => (!measure.needs.wholeBusiness || access?.wholeBusiness === true) && (!measure.needs.cost || access?.cost === true)
    );
    const may = new Set(allowed.map((measure) => measure.id));
    // Of those, the ones this business has figures for today (see `biStartersFor`).
    const first = biStartersFor(data, { access }).filter((starter) => may.has(starter.measure)).slice(0, STARTERS_SHOWN);
    const shown = new Set(first.map((starter) => starter.questionFa));
    return { starters: first, further: allowed.filter((measure) => !shown.has(measure.questionFa)) };
  }, [access, data]);

  // Each new answer starts with its details closed: the sentence and the chart come first.
  const ask = (text: string | null) => {
    setAsked(text);
    setDetailsOpen(false);
  };
  const pick = (text: string) => {
    setQuestion(text);
    ask(text);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    ask(question.trim() || null);
  };
  const chip = (questionFa: string, questionEn: string) => {
    const text = isEn ? questionEn : questionFa;
    return (
      <button key={questionFa} type="button" className="ask-chip" aria-pressed={asked === text} onClick={() => pick(text)}>
        {text}
      </button>
    );
  };

  return (
    <section className="calm-card ask-card" aria-labelledby={`${baseId}-title`} data-testid="ask-your-data">
      <div className="calm-card-head">
        <h2 id={`${baseId}-title`} className="calm-card-title">{tr('از داده‌ها بپرسید', 'Ask your data')}</h2>
        <span className="calm-chip">{tr('فقط از اسناد قطعی', 'Posted documents only')}</span>
      </div>

      <form className="ask-form" onSubmit={submit}>
        <label htmlFor={`${baseId}-input`} className="sr-only">{tr('پرسش تحلیلی', 'Analytic question')}</label>
        <input
          id={`${baseId}-input`}
          className="ask-input"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder={tr('مثلاً: فروش این ماه در مقایسه با ماه قبل', 'e.g. sales this month compared with last month')}
          autoComplete="off"
        />
        <button type="submit" className="ask-submit" disabled={!question.trim()}>{tr('بپرس', 'Ask')}</button>
      </form>

      <div className="ask-suggestions" role="group" aria-label={tr('پرسش‌های آماده', 'Ready questions')}>
        {starters.map((starter) => chip(starter.questionFa, starter.questionEn))}
        {moreQuestions && further.map((measure) => chip(measure.questionFa, measure.questionEn))}
        {further.length > 0 && (
          <button type="button" className="ask-more" aria-expanded={moreQuestions} onClick={() => setMoreQuestions((open) => !open)}>
            {moreQuestions ? tr('پرسش‌های کمتر', 'Fewer questions') : tr('پرسش‌های بیشتر', 'More questions')}
          </button>
        )}
      </div>

      {refusal && (
        <div role="status" className="ask-note">
          <p>{refusal.reasonFa}</p>
          {refusal.suggestionsFa.length > 0 && (
            <div className="ask-note-offers">
              <span>{tr('این‌ها را می‌توانید بپرسید:', 'You can ask:')}</span>
              {refusal.suggestionsFa.map((suggestion) => (
                <button key={suggestion} type="button" className="ask-chip" onClick={() => pick(suggestion)}>{suggestion}</button>
              ))}
            </div>
          )}
        </div>
      )}

      {answer && (
        <div className="ask-answer" aria-live="polite">
          <div>
            <h3 className="ask-answer-title">{answer.titleFa}</h3>
            <p className="ask-summary tabular-nums">{answer.summaryFa}</p>
            {answer.caveatsFa.map((caveat) => (
              <p key={caveat} className="ask-caveat tabular-nums">{caveat}</p>
            ))}
          </div>

          {!answer.empty && <Charts answer={answer} format={format} />}

          <p className="ask-basis tabular-nums">{tr('مبنای محاسبه:', 'Based on:')} {answer.basisFa}</p>

          {!answer.empty && (
            <div className="ask-details">
              <button
                type="button"
                className="details-toggle"
                aria-expanded={detailsOpen}
                aria-controls={`${baseId}-details`}
                onClick={() => setDetailsOpen((open) => !open)}
              >
                <span>{answer.sources.length > 0 ? tr('جدول و اسناد مبنا', 'Table and source documents') : tr('جدول ارقام', 'Table of figures')}</span>
                <ChevronDown className="w-4 h-4" aria-hidden="true" />
              </button>
              {!detailsOpen && answer.documentCount > 0 && (
                <span className="ask-details-hint tabular-nums">{tr(`${count(answer.documentCount)} سند`, `${count(answer.documentCount)} document(s)`)}</span>
              )}
              {detailsOpen && (
                <div id={`${baseId}-details`} className="ask-details-body">
                  {answer.comparison && (
                    <p className="ask-compare tabular-nums">
                      <span>{tr('مقایسه با', 'Compared with')} {answer.comparison.labelFa}:</span>{' '}
                      <strong>{format(answer.comparison.value, answer.unit)}</strong>
                      {' · '}
                      <span>{tr('تغییر:', 'Change:')}</span>{' '}
                      <strong>
                        {signed(answer.comparison.change, answer.unit)}
                        {answer.comparison.changePct !== null && ` (${percent(answer.comparison.changePct)})`}
                      </strong>
                    </p>
                  )}

                  <div className="ask-table-wrap" tabIndex={0} role="region" aria-label={tr('جدول ارقام', 'Table of figures')}>
                    <table className="ask-table tabular-nums">
                      <thead>
                        <tr>
                          <th scope="col">{answer.chart === 'line' ? tr('دوره', 'Period') : tr('عنوان', 'Name')}</th>
                          {answer.series.map((series) => (
                            <th key={series.name} scope="col">{series.name}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {answer.series[0].rows.map((row, i) => (
                          <tr key={i}>
                            <th scope="row">{row.label}</th>
                            {answer.series.map((series) => (
                              <td key={series.name}>{series.rows[i] ? format(series.rows[i].value, series.unit) : ''}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {answer.sources.length > 0 && (
                    <div className="ask-sources">
                      <div className="ask-sources-head">
                        <h4>{tr('اسناد مبنا', 'Source documents')}</h4>
                        {answer.documentCount > answer.sources.length && (
                          <span className="tabular-nums">
                            {tr(
                              `${count(answer.sources.length)} سند بزرگ‌تر از ${count(answer.documentCount)} سند`,
                              `The ${count(answer.sources.length)} largest of ${count(answer.documentCount)}`
                            )}
                          </span>
                        )}
                      </div>
                      <ul>
                        {answer.sources.map((source) => {
                          const word = tr(...SOURCE_WORDS[source.kind]);
                          const name = (
                            <>
                              {word} {source.number && <bdi>{source.number}</bdi>}
                            </>
                          );
                          return (
                            <li key={`${source.kind}:${source.id}`} className="ask-source tabular-nums">
                              {onOpenInvoice && OPENS_AS_INVOICE.has(source.kind) ? (
                                <button type="button" className="ask-source-open" onClick={() => onOpenInvoice(source.id)}>{name}</button>
                              ) : (
                                <span className="ask-source-name">{name}</span>
                              )}
                              <span className="ask-source-party">{source.label ?? ''}</span>
                              <span className="ask-source-date">{date(source.dateIso)}</span>
                              <span className="ask-source-amount">{format(source.amountRial, 'rial')}</span>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * One chart for the answer. Two series that are peers (cheques in and out) each get their own, named; a peer
 * with nothing in it is left to the sentence, which already says so.
 */
function Charts({ answer, format }: { answer: BiQueryAnswer; format: Format }) {
  const named = answer.query.measure === 'cheques_due';
  const peers = named ? answer.series.filter((series) => series.rows.some((row) => row.value !== 0)) : [answer.series[0]];
  return (
    <>
      {peers.map((series) => (
        <div key={series.name} className="ask-chart">
          {named && <p className="ask-chart-name">{series.name}</p>}
          {answer.chart === 'line' && series.rows.length >= 2 ? (
            <LineChart series={series} label={`${answer.titleFa}: ${series.name}`} format={format} />
          ) : (
            <BarList series={series} format={format} />
          )}
        </div>
      ))}
    </>
  );
}
