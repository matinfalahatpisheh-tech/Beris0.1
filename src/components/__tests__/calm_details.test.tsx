// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MoreDetails } from '../os/MoreDetails.tsx';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const parts = [
  { id: 'summary', label: 'خلاصه', content: <p>متن خلاصه</p> },
  { id: 'alerts', label: 'هشدارها', count: 3, content: <p>متن هشدار</p> },
  { id: 'records', label: 'اسناد', content: () => <p>متن اسناد</p> },
];

describe('What waits behind the details disclosure is calm too', () => {
  it('names its parts in one row and shows one part at a time', () => {
    render(<MoreDetails pageId="demo" sections={parts} />);
    expect(screen.queryByRole('tablist')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'نمایش جزئیات بیشتر' }));
    const tabs = within(screen.getByRole('tablist')).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['خلاصه', 'هشدارها۳', 'اسناد']);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('متن خلاصه')).toBeTruthy();
    expect(screen.queryByText('متن هشدار')).toBeNull();
    expect(screen.queryByText('متن اسناد')).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: /هشدارها/ }));
    expect(screen.getByText('متن هشدار')).toBeTruthy();
    expect(screen.queryByText('متن خلاصه')).toBeNull();
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(screen.getByRole('tab', { name: /هشدارها/ }).id);
  });

  it('remembers the part a person was reading on that page', () => {
    const first = render(<MoreDetails pageId="demo" sections={parts} />);
    fireEvent.click(screen.getByRole('button', { name: 'نمایش جزئیات بیشتر' }));
    fireEvent.click(screen.getByRole('tab', { name: 'اسناد' }));
    expect(screen.getByText('متن اسناد')).toBeTruthy();
    first.unmount();

    render(<MoreDetails pageId="demo" sections={parts} />);
    expect(screen.getByRole('tab', { name: 'اسناد' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('متن اسناد')).toBeTruthy();
  });

  it('moves between the parts with the arrow keys, the next part being to the left in Persian', () => {
    render(<MoreDetails pageId="demo" sections={parts} />);
    fireEvent.click(screen.getByRole('button', { name: 'نمایش جزئیات بیشتر' }));
    fireEvent.keyDown(screen.getByRole('tab', { name: 'خلاصه' }), { key: 'ArrowLeft' });
    expect(screen.getByRole('tab', { name: /هشدارها/ }).getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: /هشدارها/ }));
    fireEvent.keyDown(screen.getByRole('tab', { name: /هشدارها/ }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'خلاصه' }).getAttribute('aria-selected')).toBe('true');
    // Only the part on screen takes a Tab stop, so the keyboard does not walk every tab.
    expect(screen.getByRole('tab', { name: 'خلاصه' }).tabIndex).toBe(0);
    expect(screen.getByRole('tab', { name: 'اسناد' }).tabIndex).toBe(-1);
  });

  it('leaves out a part with nothing in it, and needs no tabs for a single part', () => {
    render(<MoreDetails pageId="one" sections={[false, null, parts[1], undefined]} />);
    fireEvent.click(screen.getByRole('button', { name: 'نمایش جزئیات بیشتر' }));
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.getByText('متن هشدار')).toBeTruthy();
  });

  it('shows no disclosure at all when every part is empty', () => {
    render(<MoreDetails pageId="none" sections={[false, null]} trailing={<button type="button">فیلتر</button>} />);
    expect(screen.queryByRole('button', { name: 'نمایش جزئیات بیشتر' })).toBeNull();
    expect(screen.getByRole('button', { name: 'فیلتر' })).toBeTruthy();
  });

  it('falls back to the first part when the remembered one is no longer there', () => {
    window.localStorage.setItem('beris.page.details.demo', '1');
    window.localStorage.setItem('beris.page.details.part.demo', 'gone');
    render(<MoreDetails pageId="demo" sections={parts} />);
    expect(screen.getByRole('tab', { name: 'خلاصه' }).getAttribute('aria-selected')).toBe('true');
  });

  it('can open on the part a page asks for when the person has not chosen one', () => {
    window.localStorage.setItem('beris.page.details.demo', '1');
    render(<MoreDetails pageId="demo" sections={parts} initialSectionId="alerts" />);
    expect(screen.getByRole('tab', { name: /هشدارها/ }).getAttribute('aria-selected')).toBe('true');
  });
});
