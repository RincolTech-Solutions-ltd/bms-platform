// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { StockMovement, UsageSummaryQuery } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { summariseUsage } from '../../../api/retail-grouping-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';
import { otherDays, takeDays } from '../../../app/ui/days-kit';
import { writeDrillPath } from './drill-ui';

// Past usage and damage grouped by shop, year, month, day, category and item with totals (issue #816, as the owner's old app
// did; the year and the day of issue #1139, as All sales opens): the
// groups are the server's sums (GET /retail/usage/summary, here the mock's same rules over the rows), the cost only when the
// server sends it (retail.profit.read), the count and the quantity for everyone who may read the list. A fabricated set across
// two shops and two months; items and costs are fabricated.

vi.setConfig({ testTimeout: 20000 });

const summary = vi.fn();
const history = vi.fn();

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail, usageSummary: (q: unknown) => summary(q), usageHistory: (q: unknown) => history(q),
      // Answers after the select for it is on the page, as a server does.
      listProducts: () => new Promise((answer) => { setTimeout(() => answer([{ id: 'p1', code: 'BU-01', description: 'Test bulb' }]), 50); }),
    },
  };
});

const { UsageHistoryPage } = await import('./usage-history');

const admin = mockMe('admin');
const seller = mockMe('sales');
const a = admin.branches?.[0]?.id ?? '';
const b = admin.branches?.[1]?.id ?? '';

const move = (id: string, day: string, branch: string, product: 'p1' | 'p2', kind: 'usage' | 'damage', qty: string, cost: number): StockMovement => ({
  id, at: `${day}T09:00:00Z`, branch_id: branch, product_id: product, code: product === 'p1' ? 'BU-01' : 'PA-05', description: product === 'p1' ? 'Test bulb' : 'Test paint',
  unit: product === 'p1' ? 'piece' : 'litre', kind, qty: `-${qty}`, note: 'Test reason', unit_cost_minor: cost, line_cost_minor: Math.round(Number(qty) * cost),
});
// Head office: October 3,000 + 750, September 1,500. Second shop: October 6,000, September 3,000.
const rows = [
  move('m1', '2026-10-10', a, 'p1', 'usage', '2', 1500),
  move('m2', '2026-10-12', a, 'p2', 'damage', '0.5', 1500),
  move('m3', '2026-09-25', a, 'p1', 'usage', '1', 1500),
  move('m4', '2026-10-03', b, 'p1', 'usage', '4', 1500),
  move('m5', '2026-09-28', b, 'p2', 'damage', '2', 1500),
];

function arrange(withCost: boolean) {
  const shown = withCost ? rows : rows.map(({ unit_cost_minor: _u, line_cost_minor: _l, ...m }) => m);
  summary.mockImplementation((q: UsageSummaryQuery) => Promise.resolve(summariseUsage(shown, q, {
    cost: withCost,
    branchName: (id) => (id === a ? 'Test Branch A' : 'Test Branch B'),
    product: (id) => (id === 'p1' ? { name: 'Test bulb', categoryId: 'c1', categoryName: 'Test lights', unit: 'piece' } : { name: 'Test paint', categoryId: 'c2', categoryName: 'Test paints', unit: 'litre' }),
    day: (m) => (m.at ?? '').slice(0, 10),
  })));
  history.mockImplementation((q: { productId?: string; branchId?: string; from: string; to: string }) => Promise.resolve({
    items: shown.filter((m) => (!q.productId || m.product_id === q.productId) && (!q.branchId || m.branch_id === q.branchId) && (m.at ?? '') >= q.from && (m.at ?? '').slice(0, 10) <= q.to),
  }));
}

function show(me: typeof admin, branch: string = ALL_BRANCHES): ReactElement {
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch }}><UsageHistoryPage /></StaffContext.Provider>
    </QueryClientProvider>
  );
}

// One level at a time (issue #1019): only the current screen's own groups are ever in the document at once, so a group's
// header is found in the whole page, never scoped to a parent's body (there is none any more).
const head = async (title: RegExp) => {
  await waitFor(() => expect(screen.getAllByRole('button', { name: title }).some((el) => el.classList.contains('list-row'))).toBe(true));
  return screen.getAllByRole('button', { name: title }).find((el) => el.classList.contains('list-row')) as HTMLElement;
};

beforeAll(() => {
  // Only the date. The days each test chooses are over 31, so the list opens by its levels (issue #1837; few days: few-days.dom.test.tsx).
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-10T09:00:00Z'));
});

afterAll(() => {
  vi.useRealTimers();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  summary.mockReset();
  history.mockReset();
});

/** Chooses the days from `from` to today, 10 November, in the sheet, as a person does, and waits until the sheet is off the history. */
async function daysFrom(from: string) {
  const sheet = otherDays();
  fireEvent.change(within(sheet).getByLabelText('From'), { target: { value: from } });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Show these days' }));
  await waitFor(() => expect((window.history.state as { overlay?: number } | null)?.overlay).toBeUndefined());
}

