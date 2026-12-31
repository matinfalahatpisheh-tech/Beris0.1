/**
 * The calm home: a greeting, what needs a decision, the money pulse, and the latest insight and activity.
 * Everything else the detailed home shows stays one click away (progressive disclosure).
 */
import { CheckCircle2, ChevronLeft, Lightbulb, Plus, TrendingDown, TrendingUp } from 'lucide-react';
import { useMemo } from 'react';
import type { BiAccess, BiData } from '../../engine/biQuery.ts';
import { jalaliDateLabel } from '../../engine/jalali.ts';
import { toPersianDigits } from '../../engine/persian.ts';
import type { InvoiceRecord } from '../../engine/types.ts';
import type {
  BusinessActivityItem,
  HomeKpiItem,
  HomePriorityItem,
  IntelligenceInsightItem,
} from '../../services/homeAggregation.ts';
import type { PartyBalanceSummary } from '../../engine/types.ts';
import { AskYourData } from './AskYourData.tsx';
import { dailyNetSales, pickAttention, sparklinePath, trendPct } from './calmHomeModel.ts';
import './calmHome.css';

const PULSE_DAYS = 14;
const SPARK_W = 300;
const SPARK_H = 96;

interface CalmHomeProps {
  greeting: string;
  dateLabel: string;
  roleLabel: string;
  asOfIso: string;
  isEn: boolean;
  priorities: HomePriorityItem[];
  kpis: HomeKpiItem[];
  insights: IntelligenceInsightItem[];
  activities: BusinessActivityItem[];
  invoices: InvoiceRecord[];
  partyBalances: PartyBalanceSummary[];
  /** The wider snapshot "ask your data" reads; without it only sales questions can be answered. */
  biData?: BiData;
  /** What the signed-in person may see; anything not stated is closed. */
  biAccess?: Partial<BiAccess>;
  onOpenInvoice?: (invoiceId: string) => void;
  formatMoney: (rial: number) => string;
  onOpenTarget: (pillar: HomePriorityItem['target']['pillar'], subTarget?: string) => void;
  onOpenAllAttention: () => void;
  onScan: () => void;
  onInspectKpi: (kpi: HomeKpiItem) => void;
  onInspectInsight: (insight: IntelligenceInsightItem) => void;
}

