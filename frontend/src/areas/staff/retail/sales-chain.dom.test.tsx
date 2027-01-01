// @vitest-environment jsdom
import { says } from '../../../components/amounts-test-kit';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { creditByLevels, openFilters, openGroupOrder, pickShow, salesByLevels, shutFilters } from '../../../test-utils/sales-levels';
import type { Me } from '../../../api/client';
import { businessToday, type Sale, type SalesSummary, type SalesSummaryGroup, type SalesSummaryQuery } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';
import { stepBack } from '../../../app/back';
import { DEFAULT_CHAIN, chainUser, readChain, writeChain, type ChainLevel } from './sales-chain-state';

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
/** The sheet with the full order of the levels (issue #1509: one button and its sheet on every width). */
async function groupOrder(): Promise<HTMLElement> {
  await openGroupOrder();
  return screen.findByRole('dialog', { name: 'Group by' });
}
/** The full order, in the sheet still open or opened again (a change of order on the steps is a step of its own, issue #1868). */
async function openOrder(): Promise<HTMLElement> {
  const open = screen.queryByRole('dialog', { name: 'Group by' });
  return open?.querySelector('.rt-groupby-name') ? open : groupOrder();
}
/** The order of the steps the address names for this visit; none while it is the usual one. */
const visitOrder = () => new URLSearchParams(window.location.search).get('order');
/** The levels of the order, as the sheet lists them. */
const orderOf = (control: HTMLElement) => [...control.querySelectorAll('.rt-groupby-name')].map((n) => n.textContent).join(', ');
const trail = () => screen.findByRole('navigation', { name: 'Where you are' });
// The row titles of the one level list holding the named row (never another list on the page, such as the shop rail).
const levelTitlesOf = (ul: Element) => [...ul.querySelectorAll('.list-row-title')].map((t) => t.textContent ?? '');
const levelTitles = (holding: string) => levelTitlesOf([...document.querySelectorAll('.rt-drill-list')].find((ul) => levelTitlesOf(ul).includes(holding)) ?? document.createElement('ul'));
/**
 * The order of the steps for this visit, in the address (issue #1868). All sales and All credit sales stand on their steps for everyone
 * (issue #1873), where what a phone kept of the order is neither read nor written.
 */
function inOrder(levels: readonly ChainLevel[]) {
  const at = new URL(window.location.href);
  at.searchParams.set('order', levels.join('.'));
  window.history.replaceState(window.history.state, '', `${at.pathname}${at.search}`);
}
/** Days other than every day, so the steps have their days button (over every day they have none, issue #1861). */
function someDays() {
  const at = new URL(window.location.href);
  at.searchParams.set('days', '2020-01-01~');
  window.history.replaceState(window.history.state, '', `${at.pathname}${at.search}`);
}
/** On the steps each line of a sale is a row that opens it (issue #1861): the rows, and the one named by its item. */
const lineRows = () => [...document.querySelectorAll<HTMLElement>('[aria-label="Sales"] .list-row')];
const lineRow = (item: string) => waitFor(() => {
  const found = lineRows().find((r) => r.querySelector('.list-row-title')?.textContent === item);
  if (!found) throw new Error(`No line of ${item}`);
  return found;
});
const rowAmount = (r: HTMLElement) => Number(r.querySelector('.list-row-amount')?.textContent?.replace(/[^\d]/g, ''));
/** The Profit view, behind Filter on the steps (issue #1861). */
async function pickProfit() {
  await openFilters();
  fireEvent.click(await screen.findByRole('radio', { name: 'Profit' }));
  await shutFilters();
}
/** Credit sales on Paid: the levels as they were, the one view of the levels that is not the steps (issue #1873). */
const creditPaid = () => window.history.replaceState(null, '', '/?show=paid');

