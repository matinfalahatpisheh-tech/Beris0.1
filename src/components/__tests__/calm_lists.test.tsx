// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ListPager, PagedItems, usePagedList } from '../os/ListPager.tsx';

function Harness({ count, group = 'a' }: { count: number; group?: string }) {
  const items = Array.from({ length: count }, (_, index) => `${group}-${index + 1}`);
  const paged = usePagedList(items, 8, group);
  return (
    <div>
      <ul aria-label="ردیف‌ها">
        {paged.items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <ListPager paged={paged} />
    </div>
  );
}

describe('a long list is shown a page at a time', () => {
  afterEach(cleanup);

  it('shows one page, says where the person is, and steps forward and back', () => {
    render(<Harness count={20} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(8);
    expect(screen.getByText('۱ تا ۸ از ۲۰')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'قبلی' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'بعدی' }));
    expect(screen.getByText('۹ تا ۱۶ از ۲۰')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'بعدی' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    expect(screen.getByText('۱۷ تا ۲۰ از ۲۰')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'بعدی' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'قبلی' }));
    expect(screen.getByText('۹ تا ۱۶ از ۲۰')).toBeTruthy();
  });

  it('goes back to the first page when the list becomes another list', () => {
    const { rerender } = render(<Harness count={20} group="a" />);
    fireEvent.click(screen.getByRole('button', { name: 'بعدی' }));
    rerender(<Harness count={20} group="b" />);
    expect(screen.getByText('۱ تا ۸ از ۲۰')).toBeTruthy();
    expect(screen.getAllByRole('listitem')[0].textContent).toBe('b-1');
  });

  it('stays on a real page when the list shrinks under it', () => {
    const { rerender } = render(<Harness count={20} />);
    fireEvent.click(screen.getByRole('button', { name: 'بعدی' }));
    fireEvent.click(screen.getByRole('button', { name: 'بعدی' }));
    rerender(<Harness count={10} />);
    expect(screen.getByText('۹ تا ۱۰ از ۱۰')).toBeTruthy();
  });

  it('shows no pager for a list that fits on one page', () => {
    render(<Harness count={8} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(8);
    expect(screen.queryByRole('button', { name: 'بعدی' })).toBeNull();
  });

  it('pages a list in place and numbers its rows by their place in the whole list', () => {
    const items = Array.from({ length: 7 }, (_, index) => `ردیف ${index + 1}`);
    render(
      <PagedItems items={items} pageSize={3}>{(item, index) => (
        <p key={item} data-testid="row">{index}: {item}</p>
      )}</PagedItems>
    );
    expect(screen.getAllByTestId('row').map((row) => row.textContent)).toEqual(['0: ردیف 1', '1: ردیف 2', '2: ردیف 3']);
    fireEvent.click(screen.getByRole('button', { name: 'بعدی' }));
    expect(screen.getAllByTestId('row')[0].textContent).toBe('3: ردیف 4');
  });
});
