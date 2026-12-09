// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { businessToday, type Sale, type SalesSummary, type SalesSummaryGroup, type SalesSummaryQuery } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';
import { DEFAULT_CHAIN, chainUser, readChain, writeChain } from './sales-chain-state';

// The sales lists, one level at a time (issue #1019, on top of the chain of issue #341): the default order opens shop,
// year, month, salesperson, day, category and item, each level asked with what was opened above it, only that one level
// on screen (an All row first, then the groups), the path shown as a breadcrumb with a back arrow, and the place kept
// per person across a refresh. Issue #1060: each row is the name, the count in small grey text and one amount, All goes
// on down the chain with the same choice, and the chain ends on the sale lines of the item. Fabricated names and amounts.

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

const summary = vi.fn<(q: SalesSummaryQuery) => Promise<SalesSummary>>();
const listSales = vi.fn();
const getSale = vi.fn();
const listProducts = vi.fn();
vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: { salesSummary: (q: SalesSummaryQuery) => summary(q), listSales: (q: unknown) => listSales(q), getSale: (id: string) => getSale(id), listProducts: (q: unknown) => listProducts(q) },
  };
});

const { AllSales, CreditSales } = await import('./sales');

const me = mockMe('admin');
const none = { count: 0, total_minor: 0 };
const figures = { sales_count: 3, total_minor: 9000, voided_count: 1, profit_minor: 2500, by_method: { cash: { count: 2, total_minor: 6000 }, mobile_money: none, bank: none, credit: { count: 1, total_minor: 3000 } } };
const group = (key: string, label: string, over: Partial<SalesSummaryGroup> = {}): SalesSummaryGroup => ({ key, label, ...figures, ...over });

/** One path through the data: Gayaza > 2026 > October > Test Seller > Monday 19 October > Test Category > Test Product. */
const LEVELS: Record<string, SalesSummaryGroup[]> = {
  branch: [group('b1', 'Test Branch Gayaza'), group('b2', 'Test Branch Wampewo', { total_minor: 4000, sales_count: 1, voided_count: 0 })],
  year: [group('2026', '2026', { period: '2026', from: '2026-01-01', to: '2026-12-31' })],
  month: [group('2026-10', '2026-10', { period: '2026-10', from: '2026-10-01', to: '2026-10-31' })],
  seller: [group('u1', 'Test Seller One')],
  day: [group('2026-10-19', '2026-10-19', { period: '2026-10-19', from: '2026-10-19', to: '2026-10-19' })],
  category: [group('c1', 'Test Category Cables')],
  item: [group('p1', 'Test Product Cable 2m', { quantity: '4', total_minor: 8000, profit_minor: 2000 })],
  method: [group('cash', 'Cash', { sales_count: 2, total_minor: 4000, voided_count: 0 })],
  // The finest level (issue #1060): the products whose lines the end of the chain lists under a category or an item.
  variant: [group('p1', 'Test Product Cable 2m', { total_minor: 8000 })],
};
const answer = async (q: SalesSummaryQuery): Promise<SalesSummary> => {
  const chain = q.chain ?? [q.level];
  const next = chain[chain.indexOf(q.level) + 1];
  return { group_by: q.level, levels: chain, ...(next ? { next_level: next } : {}), currency: 'UGX', has_more: false, items: LEVELS[q.level] ?? [] };
};

const line = (id: string, product: string, description: string, total: number) => ({ id, line_no: 1, product_id: product, description, qty: '1', unit_price_minor: total, line_total_minor: total });
const sale = (id: string, buyer: string, over: Partial<Sale> = {}): Sale => ({
  id, sale_no: `S-${id}`, branch_id: me.branches?.[0]?.id, sale_date: '2026-10-19', payment_method: 'credit', status: 'completed', buyer_name: buyer,
  total_minor: 3000, paid_minor: 0, balance_minor: 3000, due_date: '2026-10-19', historical: false, ...over,
});

function show(node: React.ReactElement, branch: string = ALL_BRANCHES, who: Me = me) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me: who, branch }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

// A level's own header or a shortcut (Today, Yesterday), never the breadcrumb's root button: its label is also "All
// sales" (rootLabel), which an unanchored /^All / would otherwise match too, picking whichever of the two the DOM
// happens to settle first. The root button is the one both never carry: btn-link.
const head = (name: RegExp | string) => waitFor(() => {
  const found = screen.getAllByRole('button', { name }).find((b) => !b.classList.contains('btn-link'));
  if (!found) throw new Error(`No group header ${String(name)}`);
  return found;
});
const trail = () => screen.findByRole('navigation', { name: 'Where you are' });
// The row titles of the one level list holding the named row (never another list on the page, such as the shop rail).
const levelTitlesOf = (ul: Element) => [...ul.querySelectorAll('.list-row-title')].map((t) => t.textContent ?? '');
const levelTitles = (holding: string) => levelTitlesOf([...document.querySelectorAll('.rt-drill-list')].find((ul) => levelTitlesOf(ul).includes(holding)) ?? document.createElement('ul'));

beforeEach(() => {
  localStorage.clear();
  // useDrillHistory now reads window.history.state directly (review of 3c64ecf, must-fix 1) to tell a mount that
  // lands back on one of its own tagged entries from a genuinely fresh one; jsdom's history is not reset between
  // tests in this file the way localStorage is, so a tag an earlier test left current would otherwise leak into
  // whichever test runs next and misread it as a restore.
  window.history.replaceState(null, '');
  summary.mockImplementation(answer);
  listSales.mockImplementation(async () => ({ items: [sale('one', 'Test Buyer One')] }));
  getSale.mockImplementation(async () => sale('one', 'Test Buyer One'));
  listProducts.mockImplementation(async () => []);
});
afterEach(() => {
  cleanup();
  summary.mockReset();
  listSales.mockReset();
  getSale.mockReset();
  listProducts.mockReset();
  vi.unstubAllGlobals();
});

