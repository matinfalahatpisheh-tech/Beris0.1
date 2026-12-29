// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { OcrReviewItem, Party } from '../../engine/types.ts';
import { PhotoReviewView } from '../PhotoReviewView.tsx';

afterEach(cleanup);

describe('photo review', () => {
  it('offers no button that claims to confirm fields but confirms nothing', () => {
    const item = {
      id: 'rev_1', businessId: 'biz_1', kind: 'invoice_photo', title: 'فاکتور', invoiceType: 'sale', partyName: 'امید', partyId: 'p1',
      issueDateIso: '2026-12-15', dueDateIso: '2026-12-15',
      lines: [{ description: 'چای', qty: 1, unit: 'بسته', unitPriceRial: 1000, confidence: 0.5 }],
      fields: [
        { key: 'partyName', label: 'نام', value: 'امید', confidence: 0.97, needsReview: false },
        { key: 'line_0', label: 'ردیف ۱', value: '1', confidence: 0.5, needsReview: true },
      ],
      status: 'pending', createdAt: '2026-12-15T09:00:00.000Z', providerName: 'test',
    } as unknown as OcrReviewItem;
    render(
      <PhotoReviewView
        items={[item]}
        parties={[{ id: 'p1', name: 'امید', type: 'customer' } as Party]}
        onUploadPhoto={vi.fn(async () => {})}
        onResolveItem={vi.fn(async () => {})}
        onInspectTrace={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: /موارد مطمئن/ })).toBeNull();
    expect(screen.getByText(/۱ فیلد با اطمینان خوانده شده/)).toBeTruthy();
  });
});
