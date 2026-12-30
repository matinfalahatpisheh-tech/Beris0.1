/**
 * "Ask your data": the dashboard's analyst. The owner types a question or picks a ready one; the answer is
 * one sentence, one chart and the same figures as a table, all computed from posted documents by
 * `src/engine/biQuestions.ts`. One series per chart, so it wears the accent and needs no legend.
 */
import { BarChart3, Table2 } from 'lucide-react';
import { useId, useMemo, useState, type FormEvent } from 'react';
import { BI_SUGGESTIONS, matchBiQuestion, runBiAnalysis, type BiAnalysisId, type BiAnswer, type BiData } from '../../engine/biQuestions.ts';
import { formatToman } from '../../engine/money.ts';
import './askYourData.css';

interface AskYourDataProps {
  data: BiData;
  isEn: boolean;
  formatMoney: (rial: number) => string;
}

const LINE_W = 560;
const LINE_H = 150;

function LineChart({ answer, money }: { answer: BiAnswer; money: (rial: number) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  const values = answer.points.map((point) => point.valueRial);
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const x = (i: number) => (i / (values.length - 1)) * LINE_W;
  const y = (value: number) => 8 + (1 - (value - min) / (max - min || 1)) * (LINE_H - 16);
  const path = values.map((value, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)} ${y(value).toFixed(1)}`).join(' ');
  const active = hover ?? values.length - 1;
  return (
    <div className="ask-line" dir="ltr">
      <svg viewBox={`0 0 ${LINE_W} ${LINE_H}`} preserveAspectRatio="none" role="img" aria-label={answer.titleFa} onMouseLeave={() => setHover(null)}>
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
        <span>{answer.points[0].label}</span>
        <span>{answer.points.at(-1)!.label}</span>
      </div>
      <p className="ask-readout tabular-nums" dir="rtl" aria-live="polite">
        <span>{answer.points[active].label}</span>
        <strong>{money(answer.points[active].valueRial)}</strong>
      </p>
    </div>
  );
}

function BarList({ answer, money }: { answer: BiAnswer; money: (rial: number) => string }) {
  const max = Math.max(...answer.points.map((point) => point.valueRial), 1);
  return (
    <ul className="ask-bars">
      {answer.points.map((point) => (
        <li key={point.label} className="ask-bar-row" title={`${point.label}: ${money(point.valueRial)}`}>
          <span className="ask-bar-label">{point.label}</span>
          <span className="ask-bar-track" aria-hidden="true">
            <span className="ask-bar-fill" style={{ inlineSize: `${Math.max(point.valueRial > 0 ? 1.5 : 0, (point.valueRial / max) * 100)}%` }} />
          </span>
          <span className="ask-bar-value tabular-nums">{money(point.valueRial)}</span>
        </li>
      ))}
    </ul>
  );
}

export function AskYourData({ data, isEn, formatMoney }: AskYourDataProps) {
  const tr = (fa: string, en: string) => (isEn ? en : fa);
  const money = (rial: number) => (isEn ? formatMoney(rial) : formatToman(rial));
  const inputId = useId();
  const [question, setQuestion] = useState('');
  const [analysis, setAnalysis] = useState<BiAnalysisId | null>(null);
  const [unknown, setUnknown] = useState(false);
  const [asTable, setAsTable] = useState(false);

  const answer = useMemo(() => (analysis ? runBiAnalysis(analysis, data) : null), [analysis, data]);

  const ask = (event: FormEvent) => {
    event.preventDefault();
    const id = matchBiQuestion(question);
    setAnalysis(id);
    setUnknown(id === null && question.trim().length > 0);
  };
  const pick = (id: BiAnalysisId, text: string) => {
    setQuestion(text);
    setAnalysis(id);
    setUnknown(false);
  };

  return (
    <section className="calm-card ask-card" aria-labelledby={`${inputId}-title`} data-testid="ask-your-data">
      <div className="calm-card-head">
        <h2 id={`${inputId}-title`} className="calm-card-title">{tr('از داده‌ها بپرسید', 'Ask your data')}</h2>
        <span className="calm-chip">{tr('فقط از اسناد قطعی', 'Posted documents only')}</span>
      </div>

      <form className="ask-form" onSubmit={ask}>
        <label htmlFor={inputId} className="sr-only">{tr('پرسش تحلیلی', 'Analytic question')}</label>
        <input
          id={inputId}
          className="ask-input"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder={tr('مثلاً: بهترین مشتری‌های من کدام‌اند؟', 'e.g. who are my best customers?')}
          autoComplete="off"
        />
        <button type="submit" className="ask-submit" disabled={!question.trim()}>{tr('بپرس', 'Ask')}</button>
      </form>

      <div className="ask-suggestions" role="group" aria-label={tr('پرسش‌های آماده', 'Ready questions')}>
        {BI_SUGGESTIONS.map((suggestion) => (
          <button
            key={suggestion.id}
            type="button"
            className="ask-chip"
            aria-pressed={analysis === suggestion.id}
            onClick={() => pick(suggestion.id, isEn ? suggestion.questionEn : suggestion.questionFa)}
          >
            {isEn ? suggestion.questionEn : suggestion.questionFa}
          </button>
        ))}
      </div>

      {unknown && (
        <p role="status" className="ask-note">
          {tr('این پرسش را هنوز بلد نیستم. یکی از پرسش‌های آمادهٔ بالا را انتخاب کنید یا با واژه‌هایی مثل فروش، مشتری، کالا یا بدهکار بپرسید.', 'I cannot answer that yet. Pick one of the ready questions above, or ask about sales, customers, items or who owes you.')}
        </p>
      )}

      {answer && (
        <div className="ask-answer" aria-live="polite">
          <div className="ask-answer-head">
            <div className="min-w-0">
              <h3 className="ask-answer-title">{answer.titleFa}</h3>
              <p className="ask-summary tabular-nums">{answer.summaryFa}</p>
            </div>
            {!answer.empty && (
              <button type="button" className="ask-toggle" aria-pressed={asTable} onClick={() => setAsTable((value) => !value)}>
                {asTable ? <BarChart3 className="w-4 h-4" aria-hidden="true" /> : <Table2 className="w-4 h-4" aria-hidden="true" />}
                <span>{asTable ? tr('نمودار', 'Chart') : tr('جدول', 'Table')}</span>
              </button>
            )}
          </div>
          {!answer.empty &&
            (asTable ? (
              <table className="ask-table tabular-nums">
                <thead>
                  <tr>
                    <th scope="col">{answer.chart === 'line' ? tr('روز', 'Day') : tr('عنوان', 'Name')}</th>
                    <th scope="col">{tr('مبلغ', 'Amount')}</th>
                  </tr>
                </thead>
                <tbody>
                  {answer.points.map((point) => (
                    <tr key={point.label}>
                      <th scope="row">{point.label}</th>
                      <td>{money(point.valueRial)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : answer.chart === 'line' ? (
              <LineChart answer={answer} money={money} />
            ) : (
              <BarList answer={answer} money={money} />
            ))}
          <p className="ask-basis">{tr('مبنای محاسبه:', 'Based on:')} {answer.basisFa}</p>
        </div>
      )}
    </section>
  );
}
