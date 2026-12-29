// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { ItemStock } from '../../../api/item-page';
import { retail, type AllBranchesStock, type StockRow, type StockSummaryGroup, type Valuation } from '../../../api/retail';
import { createMockRetail, mockMe, setMockProfitAccess } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { pickItem } from '../../../test-utils/item-picker';
import { StaffContext } from '../context';
import { ItemPageView, movementsKey } from './item-page';
import { writeView } from './list-chain-state';
import { canSeeCost, canSeeProfit, canUse, forForm } from './permissions';
import { ValuationTable } from './profit';
import { blindLineFor, orderLineFor } from './purchasing-state';
import { RestockForm } from './restock';
import { AllBranchesTable, StockPage, StockTable } from './stock';
import { WorthLines } from './stock-worth';

// Issue #1652 (ADR-247): buying prices without profit. A person given them on top of Sales person or Supervisor sees the buying
// price of an item and what the stock cost, never what it is worth at the selling price nor any profit, and changes nothing.
// Fabricated names and amounts.

vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn(),
  Link: ({ children, 'aria-label': label }: { children: ReactNode; 'aria-label'?: string }) => <a href="/item" aria-label={label}>{children}</a>,
}));
configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

const sales = mockMe('sales');
const admin = mockMe('admin');
const withCosts = { ...sales, permissions: [...(sales.permissions ?? []), 'retail.cost.read'] } as Me;
const hq = admin.branches?.[0]?.id ?? '';

const rows: StockRow[] = [{ product_id: 'p1', code: 'TE-1', description: 'Test extension cable', category: 'Extensions', unit: 'piece', qty: '8.000', negative: false, sell_minor: 8000, cost_minor: 6000 }];
const every: AllBranchesStock = {
  branches: [{ id: 's1', code: 'TS1', name: 'Test Shop One' }], closed_branches: 0,
  items: [{ product_id: 'p1', code: 'TE-1', description: 'Test extension cable', category: 'Extensions', unit: 'piece', total_qty: '3.000', sell_minor: 8000, cost_minor: 6000, balances: [{ branch_id: 's1', qty: '3.000' }] }],
};

function show(node: ReactNode, me: Me, branch: string = hq, client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })) {
  return render(<QueryClientProvider client={client}><StaffContext.Provider value={{ me, branch }}>{node}</StaffContext.Provider></QueryClientProvider>);
}

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); vi.stubGlobal('scrollTo', () => undefined); });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setMockProfitAccess(true);
});

describe('who sees buying prices', () => {
  it('needs the permission and a role that sees selling prices; the profit permission still shows them', () => {
    expect(canSeeCost(sales)).toBe(false);
    expect(canSeeCost(withCosts)).toBe(true);
    expect(canSeeProfit(withCosts)).toBe(false);
    expect(canSeeCost({ permissions: ['retail.profit.read'] })).toBe(true);
    expect(canSeeCost({ permissions: ['retail.sale.all_sellers', 'retail.cost.read'] })).toBe(true);
    // A storekeeper sees no prices at all (ADR-055), so the permission alone shows nothing.
    expect(canSeeCost({ permissions: ['retail.stock.read', 'retail.stock.transfer', 'retail.cost.read'] })).toBe(false);
  });

  it('opens Stock value and no other screen', () => {
    expect(canUse(sales, 'valuation')).toBe(false);
    expect(canUse(withCosts, 'valuation')).toBe(true);
    for (const screenName of ['profit', 'margins', 'evaluation', 'pricesToCheck', 'quickAdd', 'importer', 'products', 'restock', 'eveningReport', 'cashWhy'] as const) expect(canUse(withCosts, screenName), screenName).toBe(false);
  });
});

describe('the forms that buy stock (ADR-247 decision 7)', () => {
  it('fill in what they do without the right, and keep the last price paid for a reader of profit', () => {
    const plain = { id: 'p1', code: 'TE-1', description: 'Test extension cable', unit: 'piece', sell_minor: 8000 };
    const sent = { ...plain, cost_minor: 6000 };
    expect(orderLineFor(forForm(sent, withCosts), false)).toEqual(orderLineFor(plain, false));
    expect(blindLineFor(forForm(sent, withCosts), false, 'k')).toEqual(blindLineFor(plain, false, 'k'));
    expect(orderLineFor(forForm(sent, admin), false).cost).toBe('6000');
  });
});

