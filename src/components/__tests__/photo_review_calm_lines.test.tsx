// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { OcrReviewItem, Party } from '../../engine/types.ts';
import { PhotoReviewView } from '../PhotoReviewView.tsx';

afterEach(cleanup);

/** A photographed invoice with as many lines as asked; the third is the one the reader was unsure of. */
function item(lines: number): OcrReviewItem {
  return {
    id: 'rev_1', businessId: 'biz_1', kind: 'invoice_photo', title: 'فاکتور', invoiceType: 'sale', partyName: 'امید', partyId: 'p1',
    issueDateIso: '2026-12-15', dueDateIso: '2026-12-15',
    lines: Array.from({ length: lines }, (_, index) => ({
      description: `کالای ${index + 1}`, qty: index + 1, unit: 'عدد', unitPriceRial: 1000, confidence: index === 2 ? 0.5 : 0.97,
    })),
    fields: [{ key: 'partyName', label: 'نام', value: 'امید', confidence: 0.97, needsReview: false }],
    status: 'pending', createdAt: '2026-12-15T09:00:00.000Z', providerName: 'test',
  } as unknown as OcrReviewItem;
}

function show(lines: number) {
  return render(
    <PhotoReviewView
      items={[item(lines)]}
      parties={[{ id: 'p1', name: 'امید', type: 'customer' } as Party]}
      onUploadPhoto={vi.fn(async () => {})}
      onResolveItem={vi.fn(async () => {})}
      onInspectTrace={vi.fn()}
    />
  );
}
const descriptions = () => (screen.getAllByLabelText('شرح کالا') as HTMLInputElement[]).map((input) => input.value);

describe('reviewing a photographed document stays one screen, however many lines it has', () => {
  it('shows one line at a time, with every line one press away', () => {
    show(12);
    expect(descriptions()).toEqual(['کالای 1']);
    const lines = within(screen.getByRole('tablist', { name: 'ردیف‌های سند' })).getAllByRole('tab');
    expect(lines).toHaveLength(12);
    expect(lines[0].getAttribute('aria-selected')).toBe('true');

    fireEvent.click(lines[4]);
    expect(descriptions()).toEqual(['کالای 5']);
    expect(lines[4].getAttribute('aria-selected')).toBe('true');
    expect(lines[0].getAttribute('aria-selected')).toBe('false');
  });

  it('marks the lines that still need a look, so none is missed behind the others', () => {
    show(12);
    const lines = within(screen.getByRole('tablist', { name: 'ردیف‌های سند' })).getAllByRole('tab');
    expect(lines[2].getAttribute('data-tone')).toBe('warning');
    expect(lines[2].getAttribute('aria-label')).toContain('نیاز به بررسی');
    expect(lines[0].getAttribute('data-tone')).toBeNull();
    expect(screen.getByText(/۱ ردیف از ۱۲ ردیف نیاز به بررسی دارد/)).toBeTruthy();
  });

  it('keeps what was typed in a line when another line is opened and it is opened again', () => {
    show(3);
    fireEvent.change(screen.getByLabelText('شرح کالا'), { target: { value: 'چای سیاه' } });
    const lines = within(screen.getByRole('tablist', { name: 'ردیف‌های سند' })).getAllByRole('tab');
    fireEvent.click(lines[1]);
    expect(descriptions()).toEqual(['کالای 2']);
    fireEvent.click(lines[0]);
    expect(descriptions()).toEqual(['چای سیاه']);
  });

  it('needs no line picker for a document with a single line', () => {
    show(1);
    expect(screen.queryByRole('tablist', { name: 'ردیف‌های سند' })).toBeNull();
    expect(descriptions()).toEqual(['کالای 1']);
  });
});
