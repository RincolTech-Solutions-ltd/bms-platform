// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { AllBranchesStock, StockRow, StockSummary } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';
import { writeChainOf, writeView } from './list-chain-state';

// Issue #1395 (ADR-216): My stock on a phone. The search holds the Filter button, whose sheet has every filter the page had; each
// one that is on is a chip that takes it off, and the number on Filter is how many are on. The lines are those of Prices and stock,
// a tap opens the rest, and what a person may not see or do is not drawn. Fabricated names, codes and amounts.

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

const listStock = vi.fn();
const listStockAllBranches = vi.fn();
const waitingStocktakes = vi.fn();
const stockSummary = vi.fn();
let closed = 0;
/** The items the server calls low and out (issue #1512), by id. */
let low: string[] = [];
let out: string[] = [];
const atLevel = (level: string | undefined) => (level === 'low' ? low : level === 'out' ? out : []);
/** What the shop's list answers: these rows, and of them the low or the finished ones where those are asked for. */
const answer = (list: StockRow[]) => listStock.mockImplementation((q: { level?: string }) => Promise.resolve(q.level === undefined ? list : list.filter((r) => atLevel(q.level).includes(r.product_id ?? ''))));

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn(),
  Link: ({ children, to, params, className, 'aria-label': label }: { children: ReactNode; to: string; params?: Record<string, string>; className?: string; 'aria-label'?: string }) => (
    <a href={params ? to.replace('$productId', params.productId ?? '') : to} className={className} aria-label={label}>{children}</a>
  ),
}));

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail,
      listStock: (q: unknown) => listStock(q),
      listStockAllBranches: (q: unknown) => listStockAllBranches(q),
      stockSummary: (q: unknown) => stockSummary(q),
      waitingStocktakes: () => waitingStocktakes(),
      unfinishedStocktakes: () => Promise.resolve([]),
      stockedBranches: () => Promise.resolve([hq]),
      listCategories: () => Promise.resolve([
        { id: 'c1', name: 'Test Cables', active: true, product_count: 2, version: 1 },
        { id: 'c2', name: 'Test Lighting', active: true, product_count: 1, version: 1 },
      ]),
    },
  };
});

const { StockPage, openedAt } = await import('./stock');

const admin = mockMe('admin');
const sales = mockMe('sales');
const hq = admin.branches?.[0]?.id ?? '';
const rows: StockRow[] = [
  { product_id: 'p1', code: 'CB-0001', description: 'Test cable 2.5mm', category: 'Test Cables', unit: 'roll', qty: '4.000', sell_minor: 230000, cost_minor: 200000 },
  { product_id: 'p2', code: 'LG-0001', description: 'Test bulb 9W', category: 'Test Lighting', unit: 'pc', qty: '-2.000', negative: true, sell_minor: 6000, cost_minor: 4000 },
];
const everywhere = (): AllBranchesStock => ({
  branches: [{ id: 's1', code: 'TS1', name: 'Test Shop One' }, { id: 's2', code: 'TS2', name: 'Test Shop Two' }],
  closed_branches: closed,
  items: [{ product_id: 'p1', code: 'CB-0001', description: 'Test cable 2.5mm', category: 'Test Cables', unit: 'roll', total_qty: '4.000', sell_minor: 1000, cost_minor: 800, balances: [{ branch_id: 's1', qty: '3.000' }, { branch_id: 's2', qty: '1.000' }] }],
});

function show(me: Me = admin, branch: string = hq) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch }}><StockPage /></StaffContext.Provider>
    </QueryClientProvider>,
  );
}

function showWith() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><StaffContext.Provider value={{ me: admin, branch: hq }}><StockPage /></StaffContext.Provider></QueryClientProvider>);
  return { client };
}
/** The list is read again with these rows, a moment later, while the lists of what is low and out cannot be. */
async function readAgainWithoutLevels(client: QueryClient, list: StockRow[]) {
  await new Promise((done) => setTimeout(done, 10));
  listStock.mockImplementation((q: { level?: string }) => (q.level === undefined ? Promise.resolve(list) : Promise.reject(new Error('Test failure'))));
  await act(async () => { await client.invalidateQueries({ queryKey: ['retail', 'stock'] }); });
}
const tagOf = (name: RegExp) => document.evaluate('.//*[contains(@class,"badge") or contains(@class,"list-row-tag")]', screen.getByRole('button', { name }), null, XPathResult.STRING_TYPE).stringValue;