describe('My stock with buying prices and no profit', () => {
  it('has the buying price column for them, and none for a sales person without the tick', async () => {
    vi.spyOn(retail, 'listStock').mockResolvedValue(rows);
    const { unmount } = show(<StockPage />, withCosts);
    expect(await screen.findByRole('columnheader', { name: 'Average buying price' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: 'UGX 6,000' })).toBeTruthy();
    unmount();
    show(<StockPage />, sales);
    expect(await screen.findByRole('columnheader', { name: 'Selling price' })).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: 'Average buying price' })).toBeNull();
  });

  it('says with Show value what the stock cost, never what it is worth', async () => {
    vi.spyOn(retail, 'listStockAllBranches').mockResolvedValue(every);
    show(<StockPage />, withCosts, ALL_BRANCHES);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Show value' }));
    await waitFor(() => expect(document.body.textContent).toContain('cost UGX 18,000'));
    // The heading of a category still adds up the selling prices anybody here reads, as it does without the tick.
    expect(document.body.textContent).not.toContain('worth UGX 24,000, cost');
  });

  it('keeps both figures for a reader of profit', () => {
    show(<AllBranchesTable data={every} showCost showValue flat />, admin);
    expect(document.body.textContent).toContain('worth UGX 24,000, cost UGX 18,000');
    cleanup();
    show(<StockTable rows={rows} showCost />, admin);
    expect(screen.getByRole('cell', { name: 'UGX 6,000' })).toBeTruthy();
  });

  it('by category shows what was paid alone, under a heading that says so', async () => {
    writeView(withCosts.user_id ?? 'staff', 'stock', 'grouped');
    const paid = { items_count: 2, negative_count: 0, cost_minor: 90000, no_buying_price_count: 0 };
    vi.spyOn(retail, 'stockSummary').mockResolvedValue({ group_by: 'category', levels: ['category'], available_levels: ['category'], currency: 'UGX', items: [{ key: 'c1', label: 'Extensions', ...paid }], total: { key: 'all', label: 'All', ...paid }, closed_branches: 0, inactive_items: 0, has_more: false });
    show(<StockPage />, withCosts);
    const heading = await screen.findByRole('heading', { name: /what you paid for your stock/ });
    expect(heading).toBeTruthy();
    expect(within(await screen.findByRole('list', { name: 'Categories' })).getAllByText(/90,000/).length).toBe(2);
    expect(document.body.textContent).not.toMatch(/sell it for|worth/i);
  });

  it('on a phone the group lines hold one amount, and two for a reader of profit', () => {
    const group = (extra: Partial<StockSummaryGroup>): StockSummaryGroup => ({ key: 'c1', label: 'Extensions', items_count: 1, cost_minor: 90000, ...extra });
    const onHeads = vi.fn();
    const lines = (g: StockSummaryGroup) => <WorthLines label="Categories" groups={[g]} nameOf={() => 'Extensions'} warningsOf={() => []} missing={null} onOpen={() => undefined} onHeads={onHeads} />;
    const { container, unmount } = render(lines(group({})));
    expect(container.querySelectorAll('.ps-figure')).toHaveLength(1);
    expect(container.textContent).not.toMatch(/sells for/i);
    expect(onHeads).toHaveBeenLastCalledWith(expect.objectContaining({ sells: false }));
    unmount();
    expect(render(lines(group({ value_minor: 120000 }))).container.querySelectorAll('.ps-figure')).toHaveLength(2);
  });
});

describe('Stock value with buying prices and no profit', () => {
  const line = { branch_id: hq, product_id: 'p1', description: 'Test extension cable', category: 'Extensions', qty: '8.000', sell_minor: 8000 };
  const base = { as_of: '2026-10-05', currency: 'UGX' };

  it('is the stock at buying price, with no selling value and no profit anywhere', () => {
    const v = { ...base, rows: [{ ...line, cost_minor: 6000, value_at_cost_minor: 48000 }], categories: [{ category_id: 'c1', category: 'Extensions', value_at_cost_minor: 48000 }], value_at_cost_minor: 48000 } as Valuation;
    const { container } = show(<ValuationTable valuation={v} />, withCosts);
    expect(screen.getByText('Stock at buying price')).toBeTruthy();
    expect(screen.getAllByText(/48,000/).length).toBeGreaterThan(1);
    expect(container.textContent).not.toMatch(/profit|selling price/i);
    // A figure that was not sent is never drawn as nothing at all.
    expect(container.textContent).not.toContain('UGX 0');
  });

  it('says so, with no figure, at a shop where the person may not see them', () => {
    const { container } = show(<ValuationTable valuation={{ ...base, rows: [line], categories: [{ category_id: 'c1', category: 'Extensions' }] } as Valuation} />, withCosts);
    expect(screen.getByRole('note').textContent).toBe('You do not see the stock value at this shop.');
    expect(container.textContent).not.toContain('UGX');
  });

  it('gives no false total over shops where only some are theirs', () => {
    const v = { ...base, rows: [{ ...line, value_at_cost_minor: 48000 }, { ...line, branch_id: 'other' }], categories: [] } as Valuation;
    const { container } = show(<ValuationTable valuation={v} />, withCosts);
    expect(screen.getByRole('note').textContent).toMatch(/There is no total/);
    expect(container.textContent).toContain('UGX 48,000');
    expect(container.textContent).not.toContain('UGX 0');
  });
});

