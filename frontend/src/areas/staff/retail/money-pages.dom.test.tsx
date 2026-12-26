// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterContextProvider } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen as find, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Me } from '../../../api/client';
import { businessToday, daysBefore, type Advance, type Banking, type BankingDay, type Expense, type Savings, type Withdrawal } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { AdvancesScreen, RepaymentForm } from './advances';
import { BankingReportScreen, BankingScreen } from './banking';
import { ExpensesReportScreen, ExpensesScreen } from './expenses';
import { SavingsScreen } from './savings';
import { WithdrawalsScreen } from './withdrawals';

// Issue #1142 (ADR-169, docs/ui-rules.md rule 49; review of #1143): a money list or report page is only the list. Each page is
// drawn with records, as it first opens, and holds no form and nothing a form's tour points at; the form is a page of its own
// behind the main button. The design guard's source scan stays too; this catches a form a child component draws. Invented records.

const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const today = businessToday();
const from = daysBefore(today, 29);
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
  c.setQueryData(['retail', 'advance', 'a1'], { ...advances[0], repayments: [] });
  c.setQueryData(['retail', 'advances-report', scope], { balance_minor: 4000, items: [{ party_id: 'p1', party_name: 'Test Owner 01', count: 1, principal_minor: 4000, repaid_minor: 0, balance_minor: 4000, oldest_advance_date: today }] });
  c.setQueryData(['retail', 'advances', 'open'], [
    advances[0],
    { id: 'a2', advance_no: 'ADV-000002', branch_id: branch, business_date: today, party_id: 'p1', party_name: 'Test Owner 01', principal_minor: 6000, repaid_minor: 0, balance_minor: 6000, voided: false },
  ]);
  return c;
}

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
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

function draw(path: string, node: ReactElement, who: Me = me) {
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory({ initialEntries: [path] }) });
  const out = render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client()}>
        <StaffContext.Provider value={{ me: who, branch }}>{node}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
  return { ...out, router };
}

const noForm = (container: HTMLElement) => {
  // A folded row (Void this advance) keeps its closed form in the page, out of sight.
  expect([...container.querySelectorAll('form')].filter((f) => !f.closest('[hidden]'))).toEqual([]);
  expect(container.querySelector('[data-tour$="-form"]')).toBeNull();
};

const withOnly = (perms: string[]) => ({ ...me, permissions: perms }) as Me;