describe('the default chain, one level at a time', () => {
  it('lists the shops only first, with an All row and no breadcrumb yet', async () => {
    show(<AllSales />);
    const gayaza = await head(/^Test Branch Gayaza /);
    // Issue #1060: the name, the count in small grey text under it and ONE amount, no sentence and no second figure.
    expect(gayaza.querySelectorAll('.list-row-amount')).toHaveLength(1);
    expect(gayaza.querySelector('.list-row-amount')?.textContent).toBe('UGX 9,000');
    expect(gayaza.querySelector('.list-row-meta')?.textContent).toBe('3 sales');
    expect(gayaza.textContent).not.toContain('profit');
    expect(gayaza.textContent).not.toContain('Cash 2');
    expect(await head(/^Test Branch Wampewo /)).toBeTruthy();
    expect(await head(/^All /)).toBeTruthy();
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'branch', chain: [...DEFAULT_CHAIN] }));
    expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull();
  });

  it('shows only the next level once a shop is chosen, the shop in the breadcrumb and the other shop gone', async () => {
    show(<AllSales />);
    fireEvent.click(await head(/^Test Branch Gayaza /));
    expect(screen.queryByRole('button', { name: /^Test Branch Wampewo / })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Test Branch Gayaza / })).toBeNull();
    // Only the current level on screen (issue #1060): the shop chosen is named in the breadcrumb, not left as a card.
    expect(within(await trail()).getByText('Test Branch Gayaza')).toBeTruthy();
    expect(screen.getAllByText('Test Branch Gayaza').some((el) => el.closest('.list-row'))).toBe(false);
    expect(await head(/^2026 /)).toBeTruthy();
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'year', branchId: 'b1' }));
  });

  it('opens from the shop down to the items, each level carrying what was opened above it, with the totals at every step', async () => {
    show(<AllSales />);
    fireEvent.click(await head(/^Test Branch Gayaza /));
    fireEvent.click(await head(/^2026 /));
    fireEvent.click(await head(/^October 2026 /));
    fireEvent.click(await head(/^Test Seller One /));
    fireEvent.click(await head(/^Saturday 19 October 2026 |^[A-Z][a-z]+ 19 October 2026 /));
    fireEvent.click(await head(/^Test Category Cables /));

    const item = (await screen.findByText('Test Product Cable 2m')).closest('li') as HTMLElement;
    expect(item.querySelector('.list-row-amount')?.textContent).toBe('UGX 8,000');
    // An item's figures sum its lines, and say so: "in 3 sales".
    expect(item.querySelector('.list-row-meta')?.textContent).toBe('in 3 sales');
    expect(item.textContent).not.toContain('profit');
    expect(summary).toHaveBeenLastCalledWith(expect.objectContaining({
      level: 'item', branchId: 'b1', sellerId: 'u1', categoryId: 'c1', from: '2026-10-19', to: '2026-10-19',
    }));
  });

  it('goes on down the chain from All with the same choice, never a flat list of the month\'s sales (issue #1060)', async () => {
    show(<AllSales />);
    fireEvent.click(await head(/^Test Branch Gayaza /));
    fireEvent.click(await head(/^2026 /));
    fireEvent.click(await head(/^October 2026 /));
    fireEvent.click(await head(/^Test Seller One /));
    // All of the days carries the seller's own figure, then opens onto the categories of every day of the month.
    const allDays = await head(/^All /);
    expect(allDays.querySelector('.list-row-amount')?.textContent).toBe('UGX 9,000');
    fireEvent.click(allDays);
    expect(await head(/^Test Category Cables /)).toBeTruthy();
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'category', branchId: 'b1', sellerId: 'u1', from: '2026-10-01', to: '2026-10-31' }));
    // All of the categories goes on to every item sold under that choice.
    fireEvent.click(await head(/^All /));
    expect(await head(/^Test Product Cable 2m /)).toBeTruthy();
    const last = summary.mock.calls.map(([q]) => q).find((q) => q.level === 'item');
    expect(last).toEqual(expect.objectContaining({ level: 'item', sellerId: 'u1', from: '2026-10-01', to: '2026-10-31' }));
    expect(last?.categoryId).toBeUndefined();
    expect(within(await trail()).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['All sales', 'Test Branch Gayaza', '2026', 'October 2026', 'Test Seller One', 'All days', 'All categories']);
    // Never the flat list of whole sales the owner saw after the salesperson (issue #1060, point 2).
    expect(listSales).not.toHaveBeenCalled();
    expect(screen.queryByText('Test Buyer One')).toBeNull();
  });

  it('ends on the items, and an item opens its own sale lines that add up to its amount (issue #1060)', async () => {
    listSales.mockImplementation(async () => ({
      items: [
        sale('one', 'Test Buyer One', { payment_method: 'cash', total_minor: 6000, lines: [line('l1', 'p1', 'Test Product Cable 2m', 6000)] }),
        sale('two', 'Test Buyer Two', { payment_method: 'cash', total_minor: 3000, lines: [line('l2', 'p1', 'Test Product Cable 2m', 2000), line('l3', 'p9', 'Test Product Other', 1000)] }),
      ],
    }));
    show(<AllSales />);
    fireEvent.click(await head(/^Test Branch Gayaza /));
    fireEvent.click(await head(/^2026 /));
    fireEvent.click(await head(/^October 2026 /));
    fireEvent.click(await head(/^Test Seller One /));
    fireEvent.click(await head(/^[A-Z][a-z]+ 19 October 2026 /));
    fireEvent.click(await head(/^Test Category Cables /));
    fireEvent.click(await head(/^Test Product Cable 2m /));
    expect(await screen.findByText('Total UGX 8,000')).toBeTruthy();
    // Only this item's lines: the other product on the same sale is not this item's share.
    expect(screen.queryByText('Test Product Other')).toBeNull();
    const rows = [...document.querySelectorAll<HTMLElement>('tbody tr')].filter((r) => r.textContent?.includes('Test Product Cable 2m'));
    expect(rows).toHaveLength(2);
    const lineTotal = (r: HTMLElement) => Number([...r.querySelectorAll('td.num')].at(-1)?.textContent?.replace(/[^\d]/g, ''));
    expect(rows.reduce((sum, r) => sum + lineTotal(r), 0), 'the lines add up to the item\'s own amount').toBe(8000);
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'variant', itemId: 'p1', categoryId: 'c1', sellerId: 'u1' }));
    expect(listSales).toHaveBeenLastCalledWith(expect.objectContaining({ productId: 'p1', categoryId: 'c1', sellerId: 'u1', from: '2026-10-19', to: '2026-10-19', status: 'completed' }));
  });

  it('shows the open path as a breadcrumb, a crumb shuts what is inside it, and the back arrow goes up one level', async () => {
    show(<AllSales />);
    fireEvent.click(await head(/^Test Branch Gayaza /));
    fireEvent.click(await head(/^2026 /));
    fireEvent.click(await head(/^October 2026 /));
    const nav = within(await trail());
    expect(nav.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['All sales', 'Test Branch Gayaza', '2026', 'October 2026']);
    expect(nav.getByText('October 2026').getAttribute('aria-current')).toBe('page');

    // The back arrow goes up exactly one level: undoing October reopens the months of 2026, with the shop and year
    // still chosen (the undone level's own row is a choice again, not gone).
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await head(/^October 2026 /)).toBeTruthy();
    expect(within(await trail()).getAllByRole('listitem')).toHaveLength(3);

    // Undoing the year the same way reopens the years of Gayaza, with the shop still chosen.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await head(/^2026 /)).toBeTruthy();
    expect(within(await trail()).getAllByRole('listitem')).toHaveLength(2);

    // Undoing the shop the same way reopens the shops, with nothing chosen and so no breadcrumb left to show.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await head(/^Test Branch Gayaza /)).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull();

    // A crumb jumps straight to what it opened onto, closing only what was chosen under it.
    fireEvent.click(await head(/^Test Branch Wampewo /));
    fireEvent.click(await head(/^2026 /));
    const trail2 = within(await trail());
    fireEvent.click(trail2.getByRole('button', { name: 'Test Branch Wampewo' }));
    expect(await head(/^2026 /)).toBeTruthy();
    expect(within(await trail()).getAllByRole('listitem')).toHaveLength(2);
  });

  it('goes up one level on the phone or browser Back press, the same as the screen arrow', async () => {
    show(<AllSales />);
    fireEvent.click(await head(/^Test Branch Gayaza /));
    fireEvent.click(await head(/^2026 /));
    expect(await head(/^October 2026 /)).toBeTruthy();
    fireEvent(window, new Event('popstate'));
    expect(screen.queryByRole('button', { name: /^October 2026 / })).toBeNull();
    expect(await head(/^2026 /)).toBeTruthy();
    fireEvent(window, new Event('popstate'));
    expect(screen.queryByRole('button', { name: /^2026 / })).toBeNull();
    expect(await head(/^Test Branch Gayaza /)).toBeTruthy();
  });

  it('seeds history for a place restored on arrival, never opened this session, so a real phone Back still has something of this screen\'s own to go up through one level at a time (review of f889154, useDrillHistory)', async () => {
    localStorage.setItem(`bms.drillPath.all.${chainUser(me)}`, JSON.stringify([
      ['/branch:b1', 'Test Branch Gayaza'],
      ['/branch:b1/year:2026', '2026'],
    ]));
    const pushSpy = vi.spyOn(window.history, 'pushState');
    show(<AllSales />);
    // Restored straight to the months of 2026 under Gayaza: two levels the person never clicked this session.
    expect(await head(/^October 2026 /)).toBeTruthy();
    // One history entry per restored level, seeded on arrival, exactly as if each had been opened in turn; without
    // this a real Back press here had nothing of this screen's own to go back through and left it entirely.
    expect(pushSpy).toHaveBeenCalledTimes(2);
    pushSpy.mockRestore();
    fireEvent(window, new Event('popstate'));
    expect(screen.queryByRole('button', { name: /^October 2026 / })).toBeNull();
    expect(await head(/^2026 /)).toBeTruthy();
    // The root crumb plus the one level still open (the shop): the year, undone by the one press, is gone from it.
    expect(within(await trail()).getAllByRole('listitem')).toHaveLength(2);
  });

  // JUSTIFICATION-A3: one test for the one guard (review of 3c64ecf, must-fix 2): a foreign history round trip.
  it('never shuts a level for a foreign push and pop over it, such as the item picker\'s own full height screen closing itself (review of 3c64ecf)', async () => {
    show(<AllSales />);
    fireEvent.click(await head(/^Test Branch Gayaza /));
    fireEvent.click(await head(/^2026 /));
    expect(await head(/^October 2026 /)).toBeTruthy();
    // The picker pushes its own entry over ours and closes itself with history.back(): the popstate lands back on
    // the one entry of ours already current, unchanged, which is not a step back through the drill at all.
    const ours = window.history.state as unknown;
    fireEvent(window, new PopStateEvent('popstate', { state: ours }));
    expect(await head(/^October 2026 /)).toBeTruthy();
    expect(within(await trail()).getAllByRole('listitem')).toHaveLength(3);
    // A real Back afterwards still goes up exactly one level.
    fireEvent(window, new Event('popstate'));
    expect(screen.queryByRole('button', { name: /^October 2026 / })).toBeNull();
    expect(await head(/^2026 /)).toBeTruthy();
  });

  // JUSTIFICATION-A3: one test for the one guard (review of 3c64ecf, must-fix 2): a stray Back with nothing of ours open.
  it('ignores a stray Back at the top, so the next back arrow step still takes its own one history step (review of 3c64ecf)', async () => {
    show(<AllSales />);
    expect(await head(/^Test Branch Gayaza /)).toBeTruthy();
    fireEvent(window, new Event('popstate'));
    expect(await head(/^Test Branch Gayaza /)).toBeTruthy();
    fireEvent.click(await head(/^Test Branch Gayaza /));
    fireEvent.click(await head(/^2026 /));
    expect(await head(/^October 2026 /)).toBeTruthy();
    const goSpy = vi.spyOn(window.history, 'go');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await head(/^2026 /)).toBeTruthy();
    expect(goSpy).toHaveBeenCalledTimes(1);
    expect(goSpy).toHaveBeenCalledWith(-1);
    goSpy.mockRestore();
  });

  // JUSTIFICATION-A3: one test for the one guard (review of 3c64ecf, must-fix 3): a reload keeps the browser's history.
  it('pushes no second copy of a remembered place\'s history after a reload, and Back still goes up one level (review of 3c64ecf)', async () => {
    localStorage.setItem(`bms.drillPath.all.${chainUser(me)}`, JSON.stringify([
      ['/branch:b1', 'Test Branch Gayaza'],
      ['/branch:b1/year:2026', '2026'],
    ]));
    // The entry current after the reload is the drill's own, left from before it, with the same depth it was tagged
    // at (review of b11847c, must-fix M1: the tag's own depth, never just this mount's, is what decides this).
    window.history.replaceState({ drill: true, n: 424242, d: 2 }, '');
    const pushSpy = vi.spyOn(window.history, 'pushState');
    try {
      show(<AllSales />);
      expect(await head(/^October 2026 /)).toBeTruthy();
      expect(pushSpy).not.toHaveBeenCalled();
      fireEvent(window, new Event('popstate'));
      expect(screen.queryByRole('button', { name: /^October 2026 / })).toBeNull();
      expect(await head(/^2026 /)).toBeTruthy();
    } finally {
      pushSpy.mockRestore();
      window.history.replaceState(null, '');
    }
  });

  // JUSTIFICATION-A3: one test for the one guard (review of 8536cd6, must-fix M1): an in-app remount, no reload at all.
  it('adopts an already-tagged entry on a plain in-app remount too, not only a genuine reload (review of 8536cd6)', async () => {
    localStorage.setItem(`bms.drillPath.all.${chainUser(me)}`, JSON.stringify([
      ['/branch:b1', 'Test Branch Gayaza'],
      ['/branch:b1/year:2026', '2026'],
    ]));
    // The entry current is the drill's own, left from a previous mount of this same screen (a sale's address handed
    // back to, or leaving through the menu and returning the same way): no actual reload, so the Navigation Timing
    // entry this screen used to gate on says nothing of the kind.
    window.history.replaceState({ drill: true, n: 777777 }, '');
    const pushSpy = vi.spyOn(window.history, 'pushState');
    try {
      show(<AllSales />);
      expect(await head(/^October 2026 /)).toBeTruthy();
      expect(pushSpy).not.toHaveBeenCalled();
      fireEvent(window, new Event('popstate'));
      expect(screen.queryByRole('button', { name: /^October 2026 / })).toBeNull();
      expect(await head(/^2026 /)).toBeTruthy();
    } finally {
      pushSpy.mockRestore();
      window.history.replaceState(null, '');
    }
  });

  // JUSTIFICATION-A3: one test for the one guard (review of b11847c, must-fix M1, scenario A): the tag remembers less.
  it('pushes only the real gap when the current entry\'s own tag remembers fewer levels than this mount opens at (review of b11847c)', async () => {
    localStorage.setItem(`bms.drillPath.all.${chainUser(me)}`, JSON.stringify([
      ['/branch:b1', 'Test Branch Gayaza'],
      ['/branch:b1/year:2026', '2026'],
      ['/branch:b1/year:2026/month:2026-10', 'October 2026'],
    ]));
    // The tag remembers only one level deep: as if two levels were opened and shut again (an in-app Back arrow,
    // each a real pop of its own) before a menu round trip truncated the rest of the original stack, leaving only
    // this one real entry behind it. The remembered path above still opens three levels deep on this mount, so only
    // the two missing ones should be pushed now, never all three again (the earlier round's fix assumed the tag's
    // own depth always equalled whatever this mount opens at, which is not true here).
    window.history.replaceState({ drill: true, n: 900001, d: 1 }, '');
    const pushSpy = vi.spyOn(window.history, 'pushState');
    const goSpy = vi.spyOn(window.history, 'go');
    try {
      show(<AllSales />);
      expect(await head(/^Test Seller One /)).toBeTruthy();
      expect(pushSpy).toHaveBeenCalledTimes(2);
      // A jump straight to the top now backs exactly as far as the real stack reaches (3: the one tagged entry plus
      // the two just pushed), never the 5 a stale assumption of "the tag's depth is always this mount's own" would
      // have called for here, which would have walked the app out past its own real entries.
      fireEvent.click(screen.getByRole('button', { name: 'All sales' }));
      // One traversal of all three steps at once (review of 2e0289a), never three back() calls in a row.
      expect(goSpy).toHaveBeenCalledTimes(1);
      expect(goSpy).toHaveBeenCalledWith(-3);
    } finally {
      pushSpy.mockRestore();
      goSpy.mockRestore();
      window.history.replaceState(null, '');
    }
  });

  // JUSTIFICATION-A3: one test for the one guard (review of b11847c, must-fix M1, scenario B): the tag remembers more.
  it('backs off its own stale entries at once when the remembered place was cleared but the tag remembers more (review of b11847c)', async () => {
    // No remembered path this time (as if the next business day, a changed Group by, or a cleared chain had cleared
    // it): this mount opens at the very top, depth 0, while the entry already current still remembers two levels
    // from before that happened.
    window.history.replaceState({ drill: true, n: 900002, d: 2 }, '');
    const goSpy = vi.spyOn(window.history, 'go');
    try {
      show(<AllSales />);
      expect(await head(/^Test Branch Gayaza /)).toBeTruthy();
      expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull();
      // The two stale levels are walked off the real stack at once, on arrival, rather than left for two later
      // phone Back presses to spend doing nothing each (the review's "dead Back press" symptom).
      expect(goSpy).toHaveBeenCalledTimes(1);
      expect(goSpy).toHaveBeenCalledWith(-2);
    } finally {
      goSpy.mockRestore();
      window.history.replaceState(null, '');
    }
  });

  // JUSTIFICATION-A3: one test for the one guard (review of 8536cd6, must-fix M2): the remembered place expires.
  it('clears the remembered place once the business day has moved on, but keeps it on the same day (review of 8536cd6)', async () => {
    const path = [['/branch:b1', 'Test Branch Gayaza'], ['/branch:b1/year:2026', '2026']];
    localStorage.setItem(`bms.drillPath.all.${chainUser(me)}`, JSON.stringify({ day: '2020-01-01', path }));
    show(<AllSales />);
    expect(await head(/^Test Branch Gayaza /)).toBeTruthy();
    expect(await head(/^Test Branch Wampewo /)).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull();
    cleanup();

    localStorage.setItem(`bms.drillPath.all.${chainUser(me)}`, JSON.stringify({ day: businessToday(), path }));
    show(<AllSales />);
    expect(await head(/^October 2026 /)).toBeTruthy();
  });

  it('offers Today and Yesterday at the top of the day level only, where the day they name falls in the chosen month', async () => {
    // Today itself (2026-10-19, a Monday) must fall inside the chosen October 2026 for the shortcuts to be offered at all.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-19T09:00:00Z'));
    try {
      show(<AllSales />);
      fireEvent.click(await head(/^Test Branch Gayaza /));
      expect(screen.queryByRole('button', { name: 'Today' })).toBeNull();
      fireEvent.click(await head(/^2026 /));
      fireEvent.click(await head(/^October 2026 /));
      fireEvent.click(await head(/^Test Seller One /));
      expect(await head('Today')).toBeTruthy();
      expect(await head('Yesterday')).toBeTruthy();
      fireEvent.click(await head('Today'));
      // The crumb remembers the real date, not the shortcut word, so it still reads right on a later day.
      const nav = within(await trail());
      expect(nav.getByText('Monday 19 October 2026')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  // JUSTIFICATION-A3: one new test case for the one new guard (review of f889154: DayShortcuts offered under any month).
  it('offers neither Today nor Yesterday at a day level reached under a month that holds neither (review of f889154)', async () => {
    // Today is 5 December 2026, well outside the chosen October 2026: narrowing to today or yesterday there would be
    // an inverted or empty range, under a crumb naming a day the list was never really showing.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T09:00:00Z'));
    try {
      show(<AllSales />);
      fireEvent.click(await head(/^Test Branch Gayaza /));
      fireEvent.click(await head(/^2026 /));
      fireEvent.click(await head(/^October 2026 /));
      fireEvent.click(await head(/^Test Seller One /));
      expect(await head(/^[A-Z][a-z]+ 19 October 2026 /)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Today' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Yesterday' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the place open after a sale is opened and closed, and the Credit sale rows keep Record payment', async () => {
    writeChain(chainUser(me), 'credit', ['year', 'day']);
    show(<CreditSales />);
    fireEvent.click(await head(/^2026 /));
    // Day is the last level of this chain: choosing it (not All) already opens its sales directly.
    fireEvent.click(await head(/^[A-Z][a-z]+ 19 October 2026 /));
    await screen.findByText('Test Buyer One');
    expect(screen.getByRole('button', { name: 'Record payment' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Open the sale/ }));
    await screen.findByRole('button', { name: /Back|Close/i });
    expect(screen.queryByRole('button', { name: /^2026 / })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Back|Close/i }));
    expect(await screen.findByText('Test Buyer One')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Record payment' })).toBeTruthy();
  });

  // JUSTIFICATION-A3: one new test case for the one new row (issue #1018); it reuses the existing chain, mocks and head() helper.
  it('shows an All row first inside an opened day, with every line and the total, a voided sale and a discounted line excluded or reconciled (issues #1018, #1060)', async () => {
    writeChain(chainUser(me), 'all', ['year', 'day', 'category', 'item']);
    // Two completed sales (the day group below says so: sales_count 2, not the voided sale too) and one voided sale,
    // asked for with every other request this screen makes (review of #1018): only the server's listSales mock,
    // keyed on the status it was sent, decides whether the voided one comes back.
    const completed = [
      sale('one', 'Test Buyer One', {
        created_at: '2026-10-19T13:05:00Z', payment_method: 'cash', total_minor: 6000,
        lines: [{ id: 'l1', line_no: 1, product_id: 'p1', description: 'Test Product Cable 2m', qty: '2', unit_price_minor: 3000, line_total_minor: 6000 }],
      }),
      // A discounted line (one of two on this sale): the resolved price was 2,500 and the line was overridden to
      // 2,000, so its own line_total_minor (2,000) is what is summed, and the sale's total_minor (3,000) is the sum
      // of both its lines, never a separate discount figure (the invariant SaleLines relies on).
      sale('two', 'Test Buyer Two', {
        created_at: '2026-10-19T09:00:00Z', payment_method: 'mobile_money', total_minor: 3000,
        lines: [
          { id: 'l2', line_no: 1, product_id: 'p2', description: 'Test Product Charger', qty: '1', unit_price_minor: 2000, line_total_minor: 2000, price: { source: 'override', resolved_unit_price_minor: 2500, override_reason: 'Loyal customer discount' } },
          { id: 'l3', line_no: 2, product_id: 'p3', description: 'Test Product Cable 1m', qty: '1', unit_price_minor: 1000, line_total_minor: 1000 },
        ],
      }),
    ];
    const voided = sale('three', 'Test Buyer Three', { status: 'voided', payment_method: 'cash', total_minor: 50_000, lines: [{ id: 'l4', line_no: 1, product_id: 'p4', description: 'Test Product Voided Item', qty: '1', unit_price_minor: 50_000, line_total_minor: 50_000 }] });
    listSales.mockImplementation(async (q: { status?: string }) => ({ items: q.status === 'completed' ? completed : [...completed, voided] }));
    // The day group's own sales_count is 2 (what the server's summary rule actually counts, status = 'completed'
    // always): the mock no longer claims 3 while only 2 come back, which is the bug the review of #1018 found.
    summary.mockImplementation(async (q) => (
      q.level === 'day' ? { ...(await answer(q)), items: [group('2026-10-19', '2026-10-19', { period: '2026-10-19', from: '2026-10-19', to: '2026-10-19', sales_count: 2, total_minor: 9000, voided_count: 1 })] } : answer(q)
    ));
    show(<AllSales />);
    fireEvent.click(await head(/^2026 /));
    fireEvent.click(await head(/^[A-Z][a-z]+ 19 October 2026 /));
    const all = await head(/^All .*UGX/);
    expect(all.textContent).toContain('UGX 9,000');
    // The day total's own 2 sales (sales_count), never the voided one too (voided_count is shown apart, not added).
    expect(all.textContent).toContain('2 sales');
    await head(/^Test Category Cables /);
    const buttons = screen.getAllByRole('button');
    const allIndex = buttons.findIndex((b) => /^All .*UGX/.test(b.textContent ?? ''));
    const catIndex = buttons.findIndex((b) => /^Test Category Cables /.test(b.textContent ?? ''));
    expect(allIndex).toBeGreaterThan(-1);
    expect(allIndex).toBeLessThan(catIndex);

    // All of the categories goes on to every item of the day (issue #1060), whose own All lists every line.
    fireEvent.click(all);
    fireEvent.click(await head(/^All .*UGX/));
    expect(await screen.findByText('Total UGX 9,000')).toBeTruthy();
    const cableRow = screen.getByText('Test Product Cable 2m').closest('tr') as HTMLElement;
    expect(cableRow.textContent).toContain('UGX 6,000');
    const chargerRow = screen.getByText('Test Product Charger').closest('tr') as HTMLElement;
    expect(chargerRow.textContent).toContain('UGX 2,000');
    const cable1mRow = screen.getByText('Test Product Cable 1m').closest('tr') as HTMLElement;
    expect(cable1mRow.textContent).toContain('UGX 1,000');
    // The voided sale's line is excluded, from the lines and from the total it would otherwise have inflated.
    expect(screen.queryByText('Test Product Voided Item')).toBeNull();
    // Newest sale first: sale 'one' (13:05) lists before sale 'two' (09:00), as the mock returns them.
    const order = [...document.querySelectorAll('tbody tr')];
    expect(order.indexOf(cableRow)).toBeLessThan(order.indexOf(chargerRow));
    expect(order.indexOf(chargerRow)).toBeLessThan(order.indexOf(cable1mRow));
    // The three listed lines (two sales, the discounted one included) sum to exactly the total shown above.
    const lineTotal = (r: HTMLElement) => Number([...r.querySelectorAll('td.num')].at(-1)?.textContent?.replace(/[^\d]/g, ''));
    expect([cableRow, chargerRow, cable1mRow].reduce((sum, r) => sum + lineTotal(r), 0)).toBe(9000);
    expect(listSales).toHaveBeenLastCalledWith(expect.objectContaining({ from: '2026-10-19', to: '2026-10-19', status: 'completed' }));
  });

  // JUSTIFICATION-A3: the column-folding half of the phone check, done here in jsdom by forcing useIsPhone's own
  // media query, the same way other dom tests here do; the real browser measurements (48px, no overflow) are
  // frontend/layout/sales-all-row.layout.test.ts at 360, 390 and 412px.
  it('stacks quantity, price, time and payment under the item name on a phone, with no Qty, Time or Paid by column', async () => {
    vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
    writeChain(chainUser(me), 'all', ['year', 'day', 'item']);
    listSales.mockImplementation(async () => ({
      items: [sale('one', 'Test Buyer One', {
        created_at: '2026-10-19T13:05:00Z', payment_method: 'cash', total_minor: 6000,
        lines: [{ id: 'l1', line_no: 1, product_id: 'p1', description: 'Test Product Cable 2m', qty: '2', unit_price_minor: 3000, line_total_minor: 6000 }],
      })],
    }));
    show(<AllSales />);
    fireEvent.click(await head(/^2026 /));
    fireEvent.click(await head(/^[A-Z][a-z]+ 19 October 2026 /));
    fireEvent.click(await head(/^All .*UGX/));
    const row = (await screen.findByText('Test Product Cable 2m')).closest('tr') as HTMLElement;
    // Item (with the stacked hints) and Total only: Qty, Unit price, Time and Paid by fold into the item cell on a phone.
    expect(row.querySelectorAll('td')).toHaveLength(2);
    expect(row.textContent).toContain('2 at UGX 3,000');
    expect(row.textContent).toContain('16:05');
    expect(row.textContent).toContain('Cash');
    expect(row.textContent).toContain('UGX 6,000');
    expect(screen.queryByRole('columnheader', { name: 'Qty' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Time' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Paid by' })).toBeNull();
  });

  it('offers All below a chosen category too, going on down with that category\'s share only (issue #1060)', async () => {
    writeChain(chainUser(me), 'all', ['category', 'seller', 'day']);
    show(<AllSales />);
    fireEvent.click(await head(/^Test Category Cables /));
    expect(await head(/^Test Seller One /)).toBeTruthy();
    expect(levelTitles('Test Seller One')).toContain('All');
    fireEvent.click(await head(/^All /));
    expect(await head(/^[A-Z][a-z]+ 19 October 2026 /)).toBeTruthy();
    // The day level of this chain, never the one-day probe that asks which levels the business offers.
    const last = summary.mock.calls.map(([q]) => q).find((q) => q.level === 'day' && (q.chain ?? []).length > 1);
    expect(last).toEqual(expect.objectContaining({ level: 'day', categoryId: 'c1' }));
    expect(last?.sellerId).toBeUndefined();
  });

  it('lists only the category\'s own lines at the end of the chain under a category, never whole sales (issue #1060)', async () => {
    writeChain(chainUser(me), 'all', ['category', 'item']);
    listSales.mockImplementation(async () => ({
      items: [sale('one', 'Test Buyer One', { payment_method: 'cash', total_minor: 9000, lines: [line('l1', 'p1', 'Test Product Cable 2m', 8000), line('l2', 'p9', 'Test Product Other', 1000)] })],
    }));
    show(<AllSales />);
    fireEvent.click(await head(/^Test Category Cables /));
    fireEvent.click(await head(/^All /));
    // No day chosen, so the range is every day: the total is named as the total of all of them (review of #1060).
    expect(await screen.findByText('Total of all of them UGX 9,000')).toBeTruthy();
    expect(screen.getByText('Test Product Cable 2m').closest('tr')).toBeTruthy();
    expect(screen.queryByText('Test Product Other')).toBeNull();
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'variant', categoryId: 'c1' }));
  });

  // JUSTIFICATION-A3: one test for the one guard (review of 3c64ecf, must-fix 1, scenario B): no re-sum for a missing parent.
  it('withholds the All total below a remembered day whose own group is not in hand, never summing the categories under it (review of 3c64ecf)', async () => {
    writeChain(chainUser(me), 'all', ['day', 'category']);
    localStorage.setItem(`bms.drillPath.all.${chainUser(me)}`, JSON.stringify([['/day:2026-10-05', 'Monday 5 October 2026']]));
    show(<AllSales />);
    expect(await head(/^Test Category Cables /)).toBeTruthy();
    // The level's own All row, never the shop rail's own All shops button above the page.
    const all = await waitFor(() => {
      const list = [...document.querySelectorAll('.rt-drill-list')].find((ul) => levelTitlesOf(ul).includes('Test Category Cables'));
      const found = [...(list?.querySelectorAll('.list-row') ?? [])].find((b) => b.querySelector('.list-row-title')?.textContent === 'All');
      if (!found) throw new Error('No All row in the level');
      return found;
    });
    // Summing "in 3 sales" across categories would over count a sale of two categories: no figure at all instead.
    expect(all.textContent).not.toMatch(/\d/);
  });

  // JUSTIFICATION-A3: proves the sixth review's must-fix 8, pinned down per the seventh review's must-fix 2: Paid by
  // above Day never triggers the summary's line-based summing (unlike a category or an item above Day), so the day's
  // own total under Cash narrows to that one sale's whole total, and the one line listed actually sums to it.
  it('still offers All, and its lines actually reconcile, above a day reached under Paid by', async () => {
    writeChain(chainUser(me), 'all', ['method', 'day', 'item']);
    summary.mockImplementation(async (q) => (
      q.level === 'day' && q.paymentMethod === 'cash'
        ? { ...(await answer(q)), items: [group('2026-10-19', '2026-10-19', { period: '2026-10-19', from: '2026-10-19', to: '2026-10-19', sales_count: 1, total_minor: 6000, voided_count: 0 })] }
        : answer(q)
    ));
    listSales.mockImplementation(async () => ({
      items: [sale('one', 'Test Buyer One', { payment_method: 'cash', lines: [{ id: 'l1', line_no: 1, product_id: 'p1', description: 'Test Product Cable 2m', qty: '2', unit_price_minor: 3000, line_total_minor: 6000 }] })],
    }));
    show(<AllSales />);
    fireEvent.click(await head(/^Cash /));
    fireEvent.click(await head(/^[A-Z][a-z]+ 19 October 2026 /));
    const all = await head(/^All .*UGX/);
    expect(all.textContent).toContain('UGX 6,000'); // the method-narrowed day total, not the generic 9,000.
    fireEvent.click(all);
    expect(await screen.findByText('Total UGX 6,000')).toBeTruthy();
    const row = (await screen.findByText('Test Product Cable 2m')).closest('tr') as HTMLElement;
    const lineTotal = Number(row.querySelectorAll('td.num')[row.querySelectorAll('td.num').length - 1]?.textContent?.replace(/[^\d]/g, ''));
    expect(lineTotal, 'the one line listed sums to exactly the narrowed total').toBe(6000);
    expect(listSales).toHaveBeenLastCalledWith(expect.objectContaining({ paymentMethod: 'cash', status: 'completed' }));
  });

  // JUSTIFICATION-A3: proves the sixth review's must-fix 1, pinned down per the seventh review's must-fix 2: the
  // screen's own item search (filter.productId) never triggers the summary's line-based summing either (unlike
  // choosing an item in the chain itself: SalesSummaryRepository.overLines() does not set it), so the day's own
  // total under the search narrows to the matching sale's whole total, and its one line actually sums to it.
  it('still offers All, and its lines actually reconcile, when the screen\'s own item search narrows a plain day', async () => {
    writeChain(chainUser(me), 'all', ['year', 'day', 'item']);
    listProducts.mockImplementation(async () => [{ id: 'p1', description: 'Test Product Cable 2m', code: 'C-1' }]);
    summary.mockImplementation(async (q) => (
      q.level === 'day' && q.productId === 'p1'
        ? { ...(await answer(q)), items: [group('2026-10-19', '2026-10-19', { period: '2026-10-19', from: '2026-10-19', to: '2026-10-19', sales_count: 1, total_minor: 6000, voided_count: 0 })] }
        : answer(q)
    ));
    listSales.mockImplementation(async () => ({
      items: [sale('one', 'Test Buyer One', { lines: [{ id: 'l1', line_no: 1, product_id: 'p1', description: 'Test Product Cable 2m', qty: '2', unit_price_minor: 3000, line_total_minor: 6000 }] })],
    }));
    show(<AllSales />);
    const itemSearch = screen.getByLabelText('Item (type part of its name or code)');
    fireEvent.change(itemSearch, { target: { value: 'Cable' } });
    fireEvent.keyDown(itemSearch, { key: 'Enter' });
    // Waits for the resolved option itself, not just the select, since it is empty until the product search answers.
    const option = await screen.findByRole('option', { name: 'Test Product Cable 2m (C-1)' });
    fireEvent.change(option.closest('select') as HTMLSelectElement, { target: { value: 'p1' } });
    fireEvent.click(await head(/^2026 /));
    fireEvent.click(await head(/^[A-Z][a-z]+ 19 October 2026 /));
    const all = await head(/^All .*UGX/);
    expect(all.textContent).toContain('UGX 6,000'); // the item-narrowed day total, not the generic 9,000.
    fireEvent.click(all);
    expect(await screen.findByText('Total UGX 6,000')).toBeTruthy();
    const row = (await screen.findByText('Test Product Cable 2m')).closest('tr') as HTMLElement;
    const lineTotal = Number(row.querySelectorAll('td.num')[row.querySelectorAll('td.num').length - 1]?.textContent?.replace(/[^\d]/g, ''));
    expect(lineTotal, 'the one line listed sums to exactly the narrowed total').toBe(6000);
    expect(listSales).toHaveBeenLastCalledWith(expect.objectContaining({ productId: 'p1', status: 'completed' }));
  });

  // JUSTIFICATION-A3: proves the must-fix of the review's fifth pass: a later page that fails must never leave a
  // partial list of lines showing under the day's full total.
  it('never shows a partial list of lines under the full total while a later page is stuck', async () => {
    writeChain(chainUser(me), 'all', ['year', 'day', 'item']);
    listSales.mockImplementation(async (q: { cursor?: string }) => {
      if (q.cursor) throw new Error('network');
      return {
        items: [sale('one', 'Test Buyer One', { lines: [{ id: 'l1', line_no: 1, product_id: 'p1', description: 'Test Product Cable 2m', qty: '2', unit_price_minor: 3000, line_total_minor: 6000 }] })],
        next_cursor: 'page2',
      };
    });
    show(<AllSales />);
    fireEvent.click(await head(/^2026 /));
    fireEvent.click(await head(/^[A-Z][a-z]+ 19 October 2026 /));
    fireEvent.click(await head(/^All .*UGX/));
    await screen.findByRole('button', { name: 'Try again' });
    expect(screen.queryByText(/^Total UGX/)).toBeNull();
    expect(screen.queryByText('Test Product Cable 2m')).toBeNull();
  });

  it('the last level before the sales passes the person and the category to the list', async () => {
    writeChain(chainUser(me), 'all', ['seller', 'category']);
    show(<AllSales />);
    fireEvent.click(await head(/^Test Seller One /));
    // Category is the last level of this chain: choosing it (not All) already opens its sales directly.
    fireEvent.click(await head(/^Test Category Cables /));
    await screen.findByText('Test Buyer One');
    expect(listSales).toHaveBeenLastCalledWith(expect.objectContaining({ sellerId: 'u1', categoryId: 'c1' }));
  });

  it('leaves the shop level out when one shop is chosen at the top of the page, so the years are the first screen', async () => {
    show(<AllSales />, mockMe('admin').branches?.[0]?.id ?? '');
    expect(await head(/^2026 /)).toBeTruthy();
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'year', chain: ['year', 'month', 'seller', 'day', 'category', 'item'] }));
    expect(screen.queryByRole('button', { name: /^Test Branch / })).toBeNull();
  });
});

