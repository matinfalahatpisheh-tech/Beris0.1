import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { BookOpen, Lock, Printer, ShieldCheck } from 'lucide-react';
import { jalaliDateLabel } from '../engine/jalali.ts';
import { formatToman } from '../engine/money.ts';
import { toPersianDigits } from '../engine/persian.ts';
import { fetchApiJson } from '../lib/apiClient.ts';
import { ListPager, usePagedList } from './os/ListPager.tsx';

interface SharedPayload {
  businessName: string;
  tradeSegment: string;
  shareLabel: string;
  expiresAt: string;
  generatedAt: string;
  trialBalance: Array<{
    accountCode: string;
    accountName: string;
    debitTotalRial: number;
    creditTotalRial: number;
    netBalanceRial: number;
  }>;
  pnlSummary: {
    netSalesRial: number;
    cogsRial: number;
    grossProfitRial: number;
    operatingExpensesRial: number;
    operatingProfitRial: number;
  };
  balanceSheetSummary: {
    totalAssetsRial: number;
    totalLiabilitiesRial: number;
    totalEquityRial: number;
    balanced: boolean;
  };
  journalsTotal?: number;
  journalsTruncated?: boolean;
  journals: Array<{
    id: string;
    dateIso: string;
    description: string;
    isReversal: boolean;
    lines: Array<{
      accountCode: string;
      accountName: string;
      debitRial: number;
      creditRial: number;
    }>;
  }>;
}

/** Whole entries on one screenful (docs/design-tokens.md, section 14). */
const JOURNAL_PAGE_SIZE = 4;

interface SharedAccountantViewProps {
  shareToken: string;
  onExitToApp: () => void;
}

