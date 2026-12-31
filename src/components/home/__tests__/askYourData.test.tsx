// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BiAccess, BiData } from '../../../engine/biQuery';
import type { CheckRecord, InvoiceRecord, PartyBalanceSummary } from '../../../engine/types';
import { AskYourData } from '../AskYourData';

// Wednesday 25 Azar 1405; Azar began on 2026-11-22, Aban on 2026-10-23.
const TODAY = '2026-12-16';
let seq = 0;
const inv = (over: Partial<InvoiceRecord>): InvoiceRecord => {
  seq += 1;
  const total = over.grandTotalRial ?? 1_000_000;
  return {
    id: `inv${seq}`, number: `F-${seq}`, type: 'sale', status: 'confirmed', partyId: 'c1', partyName: 'فروشگاه نور',
    issueDateIso: TODAY, dueDateIso: TODAY, taxableBaseRial: total, taxTotalRial: 0, grandTotalRial: total, createdBy: 'u1',
    lines: [{ productId: 'milk', description: 'شیر', qty: 1, unit: 'عدد', unitPriceRial: total, discountRial: 0, grossRial: total, netRial: total }],
    ...over,
  } as InvoiceRecord;
};

const data: BiData = {
  asOfIso: TODAY,
  invoices: [
    inv({ id: 's1', number: 'F-101', grandTotalRial: 5_000_000, issueDateIso: '2026-12-16' }),
    inv({ id: 's2', number: 'F-102', grandTotalRial: 9_000_000, issueDateIso: '2026-12-14', partyId: 'c2', partyName: 'رستوران باران' }),
    inv({ id: 's3', number: 'F-090', grandTotalRial: 7_000_000, issueDateIso: '2026-11-10' }),
  ],
  partyBalances: [{ partyId: 'c2', partyName: 'رستوران باران', partyType: 'customer', netReceivableRial: 6_000_000 }] as PartyBalanceSummary[],
  expenses: [],
  checks: [],
  products: [],
};

const OWNER: BiAccess = { wholeBusiness: true, cost: true };

function show(props: Partial<Parameters<typeof AskYourData>[0]> = {}) {
  return render(<AskYourData data={data} access={OWNER} isEn={false} formatMoney={(rial) => `${rial} IRR`} {...props} />);
}
function ask(text: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'بپرس' }));
}
const card = () => screen.getByTestId('ask-your-data');