describe('remembering the place per person (issue #1019)', () => {
  it('returns to the same place on reopening, with a Start again link, and Start again goes back to the top', async () => {
    show(<AllSales />);
    fireEvent.click(await head(/^Test Branch Gayaza /));
    fireEvent.click(await head(/^2026 /));
    cleanup();
    show(<AllSales />);
    expect(await head(/^October 2026 /)).toBeTruthy();
    const nav = within(await trail());
    expect(nav.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['All sales', 'Test Branch Gayaza', '2026']);
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
    expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull();
    expect(await head(/^Test Branch Gayaza /)).toBeTruthy();
  });

  it('starts at the top, with no Start again, when nothing was remembered or the Group by changed since', async () => {
    show(<AllSales />);
    expect(await head(/^Test Branch Gayaza /)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start again' })).toBeNull();
  });
});

describe('Credit sales: the sale cards with Record payment where a chain ends on whole sales', () => {
  it('opens the sales from All at the last level', async () => {
    writeChain(chainUser(me), 'credit', ['year', 'month']);
    show(<CreditSales />);
    fireEvent.click(await head(/^2026 /));
    fireEvent.click(await head(/^All /));
    await screen.findByText('Test Buyer One');
    expect(screen.getByRole('button', { name: 'Record payment' })).toBeTruthy();
    expect(listSales).toHaveBeenLastCalledWith(expect.objectContaining({ from: '2026-01-01', to: '2026-12-31' }));
  });

  // Rule 28: whole sales under a category add up to more than its share, so no All at the last level below it.
  it('offers no All at the last level below a chosen category, and a Day row opens its sales, saying they are whole sales', async () => {
    writeChain(chainUser(me), 'credit', ['year', 'category', 'day']);
    show(<CreditSales />);
    fireEvent.click(await head(/^2026 /));
    fireEvent.click(await head(/^Test Category Cables /));
    expect(await head(/^[A-Z][a-z]+ 19 October 2026 /)).toBeTruthy();
    expect(levelTitles('Test Category Cables').length).toBe(0);
    const days = await waitFor(() => {
      const found = [...document.querySelectorAll('.rt-drill-list')].map(levelTitlesOf).find((t) => t.some((x) => /19 October 2026/.test(x)));
      if (!found) throw new Error('no day level');
      return found;
    });
    expect(days).not.toContain('All');

    fireEvent.click(await head(/^[A-Z][a-z]+ 19 October 2026 /));
    await screen.findByText('Test Buyer One');
    expect(screen.getByText('Whole sales that include this category.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Record payment' })).toBeTruthy();
    expect(listSales).toHaveBeenLastCalledWith(expect.objectContaining({ categoryId: 'c1', from: '2026-10-19', to: '2026-10-19' }));
  });

  it('ends on the items and their lines on Credit sales too, every line of a day reached through All (FR-RET-98, review of #1060)', async () => {
    writeChain(chainUser(me), 'credit', ['year', 'day', 'category', 'item']);
    listSales.mockImplementation(async () => ({
      items: [sale('one', 'Test Buyer One', { total_minor: 9000, lines: [line('l1', 'p1', 'Test Product Cable 2m', 8000), line('l2', 'p9', 'Test Product Other', 1000)] })],
    }));
    show(<CreditSales />);
    fireEvent.click(await head(/^2026 /));
    fireEvent.click(await head(/^[A-Z][a-z]+ 19 October 2026 /));
    fireEvent.click(await head(/^All /));
    fireEvent.click(await head(/^All /));
    expect(await screen.findByText('Total UGX 9,000')).toBeTruthy();
    expect(screen.getByText('Test Product Cable 2m').closest('tr')).toBeTruthy();
    expect(screen.getByText('Test Product Other').closest('tr')).toBeTruthy();
    expect(listSales).toHaveBeenLastCalledWith(expect.objectContaining({ paymentMethod: 'credit', from: '2026-10-19', to: '2026-10-19', status: 'completed' }));
  });

  it('says whole sales under a category that is the last level', async () => {
    writeChain(chainUser(me), 'credit', ['category']);
    show(<CreditSales />);
    fireEvent.click(await head(/^Test Category Cables /));
    await screen.findByText('Test Buyer One');
    expect(screen.getByText('Whole sales that include this category.')).toBeTruthy();
  });
});