export function CalmHome({
  greeting,
  dateLabel,
  roleLabel,
  asOfIso,
  isEn,
  priorities,
  kpis,
  insights,
  activities,
  invoices,
  partyBalances,
  biData: widerBiData,
  biAccess,
  onOpenInvoice,
  formatMoney,
  onOpenTarget,
  onOpenAllAttention,
  onScan,
  onInspectKpi,
  onInspectInsight,
}: CalmHomeProps) {
  const tr = (fa: string, en: string) => (isEn ? en : fa);
  const num = (value: number) => (isEn ? String(value) : toPersianDigits(value));

  const attention = useMemo(() => pickAttention(priorities), [priorities]);
  const openCount = attention.shown.length + attention.moreCount;

  // Two figures only: the role's first two money figures, or its first two figures when it has no money ones.
  const figures = useMemo(() => {
    const money = kpis.filter((kpi) => kpi.valueType === 'money_rial');
    return (money.length >= 2 ? money : kpis).slice(0, 2);
  }, [kpis]);

  const series = useMemo(() => dailyNetSales(invoices, asOfIso, PULSE_DAYS), [invoices, asOfIso]);
  const line = useMemo(() => sparklinePath(series, SPARK_W, SPARK_H), [series]);
  const trend = useMemo(() => trendPct(series), [series]);

  const biData = useMemo(() => widerBiData ?? { invoices, partyBalances, asOfIso }, [widerBiData, invoices, partyBalances, asOfIso]);
  const insight = insights[0];
  const recent = activities.slice(0, 3);

  const summary =
    openCount > 0
      ? tr(`${num(openCount)} مورد نیازمند تصمیم امروز`, `${openCount} item(s) need a decision today`)
      : tr('امروز مورد بازی برای تصمیم ندارید', 'Nothing is waiting for a decision today');

  return (
    <section className="calm-home" data-testid="calm-home" aria-label={tr('خانه', 'Home')}>
      <header className="calm-head">
        <div className="min-w-0">
          <h1 className="calm-title">{greeting}</h1>
          <p className="calm-sub tabular-nums">
            {dateLabel} · {roleLabel}
          </p>
        </div>
        <div className="calm-head-side">
          <span className="calm-summary">{summary}</span>
          <button type="button" className="calm-btn" onClick={onScan}>
            <Plus className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
            <span>{tr('اسکن فاکتور', 'Scan an invoice')}</span>
          </button>
        </div>
      </header>

      <div className="calm-grid">
        <section className="calm-card" aria-labelledby="calm-attention-title">
          <div className="calm-card-head">
            <h2 id="calm-attention-title" className="calm-card-title">
              {tr('نیازمند توجه', 'Needs attention')}
            </h2>
            {openCount > 0 && <span className="calm-chip tabular-nums">{tr(`${num(openCount)} مورد`, `${openCount}`)}</span>}
          </div>
          {attention.shown.length === 0 ? (
            <p className="calm-empty">
              <CheckCircle2 className="w-4 h-4 text-[var(--status-success)]" aria-hidden="true" />
              {tr('همه‌چیز رسیدگی شده است.', 'Everything is taken care of.')}
            </p>
          ) : (
            <div className="calm-rows">
              {attention.shown.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="calm-row"
                  title={isEn ? item.reasonEn : item.reasonFa}
                  onClick={() => onOpenTarget(item.target.pillar, item.target.subTarget)}
                >
                  <span className={`calm-dot is-${item.severity}`} aria-hidden="true" />
                  <span className="calm-row-text">{isEn ? item.titleEn : item.titleFa}</span>
                  <span className="calm-row-cta">{tr('بررسی', 'Review')}</span>
                  <ChevronLeft className="calm-row-chevron" strokeWidth={1.75} aria-hidden="true" />
                </button>
              ))}
            </div>
          )}
          {attention.moreCount > 0 && (
            <button type="button" className="calm-more" onClick={onOpenAllAttention}>
              {tr(`${num(attention.moreCount)} مورد دیگر در مرکز کار`, `${attention.moreCount} more in the work centre`)}
            </button>
          )}
        </section>

        <section className="calm-card" aria-labelledby="calm-pulse-title">
          <div className="calm-card-head">
            <h2 id="calm-pulse-title" className="calm-card-title">
              {tr('نبض مالی و نقدینگی', 'Money pulse')}
            </h2>
            {trend !== null && (
              <span className={`calm-chip tabular-nums ${trend >= 0 ? 'is-up' : 'is-down'}`} dir="ltr">
                {trend >= 0 ? <TrendingUp className="w-3.5 h-3.5" aria-hidden="true" /> : <TrendingDown className="w-3.5 h-3.5" aria-hidden="true" />}
                {`${trend >= 0 ? '+' : '−'}${num(Math.abs(trend))}٪`}
              </span>
            )}
          </div>
          <div className="calm-pulse">
            <div className="calm-figures">
              {figures.length === 0 && <p className="calm-empty">{tr('هنوز عددی برای نمایش نیست.', 'No figures yet.')}</p>}
              {figures.map((kpi) => (
                <button
                  key={kpi.id}
                  type="button"
                  className="calm-figure"
                  onClick={() => onInspectKpi(kpi)}
                  aria-label={tr(`${kpi.labelFa}: جزئیات و منبع عدد`, `${kpi.labelEn}: details and source`)}
                >
                  <span
                    className={`calm-figure-value tabular-nums ${
                      kpi.value === null ? 'is-muted' : kpi.tone === 'danger' ? 'is-danger' : ''
                    }`}
                  >
                    {/* As the detailed figures do: English money goes through the business's own unit. */}
                    {kpi.value === null
                      ? tr('بدون داده', 'No data')
                      : isEn
                        ? kpi.valueType === 'money_rial'
                          ? formatMoney(kpi.value)
                          : kpi.formattedEn
                        : kpi.formattedFa}
                  </span>
                  <span className="calm-figure-label">{isEn ? kpi.labelEn : kpi.labelFa}</span>
                </button>
              ))}
            </div>
            <div>
              {line ? (
                <>
                  <svg className="calm-spark" viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} preserveAspectRatio="none" role="img" aria-label={tr(`روند فروش ${num(PULSE_DAYS)} روز اخیر`, `Sales over the last ${PULSE_DAYS} days`)}>
                    <path className="calm-spark-area" d={`${line} L${SPARK_W} ${SPARK_H} L0 ${SPARK_H} Z`} />
                    <path className="calm-spark-line" d={line} />
                  </svg>
                  <p className="calm-spark-note">{tr(`فروش ${num(PULSE_DAYS)} روز اخیر`, `Sales, last ${PULSE_DAYS} days`)}</p>
                </>
              ) : (
                <p className="calm-spark-empty">
                  {tr(`در ${num(PULSE_DAYS)} روز اخیر فروش ثبت‌شده‌ای نیست تا روند رسم شود.`, `No posted sales in the last ${PULSE_DAYS} days to chart.`)}
                </p>
              )}
            </div>
          </div>
        </section>
      </div>

      <section className="calm-card" aria-labelledby="calm-insight-title">
        <div className="calm-card-head">
          <h2 id="calm-insight-title" className="calm-card-title">
            {tr('بینش و آخرین فعالیت', 'Insight and latest activity')}
          </h2>
        </div>
        {insight ? (
          <button type="button" className="calm-insight" onClick={() => onInspectInsight(insight)}>
            <Lightbulb className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
            <span className="min-w-0">{isEn ? insight.observationEn : insight.observationFa}</span>
          </button>
        ) : (
          <p className="calm-empty">{tr('هنوز بینشی برای نمایش نیست.', 'No insight yet.')}</p>
        )}
        {recent.length > 0 && (
          <div className="calm-timeline">
            {recent.map((event) => (
              <p key={event.id} className="calm-event">
                <span>{event.titleFa}</span>
                <span className="calm-event-meta tabular-nums">
                  · {event.actorName} · {isEn ? event.timestampIso.slice(0, 10) : jalaliDateLabel(event.timestampIso.slice(0, 10))}
                </span>
              </p>
            ))}
          </div>
        )}
      </section>

      <AskYourData data={biData} access={biAccess} isEn={isEn} formatMoney={formatMoney} onOpenInvoice={onOpenInvoice} />
    </section>
  );
}