beforeEach(() => {
  localStorage.clear();
  salesByLevels(me);
  // The open path lives in the address (issue #1075); jsdom keeps the address between tests, so each starts at the top.
  window.history.replaceState(null, '', '/');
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

describe('another choice while its answer loads (issue #1749)', () => {
  const never = () => new Promise<never>(() => undefined);
  /** The page under a branch choice, which `under` changes as the bar at the top does. */
  const page = (node: React.ReactElement, start: string = ALL_BRANCHES) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const at = (branch: string) => <QueryClientProvider client={client}><StaffContext.Provider value={{ me, branch }}>{node}</StaffContext.Provider></QueryClientProvider>;
    const { rerender } = render(at(start));
    return { under: (branch: string) => rerender(at(branch)) };
  };
  const takeToday = () => {
    fireEvent.click(screen.getByRole('button', { name: /^Days: / }));
    fireEvent.click(screen.getByRole('button', { name: /^Today/ }));
  };
  const waits = async () => {
    await waitFor(() => expect(document.querySelector('.rt-drill-list')).toBeNull());
    expect(document.querySelector('.list-row-amount')).toBeNull();
    expect(document.body.textContent).not.toMatch(/UGX/);
    expect(screen.getAllByText('Loading').length).toBeGreaterThan(0);
  };

  it('shows no amount of the last days', async () => {
    someDays();
    page(<AllSales />);
    await head(/^Test Branch Gayaza /);
    summary.mockImplementation(never);
    takeToday();
    await waits();
    expect(summary).toHaveBeenLastCalledWith(expect.objectContaining({ from: businessToday(), to: businessToday() }));
  });

  // On the steps of All sales the shop chosen at the top counts nothing for whoever may see more than one (issue #1861); Credit sales on
  // Paid still follow it.
  it('shows no amount of the last shop', async () => {
    creditPaid();
    const { under } = page(<CreditSales />, me.branches![0]!.id!);
    await head(/^2026 /);
    summary.mockImplementation(never);
    under(me.branches![1]!.id!);
    await waits();
  });

  it('exports the new days, not the last ones', async () => {
    const { exportsClient } = await import('../../../app/ui/ExportButton');
    const create = vi.spyOn(exportsClient, 'create').mockImplementation(never);
    someDays();
    page(<AllSales />);
    await head(/^Test Branch Gayaza /);
    summary.mockImplementation(never);
    takeToday();
    await waits();
    fireEvent.click(await screen.findByRole('button', { name: 'Export' }));
    fireEvent.click(await screen.findByRole('button', { name: /Excel/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(create.mock.calls[0])).toContain(`"from":"${businessToday()}"`);
    create.mockRestore();
  });

  /** What Export asks for now: the parameters of the one request it sends. */
  const exported = async () => {
    const { exportsClient } = await import('../../../app/ui/ExportButton');
    const create = vi.spyOn(exportsClient, 'create').mockImplementation(never);
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Export' }));
      fireEvent.click(await screen.findByRole('button', { name: /Excel/ }));
      await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
      return JSON.stringify(create.mock.calls[0]);
    } finally {
      create.mockRestore();
    }
  };
  const today = businessToday();

  // Every level whose row must be in hand before the next one opens (review of #1754, must-fix 1).
  const opened: [ChainLevel, RegExp, string][] = [
    ['branch', /^Test Branch Gayaza /, '"branch_id":["b1"]'],
    ['seller', /^Test Seller One /, '"seller_id":"u1"'],
    ['category', /^Test Category Cables /, '"category_id":"c1"'],
    ['item', /^Test Product Cable 2m /, '"item_id":"p1"'],
    ['method', /^Cash /, '"payment_method":"cash"'],
  ];
  it.each(opened.flatMap((o) => [[...o, 'loads'], [...o, 'has failed']] as const))('exports the new days inside an opened %s (%s %s) while its list %s', async (level, row, chosen, state) => {
    // Today alone has no step for the day (issue #1837): what follows it in the order is the list.
    const after = level === 'item' ? 'method' : 'item';
    inOrder([level, 'day', after]);
    someDays();
    page(<AllSales />);
    fireEvent.click(await head(row));
    await head(/19 Oct/);
    const refuse: (() => void)[] = [];
    summary.mockImplementation(() => new Promise<never>((_, reject) => { refuse.push(() => reject(new Error('no answer'))); }));
    takeToday();
    await waits();
    if (state === 'has failed') {
      await act(async () => { for (const no of refuse) no(); });
      await screen.findByRole('button', { name: 'Try again' });
    }
    const asked = await exported();
    for (const words of [`"from":"${today}"`, `"to":"${today}"`, `"level":"${after}"`, chosen]) expect(asked).toContain(words);
  });

  it('keeps every choice of the open path in the export, not only the first', async () => {
    inOrder(['branch', 'category', 'item']);
    someDays();
    page(<AllSales />);
    fireEvent.click(await head(/^Test Branch Gayaza /));
    fireEvent.click(await head(/^Test Category Cables /));
    await head(/^Test Product Cable 2m /);
    summary.mockImplementation(never);
    takeToday();
    await waits();
    const asked = await exported();
    for (const words of [`"from":"${today}"`, '"level":"item"', '"branch_id":["b1"]', '"category_id":"c1"']) expect(asked).toContain(words);
  });

  it('asks for whole dates inside an opened year while the years load', async () => {
    const year = today.slice(0, 4);
    inOrder(['year', 'item']);
    someDays();
    summary.mockImplementation(async (q) => (q.level === 'year' ? { ...(await answer(q)), items: [group(year, year, { period: year, from: `${year}-01-01`, to: `${year}-12-31` })] } : answer(q)));
    page(<AllSales />);
    fireEvent.click(await head(new RegExp(`^${year} `)));
    await head(/^Test Product Cable 2m /);
    summary.mockClear();
    summary.mockImplementation(never);
    takeToday();
    await waits();
    await waitFor(() => expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'item', from: today, to: today })));
  });

  it('reads the place under All and an opened year while the levels above load (issue #1758)', async () => {
    const year = today.slice(0, 4);
    inOrder(['branch', 'category', 'year', 'item']);
    someDays();
    summary.mockImplementation(async (q) => (q.level === 'year' ? { ...(await answer(q)), items: [group(year, year, { period: year, from: `${year}-01-01`, to: `${year}-12-31` })] } : answer(q)));
    page(<AllSales />);
    fireEvent.click(await head(/^Test Branch Gayaza /));
    await head(/^Test Category Cables /);
    fireEvent.click(await head(/^All /));
    fireEvent.click(await head(new RegExp(`^${year} `)));
    await head(/^Test Product Cable 2m /);
    summary.mockImplementation(never);
    takeToday();
    await waits();
    const asked = await exported();
    for (const words of [`"from":"${today}"`, `"to":"${today}"`, '"level":"item"', '"branch_id":["b1"]']) expect(asked).toContain(words);
    expect(asked).not.toContain('category_id":"');
  });

  /** The lines under an item (or under All of them), then a search: the summary and the sales answer it as `then` says. */
  const searchLines = async (row: RegExp, then: () => void) => {
    inOrder(['item']);
    const of = (id: string, total: number) => ({ items: [sale(id, 'Test Buyer One', { payment_method: 'cash', lines: [line(`l-${id}`, 'p1', `Line of ${id}`, total)] })] });
    listSales.mockImplementation(async () => of('first', 8000));
    page(<AllSales />);
    fireEvent.click(await head(row));
    // A row for the line; under an item it is named by its day, under All by its item (issue #1861).
    await waitFor(() => expect(lineRows().map(rowAmount)).toEqual([8000]));
    expect(document.body.textContent).toMatch(/Total of all of them/);
    listSales.mockImplementation(async () => of('second', 500));
    then();
    await openFilters();
    fireEvent.change(screen.getByLabelText('Buyer, phone or sale number'), { target: { value: 'Test Buyer' } });
  };

  it('says no total of the last search over the new lines, while the groups still load', async () => {
    await searchLines(/^Test Product Cable 2m /, () => summary.mockImplementation((q) => (q.level === 'item' ? never() : answer(q))));
    await waitFor(() => expect(lineRows().map(rowAmount)).toEqual([500]));
    expect(document.body.textContent).not.toMatch(/Total of all of them/);
  });

  it('says no total of the new search over the last lines, while the sales still load', async () => {
    await searchLines(/^All /, () => listSales.mockImplementation(never));
    await waitFor(() => expect(screen.getByText('Line of first').closest('[aria-busy="true"]')).toBeTruthy());
    await waitFor(() => expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'item', buyer: 'Test Buyer' })));
    await act(async () => { await Promise.resolve(); });
    expect(document.body.textContent).not.toMatch(/Total of all of them/);
  });

  it('keeps the groups of the last search, dimmed, without the sum of them all', async () => {
    page(<AllSales />);
    expect((await head(/^All /)).textContent).toContain('UGX');
    summary.mockImplementation(never);
    await openFilters();
    fireEvent.change(screen.getByLabelText('Buyer, phone or sale number'), { target: { value: 'Test Buyer' } });
    await waitFor(() => expect(document.querySelector('.rt-drill-list')?.closest('[aria-busy="true"]')).toBeTruthy());
    const [all, shop] = [...document.querySelectorAll('.rt-drill-list .list-row')];
    expect(all?.textContent).toBe('All');
    expect(shop?.textContent).toContain('Test Branch Gayaza');
  });

  it('says no amount of the last search on All inside a shop', async () => {
    page(<AllSales />);
    fireEvent.click(await head(/^Test Branch Gayaza /));
    fireEvent.click(await head(/^2026 /));
    await head(/^October 2026 /);
    expect((await head(/^All /)).textContent).toContain('UGX');
    summary.mockImplementation(never);
    await openFilters();
    fireEvent.change(screen.getByLabelText('Buyer, phone or sale number'), { target: { value: 'Test Buyer' } });
    await waitFor(() => expect(document.querySelector('.rt-drill-list')?.closest('[aria-busy="true"]')).toBeTruthy());
    expect(document.querySelector('.rt-drill-list .list-row')?.textContent).toBe('All');
  });

  it('says it needs the internet, with none, instead of the last days', async () => {
    someDays();
    page(<AllSales />);
    await head(/^Test Branch Gayaza /);
    const net = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    onlineManager.setOnline(false);
    try {
      act(() => { window.dispatchEvent(new Event('offline')); });
      takeToday();
      await waitFor(() => expect(document.querySelector('.rt-drill-list')).toBeNull());
      expect(document.body.textContent).not.toMatch(/UGX/);
      expect(screen.getAllByText(/^You are offline/).length).toBeGreaterThan(0);
    } finally {
      net.mockRestore();
      onlineManager.setOnline(true);
    }
  });

  it('shows no sale of the last shop or the last choice on Credit sales, one by one', async () => {
    window.history.replaceState(null, '', '/?show=owing');
    const { under } = page(<CreditSales />, me.branches![0]!.id!);
    await screen.findByText(/Test Buyer One/);
    listSales.mockImplementation(never);
    under(me.branches![1]!.id!);
    await waitFor(() => expect(screen.queryByText(/Test Buyer One/)).toBeNull());
    expect(screen.getByText('Loading')).toBeTruthy();
    under(me.branches![0]!.id!);
    await screen.findByText(/Test Buyer One/);
    pickShow('Still owing', 'Paid');
    await waitFor(() => expect(screen.queryByText(/Test Buyer One/)).toBeNull());
    expect(screen.getByText('Loading')).toBeTruthy();
  });
});