/** Waits until the address holds this many levels and no sheet's step is over it. */
const stepsOff = (levels: number) => waitFor(() => {
  expect((JSON.parse(new URLSearchParams(window.location.search).get('drill') ?? '[]') as unknown[]).length).toBe(levels);
  expect((window.history.state as { overlay?: number } | null)?.overlay).toBeUndefined();
});

describe('Past usage and damage grouped (issue #816)', () => {
  it('totals each shop, year, month, day, category and item of a fabricated set across two shops and two months', async () => {
    arrange(true);
    render(show(admin));
    await daysFrom('2026-09-01');
    fireEvent.click(screen.getByRole('radio', { name: 'Grouped' }));
    const shopA = await head(/^Test Branch A/);
    expect(shopA.textContent).toContain('UGX 5,250');
    expect(shopA.textContent).toContain('3 records: 2 used, 1 damaged, at buying price');
    expect((await head(/^Test Branch B/)).textContent).toContain('UGX 9,000');
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'branch', chain: ['branch', 'year', 'month', 'day', 'category', 'item'], from: '2026-09-01', to: '2026-11-10' }));

    fireEvent.click(shopA);
    const year = await head(/^2026/);
    expect(year.textContent).toContain('UGX 5,250');
    fireEvent.click(year);
    const october = await head(/^October 2026/);
    expect(october.textContent).toContain('UGX 3,750');
    expect((await head(/^September 2026/)).textContent).toContain('UGX 1,500');
    fireEvent.click(october);
    const tenth = await head(/^Sat 10 Oct/);
    expect(tenth.textContent).toContain('UGX 3,000');
    expect((await head(/^Mon 12 Oct/)).textContent).toContain('UGX 750');
    fireEvent.click(tenth);
    const lights = await head(/^Test lights/);
    expect(lights.textContent).toContain('UGX 3,000');
    expect(document.body.textContent).not.toContain('Test paints');
    fireEvent.click(lights);
    const bulb = await head(/^Test bulb/);
    expect(bulb.textContent).toContain('2 pieces taken out, 1 record: 1 used');
    expect(bulb.textContent).toContain('UGX 3,000');
    // The item opens onto the list's own rows, read with the shop, the day and the item opened above.
    fireEvent.click(bulb);
    await waitFor(() => expect(screen.getAllByTestId('usage-row')).toHaveLength(1));
    expect(history).toHaveBeenLastCalledWith(expect.objectContaining({ branchId: a, productId: 'p1', from: '2026-10-10', to: '2026-10-10' }));
  });

  // Issue #1139: with one shop chosen at the top of the page the shop level would be a single row: it starts at that shop's years.
  it('leaves the shop out with one shop chosen at the top, starting at the years of that shop', async () => {
    arrange(true);
    render(show(admin, a));
    await daysFrom('2026-09-01');
    const year = await head(/^2026/);
    expect(year.textContent).toContain('UGX 5,250');
    expect(screen.queryAllByRole('button', { name: /^Test Branch/ })).toHaveLength(0);
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'year', chain: ['year', 'month', 'day', 'category', 'item'], branchId: a }));
  });

  it('takes the groups of the last days away while others load, and with no internet says so (issue #1731)', async () => {
    arrange(true);
    const settled = () => waitFor(() => expect((window.history.state as { overlay?: number } | null)?.overlay).toBeUndefined());
    render(show(admin));
    fireEvent.click(screen.getByRole('radio', { name: 'Grouped' }));
    await head(/^Test Branch A/);
    summary.mockImplementation(() => new Promise(() => undefined));
    takeDays('This month');
    expect(await screen.findByText('Loading')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/UGX/);
    await settled();
    onlineManager.setOnline(false);
    try {
      takeDays('Today');
      expect(await screen.findByText('This list is not on this phone. It shows when you are online.')).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/UGX/);
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('closes an opened month with none of the days chosen, and what was opened above it stays (issue #1814)', async () => {
    arrange(true);
    render(show(admin));
    await daysFrom('2026-09-01');
    fireEvent.click(await head(/^Test Branch A/));
    fireEvent.click(await head(/^2026/));
    fireEvent.click(await head(/^September 2026/));
    await head(/^Fri 25 Sep/);
    const crumbs = () => screen.getByRole('navigation', { name: 'Where you are' }).textContent;
    await daysFrom('2026-10-01');
    expect((await head(/^October 2026/)).textContent).toContain('UGX 3,750');
    const trail = crumbs();
    expect(trail).toContain('Test Branch A');
    expect(trail).toContain('2026');
    expect(trail).not.toContain('September');
    expect(summary.mock.calls.map(([q]) => q as UsageSummaryQuery).filter((q) => q.from && q.to && q.from > q.to)).toEqual([]);
    // Back is one step: the years of the shop, never the same months again.
    await stepsOff(2);
    window.history.back();
    await waitFor(() => expect(crumbs()).toBe('AllTest Branch A'));
    await head(/^2026/);
  });

  it('closes several levels at once, and Back is still one step (issue #1814)', async () => {
    arrange(true);
    render(show(admin));
    await daysFrom('2026-09-01');
    fireEvent.click(await head(/^Test Branch A/));
    fireEvent.click(await head(/^2026/));
    fireEvent.click(await head(/^September 2026/));
    fireEvent.click(await head(/^Fri 25 Sep/));
    fireEvent.click(await head(/^Test lights/));
    await head(/^Test bulb/);
    await daysFrom('2026-10-01');
    await head(/^October 2026/);
    await stepsOff(2);
    window.history.back();
    await head(/^2026/);
    window.history.back();
    await head(/^Test Branch B/);
  });

  // Issue #1816: the three ways a Back or a Forward still met the closed period.
  const drill = () => (JSON.parse(new URLSearchParams(window.location.search).get('drill') ?? '[]') as unknown[]).length;
  const crumbs = () => screen.getByRole('navigation', { name: 'Where you are' }).textContent;
  const step = () => (window.history.state as { __TSR_index?: number } | null)?.__TSR_index;
  const still = () => act(() => new Promise<void>((done) => setTimeout(done, 150)));

  it('opened again with a remembered place outside its days: the first Back is a level up (issue #1816)', async () => {
    arrange(true);
    writeDrillPath(admin.user_id ?? 'staff', 'usage', new Map([[`/branch:${a}`, 'Test Branch A'], [`/branch:${a}/year:2026`, '2026'], [`/branch:${a}/year:2026/month:2026-07`, 'July 2026'], [`/branch:${a}/year:2026/month:2026-07/day:2026-07-04`, 'Sat 4 Jul']]));
    window.history.replaceState({ __TSR_index: 1 }, '', '/staff/retail/usage-history');
    render(show(admin));
    // The page opens on the last 30 days: July closes with its year, and the shop stays open on its days (issue #1837).
    await waitFor(() => expect(crumbs()).toBe('AllTest Branch A'));
    await stepsOff(1);
    await still();
    expect(crumbs()).toBe('AllTest Branch A');
    window.history.back();
    await head(/^Test Branch A/);
    expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull();
  });

  it('a crumb tapped from deeper, then days without that month: one Back shows another screen (issue #1816)', async () => {
    arrange(true);
    window.history.replaceState({ __TSR_index: 1 }, '', '/staff/retail/usage-history?drill=%5B%5D');
    render(show(admin));
    await daysFrom('2026-09-01');
    fireEvent.click(await head(/^Test Branch A/));
    fireEvent.click(await head(/^2026/));
    fireEvent.click(await head(/^September 2026/));
    fireEvent.click(await head(/^Fri 25 Sep/));
    await head(/^Test lights/);
    // To a crumb inside the month that closes.
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Where you are' })).getByRole('button', { name: 'September 2026' }));
    await head(/^Fri 25 Sep/);
    await daysFrom('2026-10-01');
    await head(/^October 2026/);
    await stepsOff(2);
    await still();
    window.history.back();
    await head(/^2026/);
    expect(crumbs()).toBe('AllTest Branch A');
  });

  it('a crumb tapped above the month, then days without it: one Back is a level up (issue #1816)', async () => {
    arrange(true);
    window.history.replaceState({ __TSR_index: 1 }, '', '/staff/retail/usage-history?drill=%5B%5D');
    render(show(admin));
    await daysFrom('2026-09-01');
    fireEvent.click(await head(/^Test Branch A/));
    fireEvent.click(await head(/^2026/));
    fireEvent.click(await head(/^September 2026/));
    await head(/^Fri 25 Sep/);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Where you are' })).getByRole('button', { name: '2026' }));
    await head(/^September 2026/);
    await daysFrom('2026-10-01');
    await waitFor(() => expect(screen.queryAllByRole('button', { name: /^September 2026/ })).toHaveLength(0));
    await stepsOff(2);
    await still();
    window.history.back();
    await head(/^2026/);
    expect(crumbs()).toBe('AllTest Branch A');
  });

  it('Forward after a month closed stays where the screen is, in the address too (issue #1816)', async () => {
    arrange(true);
    window.history.replaceState({ __TSR_index: 1 }, '', '/staff/retail/usage-history?drill=%5B%5D');
    render(show(admin));
    await daysFrom('2026-09-01');
    fireEvent.click(await head(/^Test Branch A/));
    fireEvent.click(await head(/^2026/));
    fireEvent.click(await head(/^September 2026/));
    await head(/^Fri 25 Sep/);
    await daysFrom('2026-10-01');
    await head(/^October 2026/);
    await stepsOff(2);
    const at = step();
    window.history.forward();
    await still();
    expect(drill()).toBe(2);
    expect(step()).toBe(at);
    expect(crumbs()).toBe('AllTest Branch A2026');
  });

  // Issue #1139: a custom period at the top limits the years, months and days, and their totals are for it alone.
  it('shows only the months and days of the period chosen at the top', async () => {
    arrange(true);
    render(show(admin));
    await daysFrom('2026-09-01');
    fireEvent.click(screen.getByRole('radio', { name: 'Grouped' }));
    await head(/^Test Branch A/);
    await daysFrom('2026-10-01');
    const shopA = await head(/^Test Branch A/);
    await waitFor(() => expect(shopA.textContent).toContain('UGX 3,750'));
    fireEvent.click(shopA);
    fireEvent.click(await head(/^2026/));
    await head(/^October 2026/);
    expect(screen.queryAllByRole('button', { name: /^September 2026/ })).toHaveLength(0);
    expect(summary.mock.calls.at(-1)?.[0]).toMatchObject({ level: 'month', branchId: a, from: '2026-10-01', to: '2026-11-10' });
  });

  // JUSTIFICATION-A3: the lead's note on the review of 178bacf asked for this DOM test (chain ending at category, flat search).
  // Rows under a group carry every level opened above and the flat search, and a chain that ends at category (one stored
  // earlier) is never used: the levels are always shop, year, month, day, category and item (issue #1139).
  it('reads the rows with every level and the flat search, and never stops the chain at category', async () => {
    arrange(true);
    localStorage.setItem(`bms.listChain.usage.${admin.user_id}`, JSON.stringify(['branch', 'month', 'category']));
    render(show(admin));
    await daysFrom('2026-09-01');
    summary.mockClear();
    fireEvent.change(screen.getByLabelText('Item (start of a word in its name, or its code)'), { target: { value: 'bulb' } });
    // The select is there before the items found are, and choosing one it does not hold yet chooses nothing (issue #1682).
    await screen.findByRole('option', { name: 'Test bulb (BU-01)' });
    fireEvent.change(screen.getByLabelText('Choose the item'), { target: { value: 'p1' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Grouped' }));
    const shopA = await head(/^Test Branch A/);
    // Only the bulb counts once the search chose it: 2 in October and 1 in September at head office.
    await waitFor(() => expect(shopA.textContent).toContain('UGX 4,500'));
    fireEvent.click(shopA);
    fireEvent.click(await head(/^2026/));
    const october = await head(/^October 2026/);
    fireEvent.click(october);
    // The paint's day (12 October) is gone once the search chose the bulb.
    expect(screen.queryAllByRole('button', { name: /^Mon 12 Oct/ })).toHaveLength(0);
    fireEvent.click(await head(/^Sat 10 Oct/));
    const lights = await head(/^Test lights/);
    expect(document.body.textContent).not.toContain('Test paints');
    fireEvent.click(lights);
    const bulb = await head(/^Test bulb/);
    fireEvent.click(bulb);
    await waitFor(() => expect(screen.getAllByTestId('usage-row')).toHaveLength(1));
    for (const [q] of summary.mock.calls as [UsageSummaryQuery][]) {
      expect(q.chain).toEqual(['branch', 'year', 'month', 'day', 'category', 'item']);
    }
    expect(summary.mock.calls.at(-1)?.[0]).toMatchObject({ level: 'item', branchId: a, categoryId: 'c1', itemId: 'p1', from: '2026-10-10', to: '2026-10-10' });
    expect(history).toHaveBeenLastCalledWith(expect.objectContaining({ branchId: a, productId: 'p1', from: '2026-10-10', to: '2026-10-10' }));
  });

  it('shows a seller without the profit permission the counts and quantities but no cost total', async () => {
    arrange(false);
    render(show(seller));
    await daysFrom('2026-09-01');
    fireEvent.click(screen.getByRole('radio', { name: 'Grouped' }));
    const shopB = await head(/^Test Branch B/);
    expect(shopB.textContent).toContain('2 records: 1 used, 1 damaged');
    expect(shopB.textContent).not.toContain('UGX');
    fireEvent.click(shopB);
    fireEvent.click(await head(/^2026/));
    fireEvent.click(await head(/^October 2026/));
    fireEvent.click(await head(/^Sat 3 Oct/));
    const lights = await head(/^Test lights/);
    fireEvent.click(lights);
    expect((await head(/^Test bulb/)).textContent).toContain('4 pieces taken out');
    expect(document.querySelector('.list-row-amount')).toBeNull();
    expect(document.body.textContent).not.toContain('at buying price');
  });
});