describe('the item page with buying prices and no profit', () => {
  const item: ItemStock = { product_id: 'p1', code: 'TE-1', description: 'Test extension cable', unit: 'pc', active: true, total_qty: '8.000', shops: [{ branch_id: hq, name: 'Test Shop One', qty: '8.000', negative: false, avg_cost_minor: 6000 }] };
  function open(me: Me) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(movementsKey('p1', '', '', ''), { pages: [{ items: [] }], pageParams: [''] });
    show(<ItemPageView item={item} productId="p1" />, me, hq, client);
  }

  it('has the price history, read when it is opened, only for them', async () => {
    const read = vi.spyOn(retail, 'priceHistory').mockResolvedValue([{ id: 'h1', at: '2026-10-01T08:00:00Z', source: 'initial', new_sell_minor: 8000, new_cost_minor: 6000, currency: 'UGX' }]);
    open(withCosts);
    expect(read).not.toHaveBeenCalled();
    const history = screen.getByTestId('item-price-history') as HTMLDetailsElement;
    history.open = true;
    fireEvent(history, new Event('toggle'));
    await waitFor(() => expect(history.textContent).toContain('buying price UGX 6,000'));
    cleanup();
    // An administrator has it on Items, and a seller has no buying price to follow.
    for (const me of [admin, sales]) {
      open(me);
      expect(screen.queryByTestId('item-price-history')).toBeNull();
      cleanup();
    }
  });
});

describe('the mock answers as the server does', () => {
  it('sends the cost and no profit when only buying prices are held', async () => {
    setMockProfitAccess(false, true);
    const mock = createMockRetail();
    const valuation = await mock.valuation({ branchId: hq });
    expect(valuation.value_at_cost_minor).toBeGreaterThan(0);
    expect(JSON.stringify(valuation)).not.toMatch(/expected_|profit/);
    expect((await mock.listStock({ branchId: hq }))[0]?.cost_minor).toBeGreaterThan(0);
    const sale = (await mock.listSales({})).items?.[0];
    expect(JSON.stringify(sale)).not.toMatch(/cost|profit/);
    setMockProfitAccess(false);
    expect((await createMockRetail().listStock({ branchId: hq }))[0]?.cost_minor).toBeUndefined();
  });
});

// Issue #1666: Buy stock itself, not only the rule it asks (forForm). The mock sends the last price paid, as the server does to both.
describe('Buy stock for a person with buying prices and no profit', () => {
  const NAME = 'LED bulb 9W screw';
  const buys = (me: Me) => ({ ...me, permissions: [...(me.permissions ?? []), 'retail.purchase.create'], module_capabilities: { retail: [] } }) as Me;
  async function buyingPriceAfterPicking(me: Me) {
    Object.assign(retail, createMockRetail());
    show(<RestockForm />, me);
    await pickItem(NAME);
    return await screen.findByLabelText(/^Buying price/) as HTMLInputElement;
  }

  it('fills in and says no price paid, as without the tick', async () => {
    expect((await buyingPriceAfterPicking(buys(withCosts))).value).toBe('');
    expect(document.body.textContent).not.toMatch(/Last paid|Expected profit|Should sell for/);
    expect((await retail.listProducts({ query: NAME })).find((p) => p.description === NAME)?.cost_minor, 'the price was in hand').toBeGreaterThan(0);
    // The selling price, which the person sees, is filled in.
    expect((screen.getByLabelText(/^Selling price/) as HTMLInputElement).value).not.toBe('');
  });

  it('still fills it in for a person who sees the profit', async () => {
    expect((await buyingPriceAfterPicking(buys(admin))).value).not.toBe('');
  });
});
