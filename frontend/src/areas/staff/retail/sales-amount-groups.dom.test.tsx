// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Sale, SalesSummary, SalesSummaryGroup, SalesSummaryQuery } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';
import { chainUser, writeChain } from './sales-chain-state';
import { AMOUNTS_OPEN_UP_TO, AmountGroups } from './sales-amount-groups';

// Group by amount on All sales (issue #983): the choice groups the sales under an opened group by their sale amount, or by their
// profit once the Profit switch of #975 is on, smallest first, each header with its count and total; many distinct amounts start
// closed. Fabricated names and amounts.

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

const summary = vi.fn<(q: SalesSummaryQuery) => Promise<SalesSummary>>();
const listSales = vi.fn();
vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: { salesSummary: (q: SalesSummaryQuery) => summary(q), listSales: (q: unknown) => listSales(q), getSale: async () => null, listProducts: async () => [] },
  };
});

const { AllSales } = await import('./sales');

const me = mockMe('admin');
const shop = me.branches?.[0]?.id ?? '';
const none = { count: 0, total_minor: 0 };
const methods = { cash: none, mobile_money: none, bank: none, credit: none };
const LEVELS: Record<string, SalesSummaryGroup[]> = {
  branch: [{ key: shop, label: 'Test Shop North', sales_count: 4, total_minor: 70_000, profit_minor: 14_000, voided_count: 0, by_method: methods }],
  month: [{ key: '2026-10', label: '2026-10', period: '2026-10', from: '2026-10-01', to: '2026-10-31', sales_count: 4, total_minor: 70_000, profit_minor: 14_000, voided_count: 0, by_method: methods }],
};
const answer = async (q: SalesSummaryQuery): Promise<SalesSummary> => {
  const chain = q.chain ?? [q.level];
  return { group_by: q.level, levels: chain, currency: 'UGX', has_more: false, items: LEVELS[q.level] ?? [] };
};

const sale = (id: string, buyer: string, total: number, profit: number | undefined): Sale => ({
  id, sale_no: `S-${id}`, branch_id: shop, sale_date: '2026-10-19', payment_method: 'cash', status: 'completed', buyer_name: buyer,
  total_minor: total, profit_minor: profit, paid_minor: total, balance_minor: 0, historical: false,
});
const SALES = [
  sale('a', 'Test Buyer Alpha', 30_000, 2_000),
  sale('b', 'Test Buyer Bravo', 10_000, 6_000),
  sale('c', 'Test Buyer Charlie', 10_000, 2_000),
  sale('d', 'Test Buyer Delta', 20_000, undefined),
];

function show(node: React.ReactElement) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch: ALL_BRANCHES }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const amountHeads = () => [...document.querySelectorAll<HTMLButtonElement>('.rt-amount-group > .rt-group-head')];

beforeEach(() => {
  localStorage.clear();
  summary.mockImplementation(answer);
  listSales.mockImplementation(async () => ({ items: SALES }));
  writeChain(chainUser(me), 'all', ['month']);
});
afterEach(() => {
  cleanup();
  summary.mockReset();
  listSales.mockReset();
});

