// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Party } from '../../engine/types.ts';
import { type CheckPrefill, QuickActionModal } from '../ModalsAndPanels.tsx';

afterEach(cleanup);

const party = (id: string, name: string): Party => ({
  id, businessId: 'b', name, type: 'customer', phone: '', creditLimitRial: 0, createdAt: '2026-01-01',
});
const parties = [party('p1', 'اول'), party('p2', 'دوم')];

/** A cheque read well: every part confident, the party found. */
const readWell: CheckPrefill = {
  partyId: 'p2', partyName: 'دوم', partyConfidence: 0.95,
  sayadId: '4059123456789012', sayadConfidence: 0.95,
  serialNumber: '876543', bankName: 'ملت',
  amountRial: 50_000_000, amountConfidence: 0.95,
  dueDateIso: '2020-03-01', dateConfidence: 0.95,
  missingFields: [],
};

function open(prefill: CheckPrefill) {
  const onSubmitCheck = vi.fn().mockResolvedValue(undefined);
  render(
    <QuickActionModal
      modalType="check"
      parties={parties}
      products={[]}
      initialPartyId={prefill.partyId || undefined}
      prefillCheck={prefill}
      onClose={() => {}}
      onSubmitInvoice={vi.fn()}
      onSubmitCheck={onSubmitCheck}
      onSubmitExpense={vi.fn()}
      onSubmitParty={vi.fn()}
    />
  );
  return onSubmitCheck;
}

const submit = () => fireEvent.click(screen.getByRole('button', { name: 'تأیید و ثبت چک' }));
const amountBox = () => screen.getByLabelText('مبلغ (تومان)') as HTMLInputElement;

describe('the cheque form filled from a photo', () => {
  it('keeps a due date that has already passed, instead of turning it into today', async () => {
    const onSubmitCheck = open(readWell);
    await waitFor(() => expect(amountBox().value).toBe('5000000'));
    submit();
    await waitFor(() => expect(onSubmitCheck).toHaveBeenCalledTimes(1));
    expect(onSubmitCheck.mock.calls[0][0]).toMatchObject({ partyId: 'p2', amountRial: 50_000_000, dueDateIso: '2020-03-01' });
  });

  it('leaves the party empty when the name on the cheque matched nobody, and will not post without one', async () => {
    const onSubmitCheck = open({ ...readWell, partyId: '', partyName: 'حسین ناشناس' });
    await waitFor(() => expect(amountBox().value).toBe('5000000'));
    const partySelect = screen.getByLabelText('صادرکننده چک (مشتری)') as HTMLSelectElement;
    expect(partySelect.value).toBe('');
    expect(screen.getByText(/«حسین ناشناس» در طرف‌حساب‌های شما پیدا نشد/)).toBeTruthy();
    submit();
    expect(await screen.findByText('صادرکننده چک را انتخاب کنید.')).toBeTruthy();
    expect(onSubmitCheck).not.toHaveBeenCalled();

    fireEvent.change(partySelect, { target: { value: 'p1' } });
    submit();
    await waitFor(() => expect(onSubmitCheck).toHaveBeenCalledTimes(1));
    expect(onSubmitCheck.mock.calls[0][0]).toMatchObject({ partyId: 'p1' });
  });

  it('does not invent a due date or an amount that the photo did not give', async () => {
    const onSubmitCheck = open({ ...readWell, dueDateIso: '', dateConfidence: 0, amountRial: 0, missingFields: ['dueDateIso'] });
    // An amount nobody read is an empty field, not a zero to type over.
    await waitFor(() => expect(amountBox().value).toBe(''));
    submit();
    expect(await screen.findByText('مبلغ چک را وارد کنید.')).toBeTruthy();
    fireEvent.change(amountBox(), { target: { value: '5000000' } });
    submit();
    expect(await screen.findByText(/تاریخ سررسید چک خوانده نشد/)).toBeTruthy();
    expect(onSubmitCheck).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('تاریخ سررسید چک'), { target: { value: '2027-02-01' } });
    submit();
    await waitFor(() => expect(onSubmitCheck).toHaveBeenCalledTimes(1));
    expect(onSubmitCheck.mock.calls[0][0]).toMatchObject({ amountRial: 50_000_000, dueDateIso: '2027-02-01' });
  });

  it('will not post a part read with doubt until the person corrects it or says it matches the cheque', async () => {
    const onSubmitCheck = open({ ...readWell, amountConfidence: 0.6, sayadConfidence: 0.5 });
    await waitFor(() => expect(amountBox().value).toBe('5000000'));
    expect(screen.getByText(/با اطمینان کم خوانده شده/).textContent).toMatch(/شناسه صیاد.*مبلغ|مبلغ.*شناسه صیاد/);
    submit();
    expect(await screen.findByText(/با عکس چک مقایسه کنید/)).toBeTruthy();
    expect(onSubmitCheck).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText(/با عکس چک مقایسه کردم/));
    submit();
    await waitFor(() => expect(onSubmitCheck).toHaveBeenCalledTimes(1));
  });

  it('counts a corrected part as checked', async () => {
    const onSubmitCheck = open({ ...readWell, amountConfidence: 0.6 });
    await waitFor(() => expect(amountBox().value).toBe('5000000'));
    fireEvent.change(amountBox(), { target: { value: '5500000' } });
    await waitFor(() => expect(screen.queryByText(/با اطمینان کم خوانده شده/)).toBeNull());
    submit();
    await waitFor(() => expect(onSubmitCheck).toHaveBeenCalledTimes(1));
    expect(onSubmitCheck.mock.calls[0][0]).toMatchObject({ amountRial: 55_000_000 });
  });
});
