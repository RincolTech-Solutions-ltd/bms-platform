// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stepBack } from '../../../app/back';
import { businessToday, retail, type CashDailyRow } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';
import { CashDays, CashSummary, levelFigures } from './cash-summary';
import { otherDays } from '../../../app/ui/days-kit';

// Issue #1164 (ADR-168 as amended): the Cash summary is the drill-down of the other reports, shop, year, month, day, then the
// day's lines, with the totals of each level on its row (cash in, cash out, closing, expected), the open level in the address
// and Back one level up. Fabricated shops, days and amounts only.

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const admin = mockMe('admin');
const [a, b] = (admin.branches ?? []).flatMap((x) => (x.id ? [x.id] : []));
if (a === undefined || b === undefined) throw new Error('the mock admin needs two shops');

/** A day kept in the books: cash in 10,000 (the takings) and cash out 8,000 (expenses, a cash restock and the banking). */
const day = (branch_id: string, business_date: string, over: Partial<CashDailyRow> = {}): CashDailyRow => ({
  branch_id, business_date, ledger_basis: true, historical: false, cash_takings_minor: 10000, cash_sale_voids_minor: 0, expense_voids_minor: 0,
  advance_voids_minor: 0, repayment_voids_minor: 0, banking_voids_minor: 0, withdrawal_voids_minor: 0, expenses_minor: 2000, advances_out_minor: 0,
  repayments_in_minor: 0, withdrawals_in_minor: 0, banked_minor: 5000, cash_expected_minor: 8000, cash_purchases_minor: 1000, savings_minor: 0,
  savings_voids_minor: 0, opening_minor: 0, closing_minor: 2000, other_movements_minor: 0, expected_to_bank_minor: 5000, banking_flag: 'ok', ...over,
});

const rows: CashDailyRow[] = [
  day(a, '2026-10-07', { opening_minor: 4000, closing_minor: 6000, expected_to_bank_minor: 7000, banking_flag: 'shortfall', banking_difference_minor: -2000 }),
  day(a, '2026-10-05', { opening_minor: 2000, closing_minor: 4000 }),
  day(a, '2026-09-20', { closing_minor: 2000 }),
  day(b, '2026-10-02', { opening_minor: 1000, closing_minor: 3000 }),
];

function draw(list: CashDailyRow[] = rows, branch: string = ALL_BRANCHES) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <StaffContext.Provider value={{ me: admin, branch }}>
        <CashDays rows={list} range={{ from: '2026-09-01', to: '2026-10-31' }} />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