describe('days chosen that leave out the opened period (issue #1758)', () => {
  const today = businessToday();
  const last = String(Number(today.slice(0, 4)) - 1);
  const years = (from: string) => [today.slice(0, 4), last].filter((y) => from <= `${y}-12-31`).map((y) => group(y, y, { period: y, from: `${y}-01-01`, to: `${y}-12-31` }));

  it('closes the opened year and lists the new days, with no error', async () => {
    inOrder(['branch', 'year', 'item']);
    someDays();
    // As the server does: days that end before they start are refused.
    summary.mockImplementation(async (q) => {
      if (q.from && q.to && q.from > q.to) throw new Error('The first day is after the last day.');
      return q.level === 'year' ? { ...(await answer(q)), items: years(q.from ?? '') } : answer(q);
    });
    show(<AllSales />);
    fireEvent.click(await head(/^Test Branch Gayaza /));
    fireEvent.click(await head(new RegExp(`^${last} `)));
    await head(/^Test Product Cable 2m /);
    fireEvent.click(screen.getByRole('button', { name: /^Days: / }));
    fireEvent.click(screen.getByRole('button', { name: /^Today/ }));
    // The shop stays open; only the year that ended before today is closed. One day has no years to go through (issue #1837): its items are the list.
    await waitFor(() => expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'item', branchId: 'b1', from: today, to: today })));
    await head(/^Test Product Cable 2m /);
    expect(screen.queryByRole('alert')).toBeNull();
    const crumbs = (await trail()).textContent;
    expect(crumbs).toContain('Test Branch Gayaza');
    expect(crumbs).not.toContain(last);
    expect(summary.mock.calls.filter(([q]) => q.from && q.to && q.from > q.to)).toEqual([]);
    // The address says the same place, and one step back is the year and the days as they were.
    expect(new URLSearchParams(window.location.search).get('drill')).not.toContain(last);
    window.history.back();
    await waitFor(async () => expect((await trail()).textContent).toContain(last));
    await head(/^Test Product Cable 2m /);
  });
});