/** What the page last asked for its rows; the two lists that say what is low and out (issue #1512) are asked after them. */
const lastList = (fn: ReturnType<typeof vi.fn> = listStock) => fn.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((q) => q.level === undefined).at(-1) as Record<string, unknown>;
const last = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)?.[0] as Record<string, unknown>;
const levelRow = () => screen.getByRole('radiogroup', { name: 'How much is left' });
/** All, Low and Out with their counts, the chosen one marked. */
const levels = () => within(levelRow()).getAllByRole('radio').map((b) => `${b.getAttribute('aria-checked') === 'true' ? '+' : ''}${b.textContent}`);
const level = (name: RegExp) => within(levelRow()).getByRole('radio', { name });
/** The other filters that are on; there is no such row while none is. */
const chips = () => [...document.querySelectorAll('[role="group"][aria-label="Filters"] button')].map((b) => `${b.getAttribute('aria-pressed') === 'true' ? '+' : ''}${b.textContent}`);
const chip = (name: RegExp) => within(screen.getByRole('group', { name: 'Filters' })).getByRole('button', { name });
const openFilter = () => fireEvent.click(screen.getByRole('button', { name: /^Filter/ }));
const sheet = () => screen.getByRole('dialog', { name: 'Filter' });
/** The page behind an open sheet is hidden from a screen reader, so what is on it is read off the document. */
const filterName = () => document.querySelector('.lh-filter')?.getAttribute('aria-label');

beforeEach(() => {
  localStorage.clear();
  closed = 0;
  low = [];
  out = [];
  answer(rows);
  listStockAllBranches.mockImplementation((q: { level?: string }) => Promise.resolve(q.level === undefined ? everywhere() : { ...everywhere(), items: everywhere().items.filter((i) => atLevel(q.level).includes(i.product_id ?? '')) }));
  waitingStocktakes.mockResolvedValue([]);
  stockSummary.mockResolvedValue({ group_by: 'category', levels: ['category'], currency: 'UGX', has_more: false, items: [{ key: 'c1', label: 'Test Cables', items_count: 2 }] } as unknown as StockSummary);
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  localStorage.clear();
  vi.unstubAllGlobals();
  for (const f of [listStock, listStockAllBranches, waitingStocktakes, stockSummary]) f.mockReset();
});