describe('a money list or report page draws no form (issue #1142)', () => {
  it.each(PAGES)('%s holds its records and the main button in the bar, and no form', async (_name, path, screen) => {
    const { container } = draw(path, screen());
    // The page has drawn its list (the days button and the main button), so the check is of the page as it opens, not a loading line.
    await waitFor(() => expect(container.querySelector('.rh-days, .count-chips')).not.toBeNull());
    // A record is drawn: a group row of the drill-down, or a report card.
    expect(container.querySelector('.list-row, .rt-card')).not.toBeNull();
    expect(container.querySelector('.action-bar a.rt-primary')).not.toBeNull();
    noForm(container);
  });

  it('Advances on Who owes holds the balances by person and no form', async () => {
    const { container } = draw('/staff/retail/advances', <AdvancesScreen />);
    expect(await find.findByText(/^Still owed to you by \d+ /)).toBeTruthy();
    expect(find.getByRole('button', { name: /^Test Owner 01 .*UGX 4,000/ })).toBeTruthy();
    noForm(container);
  });

  it('opens Who owes from an old ?tab=outstanding link', async () => {
    draw('/staff/retail/advances?tab=outstanding', <AdvancesScreen />);
    expect(await find.findByText(/^Still owed to you by \d+ /)).toBeTruthy();
  });

  it.each([['new', '/staff/retail/advances/new'], ['repay', '/staff/retail/advances/repay']])('sends an old ?tab=%s link to %s', async (tab, to) => {
    const { router } = draw(`/staff/retail/advances?tab=${tab}`, <AdvancesScreen />);
    await waitFor(() => expect(router.state.location.pathname).toBe(to));
  });

  it('Advances with an advance open holds it, Repay carrying ?advance=, and no form', async () => {
    const { container, router } = draw('/staff/retail/advances', <AdvancesScreen />);
    fireEvent.click(await find.findByRole('button', { name: /^Test Owner 01/ }));
    fireEvent.click(await find.findByRole('button', { name: /ADV-000001/ }));
    const repay = await find.findByRole('button', { name: 'Repay' });
    expect(find.getAllByText('ADV-000001').length).toBeGreaterThan(0);
    noForm(container);
    fireEvent.click(repay);
    await waitFor(() => expect(router.state.location.pathname).toBe('/staff/retail/advances/repay'));
    expect((router.state.location.search as Record<string, string>).advance).toBe('a1');
  });

  it('Advances without the cash book: no list, no form, the main button and Repay an advance for one who records and repays (ADR-154)', async () => {
    const { container } = draw('/staff/retail/advances', <AdvancesScreen />, withOnly(['retail.advance.create', 'retail.advance.repay']));
    expect(await find.findByRole('link', { name: 'Repay an advance' })).toBeTruthy();
    expect(container.querySelector('.action-bar a.rt-primary')).not.toBeNull();
    expect(container.querySelector('.rh-days')).toBeNull();
    noForm(container);
  });

  it('shows Repay an advance to one who repays but does not pay out advances, and not to one who does both with the list', async () => {
    draw('/staff/retail/advances', <AdvancesScreen />, withOnly(['retail.advance.repay', 'retail.cashbook.read']));
    expect(await find.findByRole('link', { name: 'Repay an advance' })).toBeTruthy();
    cleanup();
    draw('/staff/retail/advances', <AdvancesScreen />);
    await waitFor(() => expect(document.querySelector('.count-chips')).not.toBeNull());
    expect(find.queryByRole('link', { name: 'Repay an advance' })).toBeNull();
    // The Cash summary link sits under the list, as on the other money lists, never above the period.
    const summary = find.getByRole('link', { name: 'Cash book' });
    expect(document.querySelector('.count-chips')?.compareDocumentPosition(summary)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});

describe('Repay opened on one advance (re-review of #1143; a draft of its own since ADR-239)', () => {
  const name = (id: string) => `retail-draft:repayment:${me.user_id ?? ''}:${branch}:${id}`;
  const stored = (id: string) => JSON.parse(sessionStorage.getItem(name(id)) ?? '{}') as { key?: string; draft?: { advanceId?: string; amount?: string } };
  const keep = (id: string, key: string) => sessionStorage.setItem(name(id), JSON.stringify({ key, draft: { date: today, advanceId: id, method: 'cash', amount: '2000' } }));

  it('starts fresh on the advance asked for, and keeps what the tab holds for another one', async () => {
    keep('a1', 'k-old');
    draw('/staff/retail/advances/repay?advance=a2', <RepaymentForm branchId={branch} advanceId="a2" />);
    const select = (await find.findByLabelText('Advance being repaid')) as HTMLSelectElement;
    expect(select.value).toBe('a2');
    expect((find.getByLabelText('Amount repaid') as HTMLInputElement).value).toBe('');
    await waitFor(() => expect(stored('a2').draft?.advanceId).toBe('a2'));
    expect(stored('a2').key).not.toBe('k-old');
    expect(stored('a1')).toMatchObject({ key: 'k-old', draft: { amount: '2000' } });
  });

  it('keeps a draft for the same advance, its amount and its key', async () => {
    keep('a1', 'k-same');
    draw('/staff/retail/advances/repay?advance=a1', <RepaymentForm branchId={branch} advanceId="a1" />);
    const select = (await find.findByLabelText('Advance being repaid')) as HTMLSelectElement;
    expect(select.value).toBe('a1');
    expect((find.getByLabelText('Amount repaid') as HTMLInputElement).value).toContain('2');
    expect(stored('a1').key).toBe('k-same');
  });
});
