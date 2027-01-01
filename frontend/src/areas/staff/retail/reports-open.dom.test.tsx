// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router';
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { businessToday, daysBefore } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { ALL_BRANCHES } from '../../../auth/branch';
import { StaffContext } from '../context';
import { keep } from './remembered';
import { listUser, writeChainOf, writeView } from './list-chain-state';
import { writeChain } from './sales-chain-state';

// Issue #1861 (ADR-259): the business says how its dated reports open. By shop, year, month and day, every one of them opens at its first
// level over every day, for every person on every phone, whatever that phone kept from before. Fabricated names and amounts.

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-22T09:00:00Z') });

const calls = vi.hoisted(() => ({ list: [] as { route: string; q: Record<string, unknown> }[] }));
vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  const asked = (route: string, answer: (q: never) => unknown) => async (q: Record<string, unknown>) => {
    calls.list.push({ route, q });
    return answer(q as never);
  };
  // Read when it is asked: the mock is made before the imports above are there.
  const at = (n: number) => mockMe('admin').branches?.[n]?.id ?? '';
  const keys = (): Record<string, [string, string][]> => ({
    branch: [[at(0), 'Test Shop One'], [at(1), 'Test Shop Two']], year: [['2026', '2026'], ['2025', '2025']], month: [['2026-10', '2026-10'], ['2026-09', '2026-09']],
    seller: [['u1', 'Test Seller One']], day: [['2026-10-22', '2026-10-22'], ['2026-10-21', '2026-10-21']], category: [['c1', 'Test Cables']], item: [['p1', 'Test Cable']], variant: [['p1', 'Test Cable']],
    method: [['cash', 'cash']], supplier: [['s1', 'Test Supplier']],
  });
  const groups = (q: { level: string; chain?: string[] }) => ({
    group_by: q.level, levels: q.chain ?? [q.level], currency: 'UGX', has_more: false,
    items: (keys()[q.level] ?? []).map(([key, label]) => ({ key, label, sales_count: 2, purchases_count: 2, records_count: 2, used_count: 2, voided_count: 1, total_minor: 5000, profit_minor: 1200, cost_minor: 5000, quantity: '2' })),
  });
  const two = (over: (n: number) => object) => async () => [1, 2].map((n) => ({ id: `r${n}`, branch_id: at(n - 1), business_date: n === 1 ? '2026-10-22' : '2025-10-21', voided: false, amount_minor: 2500, ...over(n) }));
  const list = (route: string, over: (n: number) => object = () => ({})) => asked(route, two(over));
  return {
    ...real,
    retail: {
      ...real.retail,
      salesSummary: asked('sales', groups), purchasesSummary: asked('purchases', groups), usageSummary: asked('usage', groups),
      listSales: asked('lines', () => ({ items: [1, 2].map((n) => ({ id: `s${n}`, sale_no: `S-${n}`, sale_date: '2026-10-22', created_at: `2026-10-22T0${n}:05:00Z`, branch_id: at(0), status: 'completed', payment_method: n === 1 ? 'cash' : 'credit', total_minor: 2500,
        lines: [{ id: `l${n}`, line_no: 1, product_id: 'p1', description: 'Test Cable', qty: '5', unit_price_minor: 500, line_total_minor: 2500 }] })) })), listPurchases: async () => ({ items: [] }), usageHistory: asked('usageList', () => ({ items: [] })),
      listProducts: async () => [], listSuppliers: async () => [], creditBuyers: async () => ({ items: [], has_more: false }),
      listExpenses: list('expenses', () => ({ item_name: 'Test Fuel', category_id: 'c1', category_name: 'Test Transport' })), listSavings: list('savings'), listBankings: list('bankings'), listWithdrawals: list('withdrawals'),
      listAdvances: list('advances', (n) => ({ party_id: 'p1', party_name: 'Test Owner', advance_no: `ADV-${n}`, principal_minor: 2500, balance_minor: 0, repaid_minor: 2500 })),
      listRepayments: list('repayments', (n) => ({ paid_on: n === 1 ? '2026-10-22' : '2025-10-21', party_id: `p${n}`, party_name: `Test Owner ${n}`, advance_id: 'a1' })),
      cashDaily: asked('cash', (q: { from: string; to: string }) => ({ ...q, currency: 'UGX', items: [at(0), at(1)].flatMap((b) => ['2026-10-22', '2025-12-21'].map((d) => ({ branch_id: b, business_date: d, cash_takings_minor: 5000, cash_expected_minor: 5000, closing_minor: 5000, opening_minor: 0, historical: false }))) })),
    },
  };
});

