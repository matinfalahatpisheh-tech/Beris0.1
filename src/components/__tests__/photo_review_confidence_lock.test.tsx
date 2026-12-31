// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { OcrReviewItem, Party } from '../../engine/types.ts';
import { PhotoReviewView } from '../PhotoReviewView.tsx';

afterEach(cleanup);

const customer = (id: string, name: string) => ({ id, businessId: 'biz_1', name, type: 'customer' }) as Party;

function photo(over: Partial<OcrReviewItem>): OcrReviewItem {
  return {
    id: 'rev_1', businessId: 'biz_1', kind: 'invoice_photo', title: 'فاکتور اول', invoiceType: 'sale',
    partyName: 'امید', partyId: 'p1', issueDateIso: '2026-12-15', dueDateIso: '2026-12-15',
    lines: [{ description: 'چای', qty: 2, unit: 'بسته', unitPriceRial: 1_000_000, confidence: 0.97 }],
    fields: [
      { key: 'partyName', label: 'نام', value: 'امید', confidence: 0.97, needsReview: false },
      { key: 'issueDateIso', label: 'تاریخ', value: '2026-12-15', confidence: 0.97, needsReview: false },
    ],
    status: 'pending', createdAt: '2026-12-15T09:00:00.000Z', providerName: 'test',
    ...over,
  } as OcrReviewItem;
}

function show(items: OcrReviewItem[]) {
  const onResolveItem = vi.fn(async () => {});
  render(
    <PhotoReviewView
      items={items}
      parties={[customer('p1', 'امید'), customer('p2', 'سارا')]}
      onUploadPhoto={vi.fn(async () => {})}
      onResolveItem={onResolveItem}
      onInspectTrace={vi.fn()}
    />
  );
  return onResolveItem;
}

const approveButton = () => screen.getByRole('button', { name: 'تأیید و ثبت فاکتور' }) as HTMLButtonElement;

describe('the confidence lock on a photographed invoice', () => {
  it('stays closed when a doubtful document is only opened from the queue', async () => {
    const doubtful = photo({
      id: 'rev_2', title: 'فاکتور دوم',
      lines: [{ description: 'چای', qty: 2, unit: 'بسته', unitPriceRial: 1_000_000, confidence: 0.6 }],
    });
    show([photo({}), doubtful]);
    fireEvent.click(screen.getByRole('button', { name: /فاکتور دوم/ }));
    expect(screen.getByText(/قفل اطمینان/)).toBeTruthy();
    expect(approveButton().disabled).toBe(true);

    // Correcting the doubtful row is a review of it.
    fireEvent.change(screen.getByLabelText('فی واحد (تومان)'), { target: { value: '110000' } });
    await waitFor(() => expect(approveButton().disabled).toBe(false));
  });

  it('does not pick a customer when the name on the paper matched nobody', async () => {
    const onResolveItem = show([photo({ partyName: 'فروشگاه ناشناس', partyId: undefined })]);
    const partySelect = screen.getAllByRole('combobox')[0] as HTMLSelectElement;
    expect(partySelect.value).toBe('');
    expect(screen.getByText(/«فروشگاه ناشناس» در طرف‌حساب‌های شما پیدا نشد/)).toBeTruthy();
    expect(approveButton().disabled).toBe(true);

    fireEvent.change(partySelect, { target: { value: 'p2' } });
    await waitFor(() => expect(approveButton().disabled).toBe(false));
    fireEvent.click(approveButton());
    await waitFor(() =>
      expect(onResolveItem).toHaveBeenCalledWith('rev_1', 'approve', expect.objectContaining({ editedPartyId: 'p2' }))
    );
  });
});