export function SharedAccountantView({ shareToken, onExitToApp }: SharedAccountantViewProps) {
  const [data, setData] = useState<SharedPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const journalPages = usePagedList(data?.journals ?? [], JOURNAL_PAGE_SIZE, 'journal');
  // On paper there is no next page to press: printing takes every entry.
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    // The browser lays the sheet out as soon as the handler returns, so the list must be whole by then.
    const start = () => flushSync(() => setPrinting(true));
    const end = () => setPrinting(false);
    window.addEventListener('beforeprint', start);
    window.addEventListener('afterprint', end);
    return () => {
      window.removeEventListener('beforeprint', start);
      window.removeEventListener('afterprint', end);
    };
  }, []);

  useEffect(() => {
    let active = true;
    fetchApiJson<SharedPayload>({ url: `/api/accountant/shared/${encodeURIComponent(shareToken)}`, token: null })
      .then((payload) => {
        if (active) setData(payload);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'لینک نامعتبر است.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [shareToken]);

  if (loading) {
    return (
      <div className="min-h-screen bg-[var(--bg-canvas)] p-6 max-w-5xl mx-auto space-y-4">
        <div className="h-16 rounded-2xl bg-black/5 dark:bg-white/5 animate-pulse" />
        <div className="h-64 rounded-2xl bg-black/5 dark:bg-white/5 animate-pulse" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-[var(--bg-canvas)] flex items-center justify-center p-4">
        <div className="soft-card max-w-md w-full p-6 text-center space-y-4">
          <Lock className="w-10 h-10 mx-auto text-[var(--status-danger)]" />
          <h1 className="text-lg font-bold">دسترسی به گزارش امکان‌پذیر نیست</h1>
          <p className="text-sm text-[var(--text-secondary)]">{error || 'لینک معتبر یافت نشد.'}</p>
          <button
            type="button"
            onClick={onExitToApp}
            className="min-h-[42px] px-5 rounded-full bg-[var(--brand-primary)] text-white text-sm font-medium cursor-pointer"
          >
            ورود به محیط اصلی بریس (Beris)
          </button>
        </div>
      </div>
    );
  }

  const sumDebit = data.trialBalance.reduce((s, r) => s + r.debitTotalRial, 0);
  const sumCredit = data.trialBalance.reduce((s, r) => s + r.creditTotalRial, 0);

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] p-4 sm:p-6">
      <div className="max-w-5xl mx-auto space-y-5">
        <header className="soft-card p-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[var(--brand-primary)] text-white flex items-center justify-center font-bold">
              <BookOpen className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-lg font-bold">
                گزارش مالی فقط‌خواندنی · {data.businessName}
              </h1>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5 tabular-nums">
                {data.shareLabel} · اعتبار تا {jalaliDateLabel(data.expiresAt)} · استخراج‌شده در{' '}
                {jalaliDateLabel(data.generatedAt)}
              </p>
            </div>
          </div>

          <div className="no-print flex items-center gap-2">
            <span className="px-3 py-1.5 rounded-full bg-[var(--brand-primary-soft)] text-[var(--brand-primary)] text-xs font-medium inline-flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5" />
              فقط‌خواندنی
            </span>
            <button
              type="button"
              onClick={() => window.print()}
              className="px-3.5 py-2 rounded-full bg-[var(--bg-surface-muted)] text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>چاپ</span>
            </button>
            <button
              type="button"
              onClick={onExitToApp}
              className="px-3.5 py-2 rounded-full bg-[var(--brand-primary)] text-white text-xs font-medium cursor-pointer"
            >
              برنامه اصلی
            </button>
          </div>
        </header>

        {/* P&L and Balance Sheet KPI Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 tabular-nums">
          <div className="soft-card p-4">
            <div className="text-xs text-[var(--text-secondary)]">فروش خالص</div>
            <div className="text-base font-bold mt-1">{formatToman(data.pnlSummary.netSalesRial)}</div>
          </div>
          <div className="soft-card p-4">
            <div className="text-xs text-[var(--text-secondary)]">سود عملیاتی</div>
            <div className="text-base font-bold mt-1 text-[var(--brand-primary)]">
              {formatToman(data.pnlSummary.operatingProfitRial)}
            </div>
          </div>
          <div className="soft-card p-4">
            <div className="text-xs text-[var(--text-secondary)]">جمع دارایی‌ها</div>
            <div className="text-base font-bold mt-1">{formatToman(data.balanceSheetSummary.totalAssetsRial)}</div>
          </div>
          <div className="soft-card p-4">
            <div className="text-xs text-[var(--text-secondary)]">وضعیت ترازنامه</div>
            <div className="text-base font-bold mt-1 text-[var(--status-success)]">
              {data.balanceSheetSummary.balanced ? 'تراز کامل ✓' : 'نیازمند بررسی'}
            </div>
          </div>
        </div>

        {/* Trial Balance */}
        <section className="soft-card p-5 overflow-x-auto space-y-3">
          <h2 className="text-sm font-bold">تراز آزمایشی حساب‌ها</h2>
          <table className="w-full text-xs sm:text-sm tabular-nums">
            <thead>
              <tr className="text-[var(--text-secondary)] text-start border-b border-[var(--border-hairline)]">
                <th className="py-2 font-medium">کد</th>
                <th className="py-2 font-medium">حساب</th>
                <th className="py-2 font-medium text-end">بدهکار</th>
                <th className="py-2 font-medium text-end">بستانکار</th>
                <th className="py-2 font-medium text-end">مانده خالص</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {data.trialBalance.map((row) => (
                <tr key={row.accountCode}>
                  <td className="py-2 text-[var(--text-secondary)]">{toPersianDigits(row.accountCode)}</td>
                  <td className="py-2 font-medium">{row.accountName}</td>
                  <td className="py-2 text-end">{formatToman(row.debitTotalRial)}</td>
                  <td className="py-2 text-end">{formatToman(row.creditTotalRial)}</td>
                  <td className="py-2 text-end font-semibold">
                    {formatToman(Math.abs(row.netBalanceRial))} {row.netBalanceRial >= 0 ? 'بد' : 'بس'}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-[var(--border-hairline)] font-bold">
                <td colSpan={2} className="py-2.5">جمع کل</td>
                <td className="py-2.5 text-end text-[var(--brand-primary)]">{formatToman(sumDebit)}</td>
                <td className="py-2.5 text-end text-[var(--brand-primary)]">{formatToman(sumCredit)}</td>
                <td className="py-2.5 text-end text-[var(--status-success)]">
                  {sumDebit === sumCredit ? '۰ (تراز ✓)' : 'نامتوازن'}
                </td>
              </tr>
            </tfoot>
          </table>
        </section>

        {/* Journal Entries */}
        <section className="space-y-3">
          <h2 className="text-sm font-bold">
            دفتر روزنامه ({toPersianDigits(data.journalsTotal ?? data.journals.length)} سند)
          </h2>
          {data.journalsTruncated && (
            <p className="text-xs text-[var(--status-warning)]">
              فقط {toPersianDigits(data.journals.length)} سند اخیر از مجموع{' '}
              {toPersianDigits(data.journalsTotal ?? data.journals.length)} سند نمایش داده می‌شود؛ تراز آزمایشی و
              خلاصه‌ها بر پایه همه اسناد محاسبه شده‌اند.
            </p>
          )}
          {(printing ? data.journals : journalPages.items).map((entry) => (
            <div key={entry.id} className="soft-card p-4 overflow-x-auto">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 mb-2 border-b border-[var(--border-hairline)] text-xs">
                <span className="font-semibold">{entry.description}</span>
                <span className="text-[var(--text-secondary)] tabular-nums">{jalaliDateLabel(entry.dateIso)}</span>
              </div>
              <table className="w-full text-xs tabular-nums">
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {entry.lines.map((line, i) => (
                    <tr key={i}>
                      <td className="py-1.5 text-[var(--text-secondary)] w-16">{toPersianDigits(line.accountCode)}</td>
                      <td className="py-1.5 font-medium">{line.accountName}</td>
                      <td className="py-1.5 text-end">{line.debitRial > 0 ? formatToman(line.debitRial) : '—'}</td>
                      <td className="py-1.5 text-end">{line.creditRial > 0 ? formatToman(line.creditRial) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
          <ListPager paged={journalPages} className="no-print" />
        </section>
      </div>
    </div>
  );
}