/** The row of a level, found by the start of its words. */
const head = (title: RegExp) => {
  const found = screen.getAllByRole('button', { name: title }).find((el) => el.classList.contains('list-row'));
  if (!found) throw new Error(`no row ${title}`);
  return found;
};
const trail = () => document.body.querySelector('nav[aria-label="Where you are"]') as HTMLElement | null;
const trailNames = () => (trail() ? within(trail() as HTMLElement).getAllByRole('listitem').map((li) => li.textContent) : []);

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('the Cash summary drill-down (issue #1164)', () => {
  // Issue #1162 (ADR-169 decision 6): the first crumb reads All on every list; the Cash summary opens on the newest month's
  // days as Expenses does (cash-totals.dom.test.tsx).
  it('opens on the newest month\'s days, each day row with its closing, cash in, cash out, expected and a shortfall in words', () => {
    draw();
    expect(trailNames()).toEqual(['All', 'Test Branch A (BR1)', '2026', 'October 2026']);
    // No day's lines until a day is chosen, and no Show every line anywhere.
    expect(document.body.textContent).not.toContain('Cash sales and payments');
    expect(screen.queryByRole('button', { name: 'Show every line' })).toBeNull();
    const seventh = head(/^Wednesday 7 October 2026/);
    expect(seventh.querySelector('.list-row-amount')?.textContent).toBe('In the shop UGX 6,000');
    for (const figure of ['In UGX 10,000', 'Out UGX 8,000', 'Shortfall: UGX 2,000 less than expected']) expect(seventh.textContent).toContain(figure);
    // Three figures a day at most (issue #1406): the cash expected is in the day.
    expect(seventh.textContent).not.toContain('Expected');
    // A day that matches says nothing about banking.
    expect(head(/^Monday 5 October 2026/).textContent).not.toMatch(/Shortfall|Surplus/);
    // The All row of the month: its two days added up, closing on its last day.
    const all = head(/^All/);
    for (const figure of ['2 days', 'In UGX 20,000', 'Out UGX 16,000', 'Expected UGX 16,000']) expect(all.textContent).toContain(figure);
    expect(all.querySelector('.list-row-amount')?.textContent).toBe('In the shop UGX 6,000');
  });

  it('opens a day straight onto its lines, the same figures as its row', () => {
    draw();
    fireEvent.click(head(/^Wednesday 7 October 2026/));
    expect(trailNames().at(-1)).toBe('Wednesday 7 October 2026');
    const card = document.body.querySelector('.cash-day') as HTMLElement;
    for (const line of ['Started the day with', 'Cash sales and payments', 'Banked', 'Cash in the shop at the end of the day', 'Cash expected', 'Shortfall: UGX 2,000 less than expected']) expect(card.textContent).toContain(line);
    expect(screen.queryByRole('button', { name: 'Show every line' })).toBeNull();
  });

  it('totals every year, month and shop from the same days, the closing at the end of the period', () => {
    draw();
    fireEvent.click(within(trail() as HTMLElement).getByRole('button', { name: '2026' }));
    const october = head(/^October 2026/);
    expect(october.textContent).toContain('2 days');
    expect(october.textContent).toContain('In UGX 20,000');
    expect(october.querySelector('.list-row-amount')?.textContent).toBe('In the shop UGX 6,000');
    expect(head(/^September 2026/).querySelector('.list-row-amount')?.textContent).toBe('In the shop UGX 2,000');

    fireEvent.click(within(trail() as HTMLElement).getByRole('button', { name: 'All' }));
    const shopA = head(/^Test Branch A/);
    expect(shopA.textContent).toContain('3 days');
    expect(shopA.textContent).toContain('In UGX 30,000');
    expect(shopA.textContent).toContain('Out UGX 24,000');
    expect(shopA.querySelector('.list-row-amount')?.textContent).toBe('In the shop UGX 6,000');
    expect(head(/^Test Branch B/).querySelector('.list-row-amount')?.textContent).toBe('In the shop UGX 3,000');
    // Both shops: each closes on its own last day, added together.
    expect(head(/^All/).querySelector('.list-row-amount')?.textContent).toBe('In the shop UGX 9,000');
  });

  // JUSTIFICATION-A3: must-fix 1 of the review of #1165; no case had other changes that were not zero.
  it('shows the ledger\'s other changes in the day and on the month and year rows, so the figures on screen add up', () => {
    // A manual journal of 3,000 to cash on hand on 5 October: opening 2,000, in 10,000, out 8,000, other 3,000, closing 7,000.
    // The next day of the shop opens on the 7,000 the books hold.
    const journal = [
      day(a, '2026-10-07', { opening_minor: 7000, closing_minor: 9000 }),
      day(a, '2026-10-05', { opening_minor: 2000, closing_minor: 4000, other_movements_minor: 3000 }),
    ];
    draw(journal, a);
    const fifth = head(/^Monday 5 October 2026/);
    for (const figure of ['In UGX 10,000', 'Out UGX 8,000']) expect(fifth.textContent).toContain(figure);
    expect(fifth.querySelector('.list-row-amount')?.textContent).toBe('In the shop UGX 7,000');
    // A day with no other change says nothing about it.
    expect(head(/^Wednesday 7 October 2026/).textContent).not.toContain('Other changes');

    fireEvent.click(within(trail() as HTMLElement).getByRole('button', { name: '2026' }));
    const october = head(/^October 2026/);
    // 2,000 + 20,000 - 16,000 + 3,000 = 9,000, the closing of the month's last day.
    for (const figure of ['In UGX 20,000', 'Out UGX 16,000', 'Other changes UGX 3,000']) expect(october.textContent).toContain(figure);
    expect(october.querySelector('.list-row-amount')?.textContent).toBe('In the shop UGX 9,000');
    fireEvent.click(within(trail() as HTMLElement).getByRole('button', { name: 'All' }));
    expect(head(/^2026/).textContent).toContain('Other changes UGX 3,000');

    // The day's card reads the same way: other changes, then the closing cash the books hold.
    fireEvent.click(head(/^2026/));
    fireEvent.click(head(/^October 2026/));
    fireEvent.click(head(/^Monday 5 October 2026/));
    const card = document.body.querySelector('.cash-day') as HTMLElement;
    expect(card.textContent).toContain('Other changes');
    expect(card.textContent).toContain('UGX 7,000');
  });

  it('leaves the shop level out when one shop is chosen at the top', () => {
    draw(rows.filter((r) => r.branch_id === a), a);
    expect(trailNames()).toEqual(['All', '2026', 'October 2026']);
  });

  it('shows a reader without the profit figures the cash expected only, never a cash in, out or closing worked out', () => {
    const cashier = rows.map(({ branch_id, business_date, cash_takings_minor, expenses_minor, banked_minor, cash_expected_minor }) => ({ branch_id, business_date, cash_takings_minor, expenses_minor, banked_minor, cash_expected_minor, ledger_basis: true, historical: false }));
    draw(cashier.filter((r) => r.branch_id === a), a);
    const seventh = head(/^Wednesday 7 October 2026/);
    expect(seventh.querySelector('.list-row-amount')?.textContent).toBe('Expected UGX 8,000');
    expect(seventh.textContent).not.toMatch(/In the shop|In UGX|Out UGX|Shortfall/);
  });
});

