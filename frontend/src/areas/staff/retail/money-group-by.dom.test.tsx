// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Expense, Savings } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';
import { RecordsByShop } from './cash-ui';
import { CASH_ORDER, EXPENSE_LEVELS, EXPENSE_ORDER, readChainOf, writeChainOf } from './list-chain-state';

// Issue #1142 (ADR-169): the owner chooses the grouping of every money list in Group by, remembered per person and list. Expenses
// open shop, year, month, category, day as his old app's Expense records did, and may add the item; the other lists offer shop,
// year, month and day. Every level shows the count and the total. A fabricated set; names and amounts are fabricated.

const admin = mockMe('admin');
const user = admin.user_id ?? 'staff';
const a = admin.branches?.[0]?.id ?? '';

const fuel = { category_id: 'c-fuel', category_name: 'Test Fuel' };
const rent = { category_id: 'c-rent', category_name: 'Test Rent' };
const rows: Expense[] = [
  { id: 'e1', branch_id: a, business_date: '2026-10-05', amount_minor: 3000, ...fuel, item_id: 'i1', item_name: 'Test item 01' },
  { id: 'e2', branch_id: a, business_date: '2026-10-05', amount_minor: 2000, ...fuel, item_id: 'i2', item_name: 'Test item 02' },
  { id: 'e3', branch_id: a, business_date: '2026-10-07', amount_minor: 10000, ...rent, item_id: 'i3', item_name: 'Test item 03' },
  { id: 'e4', branch_id: a, business_date: '2026-09-20', amount_minor: 1000, ...fuel, item_id: 'i1', item_name: 'Test item 01' },
];
const FIGURES = {
  amount: (r: Expense) => r.amount_minor,
  category: (r: Expense) => ({ id: r.category_id, name: r.category_name }),
  item: (r: Expense) => ({ id: r.item_id, name: r.item_name }),
};

