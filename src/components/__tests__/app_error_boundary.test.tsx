// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AppErrorBoundary } from '../os/AppErrorBoundary.tsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Broken(): never {
  throw new Error('TypeError: internal_detail_nobody_should_read');
}

describe('when a screen breaks, the person is told and given a way back', () => {
  it('shows the app as usual while nothing is wrong', () => {
    render(<AppErrorBoundary><p>صفحهٔ سالم</p></AppErrorBoundary>);
    expect(screen.getByText('صفحهٔ سالم')).toBeTruthy();
  });

  it('replaces a blank screen with a plain message and one way to carry on, without the error text', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const onReload = vi.fn();
    render(<AppErrorBoundary onReload={onReload}><Broken /></AppErrorBoundary>);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('این صفحه باز نشد');
    expect(alert.textContent).toContain('چیزی از اطلاعات ثبت‌شده از بین نرفته است');
    expect(alert.textContent).not.toContain('internal_detail_nobody_should_read');
    fireEvent.click(screen.getByRole('button', { name: 'بارگذاری دوباره' }));
    expect(onReload).toHaveBeenCalledTimes(1);
  });
});