describe('Group by amount on All sales (issue #983)', () => {
  it('leaves the sales as they are until it is chosen', async () => {
    show(<AllSales />);
    fireEvent.click(await screen.findByRole('button', { name: /^October 2026 / }));
    await screen.findByText('Test Buyer Alpha');
    expect(amountHeads()).toHaveLength(0);
  });

  it('groups by the sale amount, smallest first, with count and total, and the cards under each header', async () => {
    show(<AllSales />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Group by amount' }));
    expect(screen.getByText('The sales under each group are grouped by their sale amount, smallest first.')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /^October 2026 / }));
    await screen.findByText('Test Buyer Alpha');
    expect(amountHeads().map((h) => h.textContent)).toEqual(['UGX 10,000 Total UGX 20,000 2 sales', 'UGX 20,000 Total UGX 20,000 1 sale', 'UGX 30,000 Total UGX 30,000 1 sale']);
    const first = amountHeads()[0]?.closest('li') as HTMLElement;
    expect(within(first).getByText('Test Buyer Bravo')).toBeTruthy();
    expect(within(first).getByText('Test Buyer Charlie')).toBeTruthy();
    expect(within(first).queryByText('Test Buyer Alpha')).toBeNull();
    // Each card keeps its own actions.
    expect(within(first).getAllByRole('button', { name: /^Open the sale of/ })).toHaveLength(2);
  });

  it('groups by profit in the profit view, the sales with no profit figure last with no total', async () => {
    show(<AllSales />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Group by amount' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Profit' }));
    expect(screen.getByText('The sales under each group are grouped by their profit, smallest first.')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /^October 2026 UGX 14,000 / }));
    await screen.findByText('Test Buyer Alpha');
    expect(amountHeads().map((h) => h.textContent)).toEqual(['UGX 2,000 Total UGX 4,000 2 sales', 'UGX 6,000 Total UGX 6,000 1 sale', 'No profit figure 1 sale']);
  });

  it('closes and opens one group, and all of them', async () => {
    show(<AllSales />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Group by amount' }));
    fireEvent.click(await screen.findByRole('button', { name: /^October 2026 / }));
    await screen.findByText('Test Buyer Alpha');
    const ten = screen.getByRole('button', { name: /^UGX 10,000 / });
    fireEvent.click(ten);
    expect(ten.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Test Buyer Bravo')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(amountHeads().every((h) => h.getAttribute('aria-expanded') === 'false')).toBe(true);
    expect(screen.getByRole('button', { name: 'Collapse all' }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(amountHeads().every((h) => h.getAttribute('aria-expanded') === 'true')).toBe(true);
  });
});

describe('AmountGroups with many distinct amounts', () => {
  const many = Array.from({ length: 400 }, (_, i) => sale(String(i), `Test Buyer ${i}`, (i + 1) * 1_000, undefined));

  it('starts closed past the limit and draws no rows until a group opens', () => {
    render(<AmountGroups items={many} view="cash" more renderSales={(list) => <ul>{list.map((s) => <li key={s.id}>{s.buyer_name}</li>)}</ul>} />);
    expect(amountHeads()).toHaveLength(400);
    expect(amountHeads().every((h) => h.getAttribute('aria-expanded') === 'false')).toBe(true);
    expect(screen.queryByText('Test Buyer 0')).toBeNull();
    expect(screen.getByText('Grouped within the sales loaded so far. Show more loads the rest.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^UGX 1,000 / }));
    expect(screen.getByText('Test Buyer 0')).toBeTruthy();
  });

  it('decides from the sales of its own answer, not from a placeholder kept from the one before', () => {
    const list = (sales: Sale[]) => <ul>{sales.map((s) => <li key={s.id}>{s.buyer_name}</li>)}</ul>;
    const { rerender } = render(<AmountGroups items={many.slice(0, 3)} view="cash" pending renderSales={list} />);
    rerender(<AmountGroups items={many} view="cash" renderSales={list} />);
    expect(amountHeads().every((h) => h.getAttribute('aria-expanded') === 'false')).toBe(true);
  });

  it('says a loss in words, with its total', () => {
    render(<AmountGroups items={[sale('l1', 'Test Buyer Loss', 1_000, -500), sale('l2', 'Test Buyer Loss Two', 1_000, -500)]} view="profit" renderSales={() => null} />);
    expect(amountHeads().map((h) => h.textContent)).toEqual(['Loss UGX 500 Total loss UGX 1,000 2 sales']);
  });

  it('starts open up to the limit', () => {
    render(<AmountGroups items={many.slice(0, AMOUNTS_OPEN_UP_TO)} view="cash" renderSales={(list) => <ul>{list.map((s) => <li key={s.id}>{s.buyer_name}</li>)}</ul>} />);
    expect(amountHeads().every((h) => h.getAttribute('aria-expanded') === 'true')).toBe(true);
  });
});
