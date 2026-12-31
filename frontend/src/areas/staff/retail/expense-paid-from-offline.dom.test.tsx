// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExpenseCategory } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { pickChoice } from '../../../test-utils/item-picker';

// Issue #1134, the lead's decision on the review of #1135: offline, an expense paid from savings or the bank is not saved and
// is never turned into shop cash; the form says why in plain words. Shop cash is kept on the phone as before. Fabricated data.

const save = vi.fn();
const createExpense = vi.fn();

vi.mock('../../../offline/keep-entry', async (original) => {
  const real = await original<typeof import('../../../offline/keep-entry')>();
  return { ...real, useEntrySave: () => ({ offlineMode: true, save: (...a: unknown[]) => save(...a), kept: null, another: () => undefined, replaced: () => false }) };
});
vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return { ...real, retail: { ...real.retail, createExpense: (...a: unknown[]) => createExpense(...a) } };
});

const { ExpenseForm } = await import('./expenses');

afterEach(() => {
  cleanup();
  save.mockReset();
  createExpense.mockReset();
  sessionStorage.clear();
});

const admin = mockMe('admin');
const branch = admin.branches?.[0]?.id ?? '';
const categories: ExpenseCategory[] = [
  { id: 'c1', name: 'Premises', active: true, version: 1, items: [{ id: 'i1', name: 'Shop rent', requires_explanation: false, active: true, version: 1 }] },
];

async function form() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(['retail', 'expense-categories', true], categories);
  client.setQueryData(['retail', 'cash-parties'], []);
  render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me: admin, branch }}>
        <ExpenseForm branchId={branch} />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
  await pickChoice('Category', 'Premises');
  await pickChoice('Item', 'Shop rent');
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '4000' } });
}

describe('paid from while offline', () => {
  it('blocks a savings expense with plain words and keeps the choice, never sending it as shop cash', async () => {
    await form();
    fireEvent.click(screen.getByRole('radio', { name: 'Shop savings' }));
    expect(screen.getByRole('alert').textContent).toBe('Paying from savings or the bank needs the network.');
    expect(screen.getByRole('radio', { name: 'Shop savings' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /^Save expense/ }));
    expect(save).not.toHaveBeenCalled();
    expect(createExpense).not.toHaveBeenCalled();
  });

  it('keeps a shop cash expense on the phone as before', async () => {
    save.mockResolvedValueOnce({ id: 'k1', kept: true });
    await form();
    expect(screen.queryByText('Paying from savings or the bank needs the network.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Save expense/ }));
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect('paid_from' in (save.mock.calls[0]?.[0] as { body: object }).body).toBe(false);
  });
});
