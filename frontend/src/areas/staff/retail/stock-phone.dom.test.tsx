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

const last = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)?.[0] as Record<string, unknown>;
const chips = () => within(screen.getByRole('group', { name: 'Filters' })).getAllByRole('button').map((b) => `${b.getAttribute('aria-pressed') === 'true' ? '+' : ''}${b.textContent}`);
const chip = (name: RegExp) => within(screen.getByRole('group', { name: 'Filters' })).getByRole('button', { name });
const openFilter = () => fireEvent.click(screen.getByRole('button', { name: /^Filter/ }));
const sheet = () => screen.getByRole('dialog', { name: 'Filter' });
/** The page behind an open sheet is hidden from a screen reader, so what is on it is read off the document. */
const filterName = () => document.querySelector('.lh-filter')?.getAttribute('aria-label');

beforeEach(() => {
  localStorage.clear();
  closed = 0;
  listStock.mockResolvedValue(rows);
  listStockAllBranches.mockImplementation(() => Promise.resolve(everywhere()));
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
  it('has one search that counts the items, and the two filters used most', async () => {
    show();
    const box = screen.getByRole('searchbox', { name: 'Search by name, code, barcode or category' });
    await waitFor(() => expect(box.getAttribute('placeholder')).toBe('Search 2 items'));
    expect(screen.getAllByRole('searchbox')).toHaveLength(1);
    expect(chips()).toEqual(['Low stock', 'Out of stock']);
    expect(screen.getByRole('button', { name: 'Filter' })).toBeTruthy();
    // The checkboxes, the switches and the category row wait in the sheet.
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    // The title is for a screen reader; the tab names the screen for everyone else.
    expect(screen.getByRole('heading', { level: 1, name: 'Stock' }).className).toBe('visually-hidden');
  });

  it('says offline that a shop never loaded is not on this phone, also with a category remembered', async () => {
    localStorage.setItem('bms.findChip.stock', 'c1');
    onlineManager.setOnline(false);
    show();
    expect(await screen.findByText('This list is not on this phone yet. It shows when you are online.')).toBeTruthy();
  });

  it('turns Low stock on and off by its chip, and says on Filter that one is on', async () => {
    show();
    fireEvent.click(chip(/^Low stock/));
    await waitFor(() => expect(last(listStock).level).toBe('low'));
    expect(chips()).toEqual(['+Low stock', 'Out of stock']);
    expect(filterName()).toBe('Filter, 1 on');
    fireEvent.click(chip(/^Out of stock/));
    await waitFor(() => expect(last(listStock).level).toBe('out'));
    expect(chips()).toEqual(['Low stock', '+Out of stock']);
    fireEvent.click(chip(/^Out of stock/));
    await waitFor(() => expect(last(listStock).level).toBeUndefined());
    expect(filterName()).toBe('Filter');
  });

  it('keeps every filter in the sheet, each one that is on a chip that takes it off', async () => {
    show();
    await screen.findByText('Test bulb 9W');
    openFilter();
    fireEvent.click(await within(sheet()).findByRole('button', { name: /^Test Cables/ }));
    fireEvent.click(within(sheet()).getByRole('checkbox', { name: 'Show only negative stock' }));
    fireEvent.click(within(sheet()).getByRole('checkbox', { name: 'Show inactive items' }));
    await waitFor(() => expect(last(listStock)).toMatchObject({ categoryId: 'c1', negativeOnly: true, includeInactive: true }));
    expect(filterName()).toBe('Filter, 3 on');
    fireEvent.click(await within(sheet()).findByRole('button', { name: 'Show 2 items' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(chips()).toEqual(['+Test Cables 2', '+Negative only', '+With inactive', 'Low stock', 'Out of stock']);
    fireEvent.click(chip(/^Test Cables/));
    fireEvent.click(chip(/^Negative only/));
    fireEvent.click(chip(/^With inactive/));
    await waitFor(() => expect(last(listStock)).toMatchObject({ categoryId: '', negativeOnly: false, includeInactive: false }));
    expect(chips()).toEqual(['Low stock', 'Out of stock']);
  });

  it('clears them all at once from the sheet', async () => {
    show();
    fireEvent.click(chip(/^Low stock/));
    openFilter();
    fireEvent.click(within(sheet()).getByRole('checkbox', { name: 'Show only negative stock' }));
    fireEvent.click(within(sheet()).getByRole('button', { name: 'Clear all' }));
    await waitFor(() => expect(filterName()).toBe('Filter'));
    expect(within(sheet()).queryByRole('button', { name: 'Clear all' })).toBeNull();
    expect(last(listStock)).toMatchObject({ negativeOnly: false });
  });

  it('gives the focus back to Filter when the sheet closes', async () => {
    show();
    const filter = screen.getByRole('button', { name: 'Filter' });
    filter.focus();
    fireEvent.click(filter);
    fireEvent.click(within(sheet()).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(document.activeElement).toBe(filter));
  });

  // Grouped changes how the list is seen, not what is in it (review of #1400).
  it('groups the list from the sheet, not counted as a filter, and Clear all leaves it', async () => {
    show();
    openFilter();
    fireEvent.click(within(sheet()).getByRole('radio', { name: 'Grouped' }));
    fireEvent.click(within(sheet()).getByRole('button', { name: 'Show the list' }));
    await waitFor(() => expect(stockSummary).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(chips()).toEqual(['Low stock', 'Out of stock']);
    expect(filterName()).toBe('Filter');
    // Group by stands at the end of the chips, not in a row of its own.
    expect(document.querySelector('.lh-chips [data-tour="list-group-by"]')).not.toBeNull();
    fireEvent.click(chip(/^Low stock/));
    openFilter();
    fireEvent.click(within(sheet()).getByRole('button', { name: 'Clear all' }));
    expect(within(sheet()).getByRole('radio', { name: 'Grouped' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(sheet()).getByRole('radio', { name: 'Flat list' }));
    fireEvent.click(within(sheet()).getByRole('button', { name: /^Show/ }));
    expect(await screen.findByText('Test bulb 9W')).toBeTruthy();
  });

  it('counts on the category chip the lines shown, not the whole category', async () => {
    show();
    await screen.findByText('Test bulb 9W');
    openFilter();
    listStock.mockResolvedValue(rows.slice(0, 1));
    fireEvent.click(await within(sheet()).findByRole('button', { name: /^Test Cables/ }));
    fireEvent.click(await within(sheet()).findByRole('button', { name: 'Show 1 item' }));
    await waitFor(() => expect(chips()[0]).toBe('+Test Cables 1'));
  });

  it('goes to the top of the list and says how many items are left once a filter is chosen', async () => {
    show();
    await screen.findByText('Test bulb 9W');
    const top = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    listStock.mockResolvedValue(rows.slice(0, 1));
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
    let answer: (r: StockRow[]) => void = () => undefined;
    listStock.mockImplementation(() => new Promise((done) => { answer = done; }));
    rerender(at(admin.branches?.[1]?.id ?? ''));
    expect(screen.queryByText('Test bulb 9W')).toBeNull();
    expect(document.querySelector('.lh-where')?.textContent).toBe('Test Branch B (BR2)');
    expect(screen.getByText('Loading stock')).toBeTruthy();
    await act(async () => answer(rows.slice(0, 1)));
    expect(await screen.findByText('Test cable 2.5mm')).toBeTruthy();
  });

  it('says how many items a search found', async () => {
    show();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'cable' } });
    expect(await screen.findByText('2 found')).toBeTruthy();
  });
});

describe('the lines of My stock on a phone', () => {
  it('opens a line onto its category, its item and Correct, for someone who may correct', async () => {
    show();
    const line = await screen.findByRole('button', { name: /Test bulb 9W/ });
    expect(line.textContent).toContain('Stock is below zero');
    expect(line.textContent).toContain('UGX 4,000');
    fireEvent.click(line);
    const item = line.closest('li') as HTMLElement;
    expect(within(item).getByText('Test Lighting')).toBeTruthy();
    expect(within(item).getByRole('link', { name: 'Open Test bulb 9W' }).getAttribute('href')).toBe('/staff/retail/items/p2');
    expect(within(item).getByRole('button', { name: 'Correct Test bulb 9W' })).toBeTruthy();
  });

  it('shows a seller no buying price, no Correct, no value and no counts to approve', async () => {
    listStock.mockResolvedValue(rows.map(({ cost_minor: _cost, ...r }) => r));
    show(sales);
    const line = await screen.findByRole('button', { name: /Test cable/ });
    fireEvent.click(line);
    expect(document.querySelector('.lh-heads')?.textContent).not.toContain('Buying price');
    expect(document.querySelector('.ps-list')?.textContent).not.toContain('Buying price');
    expect(screen.queryByRole('button', { name: /^Correct/ })).toBeNull();
    openFilter();
    expect(within(sheet()).queryByRole('checkbox', { name: 'Show value' })).toBeNull();
    expect(within(sheet()).queryByRole('button', { name: /Average buying price/ })).toBeNull();
    expect(waitingStocktakes).not.toHaveBeenCalled();
  });

  it('shows a storekeeper the quantity alone, with no empty price column', async () => {
    listStock.mockResolvedValue(rows.map(({ cost_minor: _cost, sell_minor: _sell, ...r }) => r));
    show({ ...sales, permissions: ['retail.stock.read'] } as Me);
    await screen.findByRole('button', { name: /Test cable/ });
    expect([...document.querySelectorAll('.lh-heads .ps-headings > span')].map((h) => h.textContent)).toEqual(['In stock']);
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
    await waitFor(() => expect(chips()).toEqual(['Low stock', 'Out of stock', '2 closed shops hidden']));
    fireEvent.click(chip(/closed shops hidden/));
    await waitFor(() => expect(last(listStockAllBranches).includeClosed).toBe(true));
    expect(chips()).toEqual(['+With closed shops', 'Low stock', 'Out of stock']);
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