describe('the default chain, one level at a time', () => {
  it('lists the shops only first, with an All row and no breadcrumb yet', async () => {
    show(<AllSales />);
    const gayaza = await head(/^Test Branch Gayaza /);
    // Issue #1060: the name and ONE amount, no sentence and no second figure; on the steps no count under it either (issue #1861).
    expect(gayaza.querySelectorAll('.list-row-amount')).toHaveLength(1);
    expect(gayaza.querySelector('.list-row-amount')?.textContent).toBe('UGX 9,000');
    expect(gayaza.querySelector('.list-row-meta')).toBeNull();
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
    fireEvent.click(await head(/^Sat 19 Oct |^[A-Z][a-z]+ 19 Oct /));
    fireEvent.click(await head(/^Test Category Cables /));

    const item = (await screen.findByText('Test Product Cable 2m')).closest('li') as HTMLElement;
    expect(item.querySelector('.list-row-amount')?.textContent).toBe('UGX 8,000');
    // An item's amount sums its lines; on the steps a row says no count (issue #1861).
    expect(item.querySelector('.list-row-meta')).toBeNull();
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
    expect(within(await trail()).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['All', 'Test Branch Gayaza', '2026', 'October 2026', 'Test Seller One', 'All days', 'All categories']);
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
    fireEvent.click(await head(/^[A-Z][a-z]+ 19 Oct /));
    fireEvent.click(await head(/^Test Category Cables /));
    fireEvent.click(await head(/^Test Product Cable 2m /));
    expect(await screen.findByText(says('Total UGX 8,000'))).toBeTruthy();
    // Only this item's lines: the other product on the same sale is not this item's share.
    expect(screen.queryByText('Test Product Other')).toBeNull();
    // On the steps each line is a row that opens its sale (issue #1861), its amount the line's own.
    const rows = [...document.querySelectorAll<HTMLElement>('[aria-label="Sales"] .list-row')];
    expect(rows).toHaveLength(2);
    const lineTotal = (r: HTMLElement) => Number(r.querySelector('.list-row-amount')?.textContent?.replace(/[^\d]/g, ''));
    expect(rows.reduce((sum, r) => sum + lineTotal(r), 0), 'the lines add up to the item\'s own amount').toBe(8000);
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'variant', itemId: 'p1', categoryId: 'c1', sellerId: 'u1' }));
    expect(listSales).toHaveBeenLastCalledWith(expect.objectContaining({ productId: 'p1', categoryId: 'c1', sellerId: 'u1', from: '2026-10-19', to: '2026-10-19', status: 'completed' }));
  });

  it('shows the open path as a breadcrumb, a crumb shuts what is inside it, and the back arrow goes up one level', async () => {
    show(<AllSales />);
    // Sales has no Back of its own under the title: the header's back arrow (stepBack) is the one Back (issue #1075 review).
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    fireEvent.click(await head(/^Test Branch Gayaza /));
    fireEvent.click(await head(/^2026 /));
    fireEvent.click(await head(/^October 2026 /));
    const nav = within(await trail());
    expect(nav.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['All', 'Test Branch Gayaza', '2026', 'October 2026']);
    expect(nav.getByText('October 2026').getAttribute('aria-current')).toBe('page');

    // The back arrow goes up exactly one level: undoing October reopens the months of 2026, with the shop and year
    // still chosen (the undone level's own row is a choice again, not gone).
    act(() => stepBack());
    expect(await head(/^October 2026 /)).toBeTruthy();
    expect(within(await trail()).getAllByRole('listitem')).toHaveLength(3);

    // Undoing the year the same way reopens the years of Gayaza, with the shop still chosen.
    act(() => stepBack());
    expect(await head(/^2026 /)).toBeTruthy();
    expect(within(await trail()).getAllByRole('listitem')).toHaveLength(2);

    // Undoing the shop the same way reopens the shops, with nothing chosen and so no breadcrumb left to show.
    act(() => stepBack());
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

  it('goes up one level on the phone or browser Back press, the same as the screen arrow (FR-UXN-17, issue #1075)', async () => {
    show(<AllSales />);
    fireEvent.click(await head(/^Test Branch Gayaza /));
    fireEvent.click(await head(/^2026 /));
    expect(await head(/^October 2026 /)).toBeTruthy();
    window.history.back();
    expect(await head(/^2026 /)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^October 2026 / })).toBeNull();
    window.history.back();
    expect(await head(/^Test Branch Gayaza /)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^2026 / })).toBeNull();
  });

  it('keeps every level in the address, one history step each, so the address names the level on screen (FR-UXN-17, issue #1075)', async () => {
    const pushSpy = vi.spyOn(window.history, 'pushState');
    show(<AllSales />);
    fireEvent.click(await head(/^Test Branch Gayaza /));
    fireEvent.click(await head(/^2026 /));
    expect(await head(/^October 2026 /)).toBeTruthy();
    expect(pushSpy).toHaveBeenCalledTimes(2);
    pushSpy.mockRestore();
    expect(JSON.parse(new URLSearchParams(window.location.search).get('drill') ?? 'null')).toEqual([['branch:b1', 'Test Branch Gayaza'], ['year:2026', '2026']]);
    // All is written as a star, so the address stays readable.
    fireEvent.click(await head(/^All/));
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('drill')).toContain('"month:*"'));
  });

  it('opens on the level the address names after a reload, with no history pushed and no remembered place needed (FR-UXN-17, issue #1075)', async () => {
    const drill = JSON.stringify([['branch:b1', 'Test Branch Gayaza'], ['year:2026', '2026'], ['month:2026-10', 'October 2026']]);
    window.history.replaceState(null, '', `/staff/retail/sales?drill=${encodeURIComponent(drill)}`);
    const pushSpy = vi.spyOn(window.history, 'pushState');
    try {
      show(<AllSales />);
      expect(await head(/^Test Seller One /)).toBeTruthy();
      expect(within(await trail()).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['All', 'Test Branch Gayaza', '2026', 'October 2026']);
      expect(pushSpy).not.toHaveBeenCalled();
    } finally {
      pushSpy.mockRestore();
    }
  });

  it('goes up one level in place when the session has no earlier step, never out of the screen (FR-UXN-17, issue #1075)', async () => {
    const drill = JSON.stringify([['branch:b1', 'Test Branch Gayaza'], ['year:2026', '2026']]);
    // A link opened fresh: the router numbers this first step 0, so there is nothing of the app's own to go back to.
    window.history.replaceState({ __TSR_index: 0 }, '', `/staff/retail/sales?drill=${encodeURIComponent(drill)}`);
    const length = window.history.length;
    show(<AllSales />);
    expect(await head(/^October 2026 /)).toBeTruthy();
    act(() => stepBack());
    expect(await head(/^2026 /)).toBeTruthy();
    act(() => stepBack());
    expect(await head(/^Test Branch Gayaza /)).toBeTruthy();
    // Each step replaced the one it was on: the browser's own history is no longer than it was.
    expect(window.history.length).toBe(length);
    expect(new URLSearchParams(window.location.search).get('drill')).toBe('[]');
  });

  // The steps never read a place the phone kept (issue #1861); Credit sales on Paid, the levels as they were, still do (issue #1873).
  it('seeds history for a place restored on arrival, never opened this session, so a real phone Back still goes up one level at a time (issue #1075)', async () => {
    creditPaid();
    localStorage.setItem(`bms.drillPath.credit.${chainUser(me)}`, JSON.stringify([
      ['/branch:b1', 'Test Branch Gayaza'],
      ['/branch:b1/year:2026', '2026'],
    ]));
    const pushSpy = vi.spyOn(window.history, 'pushState');
    show(<CreditSales />);
    // Restored straight to the months of 2026 under Gayaza: two levels the person never clicked this session.
    expect(await head(/^October 2026 /)).toBeTruthy();
    // One history step per restored level, exactly as if each had been opened in turn.
    expect(pushSpy).toHaveBeenCalledTimes(2);
    pushSpy.mockRestore();
    window.history.back();
    expect(await head(/^2026 /)).toBeTruthy();
    // The root crumb plus the one level still open (the shop): the year, undone by the one press, is gone from it.
    expect(within(await trail()).getAllByRole('listitem')).toHaveLength(2);
  });

  // JUSTIFICATION-A3: one test for the one guard: a foreign history round trip over the drill-down.
  it('never shuts a level for a foreign push and pop over it, such as the item picker\'s own full height screen closing itself', async () => {
    show(<AllSales />);
    fireEvent.click(await head(/^Test Branch Gayaza /));
    fireEvent.click(await head(/^2026 /));
    expect(await head(/^October 2026 /)).toBeTruthy();
    // The picker pushes its own step over ours and closes itself with history.back(): the address is the same level.
    window.history.pushState({ itemScreen: 'test' }, '');
    window.history.back();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await head(/^October 2026 /)).toBeTruthy();
    expect(within(await trail()).getAllByRole('listitem')).toHaveLength(3);
    // A real Back afterwards still goes up exactly one level.
    window.history.back();
    expect(await head(/^2026 /)).toBeTruthy();
  });

  it('cuts a choice the level no longer has back to the deepest part that holds, never Loading for ever (issue #1075 review)', async () => {
    const drill = JSON.stringify([['branch:b1', 'Test Branch Gayaza'], ['year:2026', '2026'], ['month:2026-10', 'October 2026'], ['seller:u9', 'Test Seller Gone']]);
    window.history.replaceState(null, '', `/staff/retail/sales?drill=${encodeURIComponent(drill)}`);
    show(<AllSales />);
    expect(await head(/^Test Seller One /)).toBeTruthy();
    await waitFor(() => expect(JSON.parse(new URLSearchParams(window.location.search).get('drill') ?? '[]')).toHaveLength(3));
    expect(screen.queryByText('Loading')).toBeNull();
  });

  it('says the read failed, with Try again, when a chosen level\'s groups never came, never Loading for ever (review of 3b52dde)', async () => {
    summary.mockImplementation(async (q) => (q.level === 'seller' ? Promise.reject(new Error('Test failure')) : answer(q)));
    const drill = JSON.stringify([['branch:b1', 'Test Branch Gayaza'], ['year:2026', '2026'], ['month:2026-10', 'October 2026'], ['seller:u1', 'Test Seller One']]);
    window.history.replaceState(null, '', `/staff/retail/sales?drill=${encodeURIComponent(drill)}`);
    show(<AllSales />);
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.queryByText('Loading')).toBeNull();
  });

  it('ignores a path in the address with a level this list does not have, starting at the top', async () => {
    const drill = JSON.stringify([['supplier:s1', 'Test Supplier 01']]);
    window.history.replaceState(null, '', `/staff/retail/sales?drill=${encodeURIComponent(drill)}`);
    show(<AllSales />);
    expect(await head(/^Test Branch Gayaza /)).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull();
  });

  // JUSTIFICATION-A3: one test for the one guard (review of 8536cd6, must-fix M2): the remembered place expires.
  it('clears the remembered place once the business day has moved on, but keeps it on the same day (review of 8536cd6)', async () => {
    // Credit sales on Paid, the levels that keep a place (issue #1873: the steps keep none).
    creditPaid();
    const path = [['/branch:b1', 'Test Branch Gayaza'], ['/branch:b1/year:2026', '2026']];
    localStorage.setItem(`bms.drillPath.credit.${chainUser(me)}`, JSON.stringify({ day: '2020-01-01', path }));
    show(<CreditSales />);
    expect(await head(/^Test Branch Gayaza /)).toBeTruthy();
    expect(await head(/^Test Branch Wampewo /)).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull();
    cleanup();

    creditPaid();
    localStorage.setItem(`bms.drillPath.credit.${chainUser(me)}`, JSON.stringify({ day: businessToday(), path }));
    show(<CreditSales />);
    expect(await head(/^October 2026 /)).toBeTruthy();
  });

  it('offers Today and Yesterday at the top of the day level only, where the day they name falls in the chosen month', async () => {
    // Today itself (2026-10-19, a Monday) must fall inside the chosen October 2026 for the shortcuts to be offered at all.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-19T09:00:00Z'));
    try {
      // The steps offer no shortcuts (issue #1861); Credit sales on Paid, the levels as they were, do (issue #1873).
      creditPaid();
      show(<CreditSales />);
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
      expect(nav.getByText('Mon 19 Oct')).toBeTruthy();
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
      creditPaid();
      show(<CreditSales />);
      fireEvent.click(await head(/^Test Branch Gayaza /));
      fireEvent.click(await head(/^2026 /));
      fireEvent.click(await head(/^October 2026 /));
      fireEvent.click(await head(/^Test Seller One /));
      expect(await head(/^[A-Z][a-z]+ 19 Oct /)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Today' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Yesterday' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the place open after a sale is opened and closed, and the Credit sale rows keep Record payment', async () => {
    creditByLevels();
    inOrder(['year', 'day']);
    show(<CreditSales />);
    fireEvent.click(await head(/^2026 /));
    // Day is the last level of this chain: choosing it (not All) already opens its sales directly.
    fireEvent.click(await head(/^[A-Z][a-z]+ 19 Oct /));
    await screen.findByText('Test Buyer One');
    expect(screen.getByRole('button', { name: 'Record payment' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Open the sale/ }));
    await screen.findByRole('heading', { level: 1, name: /^Sale / });
    expect(screen.queryByRole('button', { name: /^2026 / })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'See all credit sales' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Credit sales' })).toBeTruthy();
    expect(await screen.findByText('Test Buyer One')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Record payment' })).toBeTruthy();
  });

  // JUSTIFICATION-A3: one new test case for the one new row (issue #1018); it reuses the existing chain, mocks and head() helper.
  it('shows an All row first inside an opened day, with every line and the total, a voided sale and a discounted line excluded or reconciled (issues #1018, #1060)', async () => {
    inOrder(['year', 'day', 'category', 'item']);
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
    fireEvent.click(await head(/^[A-Z][a-z]+ 19 Oct /));
    const all = await head(/^All .*UGX/);
    expect(all.textContent).toContain('UGX 9,000');
    // On the steps a row says no count (issue #1861), so never one that adds the voided sale to the day's own 2.
    expect(all.textContent).not.toMatch(/\d sales/);
    await head(/^Test Category Cables /);
    const buttons = screen.getAllByRole('button');
    const allIndex = buttons.findIndex((b) => /^All .*UGX/.test(b.textContent ?? ''));
    const catIndex = buttons.findIndex((b) => /^Test Category Cables /.test(b.textContent ?? ''));
    expect(allIndex).toBeGreaterThan(-1);
    expect(allIndex).toBeLessThan(catIndex);

    // All of the categories goes on to every item of the day (issue #1060), whose own All lists every line.
    fireEvent.click(all);
    fireEvent.click(await head(/^All .*UGX/));
    expect(await screen.findByText(says('Total UGX 9,000'))).toBeTruthy();
    const cableRow = await lineRow('Test Product Cable 2m');
    expect(rowAmount(cableRow)).toBe(6000);
    const chargerRow = await lineRow('Test Product Charger');
    expect(rowAmount(chargerRow)).toBe(2000);
    const cable1mRow = await lineRow('Test Product Cable 1m');
    expect(rowAmount(cable1mRow)).toBe(1000);
    // The voided sale's line is excluded, from the lines and from the total it would otherwise have inflated.
    expect(screen.queryByText('Test Product Voided Item')).toBeNull();
    // Newest sale first: sale 'one' (13:05) lists before sale 'two' (09:00), as the mock returns them.
    const order = lineRows();
    expect(order.indexOf(cableRow)).toBeLessThan(order.indexOf(chargerRow));
    expect(order.indexOf(chargerRow)).toBeLessThan(order.indexOf(cable1mRow));
    // The three listed lines (two sales, the discounted one included) sum to exactly the total shown above.
    expect(order).toHaveLength(3);
    expect(order.reduce((sum, r) => sum + rowAmount(r), 0)).toBe(9000);
    expect(listSales).toHaveBeenLastCalledWith(expect.objectContaining({ from: '2026-10-19', to: '2026-10-19', status: 'completed' }));
  });

  // Issue #1795: the table is one and the same at every width, and the style sheet alone puts "2 x UGX 3,000" under
  // the name on a phone. What that looks like is measured in a real browser: frontend/layout/sales-all-row.layout.test.ts
  // and phone-faults.layout.test.ts.
  it('keeps the quantity, price, total, day and payment of a line in its own cells on a phone too', async () => {
    vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
    // The table of lines is on the levels as they were, Credit sales on Paid (issue #1873); the steps have a row for each line.
    writeChain(chainUser(me), 'credit', ['year', 'day', 'item']);
    creditPaid();
    listSales.mockImplementation(async () => ({
      items: [sale('one', 'Test Buyer One', {
        created_at: '2026-10-19T13:05:00Z', payment_method: 'cash', total_minor: 6000,
        lines: [{ id: 'l1', line_no: 1, product_id: 'p1', description: 'Test Product Cable 2m', qty: '2', unit_price_minor: 3000, line_total_minor: 6000 }],
      })],
    }));
    show(<CreditSales />);
    fireEvent.click(await head(/^2026 /));
    fireEvent.click(await head(/^[A-Z][a-z]+ 19 Oct /));
    fireEvent.click(await head(/^All .*UGX/));
    const row = (await screen.findByText('Test Product Cable 2m')).closest('tr') as HTMLElement;
    const cells = [...row.querySelectorAll('td')].map((c) => c.textContent);
    expect(cells).toHaveLength(7); // the last is the button that opens its sale
    expect(cells[0]).toBe('Test Product Cable 2m');
    expect(cells[1]).toContain('2');
    expect(cells[2]).toContain('UGX 3,000');
    expect(cells[3]).toBe('UGX 6,000');
    expect(cells[4]).toContain('16:05');
    expect(cells[5]).toContain('Cash');
    // The heading of every column stays for a reader that cannot see the shape.
    for (const name of ['Item', 'Qty', 'Selling price', 'Total', 'Day', 'Paid by', 'Sale']) {
      expect(screen.getByRole('columnheader', { name })).toBeTruthy();
    }
  });

  it('offers All below a chosen category too, going on down with that category\'s share only (issue #1060)', async () => {
    inOrder(['category', 'seller', 'day']);
    show(<AllSales />);
    fireEvent.click(await head(/^Test Category Cables /));
    expect(await head(/^Test Seller One /)).toBeTruthy();
    expect(levelTitles('Test Seller One')).toContain('All');
    fireEvent.click(await head(/^All /));
    expect(await head(/^[A-Z][a-z]+ 19 Oct /)).toBeTruthy();
    // The day level of this chain, never the one-day probe that asks which levels the business offers.
    const last = summary.mock.calls.map(([q]) => q).find((q) => q.level === 'day' && (q.chain ?? []).length > 1);
    expect(last).toEqual(expect.objectContaining({ level: 'day', categoryId: 'c1' }));
    expect(last?.sellerId).toBeUndefined();
  });

  it('lists only the category\'s own lines at the end of the chain under a category, never whole sales (issue #1060)', async () => {
    inOrder(['category', 'item']);
    listSales.mockImplementation(async () => ({
      items: [sale('one', 'Test Buyer One', { payment_method: 'cash', total_minor: 9000, lines: [line('l1', 'p1', 'Test Product Cable 2m', 8000), line('l2', 'p9', 'Test Product Other', 1000)] })],
    }));
    show(<AllSales />);
    fireEvent.click(await head(/^Test Category Cables /));
    fireEvent.click(await head(/^All /));
    // No day chosen, so the range is every day: the total is named as the total of all of them (review of #1060).
    expect(await screen.findByText(says('Total of all of them UGX 9,000'))).toBeTruthy();
    expect(rowAmount(await lineRow('Test Product Cable 2m'))).toBe(8000);
    expect(screen.queryByText('Test Product Other')).toBeNull();
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'variant', categoryId: 'c1' }));
  });

  // JUSTIFICATION-A3: one test for the one guard (review of 3c64ecf, must-fix 1, scenario B): no re-sum for a missing parent.
  it('withholds the All total below a remembered day whose own group is not in hand, never summing the categories under it (review of 3c64ecf)', async () => {
    // On the steps the place is in the address, never kept on the phone (issues #1861, #1873).
    window.history.replaceState(null, '', `/?drill=${encodeURIComponent(JSON.stringify([['day:2026-10-05', 'Mon 5 Oct']]))}`);
    inOrder(['day', 'category']);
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
    inOrder(['method', 'day', 'item']);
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
    fireEvent.click(await head(/^[A-Z][a-z]+ 19 Oct /));
    const all = await head(/^All .*UGX/);
    expect(all.textContent).toContain('UGX 6,000'); // the method-narrowed day total, not the generic 9,000.
    fireEvent.click(all);
    expect(await screen.findByText(says('Total UGX 6,000'))).toBeTruthy();
    expect(lineRows()).toHaveLength(1);
    expect(rowAmount(await lineRow('Test Product Cable 2m')), 'the one line listed sums to exactly the narrowed total').toBe(6000);
    expect(listSales).toHaveBeenLastCalledWith(expect.objectContaining({ paymentMethod: 'cash', status: 'completed' }));
  });

  // JUSTIFICATION-A3: proves the sixth review's must-fix 1, pinned down per the seventh review's must-fix 2: the
  // screen's own item search (filter.productId) never triggers the summary's line-based summing either (unlike
  // choosing an item in the chain itself: SalesSummaryRepository.overLines() does not set it), so the day's own
  // total under the search narrows to the matching sale's whole total, and its one line actually sums to it.
  it('still offers All, and its lines actually reconcile, when the screen\'s own item search narrows a plain day', async () => {
    inOrder(['year', 'day', 'item']);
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
    await openFilters();
    const itemSearch = screen.getByLabelText('Item (start of a word in its name, or its code)');
    fireEvent.change(itemSearch, { target: { value: 'Cable' } });
    fireEvent.keyDown(itemSearch, { key: 'Enter' });
    // Waits for the resolved option itself, not just the select, since it is empty until the product search answers.
    const option = await screen.findByRole('option', { name: 'Test Product Cable 2m (C-1)' });
    fireEvent.change(option.closest('select') as HTMLSelectElement, { target: { value: 'p1' } });
    fireEvent.click(await head(/^2026 /));
    fireEvent.click(await head(/^[A-Z][a-z]+ 19 Oct /));
    const all = await head(/^All .*UGX/);
    expect(all.textContent).toContain('UGX 6,000'); // the item-narrowed day total, not the generic 9,000.
    fireEvent.click(all);
    expect(await screen.findByText(says('Total UGX 6,000'))).toBeTruthy();
    expect(lineRows()).toHaveLength(1);
    expect(rowAmount(await lineRow('Test Product Cable 2m')), 'the one line listed sums to exactly the narrowed total').toBe(6000);
    expect(listSales).toHaveBeenLastCalledWith(expect.objectContaining({ productId: 'p1', status: 'completed' }));
  });

  // JUSTIFICATION-A3: proves the must-fix of the review's fifth pass: a later page that fails must never leave a
  // partial list of lines showing under the day's full total.
  it('never shows a partial list of lines under the full total while a later page is stuck', async () => {
    inOrder(['year', 'day', 'item']);
    listSales.mockImplementation(async (q: { cursor?: string }) => {
      if (q.cursor) throw new Error('network');
      return {
        items: [sale('one', 'Test Buyer One', { lines: [{ id: 'l1', line_no: 1, product_id: 'p1', description: 'Test Product Cable 2m', qty: '2', unit_price_minor: 3000, line_total_minor: 6000 }] })],
        next_cursor: 'page2',
      };
    });
    show(<AllSales />);
    fireEvent.click(await head(/^2026 /));
    fireEvent.click(await head(/^[A-Z][a-z]+ 19 Oct /));
    fireEvent.click(await head(/^All .*UGX/));
    await screen.findByRole('button', { name: 'Try again' });
    expect(screen.queryByText(says(/^Total UGX/))).toBeNull();
    expect(screen.queryByText('Test Product Cable 2m')).toBeNull();
  });

  it('the last level before the sales passes the person and the category to the list', async () => {
    inOrder(['seller', 'category']);
    show(<AllSales />);
    fireEvent.click(await head(/^Test Seller One /));
    // Category is the last level of this chain: choosing it (not All) already opens its sales directly.
    fireEvent.click(await head(/^Test Category Cables /));
    await screen.findByText('Test Buyer One');
    expect(listSales).toHaveBeenLastCalledWith(expect.objectContaining({ sellerId: 'u1', categoryId: 'c1' }));
  });

  // On the steps the shops come first for whoever may see more than one, whichever is chosen at the top (issue #1861).
  it('leaves the shop level out for a person who reads one shop, so the years are the first screen', async () => {
    const shop = mockMe('admin').branches?.[0]?.id ?? '';
    const oneShop = { ...me, permission_scopes: { ...me.permission_scopes, 'retail.sale.read': { all_branches: false, branch_ids: [shop] } } };
    show(<AllSales />, shop, oneShop);
    expect(await head(/^2026 /)).toBeTruthy();
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'year', chain: ['year', 'month', 'seller', 'day', 'category', 'item'] }));
    expect(screen.queryByRole('button', { name: /^Test Branch / })).toBeNull();
  });
});