describe('what a person sees and what is stored', () => {
  it('draws a row once when the server repeats it between pages, and says nothing about profit it did not send', async () => {
    summary.mockImplementation(async (q) => {
      const base = await answer(q);
      const bare = (g: SalesSummaryGroup): SalesSummaryGroup => {
        const { profit_minor: _hidden, ...rest } = g;
        return rest;
      };
      if (q.level !== 'branch') return { ...base, items: base.items?.map(bare) };
      return q.offset
        ? { ...base, items: [bare(group('b1', 'Test Branch Gayaza')), bare(group('b3', 'Test Branch Third'))] }
        : { ...base, has_more: true, next_offset: 50, items: base.items?.map(bare) };
    });
    show(<AllSales />);
    await head(/^Test Branch Gayaza /);
    fireEvent.click(screen.getByRole('button', { name: 'Show more shops' }));
    expect(await head(/^Test Branch Third /)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /^Test Branch Gayaza / })).toHaveLength(1);
    expect(document.body.textContent?.toLowerCase()).not.toContain('profit');
  });

  it('does not offer the salesperson level to someone who may not read profit, and never asks for it', async () => {
    const cashier = mockMe('sales');
    writeChain(chainUser(cashier), 'all', [...DEFAULT_CHAIN]);
    show(<AllSales />, ALL_BRANCHES, cashier);
    expect(await head(/^Test Branch Gayaza /)).toBeTruthy();
    const control = screen.getByText('Group by').closest('details') as HTMLElement;
    expect(control.textContent).not.toContain('Salesperson');
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'branch', chain: ['branch', 'year', 'month', 'day', 'category', 'item'] }));
    expect(summary.mock.calls.every(([q]) => !(q.chain ?? []).includes('seller'))).toBe(true);
    fireEvent.click(within(control).getByRole('button', { name: 'Remove Item' }));
    expect(within(control).queryByRole('button', { name: 'Add Salesperson' })).toBeNull();
    expect(within(control).getByRole('button', { name: 'Add Item' })).toBeTruthy();
  });

  it('offers the salesperson level only where profit read covers every branch in view', async () => {
    const first = me.branches?.[0]?.id ?? '';
    const partial: Me = { ...me, permission_scopes: { ...me.permission_scopes, 'retail.profit.read': { all_branches: false, branch_ids: [first] } } };
    writeChain(chainUser(partial), 'all', [...DEFAULT_CHAIN]);
    show(<AllSales />, ALL_BRANCHES, partial);
    await head(/^Test Branch Gayaza /);
    expect((screen.getByText('Group by').closest('details') as HTMLElement).textContent).not.toContain('Salesperson');
    expect(summary.mock.calls.every(([q]) => !(q.chain ?? []).includes('seller'))).toBe(true);
    cleanup();
    show(<AllSales />, first, partial);
    await head(/^2026 /);
    expect((screen.getByText('Group by').closest('details') as HTMLElement).textContent).toContain('Salesperson');
  });

  it('keeps the Group by under the user id and stores no email or phone number', async () => {
    const ann: Me = { ...me, user_id: 'user-id-ann', email: 'ann@example.test', phone_e164: '+256700000001' };
    show(<AllSales />, ALL_BRANCHES, ann);
    await head(/^Test Branch Gayaza /);
    const control = screen.getByText('Group by').closest('details') as HTMLElement;
    fireEvent.click(within(control).getByRole('button', { name: 'Remove Item' }));
    const stored = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '');
    expect(stored.some((k) => k.includes('user-id-ann'))).toBe(true);
    const everything = stored.join('|') + stored.map((k) => localStorage.getItem(k)).join('|');
    expect(everything).not.toContain('ann@example.test');
    expect(everything).not.toContain('+256700000001');
    expect(chainUser({})).toBe('staff');
  });
});

