// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { businessToday, daysBefore, retail, type Advance, type Banking, type Expense } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { ALL_BRANCHES } from '../../../auth/branch';
import { AdvanceDetailView, AdvancesScreen, AllAdvances, RepaymentList } from './advances';
import { BankingRecords } from './banking';
import { useCashDays } from './cash-records';
import { ExpenseRecords, ExpensesReportScreen } from './expenses';
import { SavingsRecords } from './savings';
import { WithdrawalRecords } from './withdrawals';
import { hasOwnOrder, listUser, writeChainOf, type CashList } from './list-chain-state';
import { keep, readKept } from './remembered';
import { dayName } from './sales-days-state';

// A fixed day: on 1 January "this year" is one day long and yesterday is shown with its year, so the words and rows here change.
const FIXED = vi.hoisted(() => {
  const now = new Date('2026-12-23T09:00:00Z');
  vi.useFakeTimers({ toFake: ['Date'], now });
  return now;
});

// The cash lists (issue #1513, ADR-228): the total of the days first, then the newest day as its records and each earlier day as one
// row; a record is one row with no button on it, and opens in place with everything known about it and Void or Delete at its end.
// Fabricated names and amounts; the query cache is filled first.

const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const branch = me.branches?.[0]?.id ?? '';
const today = businessToday();
const from = daysBefore(today, 29);
const back = (n: number) => daysBefore(today, n);

beforeEach(() => {
  window.scrollTo = () => undefined;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
  localStorage.clear();
  sessionStorage.clear();
});

function draw(node: ReactElement, seed: (c: QueryClient) => void, who: Me = me, path = '/staff/retail/banking') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  seed(client);
  window.history.replaceState(null, '', path);
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory({ initialEntries: [path] }) });
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}><StaffContext.Provider value={{ me: who, branch }}>{node}</StaffContext.Provider></QueryClientProvider>
    </RouterContextProvider>,
  );
}

const banked = (id: string, day: string, amount: number, more: Partial<Banking> = {}): Banking => ({ id, branch_id: branch, business_date: day, amount_minor: amount, by_name: 'Test Admin 01', voided: false, ...more });
const bankings: Banking[] = [
  banked('b1', today, 7000, { reference: 'REF-1', flag: 'shortfall', difference_minor: -500, expected_minor: 7500 }),
  banked('b2', today, 1000, { voided: true, void_reason: 'Entered twice' }),
  banked('b3', back(2), 4000, { reference: 'REF-3' }),
  banked('b4', back(3), 2000),
  banked('b5', back(3), 3000, { historical: true }),
];
const seedBankings = (c: QueryClient) => c.setQueryData(['retail', 'bankings', [branch], from, today], bankings);
const figure = () => document.querySelector('.key-figure')?.textContent ?? '';
const rowsOf = (name: string) => within(screen.getByRole('list', { name })).getAllByRole('button').map((r) => r.textContent);

// Issue #1638: on a Monday This week is today alone. The days button said the choice that was tapped and the total said today.
describe('two choices that are the same days', () => {
  it.each([
    ['a Monday', '2026-10-19', 'This week'],
    ['the first day of a month', '2026-10-01', 'This month'],
  ])('says the one tapped in the total as in the days button, on %s', async (_, day, choice) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${day}T09:00:00Z`) });
    try {
      draw(<BankingRecords />, (c) => {
        c.setQueryData(['retail', 'bankings', [branch], daysBefore(day, 29), day], [banked('m1', day, 9000)]);
        c.setQueryData(['retail', 'bankings', [branch], day, day], [banked('m1', day, 9000)]);
      });
      for (const tapped of [choice, 'Today']) {
        fireEvent.click(screen.getByRole('button', { name: /^Days: / }));
        fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${tapped}`) }));
        await screen.findByRole('button', { name: `Days: ${tapped}` });
        await waitFor(() => expect(figure()).toContain(`Banked ${tapped.toLowerCase()}`));
      }
    } finally {
      vi.useFakeTimers({ toFake: ['Date'], now: FIXED });
    }
  });
});

