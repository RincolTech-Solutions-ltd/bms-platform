// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, waitFor } from '@testing-library/react';
import { stepBack } from '../../../app/back';
import type { Expense, Savings } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { RecordsByShop, cashExport } from './cash-ui';
import { cashGroups } from './cash-state';
import { CASH_ORDER, EXPENSE_ORDER } from './list-chain-state';
import { ALL_BRANCHES } from '../../../auth/branch';

// Issue #816, as the owner's old app did: the cash book record lists show a total at every group level (shop, year, month and,
// since issue #1139, the day, which opens straight onto that day's records), summed from the very rows the list shows, voided records counted apart. A fabricated
// set across two shops and two months; names and amounts are fabricated.

const admin = mockMe('admin');
const [a, b] = (admin.branches ?? []).map((x) => x.id ?? '');

const fuel = { category_id: 'c-fuel', category_name: 'Test Fuel' };
const rent = { category_id: 'c-rent', category_name: 'Test Rent' };
const rows: Expense[] = [
  { id: 'e1', branch_id: a, business_date: '2026-10-05', amount_minor: 3000, ...fuel, item_name: 'Test item 01' },
  { id: 'e2', branch_id: a, business_date: '2026-10-05', amount_minor: 2000, ...fuel, item_name: 'Test item 02' },
  { id: 'e3', branch_id: a, business_date: '2026-10-07', amount_minor: 10000, ...rent, item_name: 'Test item 03' },
  { id: 'e4', branch_id: a, business_date: '2026-10-06', amount_minor: 500, ...fuel, item_name: 'Test item 04', voided: true, void_reason: 'Entered twice' },
  { id: 'e5', branch_id: a, business_date: '2026-09-20', amount_minor: 1000, ...fuel, item_name: 'Test item 05' },
  { id: 'e6', branch_id: b, business_date: '2026-10-02', amount_minor: 4000, ...rent, item_name: 'Test item 06' },
  { id: 'e7', branch_id: b, business_date: '2026-09-03', amount_minor: 6000, ...fuel, item_name: 'Test item 07', historical: true },
];

const FIGURES = { amount: (r: Expense) => r.amount_minor, category: (r: Expense) => ({ id: r.category_id, name: r.category_name }) };

function show(list: Expense[] = rows) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <StaffContext.Provider value={{ me: admin, branch: ALL_BRANCHES }}>
        <RecordsByShop list="expenses" levels={CASH_ORDER} figures={FIGURES} totalWord="Spent" rows={list} empty="No expenses." what="expense" renderRow={(r) => <span>{r.item_name}</span>} />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