describe('a level that is slow, fails or is empty', () => {
  it('says Loading, then shows the groups', async () => {
    let release: (s: SalesSummary) => void = () => undefined;
    summary.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    show(<AllSales />);
    expect((await screen.findAllByText('Loading')).length).toBeGreaterThan(0);
    release(await answer({ level: 'branch' }));
    expect(await head(/^Test Branch Gayaza /)).toBeTruthy();
  });

  it('shows the problem with Try again, and the retry works', async () => {
    summary.mockRejectedValueOnce(new Error('The server is busy.'));
    show(<AllSales />);
    expect((await screen.findByRole('alert')).textContent).toContain('The server is busy.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await head(/^Test Branch Gayaza /)).toBeTruthy();
  });

  it('says so when there are no sales, and when a group below has none', async () => {
    summary.mockImplementationOnce(async (q) => ({ ...(await answer(q)), items: [] }));
    show(<AllSales />);
    expect(await screen.findByText('No sales found. A sale shows here once it is recorded with Record a sale.')).toBeTruthy();
    cleanup();
    summary.mockImplementation(async (q) => (q.level === 'year' ? { ...(await answer(q)), items: [] } : answer(q)));
    show(<AllSales />);
    fireEvent.click(await head(/^Test Branch Gayaza /));
    expect(await screen.findByText('No sales here.')).toBeTruthy();
  });

  it('asks for more groups with the offset the server gave, and for earlier periods with the date', async () => {
    summary.mockImplementation(async (q) => {
      if (q.level === 'branch') {
        return q.offset ? { ...(await answer(q)), items: [group('b3', 'Test Branch Third')] } : { ...(await answer(q)), has_more: true, next_offset: 50 };
      }
      return answer(q);
    });
    show(<AllSales />);
    await head(/^Test Branch Gayaza /);
    fireEvent.click(screen.getByRole('button', { name: 'Show more shops' }));
    expect(await head(/^Test Branch Third /)).toBeTruthy();
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'branch', offset: 50 }));
  });
});

