// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '../../../engine/types.ts';
import { parseTomanInput, ServicesView } from '../ServicesView.tsx';

afterEach(cleanup);

const service = (over: Partial<Product>): Product => ({
  id: 'srv_1',
  businessId: 'biz',
  kind: 'service',
  sku: '',
  name: 'تعویض روغن',
  unit: 'مورد',
  unitPriceRial: 2_500_000,
  costPriceRial: 0,
  stockQty: 0,
  minStockThreshold: 0,
  ...over,
} as Product);

function renderView(services: Product[] = [], over: Partial<Parameters<typeof ServicesView>[0]> = {}) {
  const onCreate = vi.fn(async () => {});
  const onUpdate = vi.fn(async () => {});
  render(<ServicesView services={services} canEdit onCreate={onCreate} onUpdate={onUpdate} {...over} />);
  return { onCreate, onUpdate };
}

describe('parseTomanInput', () => {
  it('reads Persian and Latin digits with separators', () => {
    expect(parseTomanInput('۲۵۰٬۰۰۰')).toBe(250000);
    expect(parseTomanInput('250,000')).toBe(250000);
    expect(parseTomanInput(' ۱۲ ۰۰۰ ')).toBe(12000);
  });

  it('reads an empty field as zero and refuses anything that is not a whole amount', () => {
    expect(parseTomanInput('')).toBe(0);
    expect(parseTomanInput('۱۲.۵')).toBeNull();
    expect(parseTomanInput('abc')).toBeNull();
    expect(parseTomanInput('-5')).toBeNull();
  });
});

describe('ServicesView', () => {
  it('teaches what to do when there is no service yet', () => {
    renderView();
    expect(screen.getByText(/هنوز خدمتی تعریف نشده/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'خدمت جدید' }).length).toBeGreaterThan(0);
  });

  it('lists each service with its rate in toman', () => {
    renderView([service({}), service({ id: 'srv_2', name: 'مشاورهٔ یک‌ساعته', unit: 'ساعت', unitPriceRial: 8_000_000, sku: 'C-1' })]);
    const list = screen.getByRole('list', { name: 'خدمات' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('تعویض روغن');
    expect(rows[0].textContent).toContain('۲۵۰٬۰۰۰');
    expect(rows[1].textContent).toContain('ساعت');
    expect(rows[1].textContent).toContain('C-1');
  });

  it('adds a service with no stock and no cost', async () => {
    const { onCreate } = renderView();
    fireEvent.click(screen.getAllByRole('button', { name: 'خدمت جدید' })[0]);
    fireEvent.change(screen.getByLabelText('نام خدمت'), { target: { value: '  ویزیت در محل ' } });
    fireEvent.change(screen.getByLabelText('نرخ (تومان)'), { target: { value: '۴۵۰٬۰۰۰' } });
    fireEvent.click(screen.getByRole('radio', { name: 'ساعت' }));
    fireEvent.click(screen.getByRole('button', { name: 'افزودن خدمت' }));
    await waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith({
        kind: 'service',
        name: 'ویزیت در محل',
        sku: '',
        unit: 'ساعت',
        unitPriceRial: 4_500_000,
        costPriceRial: 0,
        stockQty: 0,
        minStockThreshold: 0,
      })
    );
    await waitFor(() => expect(screen.queryByLabelText('نام خدمت')).toBeNull());
  });

  it('does not save a service without a name or with a rate that is not a whole amount', () => {
    const { onCreate } = renderView();
    fireEvent.click(screen.getAllByRole('button', { name: 'خدمت جدید' })[0]);
    const save = screen.getByRole('button', { name: 'افزودن خدمت' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('نام خدمت'), { target: { value: 'ویزیت' } });
    expect(save.disabled).toBe(false);
    fireEvent.change(screen.getByLabelText('نرخ (تومان)'), { target: { value: '۱۲.۵' } });
    expect(save.disabled).toBe(true);
    expect(screen.getByText(/مبلغ را به تومان و بدون اعشار/)).toBeTruthy();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('opens a service for editing with its values and saves the change', async () => {
    const existing = service({ sku: 'S-9' });
    const { onUpdate } = renderView([existing]);
    fireEvent.click(screen.getByRole('button', { name: /ویرایش تعویض روغن/ }));
    expect((screen.getByLabelText('نام خدمت') as HTMLInputElement).value).toBe('تعویض روغن');
    expect((screen.getByLabelText('نرخ (تومان)') as HTMLInputElement).value).toBe('۲۵۰٬۰۰۰');
    fireEvent.change(screen.getByLabelText('نرخ (تومان)'), { target: { value: '۳۰۰۰۰۰' } });
    fireEvent.click(screen.getByRole('button', { name: 'ذخیرهٔ تغییر' }));
    await waitFor(() =>
      expect(onUpdate).toHaveBeenCalledWith(existing, expect.objectContaining({ kind: 'service', sku: 'S-9', unitPriceRial: 3_000_000 }))
    );
  });

  it('keeps the form open and says why when saving fails', async () => {
    const onCreate = vi.fn(async () => {
      throw new Error('خدمتی با این نام از قبل هست.');
    });
    renderView([], { onCreate });
    fireEvent.click(screen.getAllByRole('button', { name: 'خدمت جدید' })[0]);
    fireEvent.change(screen.getByLabelText('نام خدمت'), { target: { value: 'ویزیت' } });
    fireEvent.click(screen.getByRole('button', { name: 'افزودن خدمت' }));
    expect((await screen.findByRole('alert')).textContent).toContain('خدمتی با این نام از قبل هست.');
    expect((screen.getByLabelText('نام خدمت') as HTMLInputElement).value).toBe('ویزیت');
  });

  it('opens the form when a new service is asked for from outside the screen', () => {
    const props = { services: [service({})], canEdit: true, onCreate: vi.fn(async () => {}), onUpdate: vi.fn(async () => {}) };
    const { rerender } = render(<ServicesView {...props} addRequest={0} />);
    expect(screen.queryByLabelText('نام خدمت')).toBeNull();
    rerender(<ServicesView {...props} addRequest={1} />);
    expect(screen.getByLabelText('نام خدمت')).toBeTruthy();
  });

  it('reports a request as taken, so coming back to the screen later does not open the form again', () => {
    const onAddRequestHandled = vi.fn();
    render(
      <ServicesView services={[]} canEdit addRequest={3} onAddRequestHandled={onAddRequestHandled} onCreate={vi.fn(async () => {})} onUpdate={vi.fn(async () => {})} />
    );
    expect(screen.getByLabelText('نام خدمت')).toBeTruthy();
    expect(onAddRequestHandled).toHaveBeenCalledTimes(1);
  });

  it('filters the list by the search words', () => {
    renderView([service({}), service({ id: 'srv_2', name: 'مشاوره' })], { searchQuery: 'مشاور' });
    expect(within(screen.getByRole('list', { name: 'خدمات' })).getAllByRole('listitem')).toHaveLength(1);
  });

  it('says so when the search matches nothing', () => {
    renderView([service({})], { searchQuery: 'نقاشی' });
    expect(screen.getByText(/خدمتی با این نام پیدا نشد/)).toBeTruthy();
  });

  it('only shows the list to someone who may not edit', () => {
    renderView([service({})], { canEdit: false });
    expect(screen.queryByRole('button', { name: 'خدمت جدید' })).toBeNull();
    expect(screen.queryByRole('button', { name: /ویرایش تعویض روغن/ })).toBeNull();
    expect(screen.getByText('تعویض روغن')).toBeTruthy();
  });
});