/** The header of a group that is still a picker row, found by the start of its words. */
const head = (title: RegExp, scope: HTMLElement = document.body) => {
  const found = within(scope).getAllByRole('button', { name: title }).find((el) => el.classList.contains('list-row'));
  if (!found) throw new Error(`no group header ${title}`);
  return found;
};
const trailNames = () => within(document.body.querySelector('nav[aria-label="Where you are"]') as HTMLElement).getAllByRole('listitem').map((li) => li.textContent);

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('cash book totals at every level (issue #816), one screen at a time (issue #1019)', () => {
  it('totals each shop, year, month and day of a fabricated set across two shops and two months', () => {
    show();
    // The newest month is open on arrival (issue #1139): the breadcrumb is the shop, the year and the month, and the screen
    // lists that month's days, never one day picked for the person. No record is on screen until a day is chosen.
    expect(trailNames()).toEqual(['All', 'Test Branch A (BR1)', '2026', 'October 2026']);
    expect(document.body.textContent).not.toContain('Test item 0');
    expect(head(/^Wednesday 7 October 2026/).textContent).toContain('UGX 10,000');
    // A day with only a voided record counts nothing and shows no total.
    const sixth = head(/^Tuesday 6 October 2026/);
    expect(sixth.textContent).toContain('Nothing counted, 1 voided (not counted)');
    expect(sixth.querySelector('.list-row-amount')).toBeNull();
    const fifth = head(/^Monday 5 October 2026/);
    expect(fifth.textContent).toContain('UGX 5,000');
    expect(fifth.textContent).toContain('2 expenses');

    // A day opens straight onto that day's records, whatever their category.
    fireEvent.click(fifth);
    expect(document.body.textContent).toContain('Test item 01');
    expect(document.body.textContent).toContain('Test item 02');
    expect(document.body.textContent).not.toContain('Test item 03');

    // The year crumb jumps back to the months, September beside October.
    const trail3 = within(document.body.querySelector('nav[aria-label="Where you are"]') as HTMLElement);
    fireEvent.click(trail3.getByRole('button', { name: '2026' }));
    expect(head(/^October 2026/).textContent).toContain('UGX 15,000');
    expect(head(/^October 2026/).textContent).toContain('3 expenses, 1 voided (not counted)');
    expect(head(/^September 2026/).textContent).toContain('UGX 1,000');

    // The root crumb jumps back to the shops, Test Branch B beside Test Branch A, each with its own total (a shop
    // crumb, like every other crumb, would instead jump to what it opened onto: that shop's own years).
    const trail4 = within(document.body.querySelector('nav[aria-label="Where you are"]') as HTMLElement);
    fireEvent.click(trail4.getByRole('button', { name: 'All' }));
    const shopA = head(/^Test Branch A/);
    expect(shopA.textContent).toContain('UGX 16,000');
    expect(shopA.textContent).toContain('Spent in 4 expenses, 1 voided (not counted)');
    const shopB = head(/^Test Branch B/);
    expect(shopB.textContent).toContain('UGX 10,000');
    expect(shopB.textContent).toContain('2 expenses, 1 imported from the old app');

    // The other shop's own months, reached the same way (chosen mid-flow, not on arrival, so its own single year is
    // still a row to tap, not opened on its own).
    fireEvent.click(shopB);
    fireEvent.click(head(/^2026/));
    expect(head(/^October 2026/).textContent).toContain('UGX 4,000');
    expect(head(/^September 2026/).textContent).toContain('UGX 6,000');
  });

  it('stays at the top after a remount once the person went back to the top, never opening the newest again (issue #1075 review)', () => {
    show();
    expect(trailNames()).toContain('October 2026');
    fireEvent.click(within(document.body.querySelector('nav[aria-label="Where you are"]') as HTMLElement).getByRole('button', { name: 'All' }));
    expect(new URLSearchParams(window.location.search).get('drill')).toBe('[]');
    cleanup();
    // The same address mounts the list again (Back from a record, the menu's own step): the top, as the person left it.
    show();
    expect(document.body.querySelector('nav[aria-label="Where you are"]')).toBeNull();
    expect(head(/^Test Branch A/)).toBeTruthy();
    expect(new URLSearchParams(window.location.search).get('drill')).toBe('[]');
  });

  it('opens the newest groups again when the period brings other records, not the path of rows no longer shown', () => {
    const { rerender } = show();
    expect(trailNames()).toContain('October 2026');
    const september = rows.filter((r) => r.business_date?.startsWith('2026-09'));
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <StaffContext.Provider value={{ me: admin, branch: ALL_BRANCHES }}>
          <RecordsByShop list="expenses" levels={CASH_ORDER} figures={FIGURES} totalWord="Spent" rows={september} empty="No expenses." what="expense" renderRow={(r) => <span>{r.item_name}</span>} />
        </StaffContext.Provider>
      </QueryClientProvider>,
    );
    // The newest month of the new period has one day only: it opens too, as there is nothing else to choose there.
    expect(trailNames()).toEqual(['All', 'Test Branch A (BR1)', '2026', 'September 2026', 'Sunday 20 September 2026']);
    expect(document.body.textContent).toContain('Test item 05');
  });

  // Issue #1816: the same records stay in hand, the days chosen leave out the opened month.
  it('closes an opened month the days chosen leave out, and Back is a level up', async () => {
    window.history.replaceState({ __TSR_index: 1 }, '', '/staff/retail/expenses');
    const page = (range: { from: string; to: string }) => (
      <QueryClientProvider client={new QueryClient()}>
        <StaffContext.Provider value={{ me: admin, branch: ALL_BRANCHES }}>
          <RecordsByShop list="expenses" levels={CASH_ORDER} figures={FIGURES} totalWord="Spent" rows={rows} range={range} empty="No expenses." what="expense" renderRow={(r) => <span>{r.item_name}</span>} />
        </StaffContext.Provider>
      </QueryClientProvider>
    );
    const { rerender } = render(page({ from: '2026-09-01', to: '2026-10-31' }));
    // It opens on the newest month; the person goes back one level and opens the older one.
    expect(trailNames()).toContain('October 2026');
    act(() => window.history.back());
    await waitFor(() => expect(trailNames()).toEqual(['All', 'Test Branch A (BR1)', '2026']));
    fireEvent.click(head(/^September 2026/));
    expect(trailNames()).toEqual(['All', 'Test Branch A (BR1)', '2026', 'September 2026']);
    rerender(page({ from: '2026-10-01', to: '2026-10-31' }));
    expect(trailNames()).toEqual(['All', 'Test Branch A (BR1)', '2026']);
    expect(head(/^October 2026/)).toBeTruthy();
    await waitFor(() => expect((JSON.parse(new URLSearchParams(window.location.search).get('drill') ?? '[]') as unknown[]).length).toBe(2));
    act(() => window.history.back());
    await waitFor(() => expect(trailNames()).toEqual(['All', 'Test Branch A (BR1)']));
  });

  it('shows the newest group open on arrival as the breadcrumb, not a long page of every shop, year and month', () => {
    show();
    // The point of issue #1019: a fresh visit never shows more than one level at a time, even on arrival; the cash
    // book's own "open the newest" (issue #816, down to the month since issue #1139) already answers "where the app
    // restores place", so the path is a breadcrumb from the first paint and only that month's days are listed.
    expect(trailNames()[0]).toBe('All');
    expect(within(document.body).queryAllByRole('button', { name: /^Test Branch B/ })).toHaveLength(0);
    expect(within(document.body).queryAllByRole('button', { name: /^September 2026/ })).toHaveLength(0);
  });

  it('draws every amount in tabular figures, in a header a thumb can reach', () => {
    show();
    for (const total of document.querySelectorAll('.list-row-amount')) expect(total.querySelector('.num')).not.toBeNull();
    // The root crumb (every shop) and the shop crumb (every year) each show several tappable group headers in turn.
    const root = within(document.body.querySelector('nav[aria-label="Where you are"]') as HTMLElement).getByRole('button', { name: 'All' });
    fireEvent.click(root);
    expect(document.querySelectorAll('.rt-drill-list button.list-row').length).toBeGreaterThanOrEqual(3);
  });

  it('shows no total when the reader may not see the amounts, only the count', () => {
    const noAmounts: Savings[] = [
      { id: 's1', branch_id: a, business_date: '2026-10-05' },
      { id: 's2', branch_id: a, business_date: '2026-10-06' },
    ];
    const groups = cashGroups(noAmounts, 'branch', {}, { amount: (r) => r.amount_minor }, () => 'Test Branch A');
    expect(groups[0]).toMatchObject({ count: 2 });
    expect(groups[0]?.totalMinor).toBeUndefined();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <StaffContext.Provider value={{ me: admin, branch: ALL_BRANCHES }}>
          <RecordsByShop list="savings" figures={{ amount: (r: Savings) => r.amount_minor }} totalWord="Saved" rows={noAmounts} empty="None." what="savings record" renderRow={(r) => <span>{r.id}</span>} />
        </StaffContext.Provider>
      </QueryClientProvider>,
    );
    expect(document.querySelector('.list-row-amount')).toBeNull();
    // Savings keeps the default levels (shop, year, month, day; issue #1139), so arrival opens the newest month: back to the shops
    // (the root crumb) to read the one shop's own row, as the old nested view would have shown it from the first paint.
    const root = within(document.body.querySelector('nav[aria-label="Where you are"]') as HTMLElement).getByRole('button', { name: 'All' });
    fireEvent.click(root);
    expect(head(/^Test Branch A/).textContent).toContain('2 savings records');
  });

  it('sums the same rows the list holds: the groups of a level add up to the level above', () => {
    const months = cashGroups(rows, 'month', { branchId: a }, FIGURES, () => '');
    const shop = cashGroups(rows, 'branch', {}, FIGURES, () => '').find((g) => g.key === a);
    expect(months.reduce((n, g) => n + (g.totalMinor ?? 0), 0)).toBe(shop?.totalMinor);
    expect(months.map((g) => [g.key, g.from, g.to])).toEqual([['2026-10', '2026-10-01', '2026-10-31'], ['2026-09', '2026-09-01', '2026-09-30']]);
  });
});

