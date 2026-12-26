// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { retailAnalytics, type Evaluation } from '../../../api/retail-analytics';
import { mockMe } from '../../../api/retail-mock';
import { router as appRouter } from '../../../app/router';
import { StaffContext } from '../context';
import { EvaluationCards, EvaluationPage, ShopDetail } from './evaluation';
import { otherDays } from '../../../app/ui/days-kit';

// Business evaluation, summary first (issue #1248, ADR-198, FR-RET-131): a card per shop and one for the shops together, Made so
// far before If you sell today's stock; Your shop for a person kept to one shop; the categories and items closed and read only
// when a shop is opened; and every shop for an owner whatever branch the header shows. Every name and figure is made up.

const SHOP_A = '00000000-0000-4000-8000-0000000000a1';
const SHOP_B = '00000000-0000-4000-8000-0000000000a2';
const SHOP_C = '00000000-0000-4000-8000-0000000000a3';
/** The owner's session with retail.profit.read kept to `shops`; the other permissions keep their scope. */
const profitIn = (shops: string[], over: Partial<Me>): Me => {
  const owner = mockMe('admin');
  return { ...owner, ...over, permission_scopes: { ...owner.permission_scopes, 'retail.profit.read': { all_branches: false, branch_ids: shops } } };
};
const nameOf = (id: string | undefined) => (id === SHOP_A ? 'Test Shop A' : id === SHOP_B ? 'Test Shop B' : '');
const stock = (cost: number, price: number) => ({ at_cost_minor: cost, at_price_minor: price, expected_profit_minor: price - cost, over_cost_bp: Math.round(((price - cost) * 10000) / cost) });
const figures = (profit: number, today: number, daily: number, cost: number, price: number) => ({
  period: { sales_minor: profit * 3, profit_minor: profit },
  today: { sales_minor: today * 3, profit_minor: today },
  stock: stock(cost, price),
  run_rate: { sales_minor: 0, profit_minor: 0, avg_daily_sales_minor: daily * 3, avg_daily_profit_minor: daily, days_of_stock_capped: false },
});

const twoShops: Evaluation = {
  from: '2026-12-01', to: '2026-12-18', currency: 'UGX', top: 1, run_rate_days: 30, note: 'An estimate.',
  total: figures(900_000, 70_000, 40_000, 3_000_000, 5_000_000),
  branches: [{ branch_id: SHOP_A, ...figures(600_000, 50_000, 30_000, 2_000_000, 3_300_000) }, { branch_id: SHOP_B, ...figures(300_000, 20_000, 10_000, 1_000_000, 1_700_000) }],
};
const oneShop: Evaluation = { ...twoShops, total: twoShops.branches?.[0], branches: [twoShops.branches?.[0] ?? {}] };

const detail: Evaluation = {
  ...twoShops, top: 10,
  branches: [{
    branch_id: SHOP_A, ...figures(600_000, 50_000, 30_000, 2_000_000, 3_300_000),
    categories: [{
      category_id: 'c1', category: 'Test Lamps', period: { sales_minor: 30_000, profit_minor: 10_000 }, stock: stock(20_000, 30_000), products_total: 1,
      products: [{ product_id: 'p1', code: 'TST-1', description: 'Test Lamp 01', unit: 'piece', qty_on_hand: '2.000', period: { sales_minor: 30_000, profit_minor: 10_000 }, stock: stock(20_000, 30_000) }],
    }],
  }],
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function show(ui: ReactElement, me: Me = mockMe('admin'), branch: string | null = SHOP_A) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff'] }) });
  render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me, branch }}>{ui}</StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>,
  );
}

const cards = () => screen.getAllByTestId('ev-card');