describe('Credit sales', () => {
  it('uses its own remembered chain and does not list the payment methods', async () => {
    writeChain(chainUser(me), 'credit', ['seller']);
    show(<CreditSales />);
    const seller = await head(/^Test Seller One /);
    expect(seller.textContent).not.toContain('Cash');
    // Seller is the only, and so the last, level of this chain: choosing it already opens its sales directly.
    fireEvent.click(seller);
    await screen.findByText('Test Buyer One');
    expect(screen.getByRole('button', { name: 'Record payment' })).toBeTruthy();
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'seller', paymentMethod: 'credit' }));
    expect(readChain(chainUser(me), 'all')).toEqual([...DEFAULT_CHAIN]);
  });

  // JUSTIFICATION-A3: one new test case for the one new guard (review of f889154: All row regression of ADR-139/rule 28).
  it('shows the day above through Figures on the All row at the level below, not a bare total and count (review of f889154)', async () => {
    writeChain(chainUser(me), 'credit', ['seller', 'day', 'category']);
    summary.mockImplementation(async (q) => {
      if (q.level === 'day') return { ...(await answer(q)), items: [group('2026-10-19', '2026-10-19', { period: '2026-10-19', from: '2026-10-19', to: '2026-10-19', unpaid_minor: 4500 })] };
      return answer(q);
    });
    show(<CreditSales />);
    fireEvent.click(await head(/^Test Seller One /));
    fireEvent.click(await head(/^[A-Z][a-z]+ 19 October 2026 /));
    const all = await head(/^All /);
    // The day's own server-summed figure (still unpaid), drawn through Figures exactly as every real row's own
    // summary is, not the bare total and count the All row fell back to by hand when this broke.
    expect(all.textContent).toContain('UGX 4,500 still unpaid');
  });
});