// Issue #1075 (FR-UXN-17): Back goes back one step at a time on Expenses and Savings too. The open level is in the address
// (`drill`), so the phone's Back walks it up one level per press, a reload opens the same level, and with no earlier step in
// the session the arrow's step goes up one level in place, then to the screen's parent.
describe.each([
  { list: 'expenses' as const, levels: EXPENSE_ORDER, deep: [[`branch:${a}`, 'Test Branch A (BR1)'], ['year:2026', '2026'], ['month:2026-09', 'September 2026']] },
  { list: 'savings' as const, levels: undefined, deep: [[`branch:${a}`, 'Test Branch A (BR1)'], ['year:2026', '2026'], ['month:2026-09', 'September 2026']] },
])('Back one step at a time on $list (issue #1075)', ({ list, levels, deep }) => {
  const draw = () => render(
    <QueryClientProvider client={new QueryClient()}>
      <StaffContext.Provider value={{ me: admin, branch: ALL_BRANCHES }}>
        <RecordsByShop list={list} levels={levels} figures={FIGURES} totalWord="Spent" rows={rows} empty="Nothing." what="record" renderRow={(r) => <span>{r.item_name}</span>} />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
  const depth = () => (JSON.parse(new URLSearchParams(window.location.search).get('drill') ?? '[]') as unknown[]).length;
  const crumbs = () => document.body.querySelector('nav[aria-label="Where you are"]') ? trailNames().length - 1 : 0;

  it('walks the newest place opened on arrival back one level per phone Back, to the shops', async () => {
    window.history.replaceState({ __TSR_index: 1 }, '', '/staff/retail/test');
    draw();
    const start = depth();
    // Arrival opens down to the newest month (issue #1139): shop, year and month; that month has several days.
    expect(start).toBe((levels ?? CASH_ORDER).indexOf('month') + 1);
    for (let d = start - 1; d >= 0; d--) {
      act(() => window.history.back());
      await waitFor(() => expect(crumbs()).toBe(d));
    }
    expect(head(/^Test Branch B/)).toBeTruthy();
  });

  it('opens the level a reload lands on, not the newest', () => {
    window.history.replaceState(null, '', `/staff/retail/test?drill=${encodeURIComponent(JSON.stringify(deep))}`);
    draw();
    expect(trailNames()).toEqual(['All', ...deep.map(([, label]) => label)]);
  });

  it('goes up one level in place with no earlier step, then to the parent', async () => {
    window.history.replaceState({ __TSR_index: 0 }, '', `/staff/retail/test?drill=${encodeURIComponent(JSON.stringify(deep))}`);
    draw();
    const toParent = vi.fn();
    for (let d = deep.length - 1; d >= 0; d--) {
      act(() => stepBack(toParent));
      await waitFor(() => expect(crumbs()).toBe(d));
    }
    expect(toParent).not.toHaveBeenCalled();
    act(() => stepBack(toParent));
    expect(toParent).toHaveBeenCalledTimes(1);
  });
});


// Issue #1139: the period chosen at the top of a list or report limits the drill-down: only the years, months and days in
// it appear, and every count and total is for it alone. Fabricated rows across October to December 2026.
describe('the period at the top limits the drill-down (issue #1139)', () => {
  const spread: Expense[] = [
    { id: 'r1', branch_id: a, business_date: '2026-10-20', amount_minor: 7000, ...fuel, item_name: 'Test item 11' },
    { id: 'r2', branch_id: a, business_date: '2026-11-10', amount_minor: 1000, ...fuel, item_name: 'Test item 12' },
    { id: 'r3', branch_id: a, business_date: '2026-11-20', amount_minor: 2000, ...rent, item_name: 'Test item 13' },
    { id: 'r4', branch_id: a, business_date: '2026-12-15', amount_minor: 3000, ...fuel, item_name: 'Test item 14' },
    { id: 'r5', branch_id: a, business_date: '2026-12-15', amount_minor: 500, ...rent, item_name: 'Test item 15' },
  ];
  const draw = (range: { from?: string; to?: string }, fromTop = true) => render(
    <QueryClientProvider client={new QueryClient()}>
      <StaffContext.Provider value={{ me: admin, branch: ALL_BRANCHES }}>
        <RecordsByShop list="expensesReport" levels={CASH_ORDER} range={range} fromTop={fromTop} figures={FIGURES} totalWord="Spent" rows={spread} empty="No expenses." what="expense" renderRow={(r) => <span>{r.item_name}</span>} />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );

  it('shows only the months and days of a custom range, with their totals for that range alone', () => {
    draw({ from: '2026-11-16', to: '2026-12-16' });
    // A report opens at the top: the shop, with only what is in the range counted.
    expect(document.body.querySelector('nav[aria-label="Where you are"]')).toBeNull();
    const shop = head(/^Test Branch A/);
    expect(shop.textContent).toContain('UGX 5,500');
    expect(shop.textContent).toContain('3 expenses');
    fireEvent.click(shop);
    expect(head(/^2026/).textContent).toContain('UGX 5,500');
    fireEvent.click(head(/^2026/));
    // October and 10 November are before the range: October is not a month here, and November counts only the 20th.
    expect(within(document.body).queryAllByRole('button', { name: /^October 2026/ })).toHaveLength(0);
    expect(head(/^November 2026/).textContent).toContain('UGX 2,000');
    expect(head(/^December 2026/).textContent).toContain('UGX 3,500');
    fireEvent.click(head(/^November 2026/));
    expect(within(document.body).queryAllByRole('button', { name: /^Tuesday 10 November 2026/ })).toHaveLength(0);
    fireEvent.click(head(/^Friday 20 November 2026/));
    expect(document.body.textContent).toContain('Test item 13');
    expect(document.body.textContent).not.toContain('Test item 12');
  });

  it('goes year, month, day and straight onto that day\'s records', () => {
    draw({ from: '2026-12-01', to: '2026-12-31' });
    fireEvent.click(head(/^Test Branch A/));
    fireEvent.click(head(/^2026/));
    fireEvent.click(head(/^December 2026/));
    const day = head(/^Tuesday 15 December 2026/);
    expect(day.textContent).toContain('UGX 3,500');
    fireEvent.click(day);
    expect(document.body.textContent).toContain('Test item 14');
    expect(document.body.textContent).toContain('Test item 15');
    expect(trailNames()).toEqual(['All', 'Test Branch A (BR1)', '2026', 'December 2026', 'Tuesday 15 December 2026']);
  });

  it('says the period is empty when no record falls in it', () => {
    draw({ from: '2026-01-01', to: '2026-01-31' });
    expect(document.body.textContent).toContain('No expenses.');
  });

  it('opens the newest month of the range on a list, never a month after it', () => {
    draw({ from: '2026-10-01', to: '2026-11-30' }, false);
    expect(trailNames()).toEqual(['All', 'Test Branch A (BR1)', '2026', 'November 2026']);
    expect(head(/^Friday 20 November 2026/)).toBeTruthy();
    expect(head(/^Tuesday 10 November 2026/)).toBeTruthy();
  });

  it('leaves the shop out when one shop is chosen at the top of the page', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <StaffContext.Provider value={{ me: admin, branch: a ?? null }}>
          <RecordsByShop list="expensesReport" levels={CASH_ORDER} range={{ from: '2026-11-16', to: '2026-12-16' }} fromTop figures={FIGURES} totalWord="Spent" rows={spread} empty="No expenses." what="expense" renderRow={(r) => <span>{r.item_name}</span>} />
        </StaffContext.Provider>
      </QueryClientProvider>,
    );
    expect(within(document.body).queryAllByRole('button', { name: /^Test Branch A/ })).toHaveLength(0);
    expect(head(/^2026/).textContent).toContain('UGX 5,500');
  });
});