const { AllSales, CreditSales } = await import('./sales');
const { ExpenseRecords, ExpensesReportScreen } = await import('./expenses');
const { SavingsRecords } = await import('./savings');
const { BankingRecords } = await import('./banking');
const { WithdrawalRecords } = await import('./withdrawals');
const { AdvanceList, AllAdvances, RepaymentList } = await import('./advances');
const { RestocksPage } = await import('./restocks');
const { UsageHistoryPage } = await import('./usage-history');
const { CashSummary } = await import('./cash-summary');

const usual = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
const me = { ...usual, module_capabilities: { retail: ['reports_by_levels'] } } as Me;
const user = listUser(me);
const shop = me.branches?.[0]?.id ?? '';
/** A person who may see one shop: there is no shop to choose. */
const solo = { ...me, all_branches: false, branches: me.branches?.slice(0, 1) } as Me;
const today = businessToday();
const nothing = () => undefined;

const LISTS = ['expenses', 'expensesReport', 'savings', 'bankings', 'withdrawals', 'advances', 'repayments'] as const;
const REPORTS: [name: string, node: ReactElement, path: string, route: string][] = [
  ['All sales', <AllSales />, '/staff/retail/sales', 'sales'],
  ['Credit sales', <CreditSales />, '/staff/retail/credit-sales', 'sales'],
  ['Expenses', <ExpenseRecords />, '/staff/retail/expenses', 'expenses'],
  ['the Expenses report', <ExpensesReportScreen />, '/staff/retail/expenses-report', 'expenses'],
  ['Savings', <SavingsRecords />, '/staff/retail/savings', 'savings'],
  ['Banking', <BankingRecords />, '/staff/retail/banking', 'bankings'],
  ['Withdrawals', <WithdrawalRecords />, '/staff/retail/withdrawals', 'withdrawals'],
  ['Advances', <AdvanceList onOpen={nothing} />, '/staff/retail/advances', 'advances'],
  ['Past purchases', <RestocksPage />, '/staff/retail/restocks', 'purchases'],
  ['Past usage', <UsageHistoryPage />, '/staff/retail/usage-history', 'usage'],
  ['the Cash book', <CashSummary />, '/staff/retail/cash-summary', 'cash'],
];

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
let lastRouter: { navigate: unknown };
function show(node: ReactElement, path: string, who: Me = me, branch: string = shop, client = newClient()) {
  window.history.replaceState(null, '', path);
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory({ initialEntries: [path] }) });
  lastRouter = router;
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}><StaffContext.Provider value={{ me: who, branch }}>{node}</StaffContext.Provider></QueryClientProvider>
    </RouterContextProvider>,
  );
}
/** The rows of the level on screen, once it is there. */
const rows = () => waitFor(() => {
  const found = [...document.querySelectorAll('.rt-drill-list .list-row')].map((r) => (r.textContent ?? '').trim());
  if (found.length === 0) throw new Error('no level yet');
  return found;
});
const trail = () => screen.queryByRole('navigation', { name: 'Where you are' });
const askedFrom = (route: string) => calls.list.filter((c) => c.route === route).map((c) => c.q.from ?? '');

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  calls.list.length = 0;
  window.scrollTo = nothing;
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  window.history.replaceState(null, '', '/');
});

