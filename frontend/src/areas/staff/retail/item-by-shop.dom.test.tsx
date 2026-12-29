// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AllBranchesStock } from '../../../api/retail';
import type { ItemByShop, Margins } from '../../../api/retail-analytics';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// Shops as columns (issue #1275, ADR-197): each item a row, each shop a column and the Total last, every figure or one; a
// figure the server left out (no retail.profit.read) is never shown; a total over every item has money only and the net
// profit of ADR-194; the phone card opens its shops; Margins shows Less damage and use; My stock, All branches, says what each
// shop's stock is worth with Show value, only to a person who may see buying prices. Every name, id and figure is invented.

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const { ItemByShopList, ItemByShopReport, ItemByShopTable, cellLines } = await import('./item-by-shop');
const { retailAnalytics } = await import('../../../api/retail-analytics');
const { RetailError } = await import('../../../api/retail');
const { MarginsView } = await import('./margins');
const { AllBranchesTable, StockLines } = await import('./stock');

const SHOP_A = '00000000-0000-4000-8000-0000000000b1';
const SHOP_B = '00000000-0000-4000-8000-0000000000b2';

let phone = false;
beforeEach(() => {
  phone = false;
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: phone && media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function show(ui: ReactElement) {
  const me = mockMe('admin');
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}>{ui}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const cell = (branch: string | undefined, sales: number, profit: number) => ({
  ...(branch ? { branch_id: branch } : {}),
  qty_sold: '3.000', sales_minor: sales, qty_purchased: '10.000', purchases_minor: 1_000, qty_used_or_spoilt: '1.000',
  used_or_spoilt_cost_minor: 100, gross_profit_minor: profit + 100, profit_after_damage_minor: profit, qty_in_stock: '6.000',
  stock_at_cost_minor: 600, stock_at_price_minor: 900,
});

/** A total over every item, as the server sends it: money only, with the shop's bad debts, expenses and net profit. */
const totalCell = (branch: string | undefined, sales: number, profit: number) => ({
  ...(branch ? { branch_id: branch } : {}),
  sales_minor: sales, purchases_minor: 1_000, used_or_spoilt_cost_minor: 100, gross_profit_minor: profit + 100,
  profit_after_damage_minor: profit, bad_debts_minor: 40, expenses_minor: 30, net_profit_minor: profit - 70,
  stock_at_cost_minor: 600, stock_at_price_minor: 900,
});

const data: ItemByShop = {
  from: '2026-12-01', to: '2026-12-18', top: 50, profit_visible: true, stock_visible: true, items_total: 1,
  branches: [{ id: SHOP_A, code: 'TSA', name: 'Test Shop A', closed: false }, { id: SHOP_B, code: 'TSB', name: 'Test Shop B', closed: true }],
  by_product_branch: [{ id: 'item-1', code: 'TI-01', label: 'Test Item 01', unit: 'piece', shops: [cell(SHOP_A, 450, 50), cell(SHOP_B, 150, 70)], total: cell(undefined, 600, 120) }],
  shop_totals: [totalCell(SHOP_A, 450, 50), totalCell(SHOP_B, 150, 70)],
  total: totalCell(undefined, 600, 120),
};

/** The same report for a person without retail.profit.read or retail.stock.read: the quantity sold and sales only. */
const bare = (c: ReturnType<typeof cell>) => ({ branch_id: c.branch_id, qty_sold: c.qty_sold, sales_minor: c.sales_minor });

describe('item by shop (#1275)', () => {
  it('puts every shop in its own column and the Total last', () => {
    show(<ItemByShopTable data={data} figure="all" />);
    const table = screen.getByTestId('item-by-shop');
    const heads = within(table).getAllByRole('columnheader').map((h) => h.textContent ?? '');
    expect(heads).toHaveLength(4);
    expect(heads[0]).toBe('Item');
    expect(heads[1]).toContain('Test Shop A');
    expect(heads[2]).toContain('Test Shop B');
    expect(heads[2]).toContain('(closed)');
    expect(heads[3]).toBe('Total');
    const row = within(table).getAllByRole('row')[1]!;
    expect(row.textContent).toContain('Test Item 01');
    expect(row.textContent).toContain('Profit after damage');
    expect(row.textContent).toContain('You can sell the stock for');
    expect(screen.getByTestId('item-by-shop-totals').textContent).toContain('Every item');
  });

  it('shows one figure when one is chosen', () => {
    show(<ItemByShopTable data={data} figure="profit" />);
    const cells = within(screen.getAllByRole('row')[1]!).getAllByRole('cell').map((c) => c.textContent ?? '');
    expect(cells[1]).toContain('50');
    expect(cells[1]).not.toContain('Sales');
    expect(cells[3]).toContain('120');
  });

  it('never shows a figure the server left out', () => {
    const lines = cellLines(bare(cell(SHOP_A, 450, 50)), 'piece', 'all').map((l) => l.label);
    expect(lines).toEqual(['Sold', 'Sales']);
    expect(cellLines(bare(cell(SHOP_A, 450, 50)), 'piece', 'profit')).toEqual([]);
    expect(cellLines(bare(cell(SHOP_A, 450, 50)), 'piece', 'purchases')).toEqual([]);
    expect(cellLines(bare(cell(SHOP_A, 450, 50)), 'piece', 'lost')).toEqual([]);
    const full = cellLines(cell(SHOP_A, 450, 50), 'piece', 'all').map((l) => l.label);
    expect(full).toEqual(['Sold', 'Sales', 'Bought in', 'Used or spoilt', 'Gross profit', 'Profit after damage', 'In stock', 'You paid for the stock', 'You can sell the stock for']);
  });

  it('gives a total over every item money only, with the net profit of ADR-194', () => {
    const lines = cellLines(totalCell(SHOP_A, 450, 50), undefined, 'all');
    expect(lines.map((l) => l.label)).toEqual(['Sales', 'Bought in', 'Used or spoilt', 'Gross profit', 'Profit after damage', 'Bad debts', 'Expenses', 'Net profit', 'You paid for the stock', 'You can sell the stock for']);
    // No quantity: pieces, kilograms and litres do not add up.
    expect(lines.find((l) => l.label === 'Bought in')?.text).not.toMatch(/piece/);
    expect(lines.find((l) => l.label === 'Net profit')?.text).toContain('(loss)');
    show(<ItemByShopTable data={data} figure="net" />);
    const totals = within(screen.getByTestId('item-by-shop-totals')).getAllByRole('cell').map((c) => c.textContent ?? '');
    expect(totals[1]).toContain('20');
    expect(totals[1]).not.toContain('Expenses');
    expect(totals[3]).toContain('50');
  });

  it('stays away on a refusal when asked to, so an extra section never shows an error box', async () => {
    vi.spyOn(retailAnalytics, 'itemByShop').mockRejectedValue(new RetailError('You do not have access to this.', 403, 'permission_denied'));
    show(<ItemByShopReport from="2026-12-01" to="2026-12-18" quietOnForbidden />);
    await waitFor(() => expect(retailAnalytics.itemByShop).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId('item-by-shop-report')).toBeNull());
    expect(document.body.textContent).not.toContain('access');
  });

  it('offers no restock or damage figure in the Show picker when the server left them out', async () => {
    const noProfit: ItemByShop = { ...data, profit_visible: false, stock_visible: false, by_product_branch: [{ ...data.by_product_branch![0]!, shops: [bare(cell(SHOP_A, 450, 50)), bare(cell(SHOP_B, 150, 70))], total: bare(cell(undefined, 600, 120)) }], shop_totals: [{ branch_id: SHOP_A, sales_minor: 450 }, { branch_id: SHOP_B, sales_minor: 150 }], total: { sales_minor: 600 } };
    vi.spyOn(retailAnalytics, 'itemByShop').mockResolvedValue(noProfit);
    show(<ItemByShopReport from="2026-12-01" to="2026-12-18" />);
    await screen.findByTestId('item-by-shop');
    const options = Array.from(document.querySelectorAll('#ibs-figure option')).map((o) => o.textContent);
    expect(options).toEqual(['Every figure', 'Quantity sold', 'Sales']);
    expect(document.body.textContent).not.toContain('Bought in');
    expect(document.body.textContent).not.toContain('Used or spoilt');
  });

  it('on a phone shows the total and opens the shops on request', () => {
    phone = true;
    show(<ItemByShopList data={data} figure="sales" />);
    const list = screen.getByTestId('item-by-shop');
    expect(list.textContent).toContain('Total');
    expect(list.textContent).not.toContain('Test Shop A');
    fireEvent.click(screen.getByRole('button', { name: 'Show shops' }));
    expect(list.textContent).toContain('Test Shop A');
    expect(screen.getByRole('button', { name: 'Hide shops' }).getAttribute('aria-expanded')).toBe('true');
  });
});

describe('margins, less damage and use (#1275)', () => {
  const margins: Margins = {
    from: '2026-12-01', to: '2026-12-18', top: 10, target_bp: 2_000,
    totals: { sales_minor: 900, cost_minor: 600, profit_minor: 300, margin_bp: 3_333, damage_and_use_minor: 400, profit_after_damage_minor: -100 },
    by_product: [{ id: 'item-2', code: 'TI-02', label: 'Test Item 02', unit: 'piece', qty: '3.000', sales_minor: 900, cost_minor: 600, profit_minor: 300, margin_bp: 3_333, damage_and_use_minor: 400, profit_after_damage_minor: -100 }],
    by_category: [{ id: 'cat-1', label: 'Test Category', sales_minor: 900, cost_minor: 600, profit_minor: 300, margin_bp: 3_333 }],
    below_target: { items: [], total: 0 },
    price_changes: { items: [], total: 0 },
  };

  it('adds the column to the item table and the lines to the totals, never to a category', () => {
    show(<MarginsView data={margins} />);
    expect(screen.getAllByRole('columnheader', { name: 'Less damage and use' })).toHaveLength(1);
    expect(screen.getAllByRole('columnheader', { name: 'Profit after damage' })).toHaveLength(1);
    // The totals are the rows under the profit, on a laptop too (issue #1512).
    const totals = document.querySelector('.key-figure')?.textContent ?? '';
    expect(totals).toMatch(/Less damage and use\s*UGX 400/);
    expect(totals).toMatch(/Profit after damage.*100.*loss/i);
  });
});

describe('My stock, All branches, Show value (#1275)', () => {
  const stock: AllBranchesStock = {
    branches: [{ id: SHOP_A, code: 'TSA', name: 'Test Shop A', head_office: true, closed: false }, { id: SHOP_B, code: 'TSB', name: 'Test Shop B', head_office: false, closed: false }],
    items: [{
      product_id: 'item-3', code: 'TI-03', description: 'Test Item 03', category: 'Test Category', unit: 'piece', total_qty: '5.000', negative: true,
      sell_minor: 300, cost_minor: 200, balances: [{ branch_id: SHOP_A, qty: '7.000', negative: false }, { branch_id: SHOP_B, qty: '-2.000', negative: true }],
    }],
    closed_branches: 0,
  };

  it('says what each shop holds at the selling price and, for a reader of costs, at cost; nothing below zero', () => {
    show(<AllBranchesTable data={stock} showCost showValue flat />);
    const cells = within(screen.getAllByRole('row')[1]!).getAllByRole('cell').map((c) => c.textContent ?? '');
    // Total, then Test Shop A, then Test Shop B: the Total adds up the shops' worth, a shop below zero counting nothing.
    expect(cells[1]).toContain('worth');
    expect(cells[1]).toContain('2,100');
    expect(cells[2]).toContain('2,100');
    expect(cells[2]).toContain('cost');
    expect(cells[2]).toContain('1,400');
    expect(cells[3]).not.toContain('worth');
  });

  // Issue #1395: a phone says the same under the line and beside each shop.
  it('says it on a phone too, under the line and beside each shop', () => {
    show(<StockLines data={stock} showCost showValue />);
    const line = screen.getByRole('button', { name: /Test Item 03/ });
    expect(line.textContent).toContain('worth UGX 2,100, cost UGX 1,400');
    fireEvent.click(line);
    const shops = screen.getAllByRole('listitem').filter((li) => li.closest('.ps-shops')).map((li) => li.textContent ?? '');
    expect(shops[0]).toContain('worth UGX 2,100, cost UGX 1,400');
    expect(shops[1]).not.toContain('worth');
  });

  it('shows no value until asked', () => {
    show(<AllBranchesTable data={stock} showCost flat />);
    expect(document.body.textContent).not.toContain('worth');
  });

  it('never shows a seller what the stock is worth, though the seller has prices (ADR-055)', () => {
    // A seller with retail.stock.read and no retail.profit.read: prices to sell with, no cost, and Show value asked for.
    const seller: AllBranchesStock = { ...stock, items: stock.items.map(({ cost_minor: _cost, ...r }) => r) };
    show(<AllBranchesTable data={seller} showCost={false} showValue flat />);
    expect(document.body.textContent).toContain('300');
    expect(document.body.textContent).not.toContain('worth');
    expect(document.body.textContent).not.toContain('2,100');
    cleanup();
    phone = true;
    show(<StockLines data={seller} showCost={false} showValue />);
    fireEvent.click(screen.getByRole('button', { name: /Test Item 03/ }));
    expect(document.body.textContent).not.toContain('worth');
  });
});