// JUSTIFICATION-A3: issue #1243's records lists hand their Export the level on screen; a list without one draws none.
describe('a records list and its Export (issue #1243, ADR-196)', () => {
  it('offers Export with the level and the shop open on screen, and none where the list has no export', async () => {
    const params = vi.fn((level: string | undefined, sel: { branchId?: string }) => ({ level, branch_id: sel.branchId ? [sel.branchId] : undefined }));
    const list = (exporting?: Parameters<typeof RecordsByShop<Expense>>[0]['exporting']) => (
      <QueryClientProvider client={new QueryClient()}>
        <StaffContext.Provider value={{ me: admin, branch: ALL_BRANCHES }}>
          <RecordsByShop list="expenses" levels={CASH_ORDER} figures={FIGURES} totalWord="Spent" rows={rows} empty="No expenses." what="expense" renderRow={(r) => <span>{r.item_name}</span>} exporting={exporting} />
        </StaffContext.Provider>
      </QueryClientProvider>
    );
    render(list());
    expect(head(/^Wednesday 7 October 2026/)).toBeTruthy();
    expect(within(document.body).queryByRole('button', { name: 'Export' })).toBeNull();
    cleanup();

    render(list({ key: 'retail.export.expenses', what: 'the expenses on screen', params }));
    expect(within(document.body).getByRole('button', { name: 'Export' })).toBeTruthy();
    // The newest month opens on arrival: Export takes its days, in the shop opened above them.
    await waitFor(() => expect(params).toHaveBeenLastCalledWith('day', expect.objectContaining({ branchId: a })));
  });
});