describe('a business that opens its reports by shop, year, month and day (issue #1861)', () => {
  it.each(REPORTS)('opens %s on the shops, every one with its total, also with one shop chosen at the top', async (_, node, path, route) => {
    show(node, path);
    const shown = await rows();
    expect(shown).toHaveLength(3);
    expect(shown[0]).toMatch(/^All\b/);
    const names = (me.branches ?? []).slice(0, 2).map((b) => b.name ?? '');
    for (const [i, row] of shown.slice(1).entries()) expect([names[i], ['Test Shop One', 'Test Shop Two'][i]].some((n) => row.startsWith(n ?? '-'))).toBe(true);
    expect(trail()).toBeNull();
    // Asked of every shop, not of the one at the top.
    const asked = calls.list.filter((c) => c.route === route);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((c) => c.q.branchId === undefined && c.q.branchIds === undefined)).toBe(true);
  });

  it.each(REPORTS)('passes the shops over in %s for a person who may see one: the years, over every day', async (name, node, path, route) => {
    show(node, path, solo);
    const shown = await rows();
    expect(shown[0]).toMatch(/^All\b/);
    expect(shown.slice(1).map((r) => r.slice(0, 4))).toEqual(['2026', '2025']);
    expect(trail()).toBeNull();
    // The server gives the Cash book a year at most.
    if (name === 'the Cash book') expect(askedFrom(route)).toEqual([daysBefore(today, 365)]);
    else expect(askedFrom(route)).toContain('');
  });

  it.each(REPORTS)('opens %s on the shops first with every shop chosen', async (_, node, path) => {
    show(node, path, me, ALL_BRANCHES);
    const shown = await rows();
    expect(shown).toHaveLength(3);
    expect(shown.some((r) => /^20\d\d/.test(r))).toBe(false);
    expect(trail()).toBeNull();
  });

  it.each(REPORTS)('opens %s the same on a phone that kept another view, order and place', async (_, node, path) => {
    for (const list of LISTS) {
      keep(user, `${list}.by`, 'days');
      keep(user, `${list}.days`, 'Yesterday');
      writeChainOf(user, list, ['day']);
    }
    keep(user, 'sales.by', 'days');
    keep(user, 'sales.days', 'Yesterday');
    writeChain(user, 'all', ['day', 'seller']);
    writeChain(user, 'credit', ['day', 'seller']);
    writeView(user, 'restocks', 'flat');
    writeChainOf(user, 'restocks', ['day', 'item']);
    writeView(user, 'usage', 'flat');
    for (const list of ['all', 'credit', 'restocks', 'usage', ...LISTS]) localStorage.setItem(`bms.drillPath.${list}.${user}`, JSON.stringify({ day: today, path: [['/year:2026', '2026']] }));
    show(node, path, solo);
    expect((await rows()).slice(1).map((r) => r.slice(0, 4))).toEqual(['2026', '2025']);
    expect(trail()).toBeNull();
  });

  it('opens Repayments on the shops, then by the person who repaid, over every day', async () => {
    show(<RepaymentList onOpen={nothing} />, '/staff/retail/advances');
    expect(await rows()).toHaveLength(3);
    fireEvent.click(document.querySelector('.rt-drill-list button.list-row') as HTMLElement);
    await waitFor(() => expect(trail()).not.toBeNull());
    expect((await rows()).slice(1).map((r) => r.slice(0, 12))).toEqual(['Test Owner 1', 'Test Owner 2']);
    expect(askedFrom('repayments')).toEqual(['']);
  });

  it.each(REPORTS)('says a name and an amount on each row of %s, and no count, days button, second line or words of what it covers', async (name, node, path) => {
    show(node, path, solo);
    const shown = await rows();
    // The level's name alone: the rows say the shop and the days.
    expect(document.querySelector('.rt-level-head')?.textContent).toMatch(/^Years(, [a-z ]+)?$/);
    expect(document.querySelector('.covers')).toBeNull();
    expect(shown.every((r) => /^(All|20\d\d)\s+(In the shop )?UGX [\d,]+$/.test(r))).toBe(true);
    expect(document.querySelector('.rt-drill-list .list-row-meta')).toBeNull();
    if (name !== 'the Cash book') expect(screen.queryByRole('button', { name: /^Days: / })).toBeNull();
  });

  it('walks All sales one level a screen: year, month, salesperson, day, category, item', async () => {
    show(<AllSales />, '/staff/retail/sales', me, ALL_BRANCHES);
    for (const next of [/^Test Shop One/, /^2026/, /^October/, /^Test Seller One/, /^Thu 22 Oct/, /^Test Cables/]) {
      fireEvent.click(await screen.findByRole('button', { name: next }));
      await waitFor(() => expect(trail()?.textContent).toMatch(new RegExp(next.source.slice(1))));
    }
    expect((await rows()).at(-1)).toMatch(/^Test Cable\b/);
    expect(calls.list.filter((c) => c.route === 'sales').map((c) => c.q.level)).toEqual(expect.arrayContaining(['branch', 'year', 'month', 'seller', 'day', 'category', 'item']));
  });

  it('keeps Day by day one tap away for the visit, and opens on the levels the next time', async () => {
    const first = show(<AllSales />, '/staff/retail/sales', solo);
    await rows();
    fireEvent.click(screen.getByRole('button', { name: /^Group by: / }));
    fireEvent.click(await screen.findByRole('button', { name: 'Day by day' }));
    await waitFor(() => expect(document.querySelector('.key-figure')?.textContent).toContain('Sold this week'));
    // A reload, or Back from a sale, finds it again.
    const here = window.location.pathname + window.location.search;
    first.unmount();
    const again = show(<AllSales />, here);
    await waitFor(() => expect(document.querySelector('.key-figure')?.textContent).toContain('Sold this week'));
    again.unmount();
    show(<AllSales />, '/staff/retail/sales', solo);
    expect((await rows())[1]).toMatch(/^2026/);
  });

  it('does the same on a cash list, whose day view is its last 30 days', async () => {
    const first = show(<BankingRecords />, '/staff/retail/banking', solo);
    await rows();
    fireEvent.click(document.body.querySelector('[data-tour="list-group-by"]') as HTMLElement);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Day by day/ }));
    expect(await screen.findByRole('button', { name: 'Days: Last 30 days' })).toBeTruthy();
    const here = window.location.pathname + window.location.search;
    first.unmount();
    const again = show(<BankingRecords />, here);
    expect(await screen.findByRole('button', { name: 'Days: Last 30 days' })).toBeTruthy();
    again.unmount();
    show(<BankingRecords />, '/staff/retail/banking', solo);
    expect((await rows())[1]).toMatch(/^2026/);
  });

  it('keeps another order for the visit only', async () => {
    const first = show(<AllAdvances onOpen={nothing} onOwing={nothing} />, '/staff/retail/advances', solo);
    await rows();
    fireEvent.click(document.body.querySelector('[data-tour="list-group-by"]') as HTMLElement);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'By month' }));
    await waitFor(async () => expect((await rows())[1]).toMatch(/^October 2026/));
    const here = window.location.pathname + window.location.search;
    first.unmount();
    const again = show(<AllAdvances onOpen={nothing} onOwing={nothing} />, here, solo);
    expect((await rows())[1]).toMatch(/^October 2026/);
    again.unmount();
    show(<AllAdvances onOpen={nothing} onOwing={nothing} />, '/staff/retail/advances', solo);
    expect((await rows())[1]).toMatch(/^2026/);
  });

  it('offers Day by day on the Expenses report too, and the days with it', async () => {
    show(<ExpensesReportScreen />, '/staff/retail/expenses-report');
    await rows();
    expect(screen.queryByRole('button', { name: /^Days: / })).toBeNull();
    fireEvent.click(document.body.querySelector('[data-tour="list-group-by"]') as HTMLElement);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Day by day/ }));
    expect(await screen.findByRole('button', { name: 'Days: Last 30 days' })).toBeTruthy();
    expect(document.querySelector('.rt-drill-list')).toBeNull();
  });

  it('keeps the flat list of Past purchases for the visit only', async () => {
    const first = show(<RestocksPage />, '/staff/retail/restocks', solo);
    await rows();
    fireEvent.click(document.body.querySelector('[data-tour="list-group-by"]') as HTMLElement);
    fireEvent.click(within(screen.getByRole('dialog')).getByText('Flat list'));
    await waitFor(() => expect(window.location.search).toContain('as=flat'));
    first.unmount();
    show(<RestocksPage />, '/staff/retail/restocks', solo);
    expect((await rows())[1]).toMatch(/^2026/);
  });

  it('ends on one row for each sale, which opens the sale, with no other button on it', async () => {
    show(<AllSales />, '/staff/retail/sales', me, ALL_BRANCHES);
    for (const next of [/^Test Shop One/, /^2026/, /^October/, /^Test Seller One/, /^Thu 22 Oct/, /^Test Cables/, /^Test Cable\b/]) {
      await waitFor(() => expect(document.querySelector('.rt-level-head')).not.toBeNull());
      fireEvent.click(await screen.findByRole('button', { name: next }));
      await waitFor(() => expect(trail()?.textContent).toMatch(new RegExp(next.source.slice(1))));
    }
    const sales = await screen.findAllByRole('button', { name: /^22 Oct 2026/ });
    expect(sales.map((b) => (b.textContent ?? '').replace(/\s+/g, ' ').trim())).toEqual(['22 Oct 2026, 04:05 5 x UGX 500, Cash UGX 2,500', '22 Oct 2026, 05:05 5 x UGX 500, Credit UGX 2,500']);
    expect(screen.queryByText('Return goods')).toBeNull();
    expect(screen.queryByText('S-1')).toBeNull();
    const go = vi.spyOn(lastRouter as { navigate: () => Promise<void> }, 'navigate').mockResolvedValue(undefined);
    fireEvent.click(sales[0]!);
    expect(go).toHaveBeenCalledWith({ to: '/staff/retail/sales/$saleId', params: { saleId: 's1' } });
  });

  it('goes through the same steps by profit, with the profit on each row', async () => {
    show(<AllSales />, '/staff/retail/sales?view=profit');
    for (const next of [/^Test Shop One/, /^2026/, /^October/, /^Test Seller One/, /^Thu 22 Oct/, /^Test Cables/]) {
      const row = await screen.findByRole('button', { name: next });
      await waitFor(() => expect(row.textContent).toContain('UGX 1,200'));
      fireEvent.click(row);
      await waitFor(() => expect(trail()?.textContent).toMatch(new RegExp(next.source.slice(1))));
    }
    expect((await rows()).at(-1)).toMatch(/^Test Cable\b.*UGX 1,200/);
  });

  it('counts the shop chosen at the top again in Day by day', async () => {
    show(<BankingRecords />, '/staff/retail/banking');
    await rows();
    calls.list.length = 0;
    fireEvent.click(document.body.querySelector('[data-tour="list-group-by"]') as HTMLElement);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Day by day/ }));
    await waitFor(() => expect(calls.list.some((c) => c.route === 'bankings')).toBe(true));
    expect(calls.list.filter((c) => c.route === 'bankings').at(-1)?.q.branchIds).toEqual([shop]);
  });

  it('says every shop at the top while the shops are the first step, with nothing to choose there', async () => {
    const { BranchTitle } = await import('../top-bar');
    show(<><BranchTitle me={me} branch={shop} onChoose={nothing} /><AllSales /></>, '/staff/retail/sales');
    await rows();
    await waitFor(() => expect(document.querySelector('.top-title-branch')?.textContent).toMatch(/^(All|Your) shops$/));
    expect(screen.queryByRole('combobox', { name: 'Branch' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Group by: / }));
    fireEvent.click(await screen.findByRole('button', { name: 'Day by day' }));
    expect(await screen.findByRole('combobox', { name: 'Branch' })).toBeTruthy();
  });

  it('opens a link that names a day on that day', async () => {
    const sales = show(<AllSales />, '/staff/retail/sales?day=2026-10-21');
    await waitFor(() => expect(document.querySelector('.key-figure')?.textContent).toContain('Sold yesterday'));
    sales.unmount();
    const spent = show(<ExpenseRecords />, '/staff/retail/expenses?day=2026-10-22');
    expect(await screen.findByRole('button', { name: /Test Fuel/ })).toBeTruthy();
    expect(askedFrom('expenses')).toEqual(['2026-10-22']);
    spent.unmount();
    show(<CashSummary />, '/staff/retail/cash-summary?day=2026-10-21');
    await waitFor(() => expect(askedFrom('cash')).toEqual(['2026-10-21']));
  });

  it('opens on the levels with no internet, from what the phone kept', async () => {
    const client = newClient();
    show(<AllSales />, '/staff/retail/sales', solo, shop, client).unmount();
    show(<AllSales />, '/staff/retail/sales', solo, shop, client);
    await rows();
    cleanup();
    onlineManager.setOnline(false);
    show(<AllSales />, '/staff/retail/sales', solo, shop, client);
    expect((await rows())[1]).toMatch(/^2026/);
  });
});