describe('the header of My stock on a phone', () => {
  it('has one search that counts the items, and how many are low and out', async () => {
    show();
    const box = screen.getByRole('searchbox', { name: 'Search by name, code, barcode or category' });
    await waitFor(() => expect(box.getAttribute('placeholder')).toBe('Search 2 items'));
    expect(screen.getAllByRole('searchbox')).toHaveLength(1);
    // Issue #1512: one choice among All, Low and Out, each with how many it holds.
    await waitFor(() => expect(levels()).toEqual(['+All 2', 'Low 0', 'Out 0']));
    expect(chips()).toEqual([]);
    expect(screen.getByRole('button', { name: 'Filter' })).toBeTruthy();
    // The checkboxes, the switches and the category row wait in the sheet.
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    // The title is in sight, as on every page (issue #1505).
    expect(screen.getByRole('heading', { level: 1, name: 'My stock' }).className).toBe('');
  });

  it('says offline that a shop never loaded is not on this phone, also with a category remembered', async () => {
    localStorage.setItem('bms.findChip.stock', 'c1');
    onlineManager.setOnline(false);
    show();
    expect(await screen.findByText('This list is not on this phone yet. It shows when you are online.')).toBeTruthy();
  });

  it('shows the low or the finished items by their chip, whose count is the rows it shows, and asks the server nothing more', async () => {
    low = ['p1', 'p2'];
    out = ['p2'];
    show();
    await waitFor(() => expect(levels()).toEqual(['+All 2', 'Low 2', 'Out 1']));
    const asked = listStock.mock.calls.length;
    fireEvent.click(level(/^Out/));
    expect(screen.queryByText('Test cable 2.5mm')).toBeNull();
    expect(screen.getByText('Test bulb 9W')).toBeTruthy();
    expect(levels()).toEqual(['All 2', 'Low 2', '+Out 1']);
    expect(filterName()).toBe('Filter, 1 on');
    fireEvent.click(level(/^Low/));
    expect(document.querySelectorAll('.stock-row')).toHaveLength(2);
    fireEvent.click(level(/^All/));
    expect(filterName()).toBe('Filter');
    expect(listStock.mock.calls).toHaveLength(asked);
  });

  it('counts within what is searched, and keeps the chip that was chosen', async () => {
    low = ['p1', 'p2'];
    show();
    await waitFor(() => expect(levels()).toEqual(['+All 2', 'Low 2', 'Out 0']));
    fireEvent.click(level(/^Low/));
    listStock.mockImplementation((q: { level?: string }) => Promise.resolve(q.level === 'out' ? [] : q.level === 'low' ? rows : rows.slice(0, 1)));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'cable' } });
    await waitFor(() => expect(levels()).toEqual(['All 1', '+Low 1', 'Out 0']));
  });

  it('works by the chips with no internet, from what the phone keeps', async () => {
    out = ['p2'];
    show();
    await waitFor(() => expect(levels()).toEqual(['+All 2', 'Low 0', 'Out 1']));
    onlineManager.setOnline(false);
    fireEvent.click(level(/^Out/));
    expect(await screen.findByText('Test bulb 9W')).toBeTruthy();
    expect(screen.queryByText('Test cable 2.5mm')).toBeNull();
  });

  it('says so when the low items could not be read, never that there are none', async () => {
    listStock.mockImplementation((q: { level?: string }) => (q.level === undefined ? Promise.resolve(rows) : Promise.reject(new Error('Test failure'))));
    show();
    await screen.findByText('Test bulb 9W');
    expect(levels()).toEqual(['+All 2', 'Low', 'Out']);
    fireEvent.click(level(/^Low/));
    await waitFor(() => expect(document.querySelector('[role="alert"]')).toBeTruthy());
    expect(screen.queryByText('No items found.')).toBeNull();
  });

  it('says on All too that the levels could not be read, and reads them again when asked', async () => {
    out = ['p2'];
    listStock.mockImplementation((q: { level?: string }) => (q.level === undefined ? Promise.resolve(rows) : Promise.reject(new Error('Test failure'))));
    show();
    const again = await screen.findByRole('button', { name: 'Check again' });
    expect(again.closest('[role="alert"]')?.textContent).toContain('We could not check which items are low or out of stock.');
    answer(rows);
    fireEvent.click(again);
    await waitFor(() => expect(levels()).toEqual(['+All 2', 'Low 0', 'Out 1']));
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
  });

  it('shows the failure, not a list that loads for ever, when the items cannot be read with Low chosen', async () => {
    listStock.mockRejectedValue(new Error('Test failure'));
    show();
    fireEvent.click(level(/^Low/));
    await waitFor(() => expect(document.querySelector('[role="alert"]')).toBeTruthy());
    expect(screen.queryByText('Loading stock')).toBeNull();
  });

  it('keeps every filter in the sheet, each one that is on a chip that takes it off', async () => {
    show();
    await screen.findByText('Test bulb 9W');
    openFilter();
    fireEvent.click(await within(sheet()).findByRole('button', { name: /^Test Cables/ }));
    fireEvent.click(within(sheet()).getByRole('checkbox', { name: 'Show only negative stock' }));
    fireEvent.click(within(sheet()).getByRole('checkbox', { name: 'Show inactive items' }));
    await waitFor(() => expect(lastList()).toMatchObject({ categoryId: 'c1', negativeOnly: true, includeInactive: true }));
    expect(filterName()).toBe('Filter, 3 on');
    fireEvent.click(await within(sheet()).findByRole('button', { name: 'Show 2 items' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(chips()).toEqual(['+Test Cables', '+Negative only', '+With inactive']);
    fireEvent.click(chip(/^Test Cables/));
    fireEvent.click(chip(/^Negative only/));
    fireEvent.click(chip(/^With inactive/));
    await waitFor(() => expect(lastList()).toMatchObject({ categoryId: '', negativeOnly: false, includeInactive: false }));
    expect(chips()).toEqual([]);
  });

  it('clears them all at once from the sheet', async () => {
    show();
    fireEvent.click(level(/^Low/));
    openFilter();
    fireEvent.click(within(sheet()).getByRole('checkbox', { name: 'Show only negative stock' }));
    fireEvent.click(within(sheet()).getByRole('button', { name: 'Clear all' }));
    await waitFor(() => expect(filterName()).toBe('Filter'));
    expect(within(sheet()).queryByRole('button', { name: 'Clear all' })).toBeNull();
    expect(lastList()).toMatchObject({ negativeOnly: false });
  });

  it('gives the focus back to Filter when the sheet closes', async () => {
    show();
    const filter = screen.getByRole('button', { name: 'Filter' });
    filter.focus();
    fireEvent.click(filter);
    fireEvent.click(within(sheet()).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(document.activeElement).toBe(filter));
  });

  const summary = (over: object = {}) => ({
    group_by: 'category', levels: ['category'], currency: 'UGX', has_more: false,
    total: { key: 'all', items_count: 86, cost_minor: 1893000, value_minor: 2972000, no_buying_price_count: 1 },
    items: [{ key: 'c1', label: 'CABLES AND TV STANDS', items_count: 2, cost_minor: 106000, value_minor: 195000 }, { key: 'c2', label: 'Test Lighting', items_count: 1, cost_minor: 0, value_minor: 0, no_buying_price_count: 1 }],
    ...over,
  }) as unknown as StockSummary;
  const ways = async () => {
    fireEvent.click(screen.getByRole('button', { name: /^Show stock: / }));
    return screen.findByRole('dialog', { name: 'Show stock' });
  };
  const way = async (name: RegExp) => fireEvent.click(within(await ways()).getByRole('button', { name }));

  // Issue #1444: how the list is seen is one tap on a labelled menu, never a filter.
  it('shows the stock by category with one tap, a line a category under a total, and back item by item', async () => {
    stockSummary.mockResolvedValue(summary());
    show();
    await way(/^By category/);
    const list = await screen.findByRole('list', { name: 'Categories' });
    expect(screen.queryByRole('dialog')).toBeNull();
    const lines = within(list).getAllByRole('button').map((b) => b.textContent);
    expect(lines[0]).toBe('All 86 items You paid, UGX 1,893,000 Sells for, UGX 2,972,000 ');
    expect(lines[1]).toContain('Cables and TV stands 2 items. ');
    expect(lines[1]).toContain('106,000');
    expect(lines[2]).toContain('1 item has no buying price, so you paid more than this');
    // Said once in words, under the rows.
    expect(document.querySelector('.sw-said')?.textContent).toBe('1 item has no buying price, so you paid more than this.');
    expect([...document.querySelectorAll('.lh-heads .ps-headings > span')].map((h) => h.textContent)).toEqual(['Worth, UGX', 'You paid', 'Sells for']);
    expect(document.querySelector('.sw-title')).toBeNull();
    // Grouped, no list of items is on screen to count.
    expect(levels()).toEqual(['+All', 'Low', 'Out']);
    expect(filterName()).toBe('Filter');
    await way(/^Item by item/);
    expect(await screen.findByText('Test bulb 9W')).toBeTruthy();
  });

  it('offers By shop only while every shop is shown, and nothing to order or take out', async () => {
    show();
    const one = await ways();
    expect(within(one).getAllByRole('button').map((b) => b.textContent)).toEqual(['', 'Item by item Each item with its prices', 'By category What each category is worth']);
    expect(within(one).getByRole('button', { name: /^Item by item/ }).getAttribute('aria-pressed')).toBe('true');
    cleanup();
    show(admin, ALL_BRANCHES);
    await way(/^By shop/);
    await waitFor(() => expect(last(stockSummary)).toMatchObject({ level: 'branch', chain: ['branch', 'category'] }));
  });

  it('never says the file has the closed shops, which it leaves out', async () => {
    closed = 1;
    show(admin, ALL_BRANCHES);
    fireEvent.click(await screen.findByRole('button', { name: /closed shop hidden/ }));
    await way(/^By category/);
    fireEvent.click(await screen.findByRole('button', { name: 'Export' }));
    expect((await screen.findByRole('dialog', { name: 'Export this list' })).querySelector('.export-about')?.textContent).toBe('Without closed shops, by category, All shops');
  });

  it('opens a remembered order by its first level', async () => {
    const user = admin.user_id ?? '';
    writeView(user, 'stock', 'grouped');
    writeChainOf(user, 'stock', ['branch', 'category']);
    show(admin, ALL_BRANCHES);
    expect(await screen.findByRole('button', { name: 'Show stock: By shop' })).toBeTruthy();
    await waitFor(() => expect(last(stockSummary)).toMatchObject({ level: 'branch' }));
  });

  it('has one search, no number for one filter, and says in the Export sheet what the file holds, with no days', async () => {
    stockSummary.mockResolvedValue(summary({ items: Array.from({ length: 20 }, (_, i) => ({ key: `k${i}`, label: `Test ${i}`, items_count: 1, cost_minor: 1, value_minor: 1 })) }));
    show();
    await way(/^By category/);
    await screen.findByRole('list', { name: 'Categories' });
    fireEvent.click(level(/^Low/));
    expect(document.querySelector('.lh-filter-count')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Search the/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    const files = await screen.findByRole('dialog', { name: 'Export this list' });
    expect(files.querySelector('.export-about')?.textContent).toMatch(/^Low stock, by category, /);
    expect(files.textContent).not.toMatch(/days/i);
    expect(files.textContent).not.toContain('closed');
    expect(within(files).getAllByRole('button').map((b) => b.textContent)).toEqual(['', 'XLSExcel To work with the numbers', 'PDFPDF To print or send']);
  });

  it('goes to the top of the list and says how many items are left once a filter is chosen', async () => {
    show();
    await screen.findByText('Test bulb 9W');
    const top = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    answer(rows.slice(0, 1));
    openFilter();
    fireEvent.click(within(sheet()).getByRole('checkbox', { name: 'Show only negative stock' }));
    expect(top).toHaveBeenCalledWith(0, 0);
    fireEvent.click(await within(sheet()).findByRole('button', { name: 'Show 1 item' }));
    await waitFor(() => expect([...document.querySelectorAll('.lh-search [role="status"]')].map((s) => s.textContent)).toContain('1 item'));
    top.mockRestore();
  });

  it('never shows the last shop\'s lines under the name of the new one', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const at = (branch: string) => <QueryClientProvider client={client}><StaffContext.Provider value={{ me: admin, branch }}><StockPage /></StaffContext.Provider></QueryClientProvider>;
    const { rerender } = render(at(hq));
    await screen.findByText('Test bulb 9W');
    let send: (r: StockRow[]) => void = () => undefined;
    listStock.mockImplementation((q: { level?: string }) => (q.level === undefined ? new Promise((done) => { send = done; }) : Promise.resolve([])));
    rerender(at(admin.branches?.[1]?.id ?? ''));
    expect(screen.queryByText('Test bulb 9W')).toBeNull();
    expect(document.querySelector('.lh-where')?.textContent).toBe('Test Branch B (BR2)');
    expect(screen.getByText('Loading stock')).toBeTruthy();
    await act(async () => send(rows.slice(0, 1)));
    expect(await screen.findByText('Test cable 2.5mm')).toBeTruthy();
  });

  it('keeps the counts while the same items are read again behind them', async () => {
    out = ['p2'];
    const { client } = showWith();
    await waitFor(() => expect(levels()).toEqual(['+All 2', 'Low 0', 'Out 1']));
    listStock.mockImplementation(() => new Promise(() => undefined));
    act(() => void client.invalidateQueries({ queryKey: ['retail'] }));
    await waitFor(() => expect(client.isFetching()).toBeGreaterThan(0));
    expect(levels()).toEqual(['+All 2', 'Low 0', 'Out 1']);
  });

  it('says how many items a search found, on All', async () => {
    show();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'cable' } });
    await waitFor(() => expect(levels()[0]).toBe('+All 2'));
    await waitFor(() => expect([...document.querySelectorAll('.lh-search [role="status"]')].map((s) => s.textContent).join(' ')).toMatch(/2/));
  });
});

