// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { appSnapshot, stubAppServer } from './appTestKit.tsx';

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', () => ({
  OsShellLayout: (props: { onCreateAction: (kind: 'sale') => void; children?: ReactNode }) => (
    <div>
      <button type="button" onClick={() => props.onCreateAction('sale')}>new sale</button>
      {props.children}
    </div>
  ),
}));
vi.mock('../TodayPulseView.tsx', () => ({ TodayPulseView: () => null }));

import App from '../../App.tsx';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const POST = 'تأیید و ثبت قطعی';
const LOOKED_AGAIN = 'بررسی کردم، تأیید و ثبت';

/** One unit of this is 6 million toman: over the amount from which a document counts as high value. */
const start = (unitPriceRial = 60_000_000) => {
  const posts: Array<{ confirmNow: boolean }> = [];
  const workspace = appSnapshot({
    parties: [{ id: 'p_1', businessId: 'biz_1', name: 'امید', type: 'customer' }],
    products: [{ id: 'prd_1', businessId: 'biz_1', sku: 'S1', name: 'چای', unit: 'بسته', unitPriceRial, costPriceRial: 1000, stockQty: 100, minStockThreshold: 0 }],
  });
  stubAppServer(workspace, (url, init) => {
    if (url === '/api/invoices' && init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return { invoice: { id: `inv_${posts.length}`, status: 'posted' } };
    }
    return undefined;
  });
  render(<App />);
  return posts;
};

const fillForm = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'new sale' }));
  const product = (await screen.findByRole('option', { name: 'چای' })).closest('select')!;
  fireEvent.change(product, { target: { value: 'prd_1' } });
  await waitFor(() => expect((screen.getByRole('button', { name: POST }) as HTMLButtonElement).disabled).toBe(false));
};

const postThree = async (posts: unknown[]) => {
  for (let n = 1; n <= 3; n++) {
    await fillForm();
    fireEvent.click(screen.getByRole('button', { name: POST }));
    await waitFor(() => expect(posts).toHaveLength(n));
    await waitFor(() => expect(screen.queryByRole('button', { name: POST })).toBeNull());
  }
};

describe('posting large invoices one after another from the quick form', () => {
  it('pauses at the fourth, keeps the form as it was when the person goes back, and posts once after they have looked again', async () => {
    const posts = start();
    await postThree(posts);

    await fillForm();
    fireEvent.click(screen.getByRole('button', { name: POST }));
    await screen.findByRole('button', { name: LOOKED_AGAIN });
    expect(posts).toHaveLength(3);

    fireEvent.click(screen.getByRole('button', { name: 'انصراف و بررسی دوباره' }));
    const post = await screen.findByRole('button', { name: POST });
    await waitFor(() => expect((post as HTMLButtonElement).disabled).toBe(false));
    expect(posts).toHaveLength(3);
    expect(((screen.getByRole('option', { name: 'چای' }) as HTMLOptionElement).closest('select') as HTMLSelectElement).value).toBe('prd_1');

    fireEvent.click(post);
    fireEvent.click(await screen.findByRole('button', { name: LOOKED_AGAIN }));
    await waitFor(() => expect(posts).toHaveLength(4));
    expect(posts[3].confirmNow).toBe(true);
    await waitFor(() => expect(screen.queryByRole('button', { name: POST })).toBeNull());
    expect(posts).toHaveLength(4);
  }, 60000);

  it('does not pause for small invoices', async () => {
    const posts = start(1_000_000);
    await postThree(posts);
    await fillForm();
    fireEvent.click(screen.getByRole('button', { name: POST }));
    await waitFor(() => expect(posts).toHaveLength(4));
    expect(screen.queryByRole('button', { name: LOOKED_AGAIN })).toBeNull();
  }, 60000);
});
