// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { Link, Outlet, RouterContextProvider, RouterProvider, createBrowserHistory, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentType, ReactElement } from 'react';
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
    method: [['cash', 'cash']], supplier: [['s1', 'Test Supplier']], person: [['p1', 'Test Owner']],
  });
  const groups = (q: { level: string; chain?: string[] }) => ({
    group_by: q.level, levels: q.chain ?? [q.level], currency: 'UGX', has_more: false,
    items: (keys()[q.level] ?? []).map(([key, label]) => ({ key, label, sales_count: 2, purchases_count: 2, records_count: 2, used_count: 2, count: 2, voided_count: 1, total_minor: 5000, profit_minor: 1200, cost_minor: 5000, quantity: '2' })),
  });
  const two = (over: (n: number) => object) => async () => [1, 2].map((n) => ({ id: `r${n}`, branch_id: at(n - 1), business_date: n === 1 ? '2026-10-22' : '2025-10-21', voided: false, amount_minor: 2500, ...over(n) }));
  const list = (route: string, over: (n: number) => object = () => ({})) => asked(route, two(over));
  return {
    ...real,
    retail: {
      ...real.retail,
      salesSummary: asked('sales', groups), purchasesSummary: asked('purchases', groups), usageSummary: asked('usage', groups), cashSteps: asked('steps', groups),
      listSales: asked('lines', () => ({ items: [1, 2].map((n) => ({ id: `s${n}`, sale_no: `S-${n}`, sale_date: '2026-10-22', created_at: `2026-10-22T0${n}:05:00Z`, branch_id: at(0), status: 'completed', payment_method: n === 1 ? 'cash' : 'credit', total_minor: 2500,
        lines: [{ id: `l${n}`, line_no: 1, product_id: 'p1', description: 'Test Cable', qty: '5', unit_price_minor: 500, line_total_minor: 2500 }] })) })), listPurchases: async () => ({ items: [] }), usageHistory: asked('usageList', () => ({ items: [] })),
      listProducts: async () => [], listSuppliers: async () => [], creditBuyers: async () => ({ items: [], has_more: false }),
      listExpenses: list('expenses', () => ({ item_name: 'Test Fuel', category_id: 'c1', category_name: 'Test Transport' })), listSavings: list('savings'), listBankings: list('bankings'), listWithdrawals: list('withdrawals'),
      listAdvances: list('advances', (n) => ({ party_id: 'p1', party_name: 'Test Owner', advance_no: `ADV-${n}`, principal_minor: 2500, balance_minor: 0, repaid_minor: 2500 })),
      advancesReport: asked('advances', () => ({ currency: 'UGX', items: [{ party_id: 'p1', party_name: 'Test Owner', balance_minor: 2500, advances_count: 1 }] })),
      listRepayments: list('repayments', (n) => ({ paid_on: n === 1 ? '2026-10-22' : '2025-10-21', party_id: `p${n}`, party_name: `Test Owner ${n}`, advance_id: 'a1' })),
      cashDaily: asked('cash', (q: { from: string; to: string }) => ({ ...q, currency: 'UGX', items: [at(0), at(1)].flatMap((b) => ['2026-10-22', '2025-12-21'].map((d) => ({ branch_id: b, business_date: d, cash_takings_minor: 5000, cash_expected_minor: 5000, closing_minor: 5000, opening_minor: 0, historical: false }))) })),
    },
  };
});

