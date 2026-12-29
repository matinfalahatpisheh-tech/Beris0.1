// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ValuationMethodSetting } from '../ValuationMethodSetting.tsx';

afterEach(cleanup);

const radio = (name: string) => screen.getByRole('radio', { name });

describe('ValuationMethodSetting', () => {
  it('marks the method in use', () => {
    render(<ValuationMethodSetting value="weighted_avg" onChange={vi.fn(async () => {})} />);
    expect(screen.getByRole('radiogroup', { name: 'روش ارزش‌گذاری موجودی کالا' })).toBeTruthy();
    expect(radio('میانگین موزون').getAttribute('aria-checked')).toBe('true');
    expect(radio('اولین ورود، اولین خروج (FIFO)').getAttribute('aria-checked')).toBe('false');
  });

  it('asks for the other method when it is chosen', async () => {
    const onChange = vi.fn(async () => {});
    render(<ValuationMethodSetting value="weighted_avg" onChange={onChange} />);
    fireEvent.click(radio('اولین ورود، اولین خروج (FIFO)'));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('fifo'));
  });

  it('does not ask again for the method already in use', () => {
    const onChange = vi.fn(async () => {});
    render(<ValuationMethodSetting value="fifo" onChange={onChange} />);
    fireEvent.click(radio('اولین ورود، اولین خروج (FIFO)'));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('shows why the change was refused and keeps the method in use', async () => {
    const reason = 'در دورهٔ باز، کالا با روش فعلی از انبار خارج شده است.';
    const onChange = vi.fn(async () => {
      throw new Error(reason);
    });
    render(<ValuationMethodSetting value="weighted_avg" onChange={onChange} />);
    fireEvent.click(radio('اولین ورود، اولین خروج (FIFO)'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(reason);
    expect(radio('میانگین موزون').getAttribute('aria-checked')).toBe('true');
  });

  it('cannot be changed by someone who may not', () => {
    render(<ValuationMethodSetting value="weighted_avg" onChange={vi.fn(async () => {})} disabled />);
    expect((radio('اولین ورود، اولین خروج (FIFO)') as HTMLButtonElement).disabled).toBe(true);
  });
});
