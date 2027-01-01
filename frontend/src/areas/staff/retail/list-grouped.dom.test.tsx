// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stepBack, writeParams } from '../../../app/back';
import type { AllBranchesStock, Purchase, PurchasesSummary, PurchasesSummaryGroup, PurchasesSummaryQuery, StockRow, StockSummary, StockSummaryGroup, StockSummaryQuery } from '../../../api/retail';
import { businessToday, daysBefore } from '../../../api/retail';
import { showDate } from '../../../app/ui/DateField';
import { takeDays } from '../../../app/ui/days-kit';
import { mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';
import { PURCHASE_ORDER, readView, writeChainOf, writeView } from './list-chain-state';

// The stock list and the restocks list grouped by a chain (issue #350): flat until the person chooses Grouped, one request per level with
// what was opened above it, the figures the server summed (cost only when it sent it), and the screens' own rows under the last level, so
// Correct on a stock row and Correct this restock still work inside the groups. Fabricated names and amounts.

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

const stockSummary = vi.fn<(q: StockSummaryQuery) => Promise<StockSummary>>();
const purchasesSummary = vi.fn<(q: PurchasesSummaryQuery) => Promise<PurchasesSummary>>();
const listStock = vi.fn();
const listStockAllBranches = vi.fn();
const listPurchases = vi.fn();

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, useNavigate: () => vi.fn(), Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail,
      stockSummary: (q: StockSummaryQuery) => stockSummary(q),
      purchasesSummary: (q: PurchasesSummaryQuery) => purchasesSummary(q),
      listStock: (q: unknown) => listStock(q),
      listStockAllBranches: (q: unknown) => listStockAllBranches(q),
      listPurchases: (q: unknown) => listPurchases(q),
      listCategories: () => Promise.resolve([{ id: 'c1', name: 'Test Category Cables', active: true }]),
      listSuppliers: () => Promise.resolve([{ id: 's1', name: 'Test Supplier 01', active: true, version: 1 }]),
    },
  };
});

const { StockPage } = await import('./stock');
const { RestocksPage } = await import('./restocks');
const { LevelSearch } = await import('./drill-ui');
const { useLiveSearch } = await import('../../../app/ui/useLiveSearch');

const me = mockMe('admin');
const hq = me.branches?.[0]?.id ?? '';
const user = me.user_id ?? 'staff';

function show(node: ReactElement, branch: string = ALL_BRANCHES) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  for (const f of [stockSummary, purchasesSummary, listStock, listStockAllBranches, listPurchases]) f.mockReset();
});

// A group's header, not the category chip of the same name above the list (issue #690), nor the breadcrumb's All (issue #1159).
const head = (name: RegExp | string) => waitFor(() => {
  const found = screen.getAllByRole('button', { name }).find((b) => !b.closest('.find-chips') && !b.closest('.rt-group-trail'));
  if (!found) throw new Error(`No group header ${String(name)}`);
  return found;
});


// Issue #1159: on Past purchases, Flat list or Grouped and Show wait in the sheet the small icon opens (Show and group there,
// review of #1162; Group by on the stock list).
const openGroupBy = async () => {
  if (!document.body.querySelector('[role="dialog"]')) fireEvent.click(await screen.findByRole('button', { name: /^(Group by|Show and group)/ }));
};
// Done takes the sheet's own history step off (issue #1075); the next tap waits for it, as a person's finger would.
const closeGroupBy = async () => {
  const done = screen.queryByRole('button', { name: 'Done' });
  if (done) fireEvent.click(done);
  await waitFor(() => expect((window.history.state as { overlay?: number } | null)?.overlay ?? 0).toBe(0));
  await waitFor(() => expect(document.body.querySelector('[role="dialog"]')).toBeNull());
};
const viewAs = async (name: string) => {
  if (!screen.queryByRole('radio', { name })) await openGroupBy();
  fireEvent.click(await screen.findByRole('radio', { name }));
  await closeGroupBy();
};

