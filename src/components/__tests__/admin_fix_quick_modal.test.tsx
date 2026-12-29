// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Party } from '../../engine/types.ts';
import { QuickActionModal } from '../ModalsAndPanels.tsx';

afterEach(cleanup);

const party = (id: string, name: string, type: 'customer' | 'supplier' = 'customer'): Party => ({
  id,
  businessId: 'b',
  name,
  type,
  phone: '',
  creditLimitRial: 0,
  createdAt: '2026-01-01',
});

const handlers = {
  onClose: () => {},
  onSubmitInvoice: vi.fn().mockResolvedValue(undefined),
  onSubmitCheck: vi.fn().mockResolvedValue(undefined),
  onSubmitExpense: vi.fn().mockResolvedValue(undefined),
  onSubmitParty: vi.fn().mockResolvedValue(undefined),
};

describe('QuickActionModal state handling', () => {
  it('keeps the party the user picked when the parties list is refetched', () => {
    const p1 = party('p1', 'اول');
    const p2 = party('p2', 'دوم');
    const { rerender } = render(
      <QuickActionModal modalType="settlement" parties={[p1, p2]} products={[]} initialPartyId="p1" {...handlers} />
    );
    const select = screen.getAllByRole('combobox')[0] as HTMLSelectElement;
    expect(select.value).toBe('p1');
    fireEvent.change(select, { target: { value: 'p2' } });
    expect(select.value).toBe('p2');
    // workspace refetch: new array identity, same content
    rerender(
      <QuickActionModal modalType="settlement" parties={[{ ...p1 }, { ...p2 }]} products={[]} initialPartyId="p1" {...handlers} />
    );
    expect((screen.getAllByRole('combobox')[0] as HTMLSelectElement).value).toBe('p2');
  });

  it('never offers a dummy product line and blocks invoice submit without a real product', () => {
    render(<QuickActionModal modalType="sale" parties={[party('p1', 'اول')]} products={[]} {...handlers} />);
    expect(screen.queryByText(/کالای نمونه/)).toBeNull();
    const submit = screen.getByText('تأیید و ثبت قطعی') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
  });

  it('shows profit and margin as unknown while a line has no product', () => {
    render(<QuickActionModal modalType="sale" parties={[party('p1', 'اول')]} products={[]} {...handlers} />);
    expect(screen.getByText('سود ناخالص برآوردی').nextElementSibling?.textContent).toBe('نامشخص');
    expect(screen.getByText('حاشیه سود (قبل ← بعد)').nextElementSibling?.textContent).toBe('نامشخص');
  });

  it('starts the check form without a fake serial or bank', () => {
    render(<QuickActionModal modalType="check" parties={[party('p1', 'اول')]} products={[]} {...handlers} />);
    const inputs = screen.getAllByRole('textbox') as HTMLInputElement[];
    const values = inputs.map((i) => i.value);
    expect(values).not.toContain('بانک ملت');
    expect(values).not.toContain('۰۰۰۰۰۱');
    expect(values.every((v) => v === '')).toBe(true);
  });

  it('requires serial and bank on submit', () => {
    render(<QuickActionModal modalType="check" parties={[party('p1', 'اول')]} products={[]} {...handlers} />);
    fireEvent.change(screen.getByPlaceholderText('4059123456789012'), { target: { value: '4059123456789012' } });
    fireEvent.click(screen.getByText('تأیید و ثبت چک'));
    expect(handlers.onSubmitCheck).not.toHaveBeenCalled();
    expect(screen.getByText('شماره سریال چک را وارد کنید.')).toBeTruthy();
  });
});
