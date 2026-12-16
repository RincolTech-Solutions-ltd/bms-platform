// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterContextProvider } from '@tanstack/react-router';
import { cleanup, render, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Me } from '../../../api/client';
import { businessToday, daysBefore, type Advance, type Banking, type BankingDay, type Expense, type Savings, type Withdrawal } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { AdvancesScreen } from './advances';
import { BankingReportScreen, BankingScreen } from './banking';
import { ExpensesReportScreen, ExpensesScreen } from './expenses';
import { SavingsScreen } from './savings';
import { WithdrawalsScreen } from './withdrawals';

// Issue #1142 (ADR-169, docs/ui-rules.md rule 49; review of #1143): a money list or report page is only the list. Each page is
// drawn with records, as it first opens, and holds no form and nothing a form's tour points at; the form is a page of its own
// behind the round +. The design guard's source scan stays too; this catches a form a child component draws. Invented records.

const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const today = businessToday();
const from = daysBefore(today, 30);
const scope = [branch];

function client(): QueryClient {
  const c = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const expenses: Expense[] = [
    { id: 'e1', branch_id: branch, business_date: today, amount_minor: 4000, category_id: 'c1', category_name: 'Test category 01', item_id: 'i1', item_name: 'Test item 01' },
  ];
  const savings: Savings[] = [{ id: 's1', branch_id: branch, business_date: today, amount_minor: 5000 }];
  const bankings: Banking[] = [{ id: 'b1', branch_id: branch, business_date: today, amount_minor: 7000 }];
  const withdrawals: Withdrawal[] = [{ id: 'w1', branch_id: branch, business_date: today, amount_minor: 3000, purpose: 'Test purpose' }];
  const days: BankingDay[] = [{ branch_id: branch, business_date: today, cash_expected_minor: 9000, banked_minor: 7000, entries: [] }];
  const advances: Advance[] = [{ id: 'a1', advance_no: 'ADV-000001', branch_id: branch, business_date: today, party_id: 'p1', party_name: 'Test Owner 01', principal_minor: 4000, repaid_minor: 0, balance_minor: 4000, voided: false }];
  c.setQueryData(['retail', 'expenses', scope, from, today], expenses);
  c.setQueryData(['retail', 'savings', scope, from, today], savings);
  c.setQueryData(['retail', 'bankings', scope, from, today], bankings);
  c.setQueryData(['retail', 'withdrawals', scope, from, today], withdrawals);
  c.setQueryData(['retail', 'banking-report', scope, from, today], { items: days });
  c.setQueryData(['retail', 'advances', scope, false, from, today], advances);
  c.setQueryData(['retail', 'advances', scope, true, undefined, undefined], advances);
  c.setQueryData(['retail', 'cash-parties'], []);
  return c;
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

const PAGES: [string, string, () => ReactElement][] = [
  ['Expenses', '/staff/retail/expenses', () => <ExpensesScreen />],
  ['Expenses report', '/staff/retail/expenses-report', () => <ExpensesReportScreen />],
  ['Savings', '/staff/retail/savings', () => <SavingsScreen />],
  ['Banking', '/staff/retail/banking', () => <BankingScreen />],
  ['Banking report', '/staff/retail/banking-report', () => <BankingReportScreen />],
  ['Cash withdrawals', '/staff/retail/withdrawals', () => <WithdrawalsScreen />],
  ['Advances', '/staff/retail/advances', () => <AdvancesScreen />],
];

describe('a money list or report page draws no form (issue #1142)', () => {
  it.each(PAGES)('%s holds its records and the round +, and no form', async (_name, path, screen) => {
    const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory({ initialEntries: [path] }) });
    const { container } = render(
      <RouterContextProvider router={router}>
        <QueryClientProvider client={client()}>
          <StaffContext.Provider value={{ me, branch }}>{screen()}</StaffContext.Provider>
        </QueryClientProvider>
      </RouterContextProvider>,
    );
    // The page has drawn its list (the period picker and the +), so the check is of the page as it opens, not a loading line.
    await waitFor(() => expect(container.querySelector('.period-picker')).not.toBeNull());
    expect(container.querySelector('.add-fab')).not.toBeNull();
    expect(container.querySelector('form')).toBeNull();
    expect(container.querySelector('[data-tour$="-form"]')).toBeNull();
  });
});