// JUSTIFICATION-A3: the review of #1162 (nice-to-have 5, asked for by the lead) needs this test of LevelSearch; a test, not a wrapper.
// Review of #1162: a level's search box is hidden behind its icon only while it holds no words, so a filter that still hides rows
// after a new period left twelve rows or fewer is always in sight to clear.
describe('a level search that still holds words', () => {
  function Searched({ rows, words }: { rows: number; words: string }) {
    const search = useLiveSearch({ initialText: words });
    return <LevelSearch id="test-level-search" label="Search the suppliers" search={search} count={undefined} rows={rows} />;
  }

  it('stays on a short level while it holds words, and goes once they are cleared', async () => {
    render(<Searched rows={5} words="Cab" />);
    expect(screen.getByRole('searchbox', { name: 'Search the suppliers' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Search the suppliers' }));
    await waitFor(() => expect(screen.queryByRole('searchbox', { name: 'Search the suppliers' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Search the suppliers' })).toBeNull();
  });

  it('draws nothing on a short level with no words', () => {
    render(<Searched rows={5} words="" />);
    expect(screen.queryByRole('button', { name: 'Search the suppliers' })).toBeNull();
  });
});

// ---- stock -------------------------------------------------------------------------------------

const shop = (over: Partial<StockSummaryGroup> = {}): StockSummaryGroup => ({ key: hq, label: 'Test Branch Gayaza', items_count: 2, negative_count: 1, value_minor: 15000, cost_minor: 10000, ...over });
const category = (over: Partial<StockSummaryGroup> = {}): StockSummaryGroup => ({ key: 'c1', label: 'Test Category Cables', items_count: 1, negative_count: 0, value_minor: 15000, cost_minor: 10000, ...over });
const stockAnswer = (cost = true) => async (q: StockSummaryQuery): Promise<StockSummary> => {
  const next = q.chain[q.chain.indexOf(q.level) + 1];
  const strip = (g: StockSummaryGroup): StockSummaryGroup => (cost ? g : { ...g, cost_minor: undefined });
  return { group_by: q.level, levels: q.chain, ...(next ? { next_level: next } : {}), currency: 'UGX', has_more: false, items: (q.level === 'branch' ? [shop()] : [category()]).map(strip) };
};
const TOTAL: StockSummaryGroup = { key: 'all', label: 'All', items_count: 3, negative_count: 0, value_minor: 999_999_999, cost_minor: 640_000_000, no_buying_price_count: 0 };
const row: StockRow = { product_id: 'p1', code: 'CB-25', description: 'Test Product Cable 2.5mm', category: 'Test Category Cables', unit: 'roll', qty: '10.000', negative: false, sell_minor: 1500, cost_minor: 1000 };
const all: AllBranchesStock = { branches: [{ id: hq, name: 'Test Branch Gayaza' }], items: [] };

/** Two open shops and a closed one with stock (issue #1397): the closed one is only counted, in `closed_branches`. */
const withTotal = (sent: (g: StockSummaryGroup) => StockSummaryGroup = (g) => g) => async (q: StockSummaryQuery): Promise<StockSummary> => ({
  ...(await stockAnswer()(q)),
  items: (q.level === 'branch' ? [shop({ negative_count: 0 }), shop({ key: 'b2', label: 'Test Branch Two', negative_count: 0 })] : [category({ items_count: 13, no_buying_price_count: 2 }), category({ key: 'c2', label: 'Test Category Lamps', no_buying_price_count: 1 })]).map(sent),
  total: sent(TOTAL),
  closed_branches: q.branchId || q.includeClosed ? 0 : 1,
  inactive_items: 0,
});
const heading = async (text: string) => waitFor(() => expect(document.querySelector('.sw-title')?.textContent).toBe(text));
const grouped = async (branch?: string) => {
  writeView(user, 'stock', 'grouped');
  show(<StockPage />, branch);
  await screen.findByRole('list', { name: /^(Categories|Shops)$/ });
};

describe('what the grouped stock is worth (issue #1397, FR-RET-143)', () => {
  beforeEach(() => {
    stockSummary.mockImplementation(withTotal());
    listStock.mockResolvedValue([row]);
    listStockAllBranches.mockResolvedValue(all);
  });

  it('says for each category what was paid and what it can be sold for, the total of all first', async () => {
    await grouped();
    await heading('All shops: what your stock is worth');
    expect(stockSummary.mock.calls[0]?.[0]).toMatchObject({ level: 'category', chain: ['category', 'branch'] });
    expect([...document.querySelectorAll('.ps-headings > span')].map((h) => h.textContent)).toEqual(['You paid', 'You can sell it for']);
    const [first, second, third] = within(screen.getByRole('list', { name: 'Categories' })).getAllByRole('button');
    expect(first?.textContent).toBe('All categories 3 items You paid UGX 640,000,000You can sell it for UGX 999,999,999');
    expect(second?.textContent).toBe('Test Category Cables 13 items You paid UGX 10,000You can sell it for UGX 15,0002 items have no buying price, so you paid more than this');
    expect(third?.textContent).toContain('1 item has no buying price');
    expect(document.body.textContent).toContain('Totals for the stock on the shelf, not the price of one item.');
    expect(document.body.textContent).not.toMatch(/at cost|at price/);
  });

  // Issue #1731: a search or a filter keeps the last groups, dimmed, as every list does; their total is another sum and waits.
  it('dims the groups of the last search and takes their total away until the new ones are in', async () => {
    await grouped();
    stockSummary.mockImplementation(() => new Promise(() => undefined));
    fireEvent.change(screen.getAllByRole('searchbox')[0] as HTMLElement, { target: { value: 'cable' } });
    await waitFor(() => expect(stockSummary).toHaveBeenLastCalledWith(expect.objectContaining({ query: 'cable' })));
    expect(screen.getByRole('list', { name: 'Categories' }).closest('[aria-busy="true"]')).toBeTruthy();
    expect(document.body.textContent).not.toContain('999,999,999');
    expect((await head(/^Test Category Cables/)).textContent).toContain('10,000');
  });

  it('names what the totals cover at every level, and a closed shop only where it is left out', async () => {
    await grouped();
    expect(screen.getByText('Not counted: 1 closed shop with stock.')).toBeTruthy();
    fireEvent.click(await head(/^Test Category Cables/));
    await heading('All shops, Test Category Cables: what your stock is worth');
    expect(await head(/^All shops/)).toBeTruthy();
    fireEvent.click(await head(/^Test Branch Two/));
    await heading('Test Branch Two, Test Category Cables: items');
    expect(listStock).toHaveBeenCalledWith(expect.objectContaining({ branchId: 'b2', categoryId: 'c1' }));
  });

  it('opens a category over all the shops from All shops', async () => {
    await grouped();
    fireEvent.click(await head(/^Test Category Cables/));
    fireEvent.click(await head(/^All shops/));
    await heading('All shops, Test Category Cables: items');
    expect(listStockAllBranches).toHaveBeenCalledWith(expect.objectContaining({ categoryId: 'c1' }));
  });

  it('names the shop opened from the shops, and says nothing of the closed one there', async () => {
    writeChainOf(user, 'stock', ['branch', 'category']);
    await grouped();
    await heading('All shops: what your stock is worth');
    fireEvent.click(await head(/^Test Branch Two/));
    await heading('Test Branch Two: what your stock is worth');
    expect(screen.queryByText(/Not counted/)).toBeNull();
  });

  it('names the one shop chosen at the top', async () => {
    await grouped(hq);
    await waitFor(() => expect(document.querySelector('.sw-covers')?.textContent).toContain(me.branches?.[0]?.name));
    expect(document.querySelector('.sw-covers')?.textContent).not.toContain('All shops');
    expect(screen.queryByText(/Not counted/)).toBeNull();
  });

  it('says the totals are of the items shown once a filter is on', async () => {
    await grouped();
    fireEvent.click(screen.getByRole('switch', { name: 'Show only negative stock' }));
    await heading('All shops: what the items shown are worth');
    expect(document.body.textContent).toContain('Totals for the items shown, not the price of one item.');
    expect(document.body.textContent).not.toContain('Totals for the stock on the shelf');
  });

  it('says how many inactive items with stock are left out, with the closed shop when there is one', async () => {
    stockSummary.mockImplementation(async (q) => ({ ...(await withTotal()(q)), inactive_items: 2 }));
    await grouped();
    expect(screen.getByText('Not counted: 1 closed shop and 2 inactive items with stock.')).toBeTruthy();
    stockSummary.mockImplementation(async (q) => ({ ...(await withTotal()(q)), closed_branches: 0, inactive_items: 1 }));
    cleanup();
    await grouped();
    expect(screen.getByText('Not counted: 1 inactive item with stock.')).toBeTruthy();
  });

  it('still says what is not counted where every item is inactive', async () => {
    writeView(user, 'stock', 'grouped');
    stockSummary.mockImplementation(async (q) => ({ ...(await withTotal()(q)), items: [], total: undefined, closed_branches: 0, inactive_items: 2 }));
    show(<StockPage />);
    expect(await screen.findByText('No stock here.')).toBeTruthy();
    expect(screen.getByText('Not counted: 2 inactive items with stock.')).toBeTruthy();
  });

  it('heads an opened list items, whatever the filter: nothing is in stock under Out of stock', async () => {
    await grouped(hq);
    fireEvent.click(screen.getByRole('radio', { name: 'Out of stock' }));
    fireEvent.click(await head(/^Test Category Cables/));
    await waitFor(() => expect(document.querySelector('.sw-title')?.textContent).toMatch(/, Test Category Cables: items$/));
    expect(document.querySelector('.sw-title')?.textContent).not.toContain('in stock');
  });

  it('says when a missing selling price makes what it can be sold for too low', async () => {
    stockSummary.mockImplementation(withTotal((g) => ({ ...g, no_buying_price_count: 0, no_selling_price_count: 1 })));
    await grouped();
    expect((await head(/^Test Category Cables/)).textContent).toContain('1 item has no selling price, so you can sell it for more than this');
  });

  it('calls every shop Your shops to a person kept to some, in the heading and on the first block', async () => {
    writeChainOf(user, 'stock', ['branch', 'category']);
    writeView(user, 'stock', 'grouped');
    const some = { ...me, permission_scopes: { ...me.permission_scopes, 'retail.stock.read': { all_branches: false, branch_ids: [hq] } } } as typeof me;
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me: some, branch: ALL_BRANCHES }}><StockPage /></StaffContext.Provider>
      </QueryClientProvider>,
    );
    await heading('Your shops: what your stock is worth');
    fireEvent.click(await head(/^Your shops/));
    await heading('Your shops: what your stock is worth');
    expect(within(screen.getByRole('navigation', { name: 'Where you are' })).getByText('Your shops')).toBeTruthy();
  });

  it('says no figure on the first block of an answer saved before the server sent a total', async () => {
    stockSummary.mockImplementation(async (q) => ({ ...(await withTotal()(q)), total: undefined, closed_branches: undefined, inactive_items: undefined }));
    await grouped();
    expect((await head(/^All categories/)).textContent).toBe('All categories ');
    expect((await head(/^Test Category Cables/)).textContent).toContain('You paid UGX 10,000');
  });

  it('shows the selling total alone, with no empty column, when no cost was sent', async () => {
    stockSummary.mockImplementation(withTotal(({ cost_minor: _c, no_buying_price_count: _n, ...g }) => g));
    await grouped();
    expect([...document.querySelectorAll('.ps-headings > span')].map((h) => h.textContent)).toEqual(['You can sell it for']);
    expect((await head(/^Test Category Cables/)).querySelectorAll('.ps-figure')).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/You paid|no buying price/);
  });

  it('shows the counts alone to a person without retail.profit.read, whom the server sends no amount', async () => {
    stockSummary.mockImplementation(withTotal(({ cost_minor: _c, value_minor: _v, no_buying_price_count: _n, ...g }) => g));
    await grouped();
    await heading('All shops: your stock');
    expect((await head(/^Test Category Cables/)).textContent).toBe('Test Category Cables 13 items ');
    expect(document.querySelector('.ps-headings')).toBeNull();
    expect(document.querySelector('.rt-groups')?.textContent).not.toMatch(/UGX|You paid|You can sell|Totals for/);
  });
});

describe('the stock list, grouped', () => {
  beforeEach(() => {
    stockSummary.mockImplementation(stockAnswer());
    listStock.mockResolvedValue([row]);
    listStockAllBranches.mockResolvedValue(all);
  });

  it('is the flat list until Grouped is chosen, and asks for no summary', async () => {
    show(<StockPage />);
    expect(await screen.findByRole('radio', { name: 'Flat list' })).toHaveProperty('ariaChecked', 'true');
    expect(listStockAllBranches).toHaveBeenCalled();
    expect(stockSummary).not.toHaveBeenCalled();
  });

  it('opens from the shop to the category to the items, each level asked with what was opened above it', async () => {
    writeChainOf(user, 'stock', ['branch', 'category']);
    show(<StockPage />);
    const toGroups = await screen.findByRole('radio', { name: 'Grouped' });
    listStockAllBranches.mockClear();
    fireEvent.click(toGroups);
    const gayaza = await head(/Test Branch Gayaza/);
    expect(gayaza.textContent).toContain('2 items');
    expect(gayaza.textContent).toContain('You can sell it for UGX 15,000');
    expect(gayaza.textContent).toContain('1 item below zero');
    expect(gayaza.textContent).toContain('You paid UGX 10,000');
    expect(stockSummary.mock.calls[0]?.[0]).toMatchObject({ level: 'branch', chain: ['branch', 'category'] });
    expect(listStockAllBranches).not.toHaveBeenCalled();

    fireEvent.click(gayaza);
    fireEvent.click(await head(/Test Category Cables/));
    expect(stockSummary).toHaveBeenCalledWith(expect.objectContaining({ level: 'category', branchId: hq }));
    // The items of the opened category are the stock table of that shop, with its Correct button.
    expect(await screen.findByText('Test Product Cable 2.5mm')).toBeTruthy();
    expect(listStock).toHaveBeenCalledWith(expect.objectContaining({ branchId: hq, categoryId: 'c1' }));
    expect(screen.getByRole('button', { name: 'Change: Test Product Cable 2.5mm' })).toBeTruthy();
    const trail = screen.getByRole('navigation', { name: 'Where you are' });
    expect(within(trail).getByText('Test Category Cables')).toBeTruthy();
  });

  it('shows no cost when the server sent none', async () => {
    writeChainOf(user, 'stock', ['branch', 'category']);
    stockSummary.mockImplementation(stockAnswer(false));
    show(<StockPage />);
    fireEvent.click(await screen.findByRole('radio', { name: 'Grouped' }));
    const gayaza = await head(/Test Branch Gayaza/);
    expect(gayaza.textContent).not.toContain('You paid');
  });

  it('with one shop chosen at the top leaves the shop level out, and remembers the choice for the person', async () => {
    show(<StockPage />, hq);
    fireEvent.click(await screen.findByRole('radio', { name: 'Grouped' }));
    await head(/Test Category Cables/);
    expect(stockSummary.mock.calls[0]?.[0]).toMatchObject({ level: 'category', chain: ['category'], branchId: hq });
    expect(localStorage.getItem(`bms.listView.stock.${user}`)).toBe('grouped');
  });

  it('keeps a remembered chain and view, and Group by moves a level', async () => {
    writeView(user, 'stock', 'grouped');
    writeChainOf(user, 'stock', ['category', 'branch']);
    show(<StockPage />);
    await head(/Test Category Cables/);
    expect(stockSummary.mock.calls[0]?.[0]).toMatchObject({ level: 'category', chain: ['category', 'branch'] });
    await openGroupBy();
    fireEvent.click(screen.getByRole('button', { name: 'Move Product category down' }));
    await closeGroupBy();
    await head(/Test Branch Gayaza/);
    expect(JSON.parse(localStorage.getItem(`bms.listChain.stock.${user}`) ?? '[]')).toEqual(['branch', 'category']);
  });
});

// ---- restocks ----------------------------------------------------------------------------------

const year = (over: Partial<PurchasesSummaryGroup> = {}): PurchasesSummaryGroup => ({ key: '2026', label: '2026', period: '2026', from: '2026-01-01', to: '2026-12-31', purchases_count: 2, voided_count: 1, total_minor: 20000, ...over });
const supplier = (over: Partial<PurchasesSummaryGroup> = {}): PurchasesSummaryGroup => ({ key: 's1', label: 'Test Supplier 01', purchases_count: 2, voided_count: 0, total_minor: 20000, ...over });
const restock: Purchase = {
  id: 'r1', purchase_no: 'RP00000001', supplier_id: 's1', purchased_on: '2026-10-05', payment_method: 'cash', currency: 'UGX', total_minor: 20000, status: 'posted',
  lines: [{ id: 'l1', line_no: 1, product_id: 'p1', code: 'CB-25', description: 'Test Product Cable 2.5mm', cost_minor: 1000, sell_minor: 1500, qty_total: '20.000', line_total_minor: 20000, base_unit: 'roll', qty_by_branch: [{ branch_id: hq, qty: '20.000' }] }],
};
const purchaseAnswer = (cost = true) => async (q: PurchasesSummaryQuery): Promise<PurchasesSummary> => {
  const next = q.chain[q.chain.indexOf(q.level) + 1];
  const g = q.level === 'supplier' ? supplier() : q.level === 'year' ? year() : { key: hq, label: 'Test Branch Gayaza', purchases_count: 2, voided_count: 0, total_minor: 20000 };
  return { group_by: q.level, levels: q.chain, ...(next ? { next_level: next } : {}), currency: 'UGX', has_more: false, items: [cost ? g : { ...g, total_minor: undefined }] };
};

/** A purchase as its row: what was bought, when, from whom, the total and how it was paid (issue #1509). */
const ROW = /^Test Product Cable 2\.5mm/;
const purchase = () => screen.findByRole('link', { name: ROW });
/** What the groups asked the summary, apart from the page's own total and suppliers (one level each). */
const asked = () => purchasesSummary.mock.calls.map((c) => c[0]).filter((q) => q.chain.length > 1);

describe('the purchases of the days chosen (issue #1509)', () => {
  beforeEach(() => {
    purchasesSummary.mockImplementation(purchaseAnswer());
    listPurchases.mockResolvedValue({ items: [restock] });
  });
  const figure = () => waitFor(() => {
    const found = document.querySelector('.key-figure');
    if (!found) throw new Error('No big amount yet');
    return found.textContent ?? '';
  });

  it('opens on what was bought in the last 30 days, the server\'s own total, and each purchase as a row that opens it', async () => {
    show(<RestocksPage />, hq);
    expect(await figure()).toContain('UGX 20,000');
    expect(await figure()).toContain('2 purchases');
    expect(await figure()).toContain('1 voided, not counted');
    const row = await purchase();
    expect(row.textContent).toContain('from Test Supplier 01');
    expect(row.textContent).toContain('Cash');
    expect(row.getAttribute('href')).toBe('/staff/retail/restocks/r1');
    expect(listPurchases).toHaveBeenCalledWith(expect.objectContaining({ from: daysBefore(businessToday(), 29), to: businessToday(), branchId: hq }));
    expect(within(await screen.findByRole('list', { name: 'Who you bought from' })).getByText('Test Supplier 01')).toBeTruthy();
  });

  it('says how many, and no amount, to a person the server sends no cost', async () => {
    purchasesSummary.mockImplementation(purchaseAnswer(false));
    listPurchases.mockResolvedValue({ items: [{ ...restock, total_minor: undefined }] });
    show(<RestocksPage />, hq);
    expect(await figure()).toContain('2 purchases');
    expect((await purchase()).textContent).not.toContain('UGX');
    expect(await figure()).not.toContain('UGX');
  });

  it('finds the days picked by hand and Voided again after a purchase was opened (review of #1524)', async () => {
    const first = show(<RestocksPage />, hq);
    await figure();
    await openGroupBy();
    fireEvent.change(await screen.findByLabelText('Show'), { target: { value: 'voided' } });
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('show')).toBe('voided'));
    writeParams({ days: '2026-09-01~2026-09-05' }, true);
    await waitFor(() => expect(listPurchases).toHaveBeenLastCalledWith(expect.objectContaining({ from: '2026-09-01', to: '2026-09-05', status: 'voided' })));
    // The purchase has a page of its own, so the list is gone while it is open; Back draws it anew from its address.
    first.unmount();
    listPurchases.mockClear();
    show(<RestocksPage />, hq);
    await waitFor(() => expect(listPurchases).toHaveBeenLastCalledWith(expect.objectContaining({ from: '2026-09-01', to: '2026-09-05', status: 'voided' })));
    expect(screen.getByText('Only: Voided')).toBeTruthy();
  });

  it.each(['2026-10-05~2026-10-01', '2026-13-45~2026-13-46'])('opens on the usual days when the address names %s (second review of #1524)', async (days) => {
    window.history.replaceState(null, '', `/?days=${days}`);
    show(<RestocksPage />, hq);
    expect(await figure()).toContain('UGX 20,000');
    expect(listPurchases).toHaveBeenLastCalledWith(expect.objectContaining({ from: daysBefore(businessToday(), 29), to: businessToday() }));
  });

  it('opens grouped for a person who set their own order of levels, and on the purchases for the rest (review of #1524)', () => {
    expect(readView(user, 'restocks')).toBe('flat');
    writeChainOf(user, 'restocks', PURCHASE_ORDER);
    expect(readView(user, 'restocks')).toBe('flat');
    writeChainOf(user, 'restocks', ['year', 'supplier']);
    expect(readView(user, 'restocks')).toBe('grouped');
    writeView(user, 'restocks', 'flat');
    expect(readView(user, 'restocks')).toBe('flat');
  });

  it('opens grouped in the own order on every day, and keeps the list and its 30 days for a person who chose it (issue #1614)', async () => {
    writeChainOf(user, 'restocks', ['year', 'supplier']);
    show(<RestocksPage />, hq);
    expect(await screen.findByRole('button', { name: 'Days: Every day' })).toBeTruthy();
    await waitFor(() => expect(asked()[0]).toMatchObject({ level: 'year', chain: ['year', 'supplier'] }));
    expect(asked()[0]?.from).toBeFalsy();
    expect(listPurchases).not.toHaveBeenCalled();
    cleanup();
    writeView(user, 'restocks', 'flat');
    show(<RestocksPage />, hq);
    expect(await screen.findByRole('button', { name: 'Days: Last 30 days' })).toBeTruthy();
    await waitFor(() => expect(listPurchases).toHaveBeenLastCalledWith(expect.objectContaining({ from: daysBefore(businessToday(), 29) })));
  });

  it('says so in plain words when nothing was bought', async () => {
    purchasesSummary.mockImplementation(async (q) => ({ ...(await purchaseAnswer()(q)), items: [] }));
    listPurchases.mockResolvedValue({ items: [] });
    show(<RestocksPage />, hq);
    expect(await screen.findByText('No purchases in these days.')).toBeTruthy();
    // The steps count every day, so their button stays (review 2 of #1880).
    expect(screen.getByRole('button', { name: /^By (shop|year): / })).toBeTruthy();
    // Nothing to group or to leave out (review of #1524), and one tap to every day, kept in the address.
    expect(screen.queryByRole('button', { name: /^Show and group/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'See every day' }));
    await waitFor(() => expect(listPurchases).toHaveBeenLastCalledWith(expect.objectContaining({ from: '', to: businessToday() })));
    expect(screen.getByRole('button', { name: 'Days: Every day' })).toBeTruthy();
    expect(new URLSearchParams(window.location.search).get('days')).toBe('~');
    expect(screen.queryByRole('button', { name: 'See every day' })).toBeNull();
    expect(await screen.findByText('No purchases yet.')).toBeTruthy();
  });

  it('shows every day up to an earlier day chosen in the sheet, says so, and keeps it on a reload (review of #1524)', async () => {
    show(<RestocksPage />, hq);
    expect(await purchase()).toBeTruthy();
    const last = daysBefore(businessToday(), 60);
    fireEvent.click(screen.getByRole('button', { name: 'Days: Last 30 days' }));
    fireEvent.click(await screen.findByRole('button', { name: /^More choices/ }));
    fireEvent.change(await screen.findByLabelText('From'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: last } });
    fireEvent.click(screen.getByRole('button', { name: 'Show these days' }));
    const asks = expect.objectContaining({ from: '', to: last });
    await waitFor(() => expect(listPurchases).toHaveBeenLastCalledWith(asks));
    expect(purchasesSummary).toHaveBeenCalledWith(asks);
    expect(screen.getByRole('button', { name: `Days: Every day up to ${showDate(last)}` })).toBeTruthy();
    expect(await figure()).toContain(`every day up to ${showDate(last)}`);
    expect(new URLSearchParams(window.location.search).get('days')).toBe(`~${last}`);
    cleanup();
    listPurchases.mockClear();
    listPurchases.mockResolvedValue({ items: [] });
    purchasesSummary.mockImplementation(async (q) => ({ ...(await purchaseAnswer()(q)), items: [] }));
    show(<RestocksPage />, hq);
    // Later days may hold some: never "yet", and the way to them is there.
    expect(await screen.findByText('No purchases in these days.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'See every day' })).toBeTruthy();
    expect(listPurchases).toHaveBeenLastCalledWith(asks);
  });

  it('offers all the purchases when only the voided ones were asked for and there are none', async () => {
    window.history.replaceState(null, '', '/?show=voided');
    purchasesSummary.mockImplementation(async (q) => ({ ...(await purchaseAnswer()(q)), ...(q.status === 'voided' ? { items: [] } : {}) }));
    listPurchases.mockImplementation(async (q) => ({ items: q.status === 'voided' ? [] : [restock] }));
    show(<RestocksPage />, hq);
    expect(await screen.findByText('No voided purchases in these days.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Show and group/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show all purchases' }));
    expect(await purchase()).toBeTruthy();
  });
});

describe('the past restocks, grouped', () => {
  beforeEach(() => {
    purchasesSummary.mockImplementation(purchaseAnswer());
    listPurchases.mockResolvedValue({ items: [restock] });
  });

  // Issue #1509: Past purchases opens on the purchases of the days chosen; the groups, once chosen, stay as they were.
  it('opens on its purchases until Grouped is chosen, then stays grouped by shop and day, the last 30 days being few (issue #1837)', async () => {
    show(<RestocksPage />);
    expect(await purchase()).toBeTruthy();
    await viewAs('Grouped');
    await head(/^Test Branch/);
    expect(asked()[0]).toMatchObject({ chain: ['branch', 'day', 'supplier', 'category', 'item'] });
    cleanup();
    listPurchases.mockClear();
    show(<RestocksPage />);
    await head(/^Test Branch/);
    expect(listPurchases).not.toHaveBeenCalled();
  });

  it('leaves the shop out with one shop chosen at the top, starting at the years of that shop (issue #1139)', async () => {
    writeView(user, 'restocks', 'grouped');
    show(<RestocksPage />, hq);
    takeDays('Every day');
    await head(/^2026/);
    expect(asked().at(-1)).toMatchObject({ level: 'year', chain: ['year', 'month', 'day', 'supplier', 'category', 'item'], branchId: hq });
    expect(screen.queryAllByRole('button', { name: /^Test Branch/ })).toHaveLength(0);
    // Group by still offers the shop: leaving it out here never drops it from the person's own order.
    await openGroupBy();
    expect(document.querySelector('.rt-groupby-now')?.textContent).toContain('Shop');
  });

  it('groups by the chain with the counts, the voided apart and the cost the server sent', async () => {
    writeChainOf(user, 'restocks', ['year', 'supplier']);
    show(<RestocksPage />);
    await openGroupBy();
    listPurchases.mockClear();
    await viewAs('Grouped');
    const y = await head(/^2026/);
    expect(y.textContent).toContain('2 purchases');
    expect(y.textContent).toContain('1 voided (not counted)');
    expect(y.textContent).toContain('20,000');
    expect(asked().find((q) => q.level === 'year')).toMatchObject({ level: 'year', chain: ['year', 'supplier'] });
    expect(listPurchases).not.toHaveBeenCalled();
  });

  it('asks the summary and the restocks for the status chosen in Show (#372)', async () => {
    writeChainOf(user, 'restocks', ['supplier']);
    show(<RestocksPage />);
    await openGroupBy();
    fireEvent.change(await screen.findByLabelText('Show'), { target: { value: 'voided' } });
    await viewAs('Grouped');
    fireEvent.click(await head(/Test Supplier 01/));
    await purchase();
    expect(purchasesSummary.mock.calls.map((c) => c[0]).filter((q) => q.level === 'supplier').at(-1)).toMatchObject({ status: 'voided' });
    expect(listPurchases).toHaveBeenLastCalledWith(expect.objectContaining({ supplierId: 's1', status: 'voided' }));
  });

  // JUSTIFICATION-A3: review of #1162 must-fix 1 asks for a visible cue of a choice hidden in the sheet; this is its test.
  // Review of #1162 (issue #1159): what the sheet holds is named on its button, and a choice in it that is not how the page
  // opens stays in sight under the dates, so a list of voided purchases only never looks like purchases gone missing.
  it('names the sheet Show and group and shows which purchases are listed (#1159)', async () => {
    writeChainOf(user, 'restocks', ['supplier']);
    writeView(user, 'restocks', 'grouped');
    show(<RestocksPage />);
    expect(await screen.findByRole('button', { name: 'Show and group: Supplier' })).toBeTruthy();
    expect(screen.queryByText(/^Only: /)).toBeNull();
    await openGroupBy();
    expect(screen.getByRole('dialog', { name: 'Show and group' })).toBeTruthy();
    fireEvent.change(await screen.findByLabelText('Show'), { target: { value: 'voided' } });
    await closeGroupBy();
    // The same word as the choice in the sheet (review of #1162).
    expect(await screen.findByText('Only: Voided')).toBeTruthy();
    await viewAs('Flat list');
    // The flat list has no levels, so the button is named for what it still holds.
    expect(screen.getByRole('button', { name: 'Show and group' })).toBeTruthy();
    await openGroupBy();
    fireEvent.change(await screen.findByLabelText('Show'), { target: { value: 'all' } });
    await viewAs('Grouped');
    await waitFor(() => expect(screen.queryByText(/^Only: /)).toBeNull());
  });

  it('leaves the cost out when the server sent none', async () => {
    writeChainOf(user, 'restocks', ['year']);
    purchasesSummary.mockImplementation(purchaseAnswer(false));
    show(<RestocksPage />);
    await viewAs('Grouped');
    const y = await head(/^2026/);
    expect(y.textContent).not.toContain('20,000');
  });

  it('lists the restocks of the last opened group, each opening the purchase that corrects it', async () => {
    writeChainOf(user, 'restocks', ['supplier']);
    show(<RestocksPage />);
    await viewAs('Grouped');
    fireEvent.click(await head(/Test Supplier 01/));
    expect(await purchase()).toBeTruthy();
    expect(listPurchases).toHaveBeenCalledWith(expect.objectContaining({ supplierId: 's1' }));
    expect((await purchase()).getAttribute('href')).toBe('/staff/retail/restocks/r1');
  });

  it('passes what was opened above to the next level and to the restocks', async () => {
    writeChainOf(user, 'restocks', ['year', 'supplier']);
    show(<RestocksPage />);
    await viewAs('Grouped');
    fireEvent.click(await head(/^2026/));
    fireEvent.click(await head(/Test Supplier 01/));
    // The group's year is narrowed by the page's own dates, so a restock outside them is never asked for.
    // The groups' own question, not the page's suppliers (one level), which ask for every day here (issue #1614: an own order opens wide).
    const asked = purchasesSummary.mock.calls.map((c) => c[0]).find((q) => q.level === 'supplier' && q.chain.length > 1);
    // And the page's own suppliers, one level, ask for every day: the start of an own order (issue #1614).
    const page = purchasesSummary.mock.calls.map((c) => c[0]).find((q) => q.level === 'supplier' && q.chain.length === 1);
    expect(page?.from).toBeFalsy();
    expect(page?.to).toBe(businessToday());
    expect(asked?.from?.slice(0, 4)).toBe('2026');
    expect(asked?.to?.slice(0, 4)).toBe('2026');
    expect((asked?.from ?? '') >= '2026-01-01' && (asked?.to ?? '') <= '2026-12-31').toBe(true);
    await purchase();
    expect(listPurchases).toHaveBeenCalledWith(expect.objectContaining({ supplierId: 's1', from: asked?.from, to: asked?.to }));
  });
});

// JUSTIFICATION-A3: issue #1019 asks for DOM coverage of the new drill-down on at least one list besides Sales; restocks
// already shares ListChain, so this is new test coverage of real new behaviour (years only first, a year hiding its
// siblings, the All row, the breadcrumb back arrow), not a wrapper around a small change.
describe('the past restocks, one level at a time', () => {
  const year2025 = year({ key: '2025', label: '2025', from: '2025-01-01', to: '2025-12-31', purchases_count: 1, voided_count: 0, total_minor: 9000 });
  beforeEach(() => {
    purchasesSummary.mockImplementation(async (q: PurchasesSummaryQuery) => {
      if (q.level === 'year') return { group_by: 'year', levels: q.chain, next_level: 'supplier', currency: 'UGX', has_more: false, items: [year(), year2025] };
      return purchaseAnswer()(q);
    });
    listPurchases.mockResolvedValue({ items: [restock] });
    writeChainOf(user, 'restocks', ['year', 'supplier']);
  });

  it('lists only the years first, with an All row, and no breadcrumb yet', async () => {
    show(<RestocksPage />);
    await viewAs('Grouped');
    expect(await head(/^2026/)).toBeTruthy();
    expect(await head(/^2025/)).toBeTruthy();
    expect(await head(/^All/)).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull();
  });

  it('choosing a year hides the other years and shows only its suppliers, with a breadcrumb back to them', async () => {
    show(<RestocksPage />);
    await viewAs('Grouped');
    fireEvent.click(await head(/^2026/));
    expect(screen.queryByRole('button', { name: /^2025/ })).toBeNull();
    // "2026" now names a crumb only (issue #1060: only the current level on screen), not a row or a card any more.
    expect(screen.getAllByText('2026').some((el) => el.closest('.list-row'))).toBe(false);
    expect(await head(/Test Supplier 01/)).toBeTruthy();
    const trail = within(screen.getByRole('navigation', { name: 'Where you are' }));
    expect(trail.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['All', '2026']);

    // Back is one history step (issue #1075): the address goes back to the years, which the browser answers a moment later.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await head(/^2025/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Test Supplier 01/ })).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull();
  });

  // Issue #1075 (FR-UXN-17): Back one step at a time on Purchases, a reload on a deep level and the no-history fallback.
  it('walks back one level per phone Back, opens a reloaded level, and goes up in place with no earlier step (issue #1075)', async () => {
    window.history.replaceState({ __TSR_index: 1 }, '', '/staff/retail/restocks');
    show(<RestocksPage />);
    await viewAs('Grouped');
    fireEvent.click(await head(/^2026/));
    fireEvent.click(await head(/^Test Supplier 01/));
    expect(await purchase()).toBeTruthy();
    act(() => window.history.back());
    expect(await head(/^Test Supplier 01/)).toBeTruthy();
    act(() => window.history.back());
    expect(await head(/^2025/)).toBeTruthy();
    cleanup();

    // A reload on the supplier level opens it, and with no earlier step Back goes up in place, then to the parent.
    const drill = JSON.stringify([['year:2026', '2026'], ['supplier:s1', 'Test Supplier 01']]);
    window.history.replaceState({ __TSR_index: 0 }, '', `/staff/retail/restocks?drill=${encodeURIComponent(drill)}`);
    show(<RestocksPage />);
    await viewAs('Grouped');
    expect(await purchase()).toBeTruthy();
    const toParent = vi.fn();
    act(() => stepBack(toParent));
    expect(await head(/^Test Supplier 01/)).toBeTruthy();
    act(() => stepBack(toParent));
    expect(await head(/^2025/)).toBeTruthy();
    act(() => stepBack(toParent));
    expect(toParent).toHaveBeenCalledTimes(1);
  });

  // JUSTIFICATION-A3: the review of #1162 asks for this one new DOM test (must-fix 4); it is a test, not a wrapper.
  // Review of #1162 (issue #1159 against #1075, FR-UXN-17): a new order chosen in the Group by sheet, deep in the list, starts
  // the list again at the top of that order. Done takes off the sheet's own step only, never the drill-down's, and the step it
  // lands on holds the top, so the old path never opens again and one Back then goes one step up, with no extra Back.
  it('a new Group by order chosen deep down, then Done, leaves the top in the address and one Back goes one step up', async () => {
    window.history.replaceState({ __TSR_index: 1 }, '', '/staff/retail/restocks');
    const drill = () => new URLSearchParams(window.location.search).get('drill');
    const at = () => (window.history.state as { __TSR_index?: number } | null)?.__TSR_index;
    show(<RestocksPage />);
    await viewAs('Grouped');
    fireEvent.click(await head(/^2026/));
    fireEvent.click(await head(/^Test Supplier 01/));
    expect(await purchase()).toBeTruthy();
    expect(at()).toBe(3);

    await openGroupBy();
    fireEvent.click(await screen.findByRole('button', { name: 'Move Year down' }));
    await closeGroupBy();
    expect(JSON.parse(localStorage.getItem(`bms.listChain.restocks.${user}`) ?? '[]')).toEqual(['supplier', 'year']);
    // The sheet's step is gone and the deep step it covered now names the top of the new order, on screen and in the address.
    expect(at()).toBe(3);
    await waitFor(() => expect(drill()).toBe('[]'));
    expect(await head(/^Test Supplier 01/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: ROW })).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull();

    // One Back: the step before it, never the same deep path a second time. That step named the year opened under the old
    // order, which the new order (supplier first) cannot open, so it is cut back to the top in place: the suppliers, with no
    // crumb over rows of another level (review of #1162).
    act(() => window.history.back());
    await waitFor(() => expect(at()).toBe(2));
    await waitFor(() => expect(drill()).toBe('[]'));
    expect(await head(/^Test Supplier 01/)).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull();
    expect(screen.queryByRole('link', { name: ROW })).toBeNull();
  });

  it('the All row shows the restocks directly, skipping the supplier grouping', async () => {
    show(<RestocksPage />);
    await viewAs('Grouped');
    fireEvent.click(await head(/^2026/));
    fireEvent.click(await head(/^All/));
    expect(await purchase()).toBeTruthy();
    // The year is narrowed by the page's own dates (the same intersection the sibling test above checks), so only
    // the absence of a supplierId says the supplier level was skipped, not the year's own full span.
    const asked = listPurchases.mock.calls.at(-1)?.[0] as { from?: string; to?: string; supplierId?: string } | undefined;
    expect(asked?.from?.slice(0, 4)).toBe('2026');
    expect(asked?.to?.slice(0, 4)).toBe('2026');
    expect(asked?.supplierId).toBeUndefined();
  });

  // JUSTIFICATION-A3: one new test case for the one new guard (review of f889154: allFigures contradicted ADR-140 decision 2).
  it('the All row below a chosen year shows the year\'s own already-summed total, not a re-sum of its suppliers (review of f889154)', async () => {
    purchasesSummary.mockImplementation(async (q: PurchasesSummaryQuery) => {
      if (q.level === 'year') return { group_by: 'year', levels: q.chain, next_level: 'supplier', currency: 'UGX', has_more: false, items: [year(), year2025] };
      if (q.level === 'supplier') {
        return {
          group_by: 'supplier', levels: q.chain, currency: 'UGX', has_more: false,
          items: [supplier({ total_minor: 9000, purchases_count: 1 }), supplier({ key: 's2', label: 'Test Supplier 02', total_minor: 6000, purchases_count: 1 })],
        };
      }
      return purchaseAnswer()(q);
    });
    show(<RestocksPage />);
    await viewAs('Grouped');
    fireEvent.click(await head(/^2026/));
    const all = await head(/^All/);
    // The year's own figure (20,000, 2 purchases, 1 voided), never 15,000 / 2 summed from the two suppliers' own
    // pages, which would double-count a restock spanning two of them or simply miss a later page not yet loaded.
    expect(all.textContent).toContain('20,000');
    expect(all.textContent).toContain('2 purchases');
    expect(all.textContent).toContain('1 voided (not counted)');
    expect(all.textContent).not.toContain('15,000');
  });

  // JUSTIFICATION-A3: one test for the one guard (review of 3c64ecf, must-fix 1): ADR-140 decision 2 with the parent missing.
  it('withholds the All total below a remembered day whose own group is not in hand, never re-summing its suppliers (review of 3c64ecf)', async () => {
    // A day inside the page's own range that is not among the days the server sends (a later page, or a query still
    // pending after a refresh), so the day's own already-summed figure is not in hand.
    writeChainOf(user, 'restocks', ['day', 'supplier', 'item']);
    const day = daysBefore(businessToday(), 3);
    localStorage.setItem(`bms.drillPath.restocks.${user}`, JSON.stringify([[`/day:${day}`, day]]));
    show(<RestocksPage />);
    await viewAs('Grouped');
    expect(await head(/Test Supplier 01/)).toBeTruthy();
    const all = await head(/^All/);
    expect(all.textContent).not.toMatch(/\d/);
  });

  // JUSTIFICATION-A3: one test for the one guard (review of b11847c, must-fix M2): ADR-139/rule 28 for Purchases too.
  it('goes on down from All below a category, the category still chosen, never listing whole restocks there (issue #1060)', async () => {
    purchasesSummary.mockImplementation(async (q: PurchasesSummaryQuery) => {
      const next = q.chain[q.chain.indexOf(q.level) + 1];
      const items =
        q.level === 'category' ? [{ key: 'c1', label: 'Test Category Cables', purchases_count: 2, voided_count: 0, total_minor: 20000 }] :
        q.level === 'day' ? [{ key: '2026-10-19', label: '2026-10-19', period: '2026-10-19', from: '2026-10-19', to: '2026-10-19', purchases_count: 2, voided_count: 0, total_minor: 20000 }] :
        q.level === 'supplier' ? [supplier()] : q.level === 'year' ? [year()] : [];
      return { group_by: q.level, levels: q.chain, ...(next ? { next_level: next } : {}), currency: 'UGX', has_more: false, items };
    });
    // Issue #1060: All at a level that is not the last goes on down the chain with the category still chosen, so every
    // figure under it stays the category's share; only the last level, which lists whole restocks, offers no All
    // below a category (ADR-139/rule 28).
    writeChainOf(user, 'restocks', ['category', 'day', 'supplier', 'item']);
    show(<RestocksPage />);
    await viewAs('Grouped');
    fireEvent.click(await head(/Test Category Cables/));
    fireEvent.click(await head(/^[A-Z][a-z]+ 19 Oct/));
    expect(await head(/Test Supplier 01/)).toBeTruthy();
    fireEvent.click(await head(/^All/));
    await waitFor(() => expect(purchasesSummary).toHaveBeenCalledWith(expect.objectContaining({ level: 'item', categoryId: 'c1' })));
    const asked = purchasesSummary.mock.calls.map((c) => c[0]).find((q) => q.level === 'item');
    expect(asked?.supplierId).toBeUndefined();
    expect(screen.queryByRole('link', { name: ROW })).toBeNull();
  });

  // JUSTIFICATION-A3: one test for the one guard (review of 2e0289a, must-fix): rule 28 below any category, not only a day.
  it('never offers All at the last level below a chosen category, where its total would only be the category\'s share (review of 2e0289a)', async () => {
    purchasesSummary.mockImplementation(async (q: PurchasesSummaryQuery) => {
      const next = q.chain[q.chain.indexOf(q.level) + 1];
      const items =
        q.level === 'category' ? [{ key: 'c1', label: 'Test Category Cables', purchases_count: 2, voided_count: 0, total_minor: 20000 }] :
        q.level === 'supplier' ? [supplier()] : q.level === 'year' ? [year()] : [];
      return { group_by: q.level, levels: q.chain, ...(next ? { next_level: next } : {}), currency: 'UGX', has_more: false, items };
    });
    // The supplier level is the last one here: under Cables its total would be Cables' share while All would list
    // whole restocks that include Cables.
    writeChainOf(user, 'restocks', ['category', 'supplier']);
    show(<RestocksPage />);
    await viewAs('Grouped');
    fireEvent.click(await head(/Test Category Cables/));
    expect(await head(/Test Supplier 01/)).toBeTruthy();
    // The breadcrumb's first crumb, All (issue #1159), is not a row.
    expect(screen.queryAllByRole('button', { name: /^All/ }).filter((b) => !b.closest('.rt-group-trail'))).toHaveLength(0);
  });
});

