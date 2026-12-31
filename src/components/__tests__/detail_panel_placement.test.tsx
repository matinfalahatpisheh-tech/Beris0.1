// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InvoiceRecord } from '../../engine/types.ts';
import { DetailPanel } from '../ModalsAndPanels.tsx';

const invoice = {
  id: 'inv_1', number: 'F-1', type: 'sale', status: 'confirmed', partyId: 'p_1', partyName: 'فروشگاه امید',
  issueDateIso: '2026-12-16', dueDateIso: '2026-12-16', taxableBaseRial: 1_000_000, taxTotalRial: 0, grandTotalRial: 1_000_000, paidTotalRial: 0, remainingCreditRial: 1_000_000,
  createdBy: 'u1', lines: [],
} as unknown as InvoiceRecord;

/**
 * The panel is drawn outside the page's layout, after the whole page. Taken out of `fixed` on a wide screen it
 * falls below the last screenful, so a person who opens an invoice at 1280px sees nothing happen.
 */
describe('the detail panel', () => {
  afterEach(cleanup);

  it('stays pinned to the edge of the window at every width, with a backdrop to close it', () => {
    const { container } = render(
      <DetailPanel
        item={{ kind: 'invoice', invoice }}
        parties={[]}
        checks={[]}
        onClose={vi.fn()}
        onChangeCheckStatus={vi.fn(async () => {})}
        onSendReminder={vi.fn(async () => {})}
        onConfirmDraft={vi.fn(async () => {})}
        onReverseInvoice={vi.fn(async () => {})}
      />
    );
    const panel = screen.getByLabelText('جزئیات انتخاب‌شده');
    const classes = panel.className.split(/\s+/);
    expect(classes).toContain('fixed');
    expect(classes.filter((name) => /(^|:)(static|relative|sticky)$/.test(name))).toEqual([]);
    const backdrop = container.querySelector('.scrim-blur')!;
    expect(backdrop.className.split(/\s+/).filter((name) => /(^|:)hidden$/.test(name))).toEqual([]);
  });

  it('is not pulled back into the page by the glass surface it wears', () => {
    // The glass surface positions itself for its top highlight; written outside a layer, that rule beats the
    // `fixed` utility. A browser showed the panel 1,800px down the page until the surface said this.
    const css = readFileSync(join(process.cwd(), 'src/index.css'), 'utf8');
    expect(css).toMatch(/\.mac-glass-window\.fixed\s*\{\s*position:\s*fixed;?\s*\}/);
  });
});
