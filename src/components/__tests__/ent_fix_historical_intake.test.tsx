// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nContext, buildI18nValue } from '../../i18n/index.tsx';
import type { HistoricalDocumentAnalysis } from '../../types/historicalDocument.ts';

const { prepareUploadDocumentDataUrlMock } = vi.hoisted(() => ({
  prepareUploadDocumentDataUrlMock: vi.fn(),
}));

vi.mock('../../lib/imageUpload.ts', () => ({
  prepareUploadDocumentDataUrl: prepareUploadDocumentDataUrlMock,
}));

import { HistoricalDocumentIntakeModal } from '../HistoricalDocumentIntakeModal.tsx';

function bankAnalysis(title: string): HistoricalDocumentAnalysis {
  return {
    providerName: 'gemini-test',
    documentKind: 'bank_statement',
    title,
    summary: 'گردش حساب',
    overallConfidence: 0.9,
    estimatedPageCount: 1,
    currency: 'rial',
    partyName: '',
    documentNumber: '',
    documentDateIso: '',
    records: [{
      rowIndex: 1,
      pageNumber: 1,
      recordType: 'bank_transaction',
      name: 'تأمین پزشکی پارس',
      description: 'برداشت',
      phone: '',
      nationalOrEconomicId: '',
      partyType: 'unknown',
      sku: '',
      unit: '',
      quantity: null,
      unitPriceRaw: null,
      costPriceRaw: null,
      amountRaw: 2500000,
      currency: 'rial',
      unitPriceRial: null,
      costPriceRial: null,
      amountRial: 2500000,
      direction: 'out',
      dateIso: '2024-06-10',
      referenceNumber: 'BT-1',
      runningBalanceRaw: null,
      confidence: 0.94,
      fieldConfidence: {},
      warnings: [],
    }],
    warnings: [],
  } as HistoricalDocumentAnalysis;
}

function jsonResponse(body: unknown) {
  return {
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

function setupFetch() {
  let analyzeCount = 0;
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/ai/historical-documents') return jsonResponse({ documents: [] });
    if (url === '/api/ai/historical-documents/analyze') {
      analyzeCount += 1;
      return jsonResponse({
        intakeId: `hdi_${analyzeCount}`,
        sourceName: `statement-${analyzeCount}.pdf`,
        createdAtIso: '2026-12-21T10:00:00.000Z',
        analysis: bankAnalysis(`گردش شماره ${analyzeCount}`),
      });
    }
    if (url === '/api/enterprise/treasury') {
      return jsonResponse({
        accounts: [{ id: 'bank_1', label: 'جاری', bankName: 'بانک', ibanOrNumber: 'IR1', active: true }],
      });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function Modal({ open }: { open: boolean }) {
  return (
    <I18nContext.Provider value={buildI18nValue('fa', 'toman')}>
      <HistoricalDocumentIntakeModal
        open={open}
        token="test-token"
        isOffline={false}
        onClose={vi.fn()}
        onSuccess={vi.fn().mockResolvedValue(undefined)}
        onError={vi.fn()}
        onQueueInvoiceReview={vi.fn().mockResolvedValue(undefined)}
      />
    </I18nContext.Provider>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  prepareUploadDocumentDataUrlMock.mockReset();
});

const pdf = (name: string) => new File(['x'], name, { type: 'application/pdf' });

describe('HistoricalDocumentIntakeModal fixes', () => {
  it('keeps the same input element (and focus) while typing in the reference-number field', async () => {
    prepareUploadDocumentDataUrlMock.mockResolvedValue('data:application/pdf;base64,QQ==');
    setupFetch();
    render(<Modal open />);
    fireEvent.change(screen.getByLabelText('انتخاب فایل سند قدیمی'), { target: { files: [pdf('a.pdf')] } });
    const before = (await screen.findByLabelText('شماره مرجع ردیف 1')) as HTMLInputElement;
    before.focus();
    fireEvent.change(before, { target: { value: 'BT-12' } });
    const after = screen.getByLabelText('شماره مرجع ردیف 1') as HTMLInputElement;
    expect(after.value).toBe('BT-12');
    expect(after).toBe(before);
    expect(document.activeElement).toBe(before);
  });

  it('loads the bank accounts once and does not refetch when switching between items', async () => {
    prepareUploadDocumentDataUrlMock.mockResolvedValue('data:application/pdf;base64,QQ==');
    const fetchMock = setupFetch();
    render(<Modal open />);
    fireEvent.change(screen.getByLabelText('انتخاب فایل سند قدیمی'), {
      target: { files: [pdf('a.pdf'), pdf('b.pdf')] },
    });
    await screen.findByText('گردش شماره 2');
    await screen.findByLabelText('حساب مقصد صورت‌حساب بانکی');
    fireEvent.click(screen.getByRole('button', { name: /statement-1\.pdf/ }));
    fireEvent.click(screen.getByRole('button', { name: /statement-2\.pdf/ }));
    await waitFor(() => expect(screen.getByLabelText('حساب مقصد صورت‌حساب بانکی')).toBeTruthy());
    const treasuryCalls = fetchMock.mock.calls.filter(([url]) => String(url) === '/api/enterprise/treasury');
    expect(treasuryCalls).toHaveLength(1);
  });

  it('drops analysed files (including their base64 previews) from memory when the modal closes', async () => {
    prepareUploadDocumentDataUrlMock.mockResolvedValue('data:application/pdf;base64,QQ==');
    setupFetch();
    const { rerender } = render(<Modal open />);
    fireEvent.change(screen.getByLabelText('انتخاب فایل سند قدیمی'), { target: { files: [pdf('a.pdf')] } });
    await screen.findByText('گردش شماره 1');
    rerender(<Modal open={false} />);
    rerender(<Modal open />);
    expect(await screen.findByText('هنوز سندی تحلیل نشده است')).toBeTruthy();
    expect(screen.queryByText('گردش شماره 1')).toBeNull();
  });
});