describe('a cash list', () => {
  it('opens on the total of the days, then the newest day as records and each earlier day as one row, with no button on a row', () => {
    draw(<BankingRecords />, seedBankings);
    expect(figure()).toMatch(/UGX 16,000.*4 banking records, .*1 voided, not counted, 1 from the old app/);
    const newest = rowsOf(dayName(today, today));
    expect(newest).toHaveLength(2);
    expect(newest[0]).toMatch(/^Reference REF-1 .*UGX 7,000 Less than expected/);
    expect(newest[1]).toMatch(/UGX 1,000 Voided/);
    const earlier = rowsOf('Earlier days');
    // A day with one record is that record, with no step in between.
    expect(earlier[0]).toMatch(/Reference REF-3.*UGX 4,000/);
    expect(earlier[1]).toMatch(/2 banking records.*UGX 5,000/);
    expect(document.querySelector('.btn-danger, .list-row button')).toBeNull();
    expect(screen.queryByText(/^Void/, { selector: 'button *' })?.textContent ?? 'Voided').toBe('Voided');
  });

  it('opens a record with what is known of it, voids it from there once, and says so', async () => {
    const run = vi.spyOn(retail, 'voidBanking').mockResolvedValue({} as never);
    const said = vi.fn();
    draw(<BankingRecords onVoided={said} />, seedBankings);
    fireEvent.click(screen.getByRole('button', { name: /Reference REF-1/ }));
    const record = screen.getByTestId('cash-record');
    expect(document.activeElement).toBe(record);
    expect(new URLSearchParams(window.location.search).get('record')).toBe('b1');
    expect(record.textContent).toMatch(/Bank referenceREF-1.*Expected to bankUGX 7,500/);
    expect(record.textContent).toContain('Test Admin 01');
    fireEvent.click(within(record).getByRole('button', { name: 'Void this banking record' }));
    fireEvent.change(within(record).getByLabelText(/Why is this banking record being voided/), { target: { value: 'Wrong amount' } });
    fireEvent.click(within(record).getByRole('button', { name: 'Confirm void' }));
    await waitFor(() => expect(said).toHaveBeenCalledWith('Banking record voided.'));
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith('b1', 'Wrong amount', expect.any(String));
  });

  it('offers no Void on a voided or an imported record, nor to a person who may not void', () => {
    for (const [id, who] of [['b2', me], ['b5', me], ['b1', { ...me, permissions: ['retail.cashbook.read', 'retail.banking.record'] } as Me]] as const) {
      draw(<BankingRecords />, seedBankings, who, `/staff/retail/banking?record=${id}`);
      expect(screen.getByTestId('cash-record').textContent, id).toMatch(/UGX/);
      expect(screen.queryByRole('button', { name: /^Void this/ }), id).toBeNull();
      if (id === 'b2') expect(screen.getByTestId('cash-record').textContent).toContain('Entered twice');
      cleanup();
    }
  });

  it('opens a day of several records whole, with its own total', () => {
    draw(<BankingRecords />, seedBankings);
    fireEvent.click(screen.getByRole('button', { name: /2 banking records.*UGX 5,000/ }));
    expect(figure()).toContain('UGX 5,000');
    expect(rowsOf(dayName(back(3), today))).toHaveLength(2);
    expect(screen.queryByRole('list', { name: 'Earlier days' })).toBeNull();
    expect(new URLSearchParams(window.location.search).get('on')).toBe(back(3));
  });

  it('shows ten records of a busy day, then the rest behind one row', () => {
    draw(<BankingRecords />, (c) => c.setQueryData(['retail', 'bankings', [branch], from, today], Array.from({ length: 14 }, (_, i) => banked(`x${i}`, today, 1000 + i))));
    expect(rowsOf(dayName(today, today))).toHaveLength(11);
    fireEvent.click(screen.getByRole('button', { name: /See all 14 banking records/ }));
    expect(rowsOf(dayName(today, today))).toHaveLength(14);
  });

  it('shows the days a link names, and an expense opens with Edit and Delete at its end', () => {
    const expense: Expense = { id: 'e1', branch_id: branch, business_date: back(40), amount_minor: 4000, category_name: 'Transport', item_name: 'Fuel', party_name: 'Test Vendor 01', explanation: 'To the bank', paid_from: 'savings', voided: false };
    draw(<ExpenseRecords />, (c) => c.setQueryData(['retail', 'expenses', [branch], back(40), back(40)], [expense]), me, `/staff/retail/expenses?day=${back(40)}&branch=${branch}`);
    const row = screen.getByRole('button', { name: /Fuel UGX 4,000 from savings$/ });
    fireEvent.click(row);
    const record = screen.getByTestId('cash-record');
    expect(record.textContent).toContain('ForTest Vendor 01');
    expect(record.textContent).toContain('ExplanationTo the bank');
    expect(within(record).getByRole('button', { name: 'Edit this expense' })).toBeTruthy();
    expect(within(record).getByRole('button', { name: 'Delete this expense' }).getAttribute('aria-expanded')).toBe('false');
  });

  // Review of #1560: the total named the shop chosen at the top while the rows were those of the link's shop.
  it('names the shop a link names over its figures, until another shop is chosen at the top', async () => {
    const [a, b] = (me.branches ?? []).map((x) => ({ id: x.id ?? '', name: x.name ?? '' }));
    if (!a || !b) throw new Error('the fabricated session has two shops');
    const spent = (id: string, shop: string, amount: number): Expense => ({ id, branch_id: shop, business_date: today, amount_minor: amount, item_name: 'Fuel', voided: false });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(['retail', 'expenses', [a.id], today, today], [spent('e1', a.id, 4000)]);
    client.setQueryData(['retail', 'expenses', [b.id], today, today], [spent('e2', b.id, 9000)]);
    const path = `/staff/retail/expenses?day=${today}&branch=${a.id}`;
    window.history.replaceState(null, '', path);
    const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory({ initialEntries: [path] }) });
    const at = (shop: string) => (
      <RouterContextProvider router={router}>
        <QueryClientProvider client={client}><StaffContext.Provider value={{ me, branch: shop }}><ExpenseRecords /></StaffContext.Provider></QueryClientProvider>
      </RouterContextProvider>
    );
    const { rerender } = render(at(ALL_BRANCHES));
    expect(figure()).toContain('UGX 4,000');
    expect(figure()).toContain(a.name);
    expect(figure()).not.toContain('All shops');
    rerender(at(b.id));
    await waitFor(() => expect(figure()).toContain('UGX 9,000'));
    expect(figure()).toContain(b.name);
    expect(figure()).not.toContain(a.name);
    expect(new URLSearchParams(window.location.search).has('branch')).toBe(false);
  });

  it('keeps the days chosen on a list a link opened on one day, also after a form took its place', () => {
    let days: ReturnType<typeof useCashDays> | undefined;
    const Days = () => {
      days = useCashDays('expenses');
      return null;
    };
    draw(<Days />, () => undefined, me, `/staff/retail/expenses?day=${back(3)}`);
    expect(days?.from).toBe(back(3));
    act(() => days?.set({ from: back(9), to: back(5) }));
    expect([days?.from, days?.to]).toEqual([back(9), back(5)]);
    const kept = window.location.search;
    cleanup();
    draw(<Days />, () => undefined, me, `/staff/retail/expenses${kept}`);
    expect([days?.from, days?.to]).toEqual([back(9), back(5)]);
  });

  it('says every shop was read when every shop is shown, though only one has a record', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(['retail', 'bankings', undefined, from, today], bankings);
    render(<QueryClientProvider client={client}><StaffContext.Provider value={{ me, branch: ALL_BRANCHES }}><BankingRecords /></StaffContext.Provider></QueryClientProvider>);
    expect(document.querySelector('.key-figure .covers')?.textContent).toBe('All shops');
  });
});

