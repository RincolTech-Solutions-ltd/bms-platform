// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { businessToday, retail } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';
import { AddAdvanceScreen } from './advances';
import { AddBankingScreen } from './banking';
import { RecordExpenseScreen } from './expenses';
import { AddWithdrawalScreen } from './withdrawals';
import { pickChoice, pickData } from '../../../test-utils/item-picker';

// Issue #336 (review of #931): after a cash record is saved, the summary names the branch it was saved at, and that name opens
// the branch page. Each screen is used as a person uses it: fill the form, save, read the Saved panel. Savings is in
// record-pages.dom.test.tsx. Every name and amount is made up.

vi.setConfig({ testTimeout: 20000 });
configure({ asyncUtilTimeout: 10000 });

const ME = mockMe('admin');
const BRANCH = ME.branches?.[0]?.id ?? '';
const BRANCH_PAGE = `/staff/retail/branches/${BRANCH}`;
const today = businessToday();

beforeEach(() => {
  Object.assign(retail, createMockRetail());
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function show(ui: ReactElement, seed?: (client: QueryClient) => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  seed?.(client);
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/retail'] }) });
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me: ME, branch: BRANCH }}>{ui}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

/** The branch link inside the Saved panel called `title`. */
async function branchLinkIn(title: string) {
  const saved = await screen.findByRole('region', { name: title });
  return within(saved).getAllByRole('link').map((a) => a.getAttribute('href')).filter((h) => h?.startsWith('/staff/retail/branches/'));
}

/** The amount on the button is the amount sent (issue #1506). */
const sent = (call: unknown) => (call as { mock: { calls: unknown[][] } }).mock.calls[0]?.[0];

describe('the saved summary of a cash record opens its branch (#336)', () => {
  it('Banking', async () => {
    vi.spyOn(retail, 'bankingExpected').mockResolvedValue({ branch_id: BRANCH, business_date: today });
    vi.spyOn(retail, 'createBanking').mockResolvedValue({ id: 'b1', branch_id: BRANCH, business_date: today, amount_minor: 30000 });
    show(<AddBankingScreen />);
    fireEvent.change(await screen.findByLabelText('Amount banked'), { target: { value: '30000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save banking UGX 30,000' }));
    expect(await branchLinkIn('Banking recorded')).toEqual([BRANCH_PAGE]);
    expect(sent(retail.createBanking)).toMatchObject({ amount_minor: 30_000 });
  });

  it('Cash withdrawals', async () => {
    vi.spyOn(retail, 'createWithdrawal').mockResolvedValue({ id: 'w1', branch_id: BRANCH, business_date: today, amount_minor: 20000 });
    show(<AddWithdrawalScreen />);
    fireEvent.change(await screen.findByLabelText('Amount withdrawn'), { target: { value: '20000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save withdrawal UGX 20,000' }));
    expect(await branchLinkIn('Withdrawal recorded')).toEqual([BRANCH_PAGE]);
    expect(sent(retail.createWithdrawal)).toMatchObject({ amount_minor: 20_000 });
  });

  it('Advances', async () => {
    vi.spyOn(retail, 'createAdvance').mockResolvedValue({ id: 'a1', advance_no: 'ADV-0001', branch_id: BRANCH, business_date: today, principal_minor: 15000, party_name: 'Test Staff 07' });
    show(<AddAdvanceScreen />, (c) => c.setQueryData(['retail', 'cash-parties'], [{ id: 'cp1', name: 'Test Staff 07', kind: 'staff', active: true }]));
    await pickData('Who is the advance for?', 'Test Staff 07');
    fireEvent.change(screen.getByLabelText('Amount advanced'), { target: { value: '15000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save advance UGX 15,000' }));
    expect(await branchLinkIn('Advance recorded')).toEqual([BRANCH_PAGE]);
    expect(sent(retail.createAdvance)).toMatchObject({ principal_minor: 15_000 });
  });

  it('Expenses', async () => {
    vi.spyOn(retail, 'createExpense').mockResolvedValue({ id: 'e1', branch_id: BRANCH, business_date: today, amount_minor: 5000, category_name: 'Transport', item_name: 'Fuel' });
    show(<RecordExpenseScreen />, (c) => {
      c.setQueryData(['retail', 'expense-categories', true], [{ id: 'c1', name: 'Transport', active: true, version: 1, items: [{ id: 'i1', name: 'Fuel', requires_explanation: false, active: true, version: 1 }] }]);
      c.setQueryData(['retail', 'cash-parties'], []);
    });
    await pickChoice('Category', 'Transport');
    await pickChoice('Item', 'Fuel');
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '5000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save expense UGX 5,000' }));
    expect(await branchLinkIn('Expense recorded')).toEqual([BRANCH_PAGE]);
    expect(sent(retail.createExpense)).toMatchObject({ amount_minor: 5_000 });
  });
});