describe('the summary cards of Business evaluation (issue #1248)', () => {
  it('shows one card per shop and then All shops together, each with three stock figures', () => {
    show(<EvaluationCards data={twoShops} nameOf={nameOf} scoped={false} />);
    expect(cards().map((c) => c.querySelector('h2')?.textContent)).toEqual(['Test Shop A', 'Test Shop B', 'All shops together']);
    const all = within(cards()[2]!);
    expect(all.getByText('UGX 3,000,000')).toBeTruthy();
    expect(all.getByText('UGX 5,000,000')).toBeTruthy();
    expect(all.getByText('UGX 2,000,000')).toBeTruthy();
    expect(all.getByText('66.67% over cost')).toBeTruthy();
  });

  it('puts Made so far first and largest, with its period in words, today and a day over the last 30 days', () => {
    show(<EvaluationCards data={twoShops} nameOf={nameOf} scoped={false} />);
    const card = cards()[0]!;
    const text = card.textContent ?? '';
    expect(text.indexOf('Made so far')).toBeLessThan(text.indexOf("If you sell today's stock"));
    expect(within(card).getByText('1 Dec to 18 Dec 2026')).toBeTruthy();
    expect(card.querySelector('.ev-hero')?.textContent).toBe('UGX 600,000');
    expect(within(card).getByText('UGX 50,000')).toBeTruthy();
    expect(within(card).getByText('UGX 30,000')).toBeTruthy();
  });

  it('says a loss in words, not by colour alone', () => {
    show(<EvaluationCards data={{ ...twoShops, branches: [{ branch_id: SHOP_A, ...figures(-5_000, 0, 0, 1_000, 2_000) }] }} nameOf={nameOf} scoped={false} />);
    expect(cards()[0]?.querySelector('.ev-hero')?.textContent).toBe('-UGX 5,000 (loss)');
  });

  it('labels the one card of a person kept to one shop Your shop, never All shops together', () => {
    show(<EvaluationCards data={oneShop} nameOf={nameOf} scoped />);
    expect(cards()).toHaveLength(1);
    expect(cards()[0]?.querySelector('h2')?.textContent).toBe('Your shop');
    expect(within(cards()[0]!).getByText('Test Shop A')).toBeTruthy();
    expect(screen.queryByText('All shops together')).toBeNull();
  });

  it('gives a business of one shop one card with the shop name, not the same card twice', () => {
    show(<EvaluationCards data={oneShop} nameOf={nameOf} scoped={false} />);
    expect(cards()).toHaveLength(1);
    expect(cards()[0]?.querySelector('h2')?.textContent).toBe('Test Shop A');
    expect(screen.queryByText('All shops together')).toBeNull();
  });

  it('closes the list of a person kept to several shops with Your shops together', () => {
    show(<EvaluationCards data={twoShops} nameOf={nameOf} scoped />);
    expect(cards().at(-1)?.querySelector('h2')?.textContent).toBe('Your shops together');
    expect(screen.queryByText('All shops together')).toBeNull();
  });
});