describe('a business that left its reports day by day', () => {
  it('opens as before', async () => {
    const sales = show(<AllSales />, '/staff/retail/sales', usual);
    await waitFor(() => expect(document.querySelector('.key-figure')?.textContent).toContain('Sold this week'));
    sales.unmount();
    show(<BankingRecords />, '/staff/retail/banking', usual);
    expect(await screen.findByRole('button', { name: 'Days: Last 30 days' })).toBeTruthy();
  });
});

describe('the setting', () => {
  it('is saved by the administrator for the whole business', async () => {
    const { ReportsOpenSetting } = await import('./settings');
    const { retail } = await import('../../../api/retail');
    const change = vi.spyOn(retail, 'changeCapabilities').mockResolvedValue({ capabilities: { reports_open: 'levels' }, version: 8 } as never);
    show(<ReportsOpenSetting read={{ capabilities: { reports_open: 'days' }, version: 7 } as never} />, '/staff/retail/settings');
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /^Day by day, this week/ }).checked).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: /^By shop, year, month and day/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(change).toHaveBeenCalledWith({ reports_open: 'levels' }, 7));
  });

  it('throws nothing away of what a phone kept when it is switched', async () => {
    const { accessOf } = await import('../../../offline/read-cache');
    expect(accessOf(me)).toBe(accessOf({ ...usual, module_capabilities: { retail: [] } } as Me));
  });
});