function expenses(list: 'expenses' | 'expensesReport' = 'expenses', fromTop = false, range?: { from: string; to: string }) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      {/* One shop chosen at the top of the page: the shop level is left out. */}
      <StaffContext.Provider value={{ me: admin, branch: a }}>
        <RecordsByShop list={list} fromTop={fromTop} range={range} levels={EXPENSE_ORDER} known={EXPENSE_LEVELS} figures={FIGURES} totalWord="Spent" rows={rows} empty="No expenses." what="expense" renderRow={(r) => <span>{r.item_name}</span>} />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const head = (title: RegExp) => {
  const found = within(document.body).getAllByRole('button', { name: title }).find((el) => el.classList.contains('list-row'));
  if (!found) throw new Error(`no group header ${title}`);
  return found;
};
const rowTitles = () => [...document.body.querySelectorAll('.rt-drill-list .list-row')].map((el) => el.querySelector('.list-row-title')?.textContent ?? el.textContent);
const allRow = () => document.body.querySelector('.rt-drill-list .list-row') as HTMLElement;
// Issue #1159: Group by is a small icon that opens a sheet; this opens it (once) and gives the sheet.
const groupBy = () => {
  if (!document.body.querySelector('[role="dialog"]')) fireEvent.click(document.body.querySelector('[data-tour="list-group-by"]') as HTMLElement);
  return document.body.querySelector('[role="dialog"]') as HTMLElement;
};
const closeGroupBy = () => fireEvent.click(within(groupBy()).getByRole('button', { name: 'Done' }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('Expenses open shop, year, month, category, day (issue #1142)', () => {
  it('has the category between the month and the day by default, the item on offer, and the cash lists by day', () => {
    expect(EXPENSE_ORDER).toEqual(['branch', 'year', 'month', 'category', 'day']);
    expect(EXPENSE_LEVELS).toEqual(['branch', 'year', 'month', 'category', 'day', 'item']);
    expect(CASH_ORDER).toEqual(['branch', 'year', 'month', 'day']);
  });

  it('opens the newest month on its categories, each with its count and total, and a category on its days with All first', () => {
    expenses();
    // The shop is chosen at the top, so the list starts at the year; arrival opens down to the newest month, whose categories
    // are two, so neither is picked for the person.
    expect(rowTitles()[0]).toBe('All');
    const fuelRow = head(/^Test Fuel/);
    expect(fuelRow.textContent).toContain('UGX 5,000');
    expect(fuelRow.textContent).toContain('2 expenses');
    expect(head(/^Test Rent/).textContent).toContain('UGX 10,000');
    fireEvent.click(fuelRow);
    // Below a category the day level keeps its All row: a record has one category, so All is exactly that share.
    expect(rowTitles()[0]).toBe('All');
    expect(head(/^Monday 5 October 2026/).textContent).toContain('UGX 5,000');
    fireEvent.click(head(/^Monday 5 October 2026/));
    expect(document.body.textContent).toContain('Test item 01');
    expect(document.body.textContent).toContain('Test item 02');
    expect(document.body.textContent).not.toContain('Test item 03');
  });
});

describe('Group by on the money lists (issue #1142)', () => {
  it('lets the owner make it shop, year, category, month, remembered for him and that list only', () => {
    expenses('expensesReport', true);
    // One shop is chosen at the top, so Group by does not list the shop (it stays first in the stored order).
    expect(within(groupBy()).getByText('Year, Month, Category, Day')).toBeTruthy();
    expect(within(groupBy()).queryByText('Shop')).toBeNull();
    expect(within(groupBy()).queryByRole('button', { name: 'Add Shop' })).toBeNull();
    fireEvent.click(within(groupBy()).getByRole('button', { name: 'Move Category up' }));
    expect(readChainOf(user, 'expensesReport', EXPENSE_ORDER, EXPENSE_LEVELS)).toEqual(['branch', 'year', 'category', 'month', 'day']);
    // Another list keeps its own order.
    expect(readChainOf(user, 'expenses', EXPENSE_ORDER, EXPENSE_LEVELS)).toEqual([...EXPENSE_ORDER]);
    // The report starts again at the top of the new order: the years, then the year's categories with totals across months.
    fireEvent.click(head(/^2026/));
    expect(head(/^Test Fuel/).textContent).toContain('UGX 6,000');
    expect(head(/^Test Fuel/).textContent).toContain('3 expenses');
    fireEvent.click(head(/^Test Fuel/));
    expect(head(/^October 2026/).textContent).toContain('UGX 5,000');
    expect(head(/^September 2026/).textContent).toContain('UGX 1,000');
  });

  it('on a phone groups with one tap and closes, and More choices has the whole order: moved, taken out, put back (issue #1444)', () => {
    vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
    expenses('expensesReport', true);
    const stored = () => readChainOf(user, 'expensesReport', EXPENSE_ORDER, EXPENSE_LEVELS);
    expect(within(groupBy()).queryByRole('button', { name: /^Move/ })).toBeNull();
    fireEvent.click(within(groupBy()).getByRole('button', { name: 'By month' }));
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    // Never a year under a month; the shop, chosen at the top, keeps its place.
    expect(stored()).toEqual(['branch', 'month', 'category', 'day']);
    expect(within(groupBy()).getByRole('button', { name: 'More choices Now by month, then category, then day' })).toBeTruthy();
    // A new order draws this list again, which shuts the sheet, on a laptop too.
    const full = (name: string) => {
      fireEvent.click(within(groupBy()).getByRole('button', { name: /^More choices/ }));
      fireEvent.click(within(groupBy()).getByRole('button', { name }));
    };
    full('Move Day up');
    expect(stored()).toEqual(['branch', 'month', 'day', 'category']);
    full('Remove Category');
    full('Add Item');
    expect(stored()).toContain('item');
    expect(stored()).not.toContain('category');
  });

  it('reads a stored order back, adds the item, and offers the usual order again', () => {
    writeChainOf(user, 'expensesReport', ['branch', 'year', 'item']);
    expenses('expensesReport', true);
    expect(within(groupBy()).getByText('Year, Item')).toBeTruthy();
    closeGroupBy();
    fireEvent.click(head(/^2026/));
    expect(head(/^Test item 01/).textContent).toContain('UGX 4,000');
    expect(head(/^Test item 01/).textContent).toContain('2 expenses');
    fireEvent.click(within(groupBy()).getByRole('button', { name: 'Use the usual order' }));
    expect(readChainOf(user, 'expensesReport', EXPENSE_ORDER, EXPENSE_LEVELS)).toEqual([...EXPENSE_ORDER]);
  });

  it('reopens the report where it was left with one shop chosen (review of #1143)', () => {
    const first = expenses('expensesReport', true);
    fireEvent.click(head(/^2026/));
    fireEvent.click(head(/^October 2026/));
    expect(head(/^Test Fuel/)).toBeTruthy();
    first.unmount();
    // Opened again fresh (no path in the address): the remembered place follows the levels drawn, which have no shop.
    window.history.replaceState(null, '', '/');
    expenses('expensesReport', true);
    expect(head(/^Test Fuel/).textContent).toContain('UGX 5,000');
    expect(head(/^Test Rent/)).toBeTruthy();
  });

  it('sums a Custom range at the category level, the All row included', () => {
    writeChainOf(user, 'expensesReport', ['branch', 'category', 'day']);
    // From 15 September to 6 October: both Test Fuel days and the September one, not the Test Rent of 7 October.
    expenses('expensesReport', true, { from: '2026-09-15', to: '2026-10-06' });
    expect(rowTitles()).toEqual(['All', expect.stringMatching(/^Test Fuel/)]);
    expect(allRow().textContent).toContain('UGX 6,000');
    expect(allRow().textContent).toContain('3 expenses');
    expect(head(/^Test Fuel/).textContent).toContain('UGX 6,000');
    fireEvent.click(head(/^Test Fuel/));
    expect(allRow().textContent).toContain('UGX 6,000');
    expect(head(/^Sunday 20 September 2026/).textContent).toContain('UGX 1,000');
  });

  it('offers the cash lists shop, year, month and day only, and draws a stored order', () => {
    const saved: Savings[] = [
      { id: 's1', branch_id: a, business_date: '2026-10-05', amount_minor: 4000 },
      { id: 's2', branch_id: a, business_date: '2025-12-31', amount_minor: 1000 },
    ];
    writeChainOf(user, 'savings', ['branch', 'day']);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <StaffContext.Provider value={{ me: admin, branch: ALL_BRANCHES }}>
          <RecordsByShop list="savings" figures={{ amount: (r: Savings) => r.amount_minor }} totalWord="Saved" rows={saved} empty="None." what="savings record" renderRow={(r) => <span>{r.id}</span>} />
        </StaffContext.Provider>
      </QueryClientProvider>,
    );
    const box = groupBy();
    expect(within(box).queryByRole('button', { name: 'Add Category' })).toBeNull();
    expect(within(box).queryByRole('button', { name: 'Add Item' })).toBeNull();
    expect(within(box).getByRole('button', { name: 'Add Year' })).toBeTruthy();
    expect(within(box).getByRole('button', { name: 'Add Month' })).toBeTruthy();
  });
});