describe('the Group by control', () => {
  it('reorders, drops and restores levels, closes what was open, and remembers the choice', async () => {
    show(<AllSales />);
    fireEvent.click(await head(/^Test Branch Gayaza /));
    const control = screen.getByText('Group by').closest('details') as HTMLElement;
    expect(control.textContent).toContain('Shop, Year, Month, Salesperson, Day, Product category, Item');
    fireEvent.click(within(control).getByRole('button', { name: 'Move Salesperson up' }));
    fireEvent.click(within(control).getByRole('button', { name: 'Remove Item' }));
    expect(control.textContent).toContain('Shop, Year, Salesperson, Month, Day, Product category');
    expect(readChain(chainUser(me), 'all')).toEqual(['branch', 'year', 'seller', 'month', 'day', 'category']);
    // Changing the chain closes what was open: back to the shops, not the months of Gayaza.
    expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull();
    expect(await head(/^Test Branch Gayaza /)).toBeTruthy();

    fireEvent.click(within(control).getByRole('button', { name: 'Add Item' }));
    expect(readChain(chainUser(me), 'all')).toEqual(['branch', 'year', 'seller', 'month', 'day', 'category', 'item']);
    fireEvent.click(within(control).getByRole('button', { name: 'Use the usual order' }));
    expect(readChain(chainUser(me), 'all')).toEqual([...DEFAULT_CHAIN]);
    expect(within(control).queryByRole('button', { name: 'Use the usual order' })).toBeNull();
  });

  it('starts from the remembered chain, and from the usual order when storage is blocked', async () => {
    writeChain(chainUser(me), 'all', ['year', 'item']);
    show(<AllSales />);
    expect(await head(/^2026 /)).toBeTruthy();
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'year', chain: ['year', 'item'] }));
    cleanup();
    summary.mockClear();
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } });
    try {
      show(<AllSales />);
      expect(await head(/^Test Branch Gayaza /)).toBeTruthy();
      fireEvent.click(within(screen.getByText('Group by').closest('details') as HTMLElement).getByRole('button', { name: 'Remove Item' }));
      expect((screen.getByText('Group by').closest('details') as HTMLElement).textContent).toContain('Shop, Year, Month, Salesperson, Day, Product category');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('cannot take the last level away', async () => {
    writeChain(chainUser(me), 'all', ['day']);
    show(<AllSales />);
    const control = (await screen.findByText('Group by')).closest('details') as HTMLElement;
    expect((within(control).getByRole('button', { name: 'Remove Day' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

// Issue #1060 (the owner's video of 8 December): the list is the first thing on the screen, the filters wait behind one
// closed Filters button, and without ticking anything the chain runs all the way, shop to item, All first on every level,
// one amount per row.
describe('All sales as bare lists, the full chain, filters out of the way (issue #1060)', () => {
  it('keeps the filters behind one Filters button, closed by default, with a short line once one is on', async () => {
    show(<AllSales />);
    await head(/^Test Branch Gayaza /);
    const filters = screen.getByText('Filters').closest('details') as HTMLDetailsElement;
    expect(filters.open).toBe(false);
    expect(filters.contains(screen.getByLabelText('Buyer, phone or sale number'))).toBe(true);
    expect(filters.contains(screen.getByLabelText('Paid by'))).toBe(true);
    expect(filters.contains(screen.getByLabelText('Item (type part of its name or code)'))).toBe(true);
    expect(filters.contains(screen.getByText('Group by'))).toBe(true);
    // The list comes after the Filters button only, never after a long form.
    const list = document.querySelector('.rt-drill-list') as HTMLElement;
    expect(filters.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(filters.querySelector('.rt-filters-now')).toBeNull();
    // The Cash and Profit switch stays outside the Filters, on every level.
    expect(filters.contains(screen.getByRole('radio', { name: 'Profit' }))).toBe(false);

    fireEvent.change(screen.getByLabelText('Paid by'), { target: { value: 'cash' } });
    expect((await screen.findByText('Paid by Cash')).className).toBe('rt-filters-now');
  });

  it('runs the default chain all the way, shop to item, All first and only the current level on every screen', async () => {
    show(<AllSales />);
    const steps: [RegExp, string][] = [
      [/^Test Branch Gayaza /, 'branch'], [/^2026 /, 'year'], [/^October 2026 /, 'month'], [/^Test Seller One /, 'seller'],
      [/^[A-Z][a-z]+ 19 October 2026 /, 'day'], [/^Test Category Cables /, 'category'],
    ];
    for (const [row, level] of steps) {
      const target = await head(row);
      const list = target.closest('ul') as HTMLElement;
      // All first, then the rows of this level only, each with exactly one amount.
      expect(list.querySelector('.list-row-title')?.textContent).toBe('All');
      expect(document.querySelectorAll('.rt-drill-list')).toHaveLength(1);
      for (const r of list.querySelectorAll('.list-row')) expect(r.querySelectorAll('.list-row-amount').length).toBeLessThanOrEqual(1);
      expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level, chain: [...DEFAULT_CHAIN] }));
      fireEvent.click(target);
    }
    // The last level is the items, with their amounts.
    const item = await head(/^Test Product Cable 2m /);
    expect(item.querySelectorAll('.list-row-amount')).toHaveLength(1);
    expect(levelTitles('Test Product Cable 2m')).toEqual(['All', 'Test Product Cable 2m']);
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'item', chain: [...DEFAULT_CHAIN] }));
  });

  it('draws every level row as the catalogue draws an item: the name alone on its line, one muted line, one amount, a chevron (issue #1062)', async () => {
    show(<AllSales />);
    for (const row of [/^Test Branch Gayaza /, /^2026 /, /^October 2026 /, /^Test Seller One /, /^[A-Z][a-z]+ 19 October 2026 /, /^Test Category Cables /]) {
      fireEvent.click(await head(row));
    }
    const item = await head(/^Test Product Cable 2m /);
    const list = item.closest('ul') as HTMLElement;
    expect(list.classList.contains('row-list')).toBe(true);
    for (const r of list.querySelectorAll<HTMLElement>(':scope > li > .list-row')) {
      expect(r.tagName).toBe('BUTTON');
      expect([...r.children].map((c) => c.className)).toEqual(['list-row-text', 'list-row-amount', 'list-row-chevron']);
      expect(r.querySelectorAll('.list-row-meta')).toHaveLength(1);
    }
    // The item's name stands in full in its own title, its count under it and its one amount apart, never run together.
    expect(item.querySelector('.list-row-title')?.textContent).toBe('Test Product Cable 2m');
    expect(item.querySelector('.list-row-meta')?.textContent).toBe('in 3 sales');
    expect(item.querySelector('.list-row-amount')?.textContent).toBe('UGX 8,000');
    expect(item.textContent).toBe('Test Product Cable 2m in 3 sales UGX 8,000');
  });

  it('pages the lines under All of every year a page at a time, never reading the whole history first (review of #1060)', async () => {
    writeChain(chainUser(me), 'all', ['year', 'item']);
    listSales.mockImplementation(async (q: { cursor?: string }) => (q.cursor
      ? { items: [sale('two', 'Test Buyer Two', { payment_method: 'cash', lines: [line('l2', 'p1', 'Test Product Cable 2m', 2000)] })] }
      : { items: [sale('one', 'Test Buyer One', { payment_method: 'cash', lines: [line('l1', 'p1', 'Test Product Cable 2m', 6000)] })], next_cursor: 'page2' }));
    show(<AllSales />);
    fireEvent.click(await head(/^All /));
    fireEvent.click(await head(/^All /));
    expect(await screen.findByText('The lines of the newest 1 sale so far. Show more for older ones.')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 100));
    expect(listSales.mock.calls.filter(([q]) => (q as { cursor?: string }).cursor)).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(document.querySelectorAll('tbody tr')).toHaveLength(2));
  });

  it('says the profit beside the sales above an item\'s lines in the profit view (review of #1060)', async () => {
    listSales.mockImplementation(async () => ({ items: [sale('one', 'Test Buyer One', { payment_method: 'cash', total_minor: 8000, lines: [line('l1', 'p1', 'Test Product Cable 2m', 8000)] })] }));
    show(<AllSales />);
    fireEvent.click(await screen.findByRole('radio', { name: 'Profit' }));
    for (const row of [/^Test Branch Gayaza /, /^2026 /, /^October 2026 /, /^Test Seller One /, /^[A-Z][a-z]+ 19 October 2026 /, /^Test Category Cables /, /^Test Product Cable 2m /]) {
      fireEvent.click(await head(row));
    }
    expect(await screen.findByText('Sales UGX 8,000, profit UGX 2,000')).toBeTruthy();
  });

  it('keeps the Cash and Profit switch on every level, each row\'s one amount following it', async () => {
    show(<AllSales />);
    fireEvent.click(await head(/^Test Branch Gayaza /));
    fireEvent.click(await head(/^2026 /));
    const month = await head(/^October 2026 /);
    expect(month.querySelector('.list-row-amount')?.textContent).toBe('UGX 9,000');
    fireEvent.click(screen.getByRole('radio', { name: 'Profit' }));
    await waitFor(async () => expect((await head(/^October 2026 /)).querySelector('.list-row-amount')?.textContent).toBe('UGX 2,500'));
    expect((await head(/^October 2026 /)).querySelectorAll('.list-row-amount')).toHaveLength(1);
  });
});