describe('a cash list of a person who saved their own order of levels (issue #1614)', () => {
  const user = listUser(me);
  const everyDay = (c: QueryClient) => c.setQueryData(['retail', 'bankings', [branch], '', today], bankings);

  it('opens on the levels in that order, on every day, with All first, never day by day', () => {
    writeChainOf(user, 'bankings', ['year', 'month', 'day']);
    draw(<BankingRecords />, everyDay);
    expect(screen.getByRole('button', { name: 'Days: Every day' })).toBeTruthy();
    expect(screen.queryByText('Earlier days')).toBeNull();
    const rows = [...document.querySelectorAll('.list-row')].map((r) => r.textContent ?? '');
    expect(rows[0]).toMatch(/^All/);
    // The levels in the saved order, opened on the newest month as a cash list does (issue #816), with All first on that level.
    expect(screen.getByRole('navigation', { name: 'Where you are' }).textContent).toContain(today.slice(0, 4));
    expect(rows.slice(1).every((r) => /^\w+day \d+ \w+ \d{4} /.test(r))).toBe(true);
    // The same money as the day view: every record not voided, once, on the All row.
    expect(rows[0]).toContain('UGX 16,000');
  });

  it('keeps Day by day, on its last 30 days, for a person who chose it', () => {
    writeChainOf(user, 'bankings', ['year', 'month', 'day']);
    keep(user, 'bankings.by', 'days');
    draw(<BankingRecords />, seedBankings);
    expect(screen.getByRole('button', { name: 'Days: Last 30 days' })).toBeTruthy();
    expect(rowsOf('Earlier days').length).toBeGreaterThan(0);
  });

  it('opens a person with no saved order day by day, as before', () => {
    draw(<BankingRecords />, seedBankings);
    expect(rowsOf('Earlier days').length).toBeGreaterThan(0);
  });

  it('goes back to the last 30 days when Day by day is tapped from the every-day start, and keeps that choice (review of #1615)', () => {
    writeChainOf(user, 'bankings', ['year', 'month', 'day']);
    draw(<BankingRecords />, (c) => { everyDay(c); seedBankings(c); });
    expect(screen.getByRole('button', { name: 'Days: Every day' })).toBeTruthy();
    fireEvent.click(document.body.querySelector('[data-tour="list-group-by"]') as HTMLElement);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Day by day/ }));
    expect(screen.getByRole('button', { name: 'Days: Last 30 days' })).toBeTruthy();
    expect(rowsOf('Earlier days').length).toBeGreaterThan(0);
    expect(figure()).toContain('UGX 16,000');
    expect(readKept(user, 'bankings.by')).toBe('days');
    expect(new URLSearchParams(window.location.search).get('days')).toBeNull();
  });

  // The other cash lists share CashRecords; each is drawn with its own saved order and its own every-day records.
  const day = { branch_id: branch, business_date: today, voided: false };
  // Two records a list each, on two days of the newest month, so the All row is more than one record and the days stand under it.
  const second = today.endsWith('-01') ? today : back(1);
  const two = (row: (id: string, on: string, amount: number) => object) => [row('1', today, 4000), row('2', second, 3000)];
  const LISTS: { list: CashList; key: unknown[]; rows: unknown[]; node: ReactElement }[] = [
    { list: 'expenses', key: ['retail', 'expenses', [branch], '', today], rows: two((id, on, amount) => ({ ...day, business_date: on, id: `e${id}`, amount_minor: amount, item_name: 'Test Fuel' })), node: <ExpenseRecords /> },
    { list: 'savings', key: ['retail', 'savings', [branch], '', today], rows: two((id, on, amount) => ({ ...day, business_date: on, id: `s${id}`, amount_minor: amount })), node: <SavingsRecords /> },
    { list: 'withdrawals', key: ['retail', 'withdrawals', [branch], '', today], rows: two((id, on, amount) => ({ ...day, business_date: on, id: `w${id}`, amount_minor: amount })), node: <WithdrawalRecords /> },
    { list: 'repayments', key: ['retail', 'repayments', [branch], '', today], rows: two((id, on, amount) => ({ id: `r${id}`, branch_id: branch, paid_on: on, amount_minor: amount, party_id: `p${id}`, party_name: `Test Owner 0${id}`, advance_id: 'a1' })), node: <RepaymentList onOpen={() => undefined} /> },
    { list: 'advances', key: ['retail', 'advances', [branch], false, '', today], rows: two((id, on, amount) => ({ ...day, business_date: on, id: `a${id}`, advance_no: `ADV-00000${id}`, principal_minor: amount, balance_minor: 0, repaid_minor: amount })), node: <AllAdvances onOpen={() => undefined} onOwing={() => undefined} /> },
  ];
  it.each(LISTS)('opens $list on its saved order, on every day, All first', ({ list, key, rows, node }) => {
    writeChainOf(user, list, list === 'repayments' ? ['year', 'month', 'person'] : ['year', 'month', 'day']);
    draw(node, (c) => { c.setQueryData(key, rows); c.setQueryData(['retail', 'advances', [branch], true, undefined, undefined], []); });
    expect(screen.getByRole('button', { name: 'Days: Every day' })).toBeTruthy();
    expect(screen.queryByText('Earlier days')).toBeNull();
    // The saved order: year, then month, opened on the newest month (issue #816), whose rows are its days, with All first over both records.
    expect(screen.getByRole('navigation', { name: 'Where you are' }).textContent).toContain(today.slice(0, 4));
    const shown = [...document.querySelectorAll('.list-row')].map((r) => r.textContent ?? '');
    expect(shown[0]).toMatch(/^All.*UGX 7,000/);
    expect(shown.slice(1).length).toBeGreaterThan(0);
    // Repayments have no day level (REPAYMENT_ORDER): the person who repaid is saved under the month instead.
    const under = list === 'repayments' ? /^Test Owner 0\d/ : /^\w+day \d+ \w+ \d{4} /;
    expect(shown.slice(1).every((r) => under.test(r))).toBe(true);
  });

  // Review of #1615 (item B): Savings links to that day's expenses with `?day=`; the link names the day, so it opens on it.
  it('opens a link that names a day on that day, day by day, never on the levels nor on every day', () => {
    writeChainOf(user, 'expenses', ['year', 'month', 'day']);
    const expense: Expense = { id: 'e9', branch_id: branch, business_date: back(40), amount_minor: 4000, item_name: 'Fuel', paid_from: 'savings', voided: false };
    draw(<ExpenseRecords />, (c) => c.setQueryData(['retail', 'expenses', [branch], back(40), back(40)], [expense]), me, `/staff/retail/expenses?day=${back(40)}&branch=${branch}`);
    expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Days: Every day' })).toBeNull();
    expect(screen.getByRole('button', { name: /Fuel UGX 4,000 from savings$/ })).toBeTruthy();
    expect(readKept(user, 'expenses.by')).toBeNull();
  });

  it('keeps the days of Still owing on its own rule, whatever order of Advances was saved', () => {
    writeChainOf(user, 'advances', ['year', 'month', 'day']);
    let days: ReturnType<typeof useCashDays> | undefined;
    const Days = () => {
      days = useCashDays('advances', true);
      return null;
    };
    draw(<Days />, () => undefined, me, '/staff/retail/advances?tab=owing');
    expect([days?.from, days?.name]).toEqual([from, 'Last 30 days']);
  });

  it('opens the Expenses report on every day for a person who saved the report\'s own order', () => {
    writeChainOf(user, 'expensesReport', ['year', 'month', 'day']);
    draw(<ExpensesReportScreen />, (c) => c.setQueryData(['retail', 'expenses', [branch], '', today], [{ ...day, id: 'e1', amount_minor: 4000, item_name: 'Test Fuel' }]), me, '/staff/retail/expenses/report');
    expect(screen.getByRole('button', { name: 'Days: Every day' })).toBeTruthy();
    // The report starts at the top of its levels: the years.
    expect(document.querySelector('.list-row')?.textContent ?? '').toMatch(new RegExp(`^${today.slice(0, 4)}.*UGX 4,000`));
  });

  it('opens the Expenses report on its last 30 days for a person who saved only the Expenses list\'s order', () => {
    writeChainOf(user, 'expenses', ['year', 'month', 'day']);
    draw(<ExpensesReportScreen />, (c) => c.setQueryData(['retail', 'expenses', [branch], from, today], [{ ...day, id: 'e1', amount_minor: 4000, item_name: 'Test Fuel' }]), me, '/staff/retail/expenses/report');
    expect(screen.getByRole('button', { name: 'Days: Last 30 days' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Days: Every day' })).toBeNull();
  });

  it('keeps Still owing on Largest first, whatever order of Advances was saved (ADR-237)', () => {
    writeChainOf(user, 'advances', ['year', 'month', 'day']);
    const owing = [{ ...day, id: 'a2', advance_no: 'ADV-000002', party_id: 'p1', party_name: 'Test Owner 01', principal_minor: 9000, repaid_minor: 0, balance_minor: 9000 }];
    draw(<AdvancesScreen />, (c) => {
      c.setQueryData(['retail', 'cash-parties'], []);
      c.setQueryData(['retail', 'advances', [branch], true, undefined, undefined], owing);
      c.setQueryData(['retail', 'advances-report', [branch]], { balance_minor: 9000, items: [] });
    }, me, '/staff/retail/advances?tab=owing');
    expect(rowsOf('Each advance').length).toBe(1);
    expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull();
  });

  it('counts only an order of levels the list has as the person\'s own', () => {
    localStorage.setItem(`bms.listChain.bankings.${user}`, '["bogus"]');
    expect(hasOwnOrder(user, 'bankings')).toBe(false);
    localStorage.setItem(`bms.listChain.bankings.${user}`, 'not json');
    expect(hasOwnOrder(user, 'bankings')).toBe(false);
    writeChainOf(user, 'bankings', ['month', 'day']);
    expect(hasOwnOrder(user, 'bankings')).toBe(true);
  });
});

describe('Advances', () => {
  const advance = (id: string, no: string, day: string, owes: number, party = 'p1', more: Partial<Advance> = {}): Advance => ({
    id, advance_no: no, branch_id: branch, business_date: day, party_id: party, party_name: party === 'p1' ? 'Test Owner 01' : 'Test Staff 01', principal_minor: 9000, repaid_minor: 9000 - owes, balance_minor: owes, voided: false, ...more,
  });
  const open = [advance('a1', 'ADV-000001', today, 4000), advance('a2', 'ADV-000002', back(50), 9000), advance('a3', 'ADV-000003', back(2), 1000, 'p2')];
  const seed = (c: QueryClient) => {
    c.setQueryData(['retail', 'cash-parties'], [{ id: 'p1', name: 'Test Owner 01', kind: 'owner', contact: '0700 000 017' }]);
    c.setQueryData(['retail', 'advances', [branch], true, undefined, undefined], open);
    c.setQueryData(['retail', 'advances', [branch], false, from, today], [open[0], open[2], advance('a4', 'ADV-000004', back(3), 0)]);
    c.setQueryData(['retail', 'advances-report', [branch]], { balance_minor: 14000, items: [
      { party_id: 'p2', party_name: 'Test Staff 01', count: 1, principal_minor: 9000, repaid_minor: 8000, balance_minor: 1000, oldest_advance_date: back(2) },
      { party_id: 'p1', party_name: 'Test Owner 01', count: 2, principal_minor: 18000, repaid_minor: 5000, balance_minor: 13000, oldest_advance_date: back(50) },
    ] });
  };

  it('opens on what is owed and who owes it, the most first; the person has Call one tap further', () => {
    draw(<AdvancesScreen />, seed, me, '/staff/retail/advances');
    expect(figure()).toMatch(/UGX 14,000/);
    expect(rowsOf('Who owes').map((r) => r?.slice(0, 13))).toEqual(['Test Owner 01', 'Test Staff 01']);
    fireEvent.click(screen.getByRole('button', { name: /^Test Owner 01/ }));
    expect(screen.getByRole('link', { name: 'Call Test Owner 01' })).toBeTruthy();
    // The oldest first: it is the one to ask for.
    expect(rowsOf('Advances still owing').map((r) => /ADV-\d+/.exec(r ?? '')?.[0])).toEqual(['ADV-000002', 'ADV-000001']);
  });

  it('lists every advance with a balance, the largest first, whatever its day', () => {
    draw(<AdvancesScreen />, seed, me, '/staff/retail/advances?tab=owing');
    expect(document.querySelector('.rh-days')).toBeNull();
    expect(figure()).toMatch(/UGX 14,000/);
    expect(rowsOf('Each advance').map((r) => /ADV-\d+/.exec(r ?? '')?.[0])).toEqual(['ADV-000002', 'ADV-000001', 'ADV-000003']);
  });

  it('says under All advances what older ones still owe, one tap from Still owing', () => {
    draw(<AdvancesScreen />, seed, me, '/staff/retail/advances?tab=all');
    expect(figure()).toMatch(/UGX 27,000.*3 advances, .*UGX 5,000 still owed/);
    fireEvent.click(screen.getByRole('button', { name: /^1 advance from other days still owes .*UGX 9,000/ }));
    expect(screen.getByRole('radio', { name: 'Still owing' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('list', { name: 'Each advance' })).toBeTruthy();
  });

  // Review of #1560: a group showed what was advanced under "Still owed to you".
  it('adds up what is still owed in the groups of Still owing, never what was advanced', () => {
    draw(<AdvancesScreen />, seed, me, `/staff/retail/advances?tab=owing&by=levels&drill=${encodeURIComponent('[]')}`);
    const drawn = [...document.querySelectorAll('.rt-drill-list .list-row')];
    const groups = drawn.map((r) => r.textContent ?? '');
    expect(groups.length).toBeGreaterThan(0);
    // The amount at the end of the row, the big one, never one named in the line under its title.
    const amounts = drawn.filter((r) => !r.textContent?.startsWith('All')).map((r) => Number((r.querySelector('.list-row-amount')?.textContent ?? '').replace(/\D/g, '')));
    // 4,000, 9,000 and 1,000 still owed; 27,000 was advanced.
    expect(amounts.reduce((n, m) => n + m, 0)).toBe(14000);
    expect(groups.every((t) => t.includes('Still owed to you in'))).toBe(true);
  });

  // Review of #1560: the server sends principal less repaid as the balance of a voided advance too.
  it('says nothing is owed on a voided advance', () => {
    const gone = advance('a9', 'ADV-000009', today, 9000, 'p1', { voided: true, void_reason: 'Entered twice' });
    draw(<AdvanceDetailView advance={gone} />, seed, me, '/staff/retail/advances');
    expect(figure()).toMatch(/Advanced, then voided.*UGX 9,000.*Nothing is owed on it/);
    expect(figure()).not.toContain('still owes');
  });

  it('comes back to the place in the list an advance was opened from', async () => {
    draw(<AdvancesScreen />, (c) => { seed(c); c.setQueryData(['retail', 'advance', 'a2'], open[1]); }, me, '/staff/retail/advances?tab=owing');
    document.documentElement.scrollTop = 640;
    fireEvent.click(screen.getByRole('button', { name: /ADV-000002/ }));
    expect(screen.getByRole('region', { name: 'Advance' })).toBeTruthy();
    expect(document.documentElement.scrollTop).toBe(0);
    act(() => window.history.back());
    await screen.findByRole('list', { name: 'Each advance' });
    expect(document.documentElement.scrollTop).toBe(640);
  });
});