// JUSTIFICATION-A3: issue #1243 slice 2 gives Banking, Savings, Withdrawals and Advances the same Export, fed by cashExport.
describe('the Export of the cash book record lists (issue #1243 slice 2, ADR-196)', () => {
  it('sends the level, the shop opened or the shops read, the days, the person opened and the list filter', () => {
    const banking = cashExport('retail.export.banking', 'the bankings on screen', ['s1', 's2']);
    expect(banking.key).toBe('retail.export.banking');
    expect(banking.params('month', { from: '2026-12-01', to: '2026-12-31' }))
      .toEqual({ level: 'month', branch_id: ['s1', 's2'], from: '2026-12-01', to: '2026-12-31', person_id: undefined });
    expect(banking.params('day', { branchId: 's2', personId: 'p1', from: '2026-12-14', to: '2026-12-14' }))
      .toEqual({ level: 'day', branch_id: ['s2'], from: '2026-12-14', to: '2026-12-14', person_id: 'p1' });
    const owing = cashExport('retail.export.advances', 'the advances on screen', undefined, { open_only: 'true' });
    expect(owing.params(undefined, {})).toEqual({ level: undefined, branch_id: undefined, from: undefined, to: undefined, person_id: undefined, open_only: 'true' });
  });

  it('draws the Export on a bankings list that is given one', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <StaffContext.Provider value={{ me: admin, branch: ALL_BRANCHES }}>
          <RecordsByShop list="bankings" levels={CASH_ORDER} figures={FIGURES} totalWord="Banked" rows={rows} empty="Nothing banked." what="banking record" renderRow={(r) => <span>{r.item_name}</span>} exporting={cashExport('retail.export.banking', 'the bankings on screen', undefined)} />
        </StaffContext.Provider>
      </QueryClientProvider>,
    );
    expect(within(document.body).getByRole('button', { name: 'Export' })).toBeTruthy();
  });
});
