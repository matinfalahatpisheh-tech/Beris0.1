// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { Party } from '../../engine/types.ts';

let permissions: string[] = [];
vi.mock('../../contexts/WorkspaceContext.tsx', async (load) => {
  const real = await load<typeof import('../../contexts/WorkspaceContext.tsx')>();
  return { ...real, useWorkspaceContext: () => ({ ...real.useWorkspaceContext(), authContext: { permissions } }) };
});

import { QuickActionModal } from '../ModalsAndPanels.tsx';

afterEach(cleanup);

const save = (modalType: 'purchase_return' | 'sale_return', held: string) => {
  permissions = [held];
  render(
    <QuickActionModal
      modalType={modalType}
      parties={[{ id: 'p1', name: 'امید', type: 'both' } as Party]}
      products={[]}
      onClose={vi.fn()}
      onSubmitInvoice={vi.fn(async () => {})}
      onSubmitCheck={vi.fn(async () => {})}
      onSubmitExpense={vi.fn(async () => {})}
      onSubmitParty={vi.fn(async () => {})}
    />
  );
  const posts = screen.queryByRole('button', { name: 'تأیید و ثبت قطعی' }) !== null;
  cleanup();
  return posts;
};

describe('who the quick form lets post a return', () => {
  it('a purchase return follows the purchase right', () => {
    expect(save('purchase_return', 'procurement.purchase_order.approve')).toBe(true);
    expect(save('purchase_return', 'sales.invoice.confirm')).toBe(false);
  });

  it('a sales return follows the sales right', () => {
    expect(save('sale_return', 'sales.invoice.confirm')).toBe(true);
    expect(save('sale_return', 'procurement.purchase_order.approve')).toBe(false);
  });
});