describe('the detail under the cards (issue #1248)', () => {
  it('stays closed and unread until the shop is opened, then a category opens on its own', async () => {
    const read = vi.spyOn(retailAnalytics, 'evaluation').mockResolvedValue(detail);
    show(<ShopDetail branchId={SHOP_A} name="Test Shop A" from="2026-12-01" to="2026-12-18" top={10} atPrice={3_300_000} />);
    const shop = screen.getByRole('button', { name: /Test Shop A/ });
    expect(shop.getAttribute('aria-expanded')).toBe('false');
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(shop);
    expect(shop.getAttribute('aria-expanded')).toBe('true');
    expect(read).toHaveBeenCalledWith({ branchId: SHOP_A, from: '2026-12-01', to: '2026-12-18', top: 10 });
    const category = await screen.findByRole('button', { name: /Test Lamps/ });
    expect(screen.queryByText('Test Lamp 01')).toBeNull();
    fireEvent.click(category);
    expect(category.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Test Lamp 01')).toBeTruthy();
  });
});

const noProfit = { group: 'year', to: '2026-12-18', currency: 'UGX', periods: [], statement: { figures: {}, expense_categories: [], other_expenses_minor: 0, still_owed_minor: 0 } };

describe('the page (issue #1248)', () => {
  it('reads every shop for an owner, light and without a branch, whatever branch the header shows', async () => {
    vi.spyOn(retailAnalytics, 'profitDrill').mockResolvedValue(noProfit);
    const read = vi.spyOn(retailAnalytics, 'evaluation').mockResolvedValue(twoShops);
    const me: Me = { ...mockMe('admin'), all_branches: true, branches: [{ id: SHOP_A, name: 'Test Shop A' }, { id: SHOP_B, name: 'Test Shop B' }] };
    show(<EvaluationPage />, me, SHOP_B);
    await waitFor(() => expect(cards()).toHaveLength(3));
    expect(read).toHaveBeenCalledTimes(1);
    const args = read.mock.calls[0]?.[0];
    expect(args?.branchId).toBeUndefined();
    expect(args?.detail).toBe(false);
    expect(screen.getByText('All shops together')).toBeTruthy();
    // The shops' detail is listed closed under the cards.
    expect(screen.getByRole('button', { name: /Test Shop B/ }).getAttribute('aria-expanded')).toBe('false');
  });

  it('stops days over 366 long in the sheet, before it is read', async () => {
    const read = vi.spyOn(retailAnalytics, 'evaluation').mockResolvedValue(twoShops);
    show(<EvaluationPage />);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    const sheet = otherDays();
    fireEvent.change(within(sheet).getByLabelText('From'), { target: { value: '2024-01-01' } });
    fireEvent.change(within(sheet).getByLabelText('To'), { target: { value: '2025-06-30' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Show these days' }));
    expect(within(sheet).getByText('Choose at most 366 days.')).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('shows a person kept to one shop Your shop', async () => {
    vi.spyOn(retailAnalytics, 'profitDrill').mockResolvedValue(noProfit);
    vi.spyOn(retailAnalytics, 'evaluation').mockResolvedValue(oneShop);
    show(<EvaluationPage />, profitIn([SHOP_A], { all_branches: false, branches: [{ id: SHOP_A, name: 'Test Shop A' }] }), SHOP_A);
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(screen.getByRole('heading', { name: 'Your shop' })).toBeTruthy();
  });

  // Issue #1255: each card's See it by year, month and day opens the profit drill under the cards on that card's shop, the
  // together card on all of them; the shop is in the address.
  it('opens the profit drill on the shop of the card tapped, and on every shop from the together card', async () => {
    window.history.replaceState(null, '', '/staff/retail/evaluation');
    vi.spyOn(retailAnalytics, 'evaluation').mockResolvedValue(twoShops);
    const drill = vi.spyOn(retailAnalytics, 'profitDrill').mockResolvedValue(noProfit);
    const me: Me = { ...mockMe('admin'), all_branches: true, branches: [{ id: SHOP_A, name: 'Test Shop A' }, { id: SHOP_B, name: 'Test Shop B' }] };
    show(<EvaluationPage />, me, SHOP_A);
    await waitFor(() => expect(cards()).toHaveLength(3));
    await waitFor(() => expect(drill).toHaveBeenCalledWith({ branchId: undefined, group: 'year', from: undefined, to: undefined }));
    expect(screen.getByRole('heading', { name: 'Made so far, All shops together' })).toBeTruthy();
    fireEvent.click(within(cards()[1]!).getByRole('button', { name: 'See it by year, month and day' }));
    await waitFor(() => expect(drill).toHaveBeenCalledWith({ branchId: SHOP_B, group: 'year', from: undefined, to: undefined }));
    expect(new URLSearchParams(window.location.search).get('shop')).toBe(SHOP_B);
    fireEvent.click(within(cards()[2]!).getByRole('button', { name: 'See it by year, month and day' }));
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('shop') ?? '').toBe(''));
    expect(screen.getByRole('heading', { name: 'Made so far, All shops together' })).toBeTruthy();
  });

  // A Supervisor may choose All branches for sales and stock yet read profit in some shops only; the server keeps the report to
  // the profit scope, so the page must not call those shops All shops together (ADR-198 decision 2).
  it('never says All to a person who may choose All branches but reads profit in some shops only', async () => {
    vi.spyOn(retailAnalytics, 'evaluation').mockResolvedValue(twoShops);
    show(<EvaluationPage />, profitIn([SHOP_A, SHOP_B], { all_branches: true, branches: [{ id: SHOP_A, name: 'Test Shop A' }, { id: SHOP_B, name: 'Test Shop B' }, { id: SHOP_C, name: 'Test Shop C' }] }), SHOP_A);
    await waitFor(() => expect(cards()).toHaveLength(3));
    expect(cards().at(-1)?.querySelector('h2')?.textContent).toBe('Your shops together');
    expect(screen.queryByText('All shops together')).toBeNull();
  });

  it('says Your shop to a person who may choose All branches but reads profit in one shop only', async () => {
    vi.spyOn(retailAnalytics, 'evaluation').mockResolvedValue(oneShop);
    show(<EvaluationPage />, profitIn([SHOP_A], { all_branches: true, branches: [{ id: SHOP_A, name: 'Test Shop A' }, { id: SHOP_B, name: 'Test Shop B' }] }), SHOP_A);
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(screen.getByRole('heading', { name: 'Your shop' })).toBeTruthy();
    expect(screen.queryByText('All shops together')).toBeNull();
  });

  // Issues #1248 and #1255 together: the profit drill under the cards names what the cards name, so a profit reader kept to some
  // shops never sees All there either, and the owner of a business of one shop sees that shop's name.
  it('names the profit drill as the cards do: Your shops together for a scoped reader, the shop for a business of one shop', async () => {
    vi.spyOn(retailAnalytics, 'profitDrill').mockResolvedValue(noProfit);
    const evaluation = vi.spyOn(retailAnalytics, 'evaluation').mockResolvedValue(twoShops);
    show(<EvaluationPage />, profitIn([SHOP_A, SHOP_B], { all_branches: true, branches: [{ id: SHOP_A, name: 'Test Shop A' }, { id: SHOP_B, name: 'Test Shop B' }, { id: SHOP_C, name: 'Test Shop C' }] }), SHOP_A);
    expect(await screen.findByRole('heading', { name: 'Made so far, Your shops together' })).toBeTruthy();
    cleanup();
    evaluation.mockResolvedValue(oneShop);
    show(<EvaluationPage />, { ...mockMe('admin'), all_branches: true, branches: [{ id: SHOP_A, name: 'Test Shop A' }] }, SHOP_A);
    expect(await screen.findByRole('heading', { name: 'Made so far, Test Shop A' })).toBeTruthy();
    expect(screen.queryByText('All shops together')).toBeNull();
  });

  // Issue #1582 (ADR-041 amendment): a closed shop that sold in the days keeps its card, named by the answer; its stock is in no
  // figure, its card says so, and the together card says which shops its stock covers.
  it('names a closed shop from the answer, says its stock is not counted, and says what the stock of all shops covers', async () => {
    const [a, b] = twoShops.branches ?? [];
    vi.spyOn(retailAnalytics, 'evaluation').mockResolvedValue({
      ...twoShops,
      covers: { count: 2, of: 2, every: true, open_only: false, branch_closed: false, people: 'everyone' },
      stock_covers: { count: 1, of: 1, every: true, open_only: true, branch_closed: false, people: 'everyone' },
      branches: [a ?? {}, { ...b, branch_name: 'Test Old Shop', branch_code: 'OLD', closed: true, stock: { at_cost_minor: 0, at_price_minor: 0, expected_profit_minor: 0 } }],
    });
    show(<EvaluationPage />, { ...mockMe('admin'), all_branches: true, branches: [{ id: SHOP_A, name: 'Test Shop A' }] }, SHOP_A);
    await waitFor(() => expect(cards()).toHaveLength(3));
    expect(cards().map((c) => c.querySelector('h2')?.textContent)).toEqual(['Test Shop A', 'Test Old Shop (OLD) (closed)', 'All shops together']);
    const old = within(cards()[1]!);
    expect(old.getByText('This shop is closed, so its stock is not counted.')).toBeTruthy();
    expect(old.queryByText('Expected profit')).toBeNull();
    expect(old.getByText('UGX 300,000')).toBeTruthy();
    expect(within(cards()[2]!).getByText('All open shops, as of today')).toBeTruthy();
    expect(within(cards()[0]!).queryByText(/as of today/)).toBeNull();
    expect(screen.getByRole('button', { name: /Test Old Shop.*stock not counted/ })).toBeTruthy();
  });
});
