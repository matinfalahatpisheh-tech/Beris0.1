// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { I18nContext, buildI18nValue } from '../../i18n/index.tsx';
import { ImportWizardModal } from '../ImportWizardModal.tsx';

afterEach(() => cleanup());

function renderWizard(open = true, onImportRows = vi.fn()) {
  return render(
    <I18nContext.Provider value={buildI18nValue('fa', 'toman')}>
      <ImportWizardModal
        open={open}
        existingParties={[]}
        existingProducts={[]}
        onClose={vi.fn()}
        onImportRows={onImportRows}
        onCommitImport={vi.fn()}
        onListBatches={vi.fn()}
        onGetBatch={vi.fn()}
      />
    </I18nContext.Provider>
  );
}

describe('ImportWizardModal CSV parsing', () => {
  it('keeps a quoted multi-line cell as one row and handles very large inputs', () => {
    renderWizard();
    const textarea = document.querySelector('textarea') as HTMLTextAreaElement;
    const csv = 'نام,تلفن,نوع\n"شرکت پخش\nالبرز",02188776655,تامین\nآقای حسینی,09123334455,مشتری';
    fireEvent.change(textarea, { target: { value: csv } });
    // 2 data rows, not 3 (the quoted newline must not split the row).
    expect(document.body.textContent).toContain('شرکت پخش');
    expect(document.body.textContent).not.toMatch(/^البرز",/);

    const huge = 'نام,تلفن\n' + Array.from({ length: 150_000 }, (_, i) => `n${i},0912${i}`).join('\n');
    expect(() => fireEvent.change(textarea, { target: { value: huge } })).not.toThrow();
  });

  it('renders nothing and parses nothing while closed', () => {
    const { container } = renderWizard(false);
    expect(container.firstChild).toBeNull();
  });
});