describe('remembering the place per person (issue #1019)', () => {
  it('returns to the same place on reopening, and the first crumb, All, goes back to the top (issue #1159: no Start again)', async () => {
    show(<AllSales />);
    fireEvent.click(await head(/^Test Branch Gayaza /));
    fireEvent.click(await head(/^2026 /));
    cleanup();
    show(<AllSales />);
    expect(await head(/^October 2026 /)).toBeTruthy();
    const nav = within(await trail());
    expect(nav.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['All', 'Test Branch Gayaza', '2026']);
    expect(screen.queryByRole('button', { name: 'Start again' })).toBeNull();
    fireEvent.click(nav.getByRole('button', { name: 'All' }));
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
    creditByLevels();
    inOrder(['year', 'month']);
    show(<CreditSales />);
    fireEvent.click(await head(/^2026 /));
    fireEvent.click(await head(/^All /));
    await screen.findByText('Test Buyer One');
    expect(screen.getByRole('button', { name: 'Record payment' })).toBeTruthy();
    expect(listSales).toHaveBeenLastCalledWith(expect.objectContaining({ from: '2026-01-01', to: '2026-12-31' }));
  });

  // Rule 28: whole sales under a category add up to more than its share, so no All at the last level below it.
  it('offers no All at the last level below a chosen category, and a Day row opens its sales, saying they are whole sales', async () => {
    creditByLevels();
    inOrder(['year', 'category', 'day']);
    show(<CreditSales />);
    fireEvent.click(await head(/^2026 /));
    fireEvent.click(await head(/^Test Category Cables /));
    expect(await head(/^[A-Z][a-z]+ 19 Oct /)).toBeTruthy();
    expect(levelTitles('Test Category Cables').length).toBe(0);
    const days = await waitFor(() => {
      const found = [...document.querySelectorAll('.rt-drill-list')].map(levelTitlesOf).find((t) => t.some((x) => /19 Oct/.test(x)));
      if (!found) throw new Error('no day level');
      return found;
    });
    expect(days).not.toContain('All');

    fireEvent.click(await head(/^[A-Z][a-z]+ 19 Oct /));
    await screen.findByText('Test Buyer One');
    expect(screen.getByText('Whole sales that include this category.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Record payment' })).toBeTruthy();
    expect(listSales).toHaveBeenLastCalledWith(expect.objectContaining({ categoryId: 'c1', from: '2026-10-19', to: '2026-10-19' }));
  });

  it('ends on the items and their lines on Credit sales too, every line of a day reached through All (FR-RET-98, review of #1060)', async () => {
    listSales.mockImplementation(async () => ({
      items: [sale('one', 'Test Buyer One', { total_minor: 9000, lines: [line('l1', 'p1', 'Test Product Cable 2m', 8000), line('l2', 'p9', 'Test Product Other', 1000)] })],
    }));
    creditByLevels();
    inOrder(['year', 'day', 'category', 'item']);
    show(<CreditSales />);
    fireEvent.click(await head(/^2026 /));
    fireEvent.click(await head(/^[A-Z][a-z]+ 19 Oct /));
    fireEvent.click(await head(/^All /));
    fireEvent.click(await head(/^All /));
    expect(await screen.findByText(says('Total UGX 9,000'))).toBeTruthy();
    expect(rowAmount(await lineRow('Test Product Cable 2m'))).toBe(8000);
    expect(rowAmount(await lineRow('Test Product Other'))).toBe(1000);
    expect(listSales).toHaveBeenLastCalledWith(expect.objectContaining({ paymentMethod: 'credit', from: '2026-10-19', to: '2026-10-19', status: 'completed' }));
  });

  it('says whole sales under a category that is the last level', async () => {
    creditByLevels();
    inOrder(['category']);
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
    salesByLevels(cashier);
    show(<AllSales />, ALL_BRANCHES, cashier);
    expect(await head(/^Test Branch Gayaza /)).toBeTruthy();
    const control = await groupOrder();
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
    expect((await groupOrder()).textContent).not.toContain('Salesperson');
    expect(summary.mock.calls.every(([q]) => !(q.chain ?? []).includes('seller'))).toBe(true);
    cleanup();
    // On the steps every shop the person reads is in view whichever is chosen at the top (issue #1861): one who reads only the shop
    // their profit read covers is offered the level.
    const oneShop: Me = { ...partial, permission_scopes: { ...partial.permission_scopes, 'retail.sale.read': { all_branches: false, branch_ids: [first] } } };
    show(<AllSales />, first, oneShop);
    await head(/^2026 /);
    expect((await groupOrder()).textContent).toContain('Salesperson');
  });

  it('keeps the Group by under the user id and stores no email or phone number', async () => {
    const ann: Me = { ...me, user_id: 'user-id-ann', email: 'ann@example.test', phone_e164: '+256700000001' };
    salesByLevels(ann);
    show(<AllSales />, ALL_BRANCHES, ann);
    await head(/^Test Branch Gayaza /);
    const control = await groupOrder();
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
    expect(await screen.findByText('No sales found. A sale shows here once it is recorded with Sell.')).toBeTruthy();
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
    creditByLevels();
    inOrder(['seller']);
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
    summary.mockImplementation(async (q) => {
      if (q.level === 'day') return { ...(await answer(q)), items: [group('2026-10-19', '2026-10-19', { period: '2026-10-19', from: '2026-10-19', to: '2026-10-19', unpaid_minor: 4500 })] };
      return answer(q);
    });
    // The rows of the steps say their amount alone (issue #1861); the figures in words are on the levels as they were, Credit sales on Paid.
    writeChain(chainUser(me), 'credit', ['seller', 'day', 'category']);
    creditPaid();
    show(<CreditSales />);
    fireEvent.click(await head(/^Test Seller One /));
    fireEvent.click(await head(/^[A-Z][a-z]+ 19 Oct /));
    const all = await head(/^All /);
    // The day's own server-summed figure (still unpaid), drawn through Figures exactly as every real row's own
    // summary is, not the bare total and count the All row fell back to by hand when this broke.
    expect(all.textContent).toContain('UGX 4,500 still unpaid');
  });
});