describe('Back one level at a time on the Cash summary (issue #1164, ADR-168)', () => {
  const depth = () => (JSON.parse(new URLSearchParams(window.location.search).get('drill') ?? '[]') as unknown[]).length;
  const crumbs = () => (trail() ? trailNames().length - 1 : 0);
  const deep = [[`branch:${a}`, 'Test Branch A (BR1)'], ['year:2026', '2026'], ['month:2026-09', 'September 2026']];

  it('keeps the open level in the address and walks it back one level per phone Back, to the shops', async () => {
    window.history.replaceState({ __TSR_index: 1 }, '', '/staff/retail/cash-summary');
    draw();
    expect(depth()).toBe(3);
    fireEvent.click(head(/^Wednesday 7 October 2026/));
    expect(depth()).toBe(4);
    for (let d = 3; d >= 0; d--) {
      act(() => window.history.back());
      await waitFor(() => expect(crumbs()).toBe(d));
    }
    expect(head(/^Test Branch B/)).toBeTruthy();
  });

  it('opens the level a reload lands on, not the newest', () => {
    window.history.replaceState(null, '', `/staff/retail/cash-summary?drill=${encodeURIComponent(JSON.stringify(deep))}`);
    draw();
    expect(trailNames()).toEqual(['All', ...deep.map(([, label]) => label)]);
    expect(head(/^Sunday 20 September 2026/)).toBeTruthy();
  });

  it('goes up one level in place with no earlier step, then to the parent', async () => {
    window.history.replaceState({ __TSR_index: 0 }, '', `/staff/retail/cash-summary?drill=${encodeURIComponent(JSON.stringify(deep))}`);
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

describe('the Cash summary page (issue #1164)', () => {
  it('keeps the period on top and opens a day named in the address straight onto its lines', async () => {
    window.history.replaceState(null, '', '/staff/retail/cash-summary?day=2026-10-05');
    vi.spyOn(retail, 'cashDaily').mockResolvedValue({ currency: 'UGX', from: '2026-10-05', to: '2026-10-05', items: [rows[1] as CashDailyRow] });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me: admin, branch: ALL_BRANCHES }}><CashSummary /></StaffContext.Provider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Cash sales and payments')).toBeTruthy();
    const page = document.body.innerHTML;
    expect(page.indexOf('data-tour="cash-window"')).toBeLessThan(page.indexOf('data-tour="cash-days"'));
    // One day of one shop is the day itself, with nothing to walk down (issue #1511).
    expect(screen.getByRole('article', { name: /^Test Branch A \(BR1\), 5 Oct/ })).toBeTruthy();
    expect(trailNames()).toEqual([]);
  });

  // Issue #1166: the days tapped while the days are still loading. The days used to push their newest levels over the sheet's own
  // history step when they arrived, which took the step's place and shut the sheet under the person's finger.
  // JUSTIFICATION-A3: a new regression test for the sheet that shut itself; no existing test covers a sheet open on arrival.
  it('keeps the Choose the days sheet open when the days arrive under it, and writes the newest level once it is closed', async () => {
    window.history.replaceState({ __TSR_index: 1 }, '', '/staff/retail/cash-summary');
    let answer: (value: Awaited<ReturnType<typeof retail.cashDaily>>) => void = () => {};
    vi.spyOn(retail, 'cashDaily').mockReturnValue(new Promise((done) => { answer = done; }));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me: admin, branch: ALL_BRANCHES }}><CashSummary /></StaffContext.Provider>
      </QueryClientProvider>,
    );
    expect(screen.getByText('Loading')).toBeTruthy();
    otherDays();
    expect(await screen.findByRole('dialog')).toBeTruthy();
    const today = businessToday();
    await act(async () => answer({ currency: 'UGX', from: today, to: today, items: [day(a, today)] }));
    await waitFor(() => expect(screen.queryByText('Loading')).toBeNull());
    await new Promise((done) => setTimeout(done, 50));
    expect(screen.queryByRole('dialog'), 'the sheet is still open').toBeTruthy();
    expect(new URLSearchParams(window.location.search).has('drill'), 'no level written over the sheet').toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('Cash that should be in the shop')).toBeTruthy();
  });

  // Issue #1832: the levels written when the sheet closes were read back one by one, so the list stood one level above the one in
  // the address. Whether it happened hung on whether the days came before or after the sheet was gone.
  it.each([
    ['the days of the newest month', ['2026-12-15', '2026-12-14'], ['All', '2026', 'December 2026']],
    ['the one day of the newest month', ['2026-12-01', '2026-11-30'], ['All', '2026', 'December 2026']],
  ])('opens %s the same whether they come before the sheet is closed or after', async (_name, days, names) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${days[0]}T12:00:00+03:00`) });
    const drawn = async (first: 'days' | 'sheet') => {
      window.history.replaceState({ __TSR_index: 1 }, '', '/staff/retail/cash-summary');
      let answer: (value: Awaited<ReturnType<typeof retail.cashDaily>>) => void = () => {};
      vi.spyOn(retail, 'cashDaily').mockImplementation(() => new Promise((done) => { answer = done; }));
      render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <StaffContext.Provider value={{ me: admin, branch: a }}><CashSummary /></StaffContext.Provider>
        </QueryClientProvider>,
      );
      fireEvent.click(screen.getByRole('button', { name: /^Days/ }));
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Days' })).getByText('Last 7 days'));
      const sheetGone = () => waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
        expect((window.history.state as { overlay?: number } | null)?.overlay ?? 0).toBe(0);
      });
      await sheetGone();
      otherDays();
      const come = () => act(async () => answer({ currency: 'UGX', from: days[1], to: days[0], items: days.map((d) => day(a, d)) }));
      const close = async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        await sheetGone();
      };
      if (first === 'days') { await come(); await close(); } else { await close(); await come(); }
      await waitFor(() => expect(new URLSearchParams(window.location.search).get('drill') ?? '').toContain(days[0]!.slice(0, 7)));
      await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
      const seen = { address: new URLSearchParams(window.location.search).get('drill'), names: trailNames(), text: document.body.querySelector('[data-tour="cash-days"]')?.textContent };
      cleanup();
      return seen;
    };
    const after = await drawn('sheet');
    expect(after.names.slice(0, 3)).toEqual(names);
    expect(await drawn('days')).toEqual(after);
    vi.useRealTimers();
  });
});

describe('the figures of a row on a phone (issue #1406)', () => {
  const words = (node: unknown) => render(<div>{node as never}</div>).container.textContent;
  it('says of a day only what needs a look beside its cash, and of the days of a month together how many they are', () => {
    const low = day(a, '2026-10-07', { closing_minor: -500, banking_flag: 'not_banked' });
    const one = levelFigures([low], true, true);
    expect(words(one.meta)).toBe('Not banked yet Below zero: something was entered wrongly.');
    expect(words(one.amount)).toMatch(/^In the shop /);
    const all = rows.filter((r) => r.branch_id === a);
    expect(words(levelFigures(all, false, true, true).meta)).toBe('3 days');
    // The row of the month one step up, and a laptop, say the rest.
    expect(words(levelFigures(all, false, true).meta)).toMatch(/^3 days In .* Out .* Expected /);
  });
});