describe('the lines of My stock on a phone', () => {
  it('opens a line onto its category, its item and Change, for someone who may change it', async () => {
    show();
    const line = await screen.findByRole('button', { name: /Test bulb 9W/ });
    expect(line.textContent).toContain('Below zero');
    expect(line.textContent).toContain('Buy UGX 4,000, sell UGX 6,000');
    fireEvent.click(line);
    const item = line.closest('li') as HTMLElement;
    expect(within(item).getByText('Test Lighting')).toBeTruthy();
    expect(within(item).getByRole('link', { name: 'Open Test bulb 9W' }).getAttribute('href')).toBe('/staff/retail/items/p2');
    // Change is the first thing in the opened row, as near as before.
    expect(within(item).getAllByRole('button')[1]).toBe(within(item).getByRole('button', { name: 'Change: Test bulb 9W' }));
  });

  it('never says Out of stock of an item that has come in since, nor counts it, when the levels cannot be read again', async () => {
    out = ['p1'];
    const at = (qty: string) => [{ ...rows[0], qty } as StockRow];
    answer(at('0.000'));
    const { client } = showWith();
    await waitFor(() => expect(tagOf(/Test cable/)).toBe('Out of stock'));
    await readAgainWithoutLevels(client, at('24.000'));
    await waitFor(() => expect(screen.getByRole('button', { name: /Test cable/ }).textContent).toContain('24'));
    expect(tagOf(/Test cable/)).toBe('');
    await screen.findByRole('button', { name: 'Check again' });
    expect(levels()).toEqual(['+All 1', 'Low', 'Out']);
    fireEvent.click(level(/^Out/));
    expect(screen.queryByRole('button', { name: /Test cable/ })).toBeNull();
  });

  it('never says None yet of an item sold down to 0 since the finished ones were read', async () => {
    const at = (qty: string) => [{ ...rows[0], qty } as StockRow];
    answer(at('3.000'));
    const { client } = showWith();
    await waitFor(() => expect(levels()).toEqual(['+All 1', 'Low 0', 'Out 0']));
    await readAgainWithoutLevels(client, at('0.000'));
    await waitFor(() => expect(tagOf(/Test cable/)).toBe('Out of stock'));
    expect(levels()).toEqual(['+All 1', 'Low', 'Out']);
  });

  it('reads the levels again, by itself and once, when a quantity changed', async () => {
    answer([{ ...rows[0], qty: '3.000' } as StockRow]);
    const { client } = showWith();
    await waitFor(() => expect(levels()).toEqual(['+All 1', 'Low 0', 'Out 0']));
    await new Promise((done) => setTimeout(done, 10));
    out = ['p1'];
    answer([{ ...rows[0], qty: '0.000' } as StockRow]);
    const asked = listStock.mock.calls.length;
    await act(async () => { await client.invalidateQueries({ queryKey: ['retail', 'stock'] }); });
    await waitFor(() => expect(levels()).toEqual(['+All 1', 'Low 0', 'Out 1']));
    await new Promise((done) => setTimeout(done, 30));
    // The list, then low and out.
    expect(listStock.mock.calls.length - asked).toBe(3);
  });

  it('puts a word in colour only on an item that is low, finished or below zero', async () => {
    const more = [['p3', '3.000'], ['p4', '0.000'], ['p5', '0.000'], ['p6', '9.000']].map(([id, qty]) => ({ ...rows[0], product_id: id, code: id, description: `Test item ${id}`, qty }) as StockRow);
    low = ['p3'];
    out = ['p2', 'p4'];
    answer([...rows, ...more]);
    show();
    await waitFor(() => expect(levels()).toEqual(['+All 6', 'Low 1', 'Out 2']));
    const said = [...document.querySelectorAll('.stock-row .list-row-end')].map((e) => [e.querySelector('.badge')?.className.replace('badge badge-', '') ?? '', e.querySelector('.badge, .list-row-tag')?.textContent ?? '']);
    // An item the shop never held is not finished: it says None yet, in grey.
    expect(said).toEqual([['', ''], ['danger', 'Below zero'], ['warning', 'Low'], ['danger', 'Out of stock'], ['', 'None yet'], ['', '']]);
  });

  it('shows a seller no buying price, no Change, no value and no counts to approve', async () => {
    answer(rows.map(({ cost_minor: _cost, ...r }) => r));
    show(sales);
    const line = await screen.findByRole('button', { name: /Test cable/ });
    fireEvent.click(line);
    expect(document.querySelector('.ps-list')?.textContent).toContain('Sell UGX 230,000 a roll');
    expect(document.querySelector('.ps-list')?.textContent).not.toMatch(/buy/i);
    expect(screen.queryByRole('button', { name: /^Change: / })).toBeNull();
    openFilter();
    expect(within(sheet()).queryByRole('checkbox', { name: 'Show value' })).toBeNull();
    expect(within(sheet()).queryByRole('button', { name: /Average buying price/ })).toBeNull();
    expect(waitingStocktakes).not.toHaveBeenCalled();
  });

  it('shows a storekeeper the quantity alone, and where it belongs in place of a price', async () => {
    answer(rows.map(({ cost_minor: _cost, sell_minor: _sell, ...r }) => r));
    show({ ...sales, permissions: ['retail.stock.read'] } as Me);
    const line = await screen.findByRole('button', { name: /Test cable/ });
    expect(line.textContent).toContain('4 rolls');
    expect(line.querySelector('.ps-note')?.textContent).toBe('Test Cables');
    expect(document.querySelector('.ps-list')?.textContent).not.toMatch(/buy|sell|UGX/i);
  });
});