describe('the Group by control', () => {
  // On the steps a change of order is for the visit, a step of its own in the address (issue #1868), and nothing is kept on the phone.
  it('reorders, drops and restores levels, closes what was open, and keeps the order for the visit in the address', async () => {
    show(<AllSales />);
    fireEvent.click(await head(/^Test Branch Gayaza /));
    expect(orderOf(await openOrder())).toBe('Shop, Year, Month, Salesperson, Day, Product category, Item');
    fireEvent.click(within(await openOrder()).getByRole('button', { name: 'Move Salesperson up' }));
    await waitFor(() => expect(visitOrder()).toBe('branch.year.seller.month.day.category.item'));
    fireEvent.click(within(await openOrder()).getByRole('button', { name: 'Remove Item' }));
    await waitFor(() => expect(visitOrder()).toBe('branch.year.seller.month.day.category'));
    expect(orderOf(await openOrder())).toBe('Shop, Year, Salesperson, Month, Day, Product category');
    // Changing the chain closes what was open: back to the shops, not the months of Gayaza.
    expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull();
    expect(await screen.findByRole('button', { name: /^Test Branch Gayaza /, hidden: true })).toBeTruthy();

    fireEvent.click(within(await openOrder()).getByRole('button', { name: 'Add Item' }));
    await waitFor(() => expect(visitOrder()).toBe('branch.year.seller.month.day.category.item'));
    fireEvent.click(within(await openOrder()).getByRole('button', { name: 'Use the usual order' }));
    await waitFor(() => expect(visitOrder()).toBeNull());
    expect(within(await openOrder()).queryByRole('button', { name: 'Use the usual order' })).toBeNull();
    expect(readChain(chainUser(me), 'all')).toEqual([...DEFAULT_CHAIN]);
  });

  it('starts from the remembered chain, and from the usual order when storage is blocked', async () => {
    // A kept order is read by the levels as they were, Credit sales on Paid; the steps take it from the address (issues #1868, #1873).
    writeChain(chainUser(me), 'credit', ['year', 'item']);
    creditPaid();
    show(<CreditSales />);
    expect(await head(/^2026 /)).toBeTruthy();
    expect(summary).toHaveBeenCalledWith(expect.objectContaining({ level: 'year', chain: ['year', 'item'] }));
    cleanup();
    summary.mockClear();
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } });
    try {
      window.history.replaceState(null, '', '/?by=levels');
      show(<AllSales />);
      expect(await head(/^Test Branch Gayaza /)).toBeTruthy();
      fireEvent.click(within(await groupOrder()).getByRole('button', { name: 'Remove Item' }));
      await waitFor(() => expect(visitOrder()).toBe('branch.year.month.seller.day.category'));
      expect(orderOf(await openOrder())).toBe('Shop, Year, Month, Salesperson, Day, Product category');
    } finally {
      vi.unstubAllGlobals();
      window.history.replaceState(null, '', '/');
    }
  });

  it('cannot take the last level away', async () => {
    inOrder(['day']);
    show(<AllSales />);
    const control = await groupOrder();
    expect((within(control).getByRole('button', { name: 'Remove Day' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

// Issue #1060 (the owner's video of 8 December): the list is the first thing on the screen, the filters wait behind one
// closed Filters button, and without ticking anything the chain runs all the way, shop to item, All first on every level,
// one amount per row.
describe('All sales as bare lists, the full chain, filters out of the way (issue #1060)', () => {
  it('keeps the filters behind one Filter button, closed by default, with a short line once one is on', async () => {
    show(<AllSales />);
    await head(/^Test Branch Gayaza /);
    expect(screen.queryByLabelText('Buyer, phone or sale number')).toBeNull();
    // On the steps By day stays outside the filters; Sales or Profit and the other ways to group are inside them (issues #1861, #1873).
    expect(screen.getByRole('button', { name: /^By day:/ })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Profit' })).toBeNull();
    expect(screen.queryByText(/^Showing: /)).toBeNull();

    await openFilters();
    const filters = screen.getByRole('dialog', { name: 'Filter' });
    expect(within(filters).getByRole('radio', { name: 'Profit' })).toBeTruthy();
    expect(within(filters).getByRole('button', { name: /^Group by: / })).toBeTruthy();
    expect(within(filters).getByLabelText('Buyer, phone or sale number')).toBeTruthy();
    expect(within(filters).getByLabelText('Item (start of a word in its name, or its code)')).toBeTruthy();
    fireEvent.change(within(filters).getByLabelText('Paid by'), { target: { value: 'cash' } });
    await shutFilters();
    expect(await screen.findByText('Showing: Paid by Cash')).toBeTruthy();
  });

  it('runs the default chain all the way, shop to item, All first and only the current level on every screen', async () => {
    show(<AllSales />);
    const steps: [RegExp, string][] = [
      [/^Test Branch Gayaza /, 'branch'], [/^2026 /, 'year'], [/^October 2026 /, 'month'], [/^Test Seller One /, 'seller'],
      [/^[A-Z][a-z]+ 19 Oct /, 'day'], [/^Test Category Cables /, 'category'],
    ];
    for (const [row, level] of steps) {
      const target = await head(row);
      const list = target.closest('ul') as HTMLElement;
      // All first (not over the only year there is, issue #1410), then the rows of this level only, each with exactly one amount.
      expect(list.querySelector('.list-row-title')?.textContent).toBe(level === 'year' ? '2026' : 'All');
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

  it('draws every level row as the catalogue draws an item: the name alone on its line, one amount, a chevron, and on the steps no count (issues #1062, #1861)', async () => {
    show(<AllSales />);
    for (const row of [/^Test Branch Gayaza /, /^2026 /, /^October 2026 /, /^Test Seller One /, /^[A-Z][a-z]+ 19 Oct /, /^Test Category Cables /]) {
      fireEvent.click(await head(row));
    }
    const item = await head(/^Test Product Cable 2m /);
    const list = item.closest('ul') as HTMLElement;
    expect(list.classList.contains('row-list')).toBe(true);
    for (const r of list.querySelectorAll<HTMLElement>(':scope > li > .list-row')) {
      expect(r.tagName).toBe('BUTTON');
      expect([...r.children].map((c) => c.className)).toEqual(['list-row-text', 'list-row-amount', 'list-row-chevron']);
      expect(r.querySelectorAll('.list-row-meta')).toHaveLength(0);
    }
    // The item's name stands in full in its own title and its one amount apart, never run together.
    expect(item.querySelector('.list-row-title')?.textContent).toBe('Test Product Cable 2m');
    expect(item.querySelector('.list-row-amount')?.textContent).toBe('UGX 8,000');
    expect(item.textContent).toBe('Test Product Cable 2m UGX 8,000');
  });

  it('pages the lines under All of every year a page at a time, never reading the whole history first (review of #1060)', async () => {
    inOrder(['year', 'item']);
    listSales.mockImplementation(async (q: { cursor?: string }) => (q.cursor
      ? { items: [sale('two', 'Test Buyer Two', { payment_method: 'cash', lines: [line('l2', 'p1', 'Test Product Cable 2m', 2000)] })] }
      : { items: [sale('one', 'Test Buyer One', { payment_method: 'cash', lines: [line('l1', 'p1', 'Test Product Cable 2m', 6000)] })], next_cursor: 'page2' }));
    show(<AllSales />);
    // The only year there is stands for every year (issue #1410).
    fireEvent.click(await head(/^2026 /));
    fireEvent.click(await head(/^All /));
    expect(await screen.findByText('The lines of the newest 1 sale so far. Show more for older ones.')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 100));
    expect(listSales.mock.calls.filter(([q]) => (q as { cursor?: string }).cursor)).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(lineRows()).toHaveLength(2));
  });

  it('says the profit beside the sales above an item\'s lines in the profit view (review of #1060)', async () => {
    listSales.mockImplementation(async () => ({ items: [sale('one', 'Test Buyer One', { payment_method: 'cash', total_minor: 8000, lines: [line('l1', 'p1', 'Test Product Cable 2m', 8000)] })] }));
    show(<AllSales />);
    await head(/^Test Branch Gayaza /);
    await pickProfit();
    for (const row of [/^Test Branch Gayaza /, /^2026 /, /^October 2026 /, /^Test Seller One /, /^[A-Z][a-z]+ 19 Oct /, /^Test Category Cables /, /^Test Product Cable 2m /]) {
      fireEvent.click(await head(row));
    }
    expect(await screen.findByText(says('Sales UGX 8,000, profit UGX 2,000'))).toBeTruthy();
  });

  it('keeps the Cash and Profit switch on every level, behind Filter on the steps, each row\'s one amount following it', async () => {
    show(<AllSales />);
    fireEvent.click(await head(/^Test Branch Gayaza /));
    fireEvent.click(await head(/^2026 /));
    const month = await head(/^October 2026 /);
    expect(month.querySelector('.list-row-amount')?.textContent).toBe('UGX 9,000');
    await pickProfit();
    await waitFor(async () => expect((await head(/^October 2026 /)).querySelector('.list-row-amount')?.textContent).toBe('UGX 2,500'));
    expect((await head(/^October 2026 /)).querySelectorAll('.list-row-amount')).toHaveLength(1);
  });
});
