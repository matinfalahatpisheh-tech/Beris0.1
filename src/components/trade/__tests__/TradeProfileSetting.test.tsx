// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TradeProfileSetting } from '../TradeProfileSetting.tsx';

afterEach(cleanup);

function renderSetting(settings: Parameters<typeof TradeProfileSetting>[0]['settings'] = {}, canEdit = true) {
  const onSave = vi.fn(async () => {});
  render(<TradeProfileSetting settings={settings} canEdit={canEdit} onSave={onSave} />);
  return onSave;
}

describe('TradeProfileSetting', () => {
  it('shows a business from before trades as goods, with no trade chosen', () => {
    renderSetting({ enabledModules: ['hr_payroll'] });
    expect(screen.getByText('هنوز انتخاب نشده')).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'کالا و انبار' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('switch', { name: 'کارکنان و حقوق' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('switch', { name: 'خدمات' }).getAttribute('aria-checked')).toBe('false');
  });

  it('finds a trade by search, previews what it switches on, and saves only on confirm', async () => {
    const onSave = renderSetting({ enabledModules: ['hr_payroll'] });
    fireEvent.click(screen.getByRole('button', { name: 'انتخاب صنف' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'جست‌وجوی صنف' }), { target: { value: 'مشاوره' } });

    const list = screen.getByRole('list', { name: 'صنف‌ها' });
    expect(within(list).getAllByRole('button')).toHaveLength(1);
    fireEvent.click(within(list).getByRole('button', { name: /مشاوره، حسابداری و وکالت/ }));

    expect(onSave).not.toHaveBeenCalled();
    const preview = screen.getByTestId('trade-preview');
    expect(within(preview).getByText('خدمات')).toBeTruthy();
    expect(within(preview).getByText('کارکنان و حقوق')).toBeTruthy();
    // Goods goes away for this trade, and the screen says nothing is deleted.
    expect(within(preview).getByText(/کالا و انبار/)).toBeTruthy();
    expect(within(preview).getByText(/چیزی پاک نمی‌شود/)).toBeTruthy();

    fireEvent.click(within(preview).getByRole('button', { name: 'همین صنف' }));
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith({
        trade: { id: 'consulting', withoutGoods: true },
        enabledModules: ['services', 'hr_payroll'],
      })
    );
  });

  it('says so when no trade matches, and offers the general one', () => {
    renderSetting();
    fireEvent.click(screen.getByRole('button', { name: 'انتخاب صنف' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'جست‌وجوی صنف' }), { target: { value: 'qqqzzz' } });
    expect(screen.getByText(/صنفی با این نام پیدا نشد/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /صنف من در فهرست نیست/ })).toBeTruthy();
  });

  it('switches one capability and says what came with it', async () => {
    const onSave = renderSetting({ trade: { id: 'consulting', withoutGoods: true }, enabledModules: ['services'] });
    expect(screen.getByText('مشاوره، حسابداری و وکالت')).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: 'تولید' }));
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith({
        trade: { id: 'consulting', withoutGoods: false },
        enabledModules: ['services', 'production'],
      })
    );
    expect(screen.getByRole('status').textContent).toContain('کالا و انبار');
  });

  it('will not switch off the last way the business earns', () => {
    const onSave = renderSetting({});
    fireEvent.click(screen.getByRole('switch', { name: 'کالا و انبار' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toContain('دست‌کم یکی');
  });

  it('marks capabilities that are still being built', () => {
    renderSetting();
    const row = screen.getByRole('switch', { name: 'تولید' }).closest('li');
    expect(row?.textContent).toContain('در دست ساخت');
    const ready = screen.getByRole('switch', { name: 'کالا و انبار' }).closest('li');
    expect(ready?.textContent).not.toContain('در دست ساخت');
    const services = screen.getByRole('switch', { name: 'خدمات' }).closest('li');
    expect(services?.textContent).not.toContain('در دست ساخت');
  });

  it('only shows the choices to people who may not change them', () => {
    renderSetting({ trade: { id: 'restaurant' }, enabledModules: ['production'] }, false);
    expect(screen.queryByRole('button', { name: 'تغییر صنف' })).toBeNull();
    expect((screen.getByRole('switch', { name: 'تولید' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('tells the person when saving fails and keeps what was there', async () => {
    const onSave = vi.fn(async () => {
      throw new Error('boom');
    });
    render(<TradeProfileSetting settings={{}} canEdit onSave={onSave} />);
    fireEvent.click(screen.getByRole('switch', { name: 'خدمات' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('ذخیره نشد'));
    expect(screen.getByRole('switch', { name: 'خدمات' }).getAttribute('aria-checked')).toBe('false');
  });
});