describe('days chosen that leave out the opened period of Past purchases (issue #1814)', () => {
  it('closes the opened year, keeps the shop, and Back is one step', async () => {
    const today = businessToday();
    const [now, last] = [today.slice(0, 4), String(Number(today.slice(0, 4)) - 1)];
    const answer = purchaseAnswer();
    // As the server does: the years of the days asked for, and days that end before they start are refused.
    purchasesSummary.mockImplementation(async (q) => {
      if (q.from && q.to && q.from > q.to) throw new Error('The first day is after the last day.');
      if (q.level !== 'year') return answer(q);
      const items = [now, last].filter((y) => (q.from ?? '') <= `${y}-12-31`).map((y) => year({ key: y, label: y, from: `${y}-01-01`, to: `${y}-12-31` }));
      return { ...(await answer(q)), group_by: 'year', items } as PurchasesSummary;
    });
    listPurchases.mockResolvedValue({ items: [] });
    // An order of their own opens the page grouped, on every day.
    writeChainOf(user, 'restocks', ['branch', 'year', 'supplier']);
    window.history.replaceState({ __TSR_index: 1 }, '', '/staff/retail/restocks');
    show(<RestocksPage />);
    const crumbs = () => screen.getByRole('navigation', { name: 'Where you are' }).textContent;
    fireEvent.click(await head(/^Test Branch/));
    fireEvent.click(await head(new RegExp(`^${last}`)));
    await head(/^Test Supplier 01/);
    takeDays('Today');
    // One day has no years to go through (issue #1837): the suppliers of today, in the shop still open.
    await waitFor(() => expect(asked()).toContainEqual(expect.objectContaining({ level: 'supplier', branchId: expect.any(String), from: today, to: today })));
    await head(/^Test Supplier 01/);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(crumbs()).toContain('Test Branch');
    expect(crumbs()).not.toContain(last);
    expect(asked().filter((q) => q.from && q.to && q.from > q.to)).toEqual([]);
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('drill')).not.toContain(last));
    await waitFor(() => expect((window.history.state as { overlay?: number } | null)?.overlay).toBeUndefined());
    act(() => window.history.back());
    await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Where you are' })).toBeNull());
    await head(/^Test Branch/);
  });

  it('days picked by hand are a step of their own: Back brings them and the year back together', async () => {
    const answer = purchaseAnswer();
    purchasesSummary.mockImplementation(async (q) => {
      if (q.from && q.to && q.from > q.to) throw new Error('The first day is after the last day.');
      const at = q.level === 'year' && (q.from ?? '') > '2025-12-31' ? [year()] : [year({ key: '2025', label: '2025', from: '2025-01-01', to: '2025-12-31' }), year()];
      return q.level === 'year' ? { ...(await answer(q)), group_by: 'year', items: at } as PurchasesSummary : answer(q);
    });
    listPurchases.mockResolvedValue({ items: [] });
    writeChainOf(user, 'restocks', ['branch', 'year', 'supplier']);
    window.history.replaceState({ __TSR_index: 1 }, '', '/staff/retail/restocks');
    show(<RestocksPage />);
    const crumbs = () => screen.getByRole('navigation', { name: 'Where you are' }).textContent;
    fireEvent.click(await head(/^Test Branch/));
    fireEvent.click(await head(/^2025/));
    await head(/^Test Supplier 01/);
    const opened = crumbs();
    act(() => writeParams({ days: '2026-08-01~2026-09-05' }, true));
    await head(/^2026/);
    expect(crumbs()).not.toContain('2025');
    act(() => window.history.back());
    await waitFor(() => expect(crumbs()).toBe(opened));
    await head(/^Test Supplier 01/);
    expect(asked().filter((q) => q.from && q.to && q.from > q.to)).toEqual([]);
  });
});