const { AllSales, CreditSales, CreditRoute, Route: SalesRoute } = await import('./sales');
const { ExpenseRecords, ExpensesReportScreen, Route: ExpensesRoute, ReportRoute: ExpensesReportRoute } = await import('./expenses');
const { SavingsRecords, Route: SavingsRoute } = await import('./savings');
const { BankingRecords, Route: BankingRoute } = await import('./banking');
const { WithdrawalRecords, Route: WithdrawalsRoute } = await import('./withdrawals');
const { AdvanceList, Route: AdvancesRoute } = await import('./advances');
const { RestocksPage, Route: RestocksRoute } = await import('./restocks');
const { UsageHistoryPage, Route: UsageRoute } = await import('./usage-history');
const { CashSummary, Route: CashRoute } = await import('./cash-summary');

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
  ['Past purchases', <RestocksPage />, '/staff/retail/restocks', 'purchases'],
  ['Past usage', <UsageHistoryPage />, '/staff/retail/usage-history', 'usage'],
  ['the Cash book', <CashSummary />, '/staff/retail/cash-summary', 'cash'],
];
/** The seven cash lists (issue #1868): their steps are added up on the server, and their records read only at the last one. */
const CASH: typeof REPORTS = [
  ['Expenses', <ExpenseRecords />, '/staff/retail/expenses', 'steps'],
  ['the Expenses report', <ExpensesReportScreen />, '/staff/retail/expenses-report', 'steps'],
  ['Savings', <SavingsRecords />, '/staff/retail/savings', 'steps'],
  ['Banking', <BankingRecords />, '/staff/retail/banking', 'steps'],
  ['Withdrawals', <WithdrawalRecords />, '/staff/retail/withdrawals', 'steps'],
  ['Advances', <AdvanceList onOpen={nothing} />, '/staff/retail/advances', 'steps'],
  ['Repayments', <AdvanceList onOpen={nothing} />, '/staff/retail/advances?tab=repayments', 'steps'],
];
/** The list each reads its records from, as the list itself does. */
const RECORDS: Record<string, string> = {
  Expenses: 'expenses', 'the Expenses report': 'expenses', Savings: 'savings', Banking: 'bankings', Withdrawals: 'withdrawals', Advances: 'advances', Repayments: 'repayments',
};
const EVERY = [...REPORTS, ...CASH];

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
  it.each(EVERY)('opens %s on the shops, every one with its total, also with one shop chosen at the top', async (_, node, path, route) => {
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

  it.each(EVERY)('passes the shops over in %s for a person who may see one: the years, over every day', async (name, node, path, route) => {
    show(node, path, solo);
    const shown = await rows();
    expect(shown[0]).toMatch(/^All\b/);
    expect(shown.slice(1).map((r) => r.slice(0, 4))).toEqual(['2026', '2025']);
    expect(trail()).toBeNull();
    // The server gives the Cash book a year at most.
    if (name === 'the Cash book') expect(askedFrom(route)).toEqual([daysBefore(today, 365)]);
    else expect(askedFrom(route)).toContain('');
  });

  it.each(EVERY)('opens %s on the shops first with every shop chosen', async (_, node, path) => {
    show(node, path, me, ALL_BRANCHES);
    const shown = await rows();
    expect(shown).toHaveLength(3);
    expect(shown.some((r) => /^20\d\d/.test(r))).toBe(false);
    expect(trail()).toBeNull();
  });

  it.each(EVERY.flatMap((r) => [[r[0], 'one shop', r[1], r[2]], [r[0], 'several shops', r[1], r[2]]] as [string, string, ReactElement, string][]))('opens %s the same on a phone that kept another view, order and place, for a person with %s', async (_, shops, node, path) => {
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
    const one = shops === 'one shop';
    show(node, path, one ? solo : me);
    const shown = (await rows()).slice(1);
    expect(shown).toHaveLength(2);
    expect(shown.every((r) => /^20\d\d/.test(r))).toBe(one);
    expect(trail()).toBeNull();
  });

  it.each(EVERY)('says a name and an amount on each row of %s, and no count, days button, second line or words of what it covers', async (name, node, path) => {
    show(node, path, solo);
    const shown = await rows();
    // The level's name alone: the rows say the shop and the days.
    expect(document.querySelector('.rt-level-head')?.textContent).toMatch(/^Years(, [a-z ]+)?$/);
    expect(document.querySelector('.covers')).toBeNull();
    expect(shown.every((r) => /^(All|20\d\d)\s+UGX [\d,]+$/.test(r))).toBe(true);
    expect(document.querySelector('.rt-drill-list .list-row-meta')).toBeNull();
    if (name !== 'the Cash book') expect(screen.queryByRole('button', { name: /^Days: / })).toBeNull();
  });

  it('says no buying price over the rows of Past usage to a person who may not see what the stock cost', async () => {
    const counts = { ...solo, permissions: (solo.permissions ?? []).filter((p) => p !== 'retail.profit.read') } as Me;
    show(<UsageHistoryPage />, '/staff/retail/usage-history', counts);
    await rows();
    expect(document.querySelector('.rt-level-head')?.textContent).toBe('Years');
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

  it('keeps another order for the visit only', async () => {
    const first = show(<AllSales />, '/staff/retail/sales', solo);
    await rows();
    fireEvent.click(screen.getByRole('button', { name: /^Group by: / }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'By month' }));
    await waitFor(async () => expect((await rows())[1]).toMatch(/^October 2026/));
    const here = window.location.pathname + window.location.search;
    first.unmount();
    const again = show(<AllSales />, here, solo);
    expect((await rows())[1]).toMatch(/^October 2026/);
    again.unmount();
    show(<AllSales />, '/staff/retail/sales', solo);
    expect((await rows())[1]).toMatch(/^2026/);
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

  it('ends on one row for each sale, which opens the sale, with no other button on it', async () => {
    show(<AllSales />, '/staff/retail/sales', me, ALL_BRANCHES);
    for (const next of [/^Test Shop One/, /^2026/, /^October/, /^Test Seller One/, /^Thu 22 Oct/, /^Test Cables/, /^Test Cable\b/]) {
      await waitFor(() => expect(document.querySelector('.rt-level-head')).not.toBeNull());
      fireEvent.click(await screen.findByRole('button', { name: next }));
      await waitFor(() => expect(trail()?.textContent).toMatch(new RegExp(next.source.slice(1))));
    }
    const sales = await screen.findAllByRole('button', { name: /^22 Oct 2026/ });
    expect(sales.map((b) => (b.textContent ?? '').replace(/\s+/g, ' ').trim())).toEqual(['22 Oct 2026, 04:05 5 x UGX 500 UGX 2,500 Cash', '22 Oct 2026, 05:05 5 x UGX 500 UGX 2,500 Credit']);
    expect(screen.queryByText('Return goods')).toBeNull();
    expect(screen.queryByText('S-1')).toBeNull();
    const go = vi.spyOn(lastRouter as { navigate: () => Promise<void> }, 'navigate').mockResolvedValue(undefined);
    fireEvent.click(sales[0]!);
    expect(go).toHaveBeenCalledWith({ to: '/staff/retail/sales/$saleId', params: { saleId: 's1' } });
  });

  it('counts the shop chosen at the top again in Day by day', async () => {
    show(<AllSales />, '/staff/retail/sales');
    await rows();
    calls.list.length = 0;
    fireEvent.click(screen.getByRole('button', { name: /^Group by: / }));
    fireEvent.click(await screen.findByRole('button', { name: 'Day by day' }));
    await waitFor(() => expect(calls.list.some((c) => c.route === 'sales')).toBe(true));
    expect(calls.list.filter((c) => c.route === 'sales').at(-1)?.q.branchId).toBe(shop);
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

describe('the menu opens the report that is already open (issue #1861)', () => {
  const pages = {
    '/staff/retail/sales': SalesRoute, '/staff/retail/credit-sales': CreditRoute, '/staff/retail/restocks': RestocksRoute, '/staff/retail/usage-history': UsageRoute, '/staff/retail/cash-summary': CashRoute,
    '/staff/retail/expenses': ExpensesRoute, '/staff/retail/expenses-report': ExpensesReportRoute, '/staff/retail/savings': SavingsRoute, '/staff/retail/banking': BankingRoute,
    '/staff/retail/withdrawals': WithdrawalsRoute, '/staff/retail/advances': AdvancesRoute,
  } as const;
  /** The report at its own address in the browser's own history, with the menu's link beside it. */
  async function open(path: string, route: { options: { component?: unknown } }, who: Me = me, at = path) {
    // Another page under the report, so Back past its first step leaves it, whatever an earlier test left in the history.
    window.history.replaceState(null, '', '/staff/elsewhere');
    window.history.pushState(null, '', at);
    const client = newClient();
    const root = createRootRoute({ component: () => (
      <QueryClientProvider client={client}><StaffContext.Provider value={{ me: who, branch: shop }}><Link to={path as never}>Menu</Link><Outlet /></StaffContext.Provider></QueryClientProvider>
    ) });
    const page = createRoute({ getParentRoute: () => root, path, component: route.options.component as never });
    const router = createRouter({ routeTree: root.addChildren([page]), history: createBrowserHistory() });
    render(<RouterProvider router={router as never} />);
    await waitFor(() => expect(router.state.status).toBe('idle'));
    return router;
  }
  const first = async () => {
    await waitFor(() => expect(trail()).toBeNull());
    const shown = await rows();
    expect(shown).toHaveLength(3);
    expect(shown.some((r) => /^20\d\d|^Today/.test(r))).toBe(false);
  };
  const tap = async () => {
    fireEvent.click([...document.querySelectorAll<HTMLElement>('.rt-drill-list button.list-row')][1]!);
    await waitFor(() => expect(trail()).not.toBeNull());
    expect((await rows()).slice(1).every((r) => /^20\d\d/.test(r))).toBe(true);
  };

  it.each(Object.entries(pages))('%s: the link, a row, Back, the link again and a row, always on the steps', async (path, route) => {
    await open(path, route);
    await first();
    fireEvent.click(screen.getByText('Menu'));
    await first();
    await tap();
    act(() => window.history.back());
    await first();
    await tap();
    // From a deeper step the link goes to the first one, as it does from any other page.
    fireEvent.click(screen.getByText('Menu'));
    await first();
    await tap();
    act(() => window.history.back());
    await first();
  });

  it('goes back to the steps from Day by day too', async () => {
    await open('/staff/retail/sales', SalesRoute);
    await first();
    fireEvent.click(screen.getByRole('button', { name: /^Group by: / }));
    fireEvent.click(await screen.findByRole('button', { name: 'Day by day' }));
    await waitFor(() => expect(document.querySelector('.key-figure')?.textContent).toContain('Sold this week'));
    fireEvent.click(screen.getByText('Menu'));
    await first();
    await tap();
  });

  // JUSTIFICATION-A3: new tests of three Back paths over every report; tests only, no new mechanism in the app.
  /** The days button as it stands, none on the steps over every day. */
  const daysNow = () => screen.queryByRole('button', { name: /^Days: / })?.getAttribute('aria-label') ?? null;
  /** The sheet of Group by (or Show and group), and one choice in it. */
  const choose = async (name: string | RegExp) => {
    fireEvent.click(document.querySelector<HTMLElement>('[data-tour="list-group-by"]') ?? screen.getByRole('button', { name: /^Group by: / }));
    const sheet = await screen.findByRole('dialog');
    fireEvent.click(within(sheet).queryByRole('button', { name }) ?? within(sheet).getByRole('radio', { name }));
  };
  /** Credit sales (Show) and the Cash book have no Group by; Past purchases and Past usage have no order one tap away, only the flat list. */
  const NO_GROUP_BY = ['/staff/retail/credit-sales', '/staff/retail/cash-summary'];
  const NO_ORDER = [...NO_GROUP_BY, '/staff/retail/restocks', '/staff/retail/usage-history'];
  const flatOrDays = /^(Day by day|Flat list)$/;
  /** Back, then the steps as they opened: every day, no days button, nothing read of fewer days. */
  const backToTheStart = async (route: string, opened: { days: string | null; froms: unknown[] }) => {
    const before = calls.list.length;
    act(() => window.history.back());
    await first();
    expect(daysNow()).toBe(opened.days);
    const asked = calls.list.slice(before).filter((c) => c.route === route).map((c) => c.q.from ?? '');
    expect(asked.filter((f) => !opened.froms.includes(f))).toEqual([]);
  };
  const ROUTES: Record<string, string> = { '/staff/retail/sales': 'sales', '/staff/retail/credit-sales': 'sales', '/staff/retail/restocks': 'purchases', '/staff/retail/usage-history': 'usage', '/staff/retail/cash-summary': 'cash' };
  const opening = async (path: string) => {
    await first();
    return { days: daysNow(), froms: calls.list.filter((c) => c.route === (ROUTES[path] ?? 'steps')).map((c) => c.q.from ?? '') };
  };

  it.each(Object.entries(pages))('%s: Day by day, then Back, is the steps over every day again (issue #1868)', async (path, route) => {
    await open(path, route);
    const opened = await opening(path);
    if (NO_GROUP_BY.includes(path)) return expect(document.querySelector('[data-tour="list-group-by"]')).toBeNull();
    await choose(flatOrDays);
    await waitFor(() => expect(document.querySelector('.rt-level-head')).toBeNull());
    await backToTheStart(ROUTES[path] ?? 'steps', opened);
  });

  it.each(Object.entries(pages))('%s: another order, then Back, is the usual steps again (issue #1868)', async (path, route) => {
    await open(path, route);
    const opened = await opening(path);
    if (NO_ORDER.includes(path)) return;
    await choose('By month');
    await waitFor(async () => expect((await rows())[1]).toMatch(/^October 2026/));
    await backToTheStart(ROUTES[path] ?? 'steps', opened);
  });

  it.each(Object.entries(pages))('%s: other days, then Back, is the steps over every day again (issue #1868)', async (path, route) => {
    await open(path, route);
    const opened = await opening(path);
    // Where the steps have no days button, the days are taken in Day by day (or the flat list), one step further.
    let steps = 0;
    if (!daysNow()) {
      if (NO_GROUP_BY.includes(path)) return;
      await choose(flatOrDays);
      steps += 1;
    }
    fireEvent.click(await screen.findByRole('button', { name: /^Days: / }));
    fireEvent.click(await within(await screen.findByRole('dialog')).findByRole('button', { name: 'Last 7 days' }));
    await waitFor(() => expect(daysNow()).toBe('Days: Last 7 days'));
    for (let i = 0; i < steps; i += 1) {
      act(() => window.history.back());
      await waitFor(() => expect(daysNow()).not.toBe('Days: Last 7 days'));
    }
    await backToTheStart(ROUTES[path] ?? 'steps', opened);
  });

  it('changes nothing in a business that reads its reports day by day', async () => {
    await open('/staff/retail/sales', SalesRoute, usual);
    await waitFor(() => expect(document.querySelector('.key-figure')?.textContent).toContain('Sold this week'));
    fireEvent.click(screen.getByText('Menu'));
    await waitFor(() => expect(document.querySelector('.key-figure')?.textContent).toContain('Sold this week'));
    expect(document.querySelector('.rt-level-head')).toBeNull();
  });
});

describe('until the choice of the business is known (issue #1861)', () => {
  const Page = SalesRoute.options.component as ComponentType;
  const draw = (who: Me, detailsComing: boolean) => (
    <QueryClientProvider client={client}><StaffContext.Provider value={{ me: who, branch: shop, detailsComing }}><Page /></StaffContext.Provider></QueryClientProvider>
  );
  let client = newClient();
  beforeEach(() => {
    client = newClient();
    window.history.replaceState(null, '', '/staff/retail/sales');
  });

  it('shows the page loading, never the days first', async () => {
    const page = render(draw(usual, true));
    expect(screen.getByText('Loading')).toBeTruthy();
    expect(calls.list).toEqual([]);
    page.rerender(draw(me, false));
    expect(await rows()).toHaveLength(3);
    // Nothing asked of some days, but for today's sales that tell whether the Size and colour level is offered.
    const dated = calls.list.filter((c) => c.route === 'sales' && c.q.from && JSON.stringify(c.q.chain) !== '["day"]');
    expect(dated).toEqual([]);
    // Read again behind an open page, the details never take it away.
    page.rerender(draw(me, true));
    expect(await rows()).toHaveLength(3);
  });

  it('opens at once by the levels where the phone already knows of them', async () => {
    render(draw(me, true));
    expect(document.querySelector('h1')).toBeTruthy();
    expect(await rows()).toHaveLength(3);
  });

  it('opens as the phone last knew it when the server does not answer', async () => {
    render(draw(usual, true));
    expect(screen.getByText('Loading')).toBeTruthy();
    await waitFor(() => expect(document.querySelector('.key-figure')?.textContent).toContain('Sold this week'), { timeout: 2_500 });
  });

  it('uses the kept choice with no internet', async () => {
    render(draw(me, false));
    expect(await rows()).toHaveLength(3);
  });
});

describe('the cash in the shop on the steps of the Cash book (issue #1861)', () => {
  const day = (branch_id: string, business_date: string, closing_minor?: number) => ({ branch_id, business_date, cash_takings_minor: 5000, cash_expected_minor: 5000, historical: closing_minor === undefined, ledger_basis: closing_minor !== undefined, ...(closing_minor === undefined ? {} : { opening_minor: 0, closing_minor }) });
  const book = async (items: object[]) => {
    const { retail } = await import('../../../api/retail');
    vi.spyOn(retail, 'cashDaily').mockImplementation(async (q) => ({ ...q, currency: 'UGX', items }) as never);
  };
  const words = async () => (await rows()).map((r) => r.replace(/\s+/g, ' '));
  afterEach(() => vi.restoreAllMocks());

  it('is the last closing, never the days of the old app added up', async () => {
    await book([day(shop, '2026-10-20', 700), ...['01', '02', '03', '04'].map((d) => day(shop, `2026-09-${d}`))]);
    show(<CashSummary />, '/staff/retail/cash-summary', solo);
    expect(await words()).toEqual(['2026 UGX 700']);
    fireEvent.click(screen.getByRole('button', { name: /^2026/ }));
    await waitFor(async () => expect(await words()).toEqual(['All UGX 700', 'October 2026 UGX 700', 'September 2026 Not counted']));
    expect(document.querySelector('.rt-level-head')?.textContent).toBe('Months, cash in the shop');
  });

  it('keeps the last closing where newer days came from the old app, and adds only the shops that have one', async () => {
    const other = me.branches?.[1]?.id ?? '';
    await book([day(shop, '2026-10-20', 70000), day(shop, '2026-10-21'), day(other, '2026-10-21')]);
    show(<CashSummary />, '/staff/retail/cash-summary', me);
    const shown = await words();
    expect(shown[0]).toBe('All UGX 70,000');
    expect(shown.slice(1).map((r) => r.replace(/^.*?(UGX|Not)/, '$1')).sort()).toEqual(['Not counted', 'UGX 70,000']);
  });

  it('opens today on a link that names today', async () => {
    show(<CashSummary />, `/staff/retail/cash-summary?day=${today}`);
    await waitFor(() => expect(calls.list.filter((c) => c.route === 'cash').map((c) => [c.q.from, c.q.to])).toEqual([[today, today]]));
  });
});

describe('the cash lists on the steps (issue #1868)', () => {
  const shopOne = me.branches?.[0]?.id ?? '';

  it.each(CASH)('adds up the steps of %s on the server and reads none of its records there', async (name, node, path) => {
    show(node, path);
    await rows();
    expect(calls.list.filter((c) => c.route === RECORDS[name])).toEqual([]);
    expect(calls.list.filter((c) => c.route === 'steps').every((c) => c.q.list === (name === 'the Expenses report' ? 'expenses' : RECORDS[name]))).toBe(true);
  });

  it('walks Expenses one step a screen, reads the records of the last one alone, and opens one of them', async () => {
    show(<ExpenseRecords />, '/staff/retail/expenses', me, ALL_BRANCHES);
    for (const next of [/^Test Shop One/, /^2026/, /^October/, /^Test Cables/, /^Thu 22 Oct/]) {
      fireEvent.click(await screen.findByRole('button', { name: next }));
      await waitFor(() => expect(trail()?.textContent).toMatch(new RegExp(next.source.slice(1))));
    }
    expect(calls.list.filter((c) => c.route === 'steps').map((c) => c.q.level)).toEqual(expect.arrayContaining(['branch', 'year', 'month', 'category', 'day']));
    const read = await waitFor(() => {
      const found = calls.list.filter((c) => c.route === 'expenses');
      if (found.length === 0) throw new Error('not read yet');
      return found;
    });
    expect(read).toHaveLength(1);
    expect(read[0]?.q).toMatchObject({ branchIds: [shopOne], from: '2026-10-22', to: '2026-10-22', categoryId: 'c1' });
    fireEvent.click(await screen.findByRole('button', { name: /Test Fuel/ }));
    expect(await screen.findByTestId('cash-record')).toBeTruthy();
  });

  it('names the shop of each record at the last step when the shops are not a step of their own', async () => {
    const { retail } = await import('../../../api/retail');
    const other = me.branches?.[1]?.id ?? '';
    vi.spyOn(retail, 'listBankings').mockImplementation(async () => [shopOne, other].map((b, n) => ({ id: `b${n}`, branch_id: b, business_date: '2026-10-22', voided: false, amount_minor: 2500 })) as never);
    show(<BankingRecords />, '/staff/retail/banking?order=year.month.day');
    for (const next of [/^2026/, /^October/, /^Thu 22 Oct/]) {
      fireEvent.click(await screen.findByRole('button', { name: next }));
      await waitFor(() => expect(trail()?.textContent).toMatch(new RegExp(next.source.slice(1))));
    }
    const names = (me.branches ?? []).slice(0, 2).map((b) => b.name ?? '');
    const records = await waitFor(() => {
      const found = [...document.querySelectorAll('[aria-label="Records"] .list-row-meta')].map((m) => m.textContent ?? '');
      if (found.length < 2) throw new Error('not read yet');
      return found;
    });
    expect(records.map((m) => names.find((n) => m.includes(n)))).toEqual(names);
    vi.restoreAllMocks();
  });

  it('opens the steps where the address no longer says Day by day', async () => {
    show(<BankingRecords />, '/staff/retail/banking?by=days');
    expect(await screen.findByRole('button', { name: 'Days: Last 30 days' })).toBeTruthy();
    act(() => {
      window.history.pushState(null, '', '/staff/retail/banking');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(await rows()).toHaveLength(3);
  });

  it('keeps Day by day one tap away, counting the shop chosen at the top again', async () => {
    show(<WithdrawalRecords />, '/staff/retail/withdrawals');
    await rows();
    fireEvent.click(screen.getByRole('button', { name: /^Group by: / }));
    fireEvent.click(await screen.findByRole('button', { name: 'Day by day' }));
    expect(await screen.findByRole('button', { name: 'Days: Last 30 days' })).toBeTruthy();
    await waitFor(() => expect(calls.list.filter((c) => c.route === 'withdrawals').at(-1)?.q.branchIds).toEqual([shop]));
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

  it.each(CASH)('opens %s as before, its records read, no step asked of the server', async (name, node, path) => {
    show(node, path, usual);
    await waitFor(() => expect(calls.list.some((c) => c.route === RECORDS[name])).toBe(true));
    await waitFor(() => expect(document.body.textContent).toMatch(/UGX/));
    expect(calls.list.filter((c) => c.route === 'steps')).toEqual([]);
  });
});

// JUSTIFICATION-A3: the tests of issue #1870, tests only.
describe('a line of a Cash book day opens its list on that day, in that shop (issue #1870)', () => {
  const other = me.branches?.[1]?.id ?? '';
  const day = '2026-10-21';
  /** The link of the line: Advances paid out opens every advance, a day by day business's list opening on who owes. */
  const at = (path: string) => `${path}${path.includes('?') ? '&' : path.endsWith('/advances') ? '?tab=all&' : '?'}day=${day}&branch=${other}`;
  const BOTH = CASH.flatMap((c) => [[c[0], 'on the steps', c[1], c[2], me], [c[0], 'day by day', c[1], c[2], usual]] as [string, string, ReactElement, string, Me][]);

  it.each(BOTH)('reads %s %s of that day and shop alone, whatever is chosen at the top', async (name, _, node, path, who) => {
    show(node, at(path), who);
    await waitFor(() => expect(calls.list.some((c) => c.route === RECORDS[name])).toBe(true));
    const read = calls.list.filter((c) => c.route === RECORDS[name]).map((c) => c.q);
    // Every advance: the advances of other days that still owe are checked in the same shop.
    expect(read.filter((q) => q.openOnly !== true)).toEqual([expect.objectContaining({ branchIds: [other], from: day, to: day })]);
    expect(read.every((q) => JSON.stringify(q.branchIds) === JSON.stringify([other]))).toBe(true);
    expect(calls.list.filter((c) => c.route === 'steps')).toEqual([]);
  });

  it.each([['on the steps', me], ['day by day, for a person who kept the levels', usual]] as [string, Me][])('opens the cash sales of that day and shop in All sales, %s', async (_, who) => {
    keep(user, 'sales.by', 'levels');
    show(<AllSales />, `/staff/retail/sales?day=${day}&branch=${other}&paid=cash`, who);
    await waitFor(() => expect(document.querySelector('.key-figure')?.textContent).toContain('Sold yesterday'));
    // The ways of paying of the day are read of every way, for the chips that choose one.
    const dated = calls.list.filter((c) => c.route === 'sales' && c.q.from === day && c.q.level !== 'method');
    expect(dated.length).toBeGreaterThan(0);
    expect(dated.every((c) => c.q.to === day && c.q.branchId === other && c.q.paymentMethod === 'cash')).toBe(true);
  });

  // JUSTIFICATION-A3: the screen tests the second review of #1869 asks for, tests only.
  // Review 2 of #1869: the line counts only the expenses paid from the drawer and the repayments in cash, so its list does too.
  const CASH_ONLY = [
    ['the Expenses report', <ExpensesReportScreen />, '/staff/retail/expenses-report', 'Showing only the expenses paid from the cash drawer.', 'Show every expense'],
    ['Repayments', <AdvanceList onOpen={nothing} />, '/staff/retail/advances?tab=repayments', 'Showing only the repayments paid in cash.', 'Show every repayment'],
  ] as const;
  const CASH_ONLY_BOTH = CASH_ONLY.flatMap(([name, ...c]) => [[name, 'on the steps', ...c, me], [name, 'day by day', ...c, usual]] as const);

  it.each(CASH_ONLY_BOTH)('narrows %s %s to the cash a line counts, says so at the top, and takes it away in one tap', async (name, _, node, path, words, every, who) => {
    show(node, `${at(path)}&paid=cash`, who);
    await waitFor(() => expect(calls.list.some((c) => c.route === RECORDS[name])).toBe(true));
    expect(calls.list.filter((c) => c.route === RECORDS[name]).every((c) => c.q.cashOnly === true)).toBe(true);
    expect(screen.getByRole('status').textContent).toContain(words);
    calls.list.length = 0;
    fireEvent.click(screen.getByRole('button', { name: every }));
    await waitFor(() => expect(calls.list.some((c) => c.route === RECORDS[name])).toBe(true));
    expect(calls.list.filter((c) => c.route === RECORDS[name]).every((c) => !c.q.cashOnly)).toBe(true);
    expect(screen.queryByText(words)).toBeNull();
    expect(window.location.search).not.toContain('paid=');
  });

  it.each(CASH_ONLY)('keeps %s to the cash on the steps the server adds up', async (name, node, path, words) => {
    show(node, `${path}${path.includes('?') ? '&' : '?'}paid=cash`);
    await rows();
    const asked = calls.list.filter((c) => c.route === 'steps');
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((c) => c.q.cashOnly === true && c.q.list === RECORDS[name])).toBe(true);
    expect(screen.getByRole('status').textContent).toContain(words);
  });

  // Review 3 of #1869: Totals does not narrow to the cash, so it says it counts every expense; Back to the steps keeps the cash.
  it('says the Totals of the Expenses report count every expense when the list was narrowed to the cash', async () => {
    show(<ExpensesReportScreen />, '/staff/retail/expenses-report?paid=cash');
    await rows();
    fireEvent.click(screen.getByRole('button', { name: 'Totals' }));
    expect(await screen.findByText('The totals count every expense, whatever it was paid from.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Totals' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Showing only the expenses paid from the cash drawer.'));
    expect(screen.queryByText('The totals count every expense, whatever it was paid from.')).toBeNull();
  });

  // Review 3 of #1869: the file of a list narrowed to the cash holds what is on the screen.
  it.each(CASH_ONLY)('exports only the cash of %s when the list is narrowed to it', async (_, node, path) => {
    const { exportsClient } = await import('../../../app/ui/ExportButton');
    const run = { id: 'run-1', export_key: 'k', format: 'xlsx', status: 'queued', file_name: 'File.xlsx' };
    const create = vi.spyOn(exportsClient, 'create').mockClear().mockResolvedValue(run);
    vi.spyOn(exportsClient, 'get').mockResolvedValue(run);
    show(node, `${path}${path.includes('?') ? '&' : '?'}paid=cash`);
    await rows();
    fireEvent.click(await screen.findByRole('button', { name: 'Export' }));
    fireEvent.click(await screen.findByRole('button', { name: /Excel/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[2]).toMatchObject({ cash_only: 'true' });
  });

  it('takes the last year in the flat list of Past usage on the steps, over the days taken before (review 2 of #1869)', async () => {
    const reader = { ...me, permissions: (me.permissions ?? []).filter((p) => p !== 'retail.usage.report') } as Me;
    show(<UsageHistoryPage />, `/staff/retail/usage-history?as=flat&days=${day}~${day}`, reader);
    await waitFor(() => expect(askedFrom('usageList')).toContain(day));
    fireEvent.click(await screen.findByRole('button', { name: 'Show the last year' }));
    await waitFor(() => expect(String(askedFrom('usageList').at(-1)) < '2025-11-01').toBe(true));
  });

  it.each([['on the steps', me], ['day by day', usual]] as [string, Me][])('forgets the day and shop of the line when Show takes another list of Advances, %s', async (_, who) => {
    show(<AdvanceList onOpen={nothing} />, at('/staff/retail/advances'), who);
    await waitFor(() => expect(calls.list.some((c) => c.route === 'advances')).toBe(true));
    calls.list.length = 0;
    if (who === me) {
      fireEvent.click(await screen.findByRole('button', { name: /^Show: / }));
      fireEvent.click(await within(await screen.findByRole('dialog')).findByRole('button', { name: /^Repayments/ }));
    } else fireEvent.click(await screen.findByRole('radio', { name: /^Repayments/ }));
    await waitFor(() => expect(calls.list.some((c) => c.route === (who === me ? 'steps' : 'repayments'))).toBe(true));
    expect(window.location.search).not.toMatch(/(^|[?&])(day|branch)=/);
    const read = calls.list.filter((c) => c.route === (who === me ? 'steps' : 'repayments')).map((c) => c.q);
    expect(read.some((q) => q.from === day || JSON.stringify(q.branchIds) === JSON.stringify([other]))).toBe(false);
  });

  it.each([['on the steps', me], ['day by day', usual]] as [string, Me][])('finds the same days on Back to the Cash book, %s', async (_, who) => {
    const first = show(<CashSummary />, '/staff/retail/cash-summary', who);
    fireEvent.click(await screen.findByRole('button', { name: /^Days: / }));
    fireEvent.click(await within(await screen.findByRole('dialog')).findByRole('button', { name: 'Yesterday' }));
    await waitFor(() => expect(window.location.search).toContain(`days=${day}`));
    const here = window.location.pathname + window.location.search;
    first.unmount();
    calls.list.length = 0;
    show(<CashSummary />, here, who);
    await waitFor(() => expect(calls.list.filter((c) => c.route === 'cash').map((c) => [c.q.from, c.q.to])).toEqual([[day, day]]));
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