describe('every shop, on a phone', () => {
  it('shows value from the sheet, for the owner, under each line', async () => {
    show(admin, ALL_BRANCHES);
    await screen.findByRole('button', { name: /Test cable/ });
    openFilter();
    fireEvent.click(within(sheet()).getByRole('checkbox', { name: 'Show value' }));
    await waitFor(() => expect(document.querySelector('.ps-line')?.textContent).toContain('worth UGX 4,000, cost UGX 3,200'));
    expect(filterName()).toBe('Filter');
  });

  it('says stock in closed shops is left out, and brings it in by the chip', async () => {
    closed = 2;
    show(admin, ALL_BRANCHES);
    await waitFor(() => expect(chips()).toEqual(['2 closed shops hidden']));
    fireEvent.click(chip(/closed shops hidden/));
    await waitFor(() => expect(lastList(listStockAllBranches).includeClosed).toBe(true));
    expect(chips()).toEqual(['+With closed shops']);
  });

  it('names over the headings the shop the figures are of', async () => {
    const { unmount } = show(admin, ALL_BRANCHES);
    expect(document.querySelector('.lh-where')?.textContent).toBe('All shops');
    unmount();
    show();
    expect(document.querySelector('.lh-where')?.textContent).toBe('Test Branch A (BR1)');
    // A grouped list opened into one shop is that shop's, whatever the picker says.
    expect(openedAt(new Map([['/branch:s1', 'Test Shop One'], ['/branch:s1/category:c1', 'Test Cables']]), 'branch')).toBe('Test Shop One');
    expect(openedAt(new Map([['/category:c1', 'Test Cables']]), 'branch')).toBeUndefined();
    expect(openedAt(new Map([['/branch:\u0000all', 'All shops']]), 'branch')).toBeUndefined();
  });
});

describe('counts waiting for the owner', () => {
  it('are one row over the search that opens them in place', async () => {
    waitingStocktakes.mockResolvedValue([{ id: 'w1', branch_id: hq, branch_name: 'Test Branch A', counted_by_name: 'Test Person 01', created_at: '2026-12-20T08:00:00Z', lines_total: 4, lines_differ: 1 }]);
    show();
    const row = await screen.findByRole('button', { name: 'Counts waiting for you (1)' });
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Test Person 01')).toBeNull();
    fireEvent.click(row);
    expect(screen.getByRole('button', { name: 'Open the count by Test Person 01' })).toBeTruthy();
    expect(row.compareDocumentPosition(screen.getByRole('searchbox')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
