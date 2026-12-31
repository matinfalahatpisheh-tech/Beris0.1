// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nContext, buildI18nValue } from '../../i18n/index.tsx';
import type { HistoricalDocumentAnalysis, HistoricalDocumentRecord } from '../../types/historicalDocument.ts';

const { prepareUploadDocumentDataUrlMock } = vi.hoisted(() => ({ prepareUploadDocumentDataUrlMock: vi.fn() }));
vi.mock('../../lib/imageUpload.ts', () => ({ prepareUploadDocumentDataUrl: prepareUploadDocumentDataUrlMock }));

import { HistoricalDocumentIntakeModal } from '../HistoricalDocumentIntakeModal.tsx';

/** A stock list row; `doubt` lowers the confidence of the count and the cost, the numbers behind opening stock. */
function stockRow(rowIndex: number, doubt: boolean): HistoricalDocumentRecord {
  return {
    rowIndex, pageNumber: 1, recordType: 'product', name: `کالای ${rowIndex}`, description: '', phone: '',
    nationalOrEconomicId: '', partyType: 'unknown', sku: `S-${rowIndex}`, unit: 'عدد',
    quantity: 120, unitPriceRaw: 12500, costPriceRaw: 8500, amountRaw: null, currency: 'toman',
    unitPriceRial: 125000, costPriceRial: 85000, amountRial: null, direction: 'unknown', dateIso: '',
    referenceNumber: '', runningBalanceRaw: null, confidence: doubt ? 0.7 : 0.96,
    fieldConfidence: { name: 0.99, quantity: doubt ? 0.6 : 0.95, unitPriceRaw: 0.95, costPriceRaw: doubt ? 0.5 : 0.95, currency: 0.95 },
    warnings: [],
  };
}

function stockList(records: HistoricalDocumentRecord[]): HistoricalDocumentAnalysis {
  return {
    providerName: 'test', documentKind: 'product_catalog', title: 'موجودی اول دوره', summary: '',
    overallConfidence: 0.9, estimatedPageCount: 1, currency: 'toman', partyName: '', documentNumber: '',
    documentDateIso: '', mayBeTruncated: false, records, warnings: [],
  };
}

const json = (body: unknown) =>
  ({ ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body }) as Response;

async function openWith(records: HistoricalDocumentRecord[]) {
  prepareUploadDocumentDataUrlMock.mockResolvedValue('data:image/png;base64,QQ==');
  const staged: Array<{ rows: Array<Record<string, unknown>> }> = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/ai/historical-documents/analyze') {
      return json({ intakeId: 'hdi_1', sourceName: 'stock.png', createdAtIso: '2026-12-21T10:00:00.000Z', analysis: stockList(records) });
    }
    if (url === '/api/ai/historical-documents') return json({ documents: [] });
    if (url === '/api/onboarding/import/prepare') {
      staged.push(JSON.parse(String(init?.body)));
      return json({ batchId: 'imp_1', totalRows: records.length, readyRows: records.length, duplicateRows: 0, invalidRows: 0, previewRows: [] });
    }
    throw new Error(`Unexpected request: ${url}`);
  }));
  render(
    <I18nContext.Provider value={buildI18nValue('fa', 'toman')}>
      <HistoricalDocumentIntakeModal
        open token="t" isOffline={false} onClose={vi.fn()} onSuccess={vi.fn().mockResolvedValue(undefined)}
        onError={vi.fn()} onQueueInvoiceReview={vi.fn().mockResolvedValue(undefined)}
      />
    </I18nContext.Provider>
  );
  fireEvent.change(screen.getByLabelText('انتخاب فایل سند قدیمی'), {
    target: { files: [new File(['x'], 'stock.png', { type: 'image/png' })] },
  });
  await screen.findByText('موجودی اول دوره');
  return staged;
}

const stageButton = () => screen.getByRole('button', { name: 'آماده‌سازی ورود کالاها' }) as HTMLButtonElement;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  prepareUploadDocumentDataUrlMock.mockReset();
});

describe('opening stock read from an old paper with doubt', () => {
  it('cannot be prepared for import until the person says the doubtful rows match the paper', async () => {
    const staged = await openWith([stockRow(1, false), stockRow(2, true)]);
    expect(screen.getByText(/۱ ردیف با اطمینان کم خوانده شده است/).textContent).toContain('ردیف ۲');
    expect(stageButton().disabled).toBe(true);
    fireEvent.click(stageButton());
    expect(staged).toHaveLength(0);

    fireEvent.click(screen.getByLabelText(/ردیف‌های کم‌اطمینان را با سند مقایسه کردم/));
    expect(stageButton().disabled).toBe(false);
    fireEvent.click(stageButton());
    await waitFor(() => expect(staged).toHaveLength(1));
  });

  it('is open for import once the person has corrected every doubtful number', async () => {
    const staged = await openWith([stockRow(1, true)]);
    expect(stageButton().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('تعداد ردیف 1'), { target: { value: '100' } });
    expect(stageButton().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('بهای خرید خام ردیف 1'), { target: { value: '9000' } });
    await waitFor(() => expect(stageButton().disabled).toBe(false));
    expect(screen.queryByText(/با اطمینان کم خوانده شده است/)).toBeNull();
    fireEvent.click(stageButton());
    await waitFor(() => expect(staged).toHaveLength(1));
    expect(staged[0].rows[0]).toMatchObject({ stockQty: 100, costPriceRial: 90000 });
  });

  it('shows a few rows at a time and cannot be confirmed before every doubtful row was on screen', async () => {
    const rows = Array.from({ length: 81 }, (_, index) => stockRow(index + 1, index === 80));
    const staged = await openWith(rows);
    expect(screen.getByText('۱ تا ۴ از ۸۱')).toBeTruthy();
    expect(screen.queryByLabelText(/ردیف‌های کم‌اطمینان را با سند مقایسه کردم/)).toBeNull();
    expect(stageButton().disabled).toBe(true);
    expect(staged).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: /رفتن به ردیف کم‌اطمینان دیده‌نشده \(ردیف ۸۱\)/ }));
    expect(screen.getByText('۸۱ تا ۸۱ از ۸۱')).toBeTruthy();
    expect(stageButton().disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/ردیف‌های کم‌اطمینان را با سند مقایسه کردم/));
    fireEvent.click(stageButton());
    await waitFor(() => expect(staged).toHaveLength(1));
    // All the rows are sent, not the page on screen.
    expect(staged[0].rows).toHaveLength(81);
  });

  it('asks nothing extra when every row was read well', async () => {
    await openWith([stockRow(1, false)]);
    expect(screen.queryByText(/با اطمینان کم خوانده شده است/)).toBeNull();
    expect(stageButton().disabled).toBe(false);
  });
});