describe('ask your data', () => {
  afterEach(cleanup);

  it('opens calm: the question, a few ready questions and nothing else', () => {
    show();
    expect(screen.getByRole('textbox')).toBeTruthy();
    const ready = within(screen.getByRole('group', { name: 'پرسش‌های آماده' })).getAllByRole('button');
    expect(ready.length).toBeLessThanOrEqual(6);
    expect(screen.queryByRole('table')).toBeNull();
    expect(card().querySelector('.ask-answer')).toBeNull();
  });

  it('offers the ready questions this business can answer today, whatever business it is', () => {
    // These invoices carry no recorded cost, so gross profit cannot be worked out: it is not offered.
    show();
    const ready = () => within(screen.getByRole('group', { name: 'پرسش‌های آماده' })).getAllByRole('button').map((button) => button.textContent);
    expect(ready()).toContain('بهترین مشتری‌ها');
    expect(ready()).toContain('چه کسانی بدهکارند؟');
    expect(ready()).not.toContain('سود ناخالص این ماه');
    cleanup();

    // Once the cost of what was sold is recorded, the same card offers it.
    const costed = { ...data, invoices: data.invoices.map((invoice) => ({ ...invoice, cogsTotalRial: Math.round(invoice.grandTotalRial * 0.6) })) };
    show({ data: costed });
    expect(ready()).toContain('سود ناخالص این ماه');
    cleanup();

    // A business with nothing recorded yet still sees what can be asked.
    show({ data: { asOfIso: TODAY, invoices: [], partyBalances: [], expenses: [], checks: [], products: [] } });
    expect(ready().length).toBeGreaterThan(0);
  });

  it('answers with the sentence first, then the chart, and keeps the table and documents behind one disclosure', () => {
    show();
    ask('فروش این ماه در مقایسه با ماه قبل');
    const summary = card().querySelector('.ask-summary')!;
    expect(summary.textContent).toContain('۱٬۴۰۰٬۰۰۰ تومان');
    expect(summary.textContent).toContain('بیشتر');
    const chart = card().querySelector('.ask-line')!;
    const toggle = screen.getByRole('button', { name: /جدول و اسناد مبنا/ });
    expect(summary.compareDocumentPosition(chart) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(chart.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText('اسناد مبنا')).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('table')).toBeTruthy();
    expect(screen.getByText('اسناد مبنا')).toBeTruthy();
    const comparison = card().querySelector('.ask-compare')!;
    expect(comparison.textContent).toContain('ماه قبل');
    expect(comparison.textContent).toContain('۷۰۰٬۰۰۰ تومان');
    expect(comparison.textContent).toContain('۱۰۰٪');
  });

  it('says what the figure is made of without being asked', () => {
    show();
    ask('فروش این ماه');
    expect(card().querySelector('.ask-basis')!.textContent).toMatch(/قطعی.*۲ سند/);
  });

  it('lists the documents behind the figure, and opens an invoice when the page can', () => {
    const onOpenInvoice = vi.fn();
    show({ onOpenInvoice });
    ask('فروش این ماه');
    fireEvent.click(screen.getByRole('button', { name: /جدول و اسناد مبنا/ }));
    const sources = card().querySelector('.ask-sources')!;
    expect(sources.querySelectorAll('li')).toHaveLength(2);
    expect(sources.textContent).toContain('رستوران باران');
    expect(sources.textContent).toContain('۱۴۰۵/۰۹/۲۳');
    expect(sources.textContent).toContain('۹۰۰٬۰۰۰ تومان');
    expect(sources.textContent).toContain('فاکتور فروش');
    fireEvent.click(within(sources as HTMLElement).getByRole('button', { name: /F-102/ }));
    expect(onOpenInvoice).toHaveBeenCalledWith('s2');
  });

  it('lists them without links where the page cannot open a document', () => {
    show();
    ask('فروش این ماه');
    fireEvent.click(screen.getByRole('button', { name: /جدول و اسناد مبنا/ }));
    const sources = card().querySelector('.ask-sources') as HTMLElement;
    expect(within(sources).queryAllByRole('button')).toHaveLength(0);
    expect(sources.textContent).toContain('F-102');
  });

  it('draws bars for a ranking and a table with a row for each', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'بهترین مشتری‌ها' }));
    expect(card().querySelector('.ask-bars')!.querySelectorAll('li')).toHaveLength(2);
    expect(card().querySelector('.ask-line')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /جدول و اسناد مبنا/ }));
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(3);
  });

  it('closes the details again for the next question', () => {
    show();
    ask('فروش این ماه');
    fireEvent.click(screen.getByRole('button', { name: /جدول و اسناد مبنا/ }));
    expect(screen.getByRole('table')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'بهترین مشتری‌ها' }));
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('button', { name: /جدول و اسناد مبنا/ }).getAttribute('aria-expanded')).toBe('false');
  });

  it('draws cheques in and cheques out as two named charts, and leaves out the one with nothing in it', () => {
    const cheque = (id: string, direction: CheckRecord['direction'], dueDateIso: string): CheckRecord =>
      ({ id, businessId: 'b1', direction, partyId: 'c1', partyName: 'فروشگاه نور', sayadId: '1234567890123456', serialNumber: `S-${id}`, bankName: 'ملت', amountRial: 4_000_000, issueDateIso: '2026-12-01', dueDateIso, status: 'in_flow', createdAt: TODAY, updatedAt: TODAY });
    const view = show({ data: { ...data, checks: [cheque('k1', 'payable', '2026-12-18'), cheque('k2', 'receivable', '2026-12-17')] } });
    ask('چک‌های سررسید این هفته');
    expect([...card().querySelectorAll('.ask-chart-name')].map((name) => name.textContent)).toEqual(['چک‌های دریافتنی', 'چک‌های پرداختنی']);
    expect(card().querySelectorAll('.ask-line')).toHaveLength(2);

    view.rerender(<AskYourData data={{ ...data, checks: [cheque('k1', 'payable', '2026-12-18')] }} access={OWNER} isEn={false} formatMoney={String} />);
    expect([...card().querySelectorAll('.ask-chart-name')].map((name) => name.textContent)).toEqual(['چک‌های پرداختنی']);
    expect(card().querySelectorAll('.ask-line')).toHaveLength(1);
    expect(card().querySelector('.ask-summary')!.textContent).toContain('دریافتنی ۰ تومان');
  });

  it('shows a count as a count, not as money', () => {
    show();
    ask('تعداد فاکتورهای فروش این ماه');
    expect(card().querySelector('.ask-summary')!.textContent).toContain('۲');
    expect(card().querySelector('.ask-answer')!.textContent).not.toMatch(/تومان|IRR/);
  });

  it('says why it cannot answer, and offers questions it can', () => {
    show();
    ask('حقوق این ماه');
    const note = screen.getByRole('status');
    expect(note.textContent).toMatch(/پاسخ داده نمی‌شود/);
    expect(card().querySelector('.ask-answer')).toBeNull();
    const offered = within(note).getAllByRole('button');
    expect(offered.length).toBeGreaterThan(0);
    expect(offered.length).toBeLessThanOrEqual(3);
    fireEvent.click(offered[0]);
    expect(card().querySelector('.ask-answer')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('offers and answers only what the person may see', () => {
    show({ access: { wholeBusiness: false, cost: false } });
    const ready = screen.getByRole('group', { name: 'پرسش‌های آماده' });
    expect(within(ready).queryByRole('button', { name: /سود ناخالص/ })).toBeNull();
    expect(within(ready).queryByRole('button', { name: /بدهکارند/ })).toBeNull();
    ask('سود ناخالص این ماه');
    expect(screen.getByRole('status').textContent).toMatch(/دسترسی/);
    expect(card().textContent).not.toMatch(/[۰-۹]٬[۰-۹]{3} تومان/);
  });

  it('keeps the further questions behind one quiet control', () => {
    show();
    const more = screen.getByRole('button', { name: 'پرسش‌های بیشتر' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: 'ارزش موجودی انبار' })).toBeNull();
    fireEvent.click(more);
    expect(screen.getByRole('button', { name: 'ارزش موجودی انبار' })).toBeTruthy();
  });

  it('speaks English in its own controls when the app does', () => {
    show({ isEn: true });
    expect(screen.getByRole('button', { name: 'Ask' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Top customers' }));
    expect(card().querySelector('.ask-bars')!.textContent).toContain('12000000 IRR');
    fireEvent.click(screen.getByRole('button', { name: /Table and source documents/ }));
    expect(screen.getByText('Source documents')).toBeTruthy();
  });
});
