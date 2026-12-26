// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createBrowserHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { businessToday, isWaiting, retail, type Expense } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { ExpensesScreen, RecordExpenseScreen } from './expenses';

// The whole way of an edit (review of #1560): an expense opened from the list, Edit, Save changes. The server voids the old expense, so
// the person lands on the new one, never on the old one marked Voided. Cancel goes back to the expense it was opened from. Real
// routes and the browser's own history; the retail adapter is the fabricated mock.

vi.setConfig({ testTimeout: 20000 });

const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
let destroy: () => void = () => undefined;

beforeEach(() => {
  Object.assign(retail, createMockRetail());
  window.scrollTo = () => undefined;
});

afterEach(() => {
  cleanup();
  destroy();
  window.history.replaceState(null, '', '/');
  localStorage.clear();
  sessionStorage.clear();
});

async function openedForEdit(): Promise<Expense> {
  const categories = await retail.listExpenseCategories({ activeOnly: true });
  const plain = (c: (typeof categories)[number]) => (c.items ?? []).find((i) => i.active !== false && !i.requires_explanation);
  const category = categories.find((c) => c.active !== false && plain(c));
  const old = await retail.createExpense({ branch_id: branch, business_date: businessToday(), category_id: category?.id ?? '', item_id: (category && plain(category))?.id ?? '', amount_minor: 4100 }, 'k-edit-way');
  if (isWaiting(old)) throw new Error('the fabricated expense should not wait');
  window.history.replaceState(null, '', '/staff/retail/expenses');
  const history = createBrowserHistory();
  destroy = history.destroy;
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: '/staff/retail/expenses', component: ExpensesScreen }),
      createRoute({ getParentRoute: () => root, path: '/staff/retail/expenses/new', component: RecordExpenseScreen }),
    ]),
    history,
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch }}><RouterProvider router={router as never} /></StaffContext.Provider>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: /UGX 4,100/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit this expense' }));
  await waitFor(() => expect(screen.getByTestId('expense-item-chosen').textContent).toBe(`Chosen: ${old.item_name}`));
  return old;
}

it('lands on the expense as it was saved, not on the old one that saving voided', async () => {
  const old = await openedForEdit();
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '5300' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes UGX 5,300' }));
  await waitFor(() => expect(screen.getByTestId('cash-record').textContent).toContain('UGX 5,300'));
  expect(screen.getByTestId('cash-record').querySelector('.badge')).toBeNull();
  const at = new URLSearchParams(window.location.search).get('record');
  expect(at).not.toBeNull();
  expect(at).not.toBe(old.id);
});

it('goes back to the expense itself on Cancel', async () => {
  const old = await openedForEdit();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect((await screen.findByTestId('cash-record')).textContent).toContain('UGX 4,100');
  expect(new URLSearchParams(window.location.search).get('record')).toBe(old.id);
});
