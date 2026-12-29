// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultUserPolicy } from '../../engine/policies.ts';
import { UserPoliciesPanel } from '../UserPoliciesPanel.tsx';

afterEach(cleanup);

const policies = [createDefaultUserPolicy({ id: 'u_owner', name: 'مالک', role: 'owner' })];
const warehouses = [{ id: 'wh_a', name: 'انبار الف' }, { id: 'wh_b', name: 'انبار ب' }];

it('finding 2: the owner adds a colleague from the policies panel', async () => {
  const onCreateUser = vi.fn().mockRejectedValueOnce(new Error('تکراری است')).mockResolvedValue(undefined);
  render(<UserPoliciesPanel policies={policies} warehouses={warehouses} onSavePolicy={vi.fn()} onCreateUser={onCreateUser} />);
  const form = screen.getByRole('form', { name: 'افزودن همکار' });
  const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  type('نام همکار', 'سارا');
  type('موبایل یا ایمیل', '0912');
  type('نقش همکار', 'warehouse');
  type('رمز موقت', 'first-pass');
  fireEvent.click(screen.getByLabelText('انبار ب'));
  fireEvent.submit(form);
  await screen.findByText('تکراری است');
  fireEvent.submit(form);
  await waitFor(() => expect(onCreateUser).toHaveBeenCalledTimes(2));
  expect(onCreateUser).toHaveBeenLastCalledWith({
    name: 'سارا', phoneOrEmail: '0912', role: 'warehouse', password: 'first-pass', warehouseIds: ['wh_b'],
  });
  await waitFor(() => expect((screen.getByLabelText('رمز موقت') as HTMLInputElement).value).toBe(''));
});

it('finding 2: a reset sends the temporary password for the selected colleague', async () => {
  const onResetPassword = vi.fn().mockResolvedValue(undefined);
  const both = [...policies, createDefaultUserPolicy({ id: 'u_acc', name: 'حسابدار', role: 'accountant' })];
  render(<UserPoliciesPanel policies={both} onSavePolicy={vi.fn()} onResetPassword={onResetPassword} />);
  fireEvent.click(screen.getByRole('button', { name: /^حسابدار ·/ }));
  fireEvent.change(screen.getByLabelText('رمز موقت تازه برای حسابدار'), { target: { value: 'second-pass' } });
  fireEvent.submit(screen.getByRole('form', { name: 'بازنشانی رمز' }));
  await waitFor(() => expect(onResetPassword).toHaveBeenCalledWith('u_acc', 'second-pass'));
});
