// @vitest-environment jsdom
import { says } from '../components/amounts-test-kit';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openFilters, pickShow, salesByLevels, shutFilters } from '../test-utils/sales-levels';
import { api } from '../api/client';
import { businessToday, daysBefore } from '../api/retail';
import { mockMe } from '../api/retail-mock';
import { StaffContext } from '../areas/staff/context';
import { OfflineProvider, type Offline } from './offline-context';
import { accessOf, forgetInMemory, isSavedCopy, keepReads, restore } from './read-cache';
import { memoryStore, scopeOf, type OfflineStore } from './store';

// The reports opened offline (issue #976, ADR-133): All sales, Sales analysis, Daily profit and Cash summary are opened once
// online and kept on the phone, then opened again with no network and a new query cache. Each shows the saved figures under
// "Saved at <date and time>, you are offline", read only, and says plainly when nothing is saved. Every name and amount is
// invented.

vi.setConfig({ testTimeout: 20000 });

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return {
    ...real,
    Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a>,
    useNavigate: () => () => Promise.resolve(),
    useRouter: () => undefined,
    useRouterState: () => ({ location: { pathname: '/staff/retail' } }),
  };
});

const me = mockMe('admin');
const branch = me.branches?.[0]?.id ?? '';
const SCOPE = scopeOf('shop-one.example.test', me.user_id ?? '');
const TODAY = businessToday();
const SAVED = /^Saved at \d{1,2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}, you are offline\./;

// Issue #1019: with the chain's own All row now always there too, a count that also names the one real group (one
// group only, so its own total and the All row's happen to match) is ambiguous by text alone; the day or amount
// group itself never starts with "All".
const notAllRow = (count: RegExp) => (name: string) => count.test(name) && !name.startsWith('All');

let online = true;
// A person with no offline support (who neither sells nor records a daily form): no copy is ever kept for them.
let noSupport = false;
let routes: Record<string, unknown> = {};

function serve() {
  const answer = (path: string) => {
    if (!online) return Promise.reject(new TypeError('Failed to fetch'));
    const data = path in routes ? routes[path] : { items: [] };
    return Promise.resolve({ data, response: new Response(null, { status: 200 }) });
  };
  vi.spyOn(api, 'GET').mockImplementation(((path: string) => answer(path)) as never);
}

// One snapshot object, as the real engine returns until something changes (useSyncExternalStore needs a stable one).
const EMPTY_OUTBOX = { items: [], syncing: false, needsSignIn: false };
const support = (reachable: boolean): Offline | null => noSupport ? null :
  ({ connectivity: { online: () => reachable, subscribe: () => () => undefined }, engine: { subscribe: () => () => undefined, snapshot: () => EMPTY_OUTBOX } }) as unknown as Offline;

function show(client: QueryClient, ui: ReactElement, reachable: boolean, shop: string = branch) {
  return render(
    <QueryClientProvider client={client}>
      <OfflineProvider value={support(reachable)}>
        <StaffContext.Provider value={{ me, branch: shop, chooseBranch: () => undefined, signOut: () => undefined, signingOut: false } as never}>{ui}</StaffContext.Provider>
      </OfflineProvider>
    </QueryClientProvider>,
  );
}

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

/** Opens the report online until `seen` shows (with no saved line), keeps it, then opens it offline from the kept copy alone. */
async function openOffline(ui: ReactElement, seen: string, store: OfflineStore = memoryStore()) {
  online = true;
  onlineManager.setOnline(true);
  const first = newClient();
  const keeper = keepReads(first, store, SCOPE, accessOf(me), () => Date.now(), 0);
  show(first, ui, true);
  await screen.findAllByText(seen, { exact: false });
  // Live figures carry no saved line.
  expect(screen.queryByTestId('saved-report')).toBeNull();
  await waitFor(async () => expect((await store.readCache(SCOPE))?.entries.length ?? 0).toBeGreaterThan(0));
  keeper.stop();
  cleanup();

  online = false;
  onlineManager.setOnline(false);
  const second = newClient();
  restore(second, await store.readCache(SCOPE), Date.now(), accessOf(me));
  show(second, ui, false);
  expect((await screen.findAllByText(seen, { exact: false })).length).toBeGreaterThan(0);
  expect((await screen.findByTestId('saved-report')).textContent).toMatch(SAVED);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByTestId('nothing-saved')).toBeNull();
  return second;
}

/** Opens the report offline on a phone that never saved it. */
async function openNeverSaved(ui: ReactElement) {
  online = false;
  onlineManager.setOnline(false);
  show(newClient(), ui, false);
  expect((await screen.findAllByTestId('nothing-saved'))[0]?.textContent).toBe('You are offline and this report is not saved on this phone yet. Open it once with internet and it will be here next time.');
  expect(screen.queryByTestId('saved-report')).toBeNull();
  expect(screen.queryByText('Loading')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
}

const profitReport = { from: daysBefore(TODAY, 6), to: TODAY, profit_minor: 345_000, rows: [{ date: TODAY, branch_id: branch, sales_minor: 900_000, cost_minor: 555_000, profit_minor: 345_000 }] };
const analysis = { from: daysBefore(TODAY, 29), to: TODAY, group: 'day', totals: { sales_minor: 1_234_000, sale_count: 41 }, series: [], top_items: [], top_categories: [] };
const cashRow = {
  branch_id: branch, business_date: TODAY, cash_takings_minor: 200_000, cash_sale_voids_minor: 0, expense_voids_minor: 0, advance_voids_minor: 0, repayment_voids_minor: 0,
  banking_voids_minor: 0, withdrawal_voids_minor: 0, expenses_minor: 30_000, advances_out_minor: 0, repayments_in_minor: 0, withdrawals_in_minor: 0, banked_minor: 100_000,
  cash_expected_minor: 70_000, ledger_basis: true, historical: false,
};

beforeEach(() => {
  online = true;
  noSupport = false;
  routes = {};
  serve();
  // The remembered drill-down place (issue #1019) is real localStorage, so a test that throws before reaching its own
  // cleanup must never leave the next one a stale place to open on.
  localStorage.clear();
  // The levels of All sales and Credit sales, as a person who chose them opens them (issue #1509).
  salesByLevels(me);
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  onlineManager.setOnline(true);
});

describe('the reports with no internet (#976)', () => {
  it('All sales shows the saved groups with the time they were saved', async () => {
    const { AllSales } = await import('../areas/staff/retail/sales');
    routes['/api/v1/retail/sales/summary'] = { items: [{ key: '2026', label: '2026', sales_count: 3, total_minor: 150_000 }], has_more: false };
    await openOffline(<AllSales />, '3 sales');
  });

  it('All sales day by day shows the saved days and the sales of the newest one (issue #1509)', async () => {
    const { AllSales } = await import('../areas/staff/retail/sales');
    localStorage.clear();
    routes['/api/v1/retail/sales/summary'] = { items: [{ key: TODAY, from: TODAY, to: TODAY, sales_count: 3, total_minor: 150_000 }], has_more: false };
    routes['/api/v1/retail/sales'] = { items: [{ id: 's-9', sale_no: 'S-000109', branch_id: branch, sale_date: TODAY, status: 'completed', payment_method: 'cash', total_minor: 150_000, paid_minor: 150_000, balance_minor: 0, buyer_name: 'Test Buyer Nine', lines: [] }], next_cursor: null };
    await openOffline(<AllSales />, 'Test Buyer Nine');
    expect(document.querySelector('.key-figure')?.textContent).toContain('UGX 150,000');
  });

  it('All sales by All items shows the saved items and the saved total (issue #1616)', async () => {
    const { AllSales } = await import('../areas/staff/retail/sales');
    window.history.replaceState(null, '', '/?by=items');
    // One answer for every level: the item the items view lists, and the same 150,000 as its total.
    routes['/api/v1/retail/sales/summary'] = { items: [{ key: 'p-1', label: 'Test Item Nine', sales_count: 3, quantity: '4.000', total_minor: 150_000 }], has_more: false };
    await openOffline(<AllSales />, 'Test Item Nine');
    expect(screen.getByText(/^4 sold/)).toBeTruthy();
    expect(document.querySelector('.key-figure')?.textContent).toContain('UGX 150,000');
  });

  it('All sales by All items says nothing is saved on a phone that never opened it (issue #1616)', async () => {
    const { AllSales } = await import('../areas/staff/retail/sales');
    window.history.replaceState(null, '', '/?by=items');
    await openNeverSaved(<AllSales />);
  });

  it('All sales day by day says nothing is saved on a phone that never opened it (issue #1509)', async () => {
    const { AllSales } = await import('../areas/staff/retail/sales');
    localStorage.clear();
    await openNeverSaved(<AllSales />);
  });

  it('Credit sales shows the saved buyers and what they owe, and says so when nothing is saved (issue #1509)', async () => {
    const { CreditSales } = await import('../areas/staff/retail/sales');
    routes['/api/v1/retail/sales/credit-buyers'] = {
      currency: 'UGX', all: { buyers: 1, owed_minor: 90_000 }, late: { buyers: 1, owed_minor: 90_000 }, soon: { buyers: 0, owed_minor: 0 }, later: { buyers: 0, owed_minor: 0 }, late_minor: 60_000, has_more: false,
      items: [{ key: 'n:test buyer ten', name: 'Test Buyer Ten', sales_count: 2, owed_minor: 90_000, late_minor: 60_000, days_left: -12, due_date: daysBefore(TODAY, 12) }],
    };
    await openOffline(<CreditSales />, 'Test Buyer Ten');
    expect(document.querySelector('.key-figure')?.textContent).toContain('UGX 90,000');
    cleanup();
    await openNeverSaved(<CreditSales />);
  });

  it('Daily profit shows the saved report with the time it was saved', async () => {
    const { ProfitPage } = await import('../areas/staff/retail/profit');
    routes['/api/v1/retail/reports/profit/daily'] = profitReport;
    await openOffline(<ProfitPage />, 'Profit for the period');
  });

  it('Sales analysis shows the saved report with the time it was saved', async () => {
    const { SalesAnalysisPage } = await import('../areas/staff/retail/sales-analysis');
    routes['/api/v1/retail/reports/sales-analysis'] = analysis;
    await openOffline(<SalesAnalysisPage />, 'Number of sales');
    expect(screen.getAllByText('41').length).toBeGreaterThan(0);
  });

  it('Cash summary shows the saved days with the time they were saved', async () => {
    const { CashSummary } = await import('../areas/staff/retail/cash-summary');
    routes['/api/v1/retail/reports/cash/daily'] = { items: [cashRow] };
    await openOffline(<CashSummary />, 'Cash expected today');
  });

  it('says plainly when a report was never saved on this phone, instead of loading for ever', async () => {
    const { ProfitPage } = await import('../areas/staff/retail/profit');
    const { SalesAnalysisPage } = await import('../areas/staff/retail/sales-analysis');
    const { CashSummary } = await import('../areas/staff/retail/cash-summary');
    const { AllSales } = await import('../areas/staff/retail/sales');
    for (const ui of [<ProfitPage key="p" />, <SalesAnalysisPage key="a" />, <CashSummary key="c" />, <AllSales key="s" />]) {
      await openNeverSaved(ui);
      cleanup();
    }
  });

  it('never shows the saved copy as live: online, it says it is getting the latest until the server answers', async () => {
    const { ProfitPage } = await import('../areas/staff/retail/profit');
    routes['/api/v1/retail/reports/profit/daily'] = profitReport;
    const store = memoryStore();
    await openOffline(<ProfitPage />, 'Profit for the period', store);
    cleanup();

    // Back online with the copy put back: the line stays, in its online words, until the server's answer replaces it.
    let answer: (v: unknown) => void = () => undefined;
    vi.spyOn(api, 'GET').mockImplementation((() => new Promise((resolve) => { answer = resolve; })) as never);
    onlineManager.setOnline(true);
    const client = newClient();
    restore(client, await store.readCache(SCOPE), Date.now(), accessOf(me));
    show(client, <ProfitPage />, true);
    expect((await screen.findByTestId('saved-report')).textContent).toMatch(/^Saved at .+\. Getting the latest figures\.$/);
    answer({ data: profitReport, response: new Response(null, { status: 200 }) });
    await waitFor(() => expect(screen.queryByTestId('saved-report')).toBeNull());
    forgetInMemory(client);
  });

  it.each([['with a server that does not answer', true], ['with no internet', false]])('says nothing of old figures on All sales with none on the page, %s (issue #1810)', async (_, reachable) => {
    const { AllSales } = await import('../areas/staff/retail/sales');
    localStorage.clear();
    const store = memoryStore();
    const first = newClient();
    const keeper = keepReads(first, store, SCOPE, accessOf(me), () => Date.now(), 0);
    show(first, <AllSales />, true);
    await waitFor(async () => expect(JSON.stringify((await store.readCache(SCOPE))?.entries ?? [])).toContain('variant-level'));
    keeper.stop();
    cleanup();
    // Of all that the page read, only whether there are sizes and colours was kept: no figure of these days.
    const copy = await store.readCache(SCOPE);
    online = false;
    onlineManager.setOnline(reachable);
    const second = newClient();
    restore(second, { ...copy!, entries: copy!.entries.filter((e) => e.queryKey.includes('variant-level')) }, Date.now(), accessOf(me));
    show(second, <AllSales />, reachable);
    if (reachable) expect((await screen.findAllByRole('alert'))[0]?.textContent).toMatch(/^The sales could not be loaded\. /);
    else expect((await screen.findAllByTestId('nothing-saved')).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('saved-report')).toBeNull();
  });

  it('takes the line away on All sales opened again at once with internet, though some reads still count as fresh (#1535)', async () => {
    const { AllSales } = await import('../areas/staff/retail/sales');
    const store = memoryStore();
    const first = newClient();
    const keeper = keepReads(first, store, SCOPE, accessOf(me), () => Date.now(), 0);
    show(first, <AllSales />, true);
    // The sizes and colours level counts as fresh for five minutes: it is the read that was never asked for again.
    const level = (e: { queryKey: readonly unknown[] }) => e.queryKey.includes('variant-level');
    await waitFor(async () => expect((await store.readCache(SCOPE))?.entries.some(level)).toBe(true));
    keeper.stop();
    cleanup();

    const again = newClient();
    restore(again, await store.readCache(SCOPE), Date.now(), accessOf(me));
    show(again, <AllSales />, true);
    expect((await screen.findByTestId('saved-report')).textContent).toMatch(/Getting the latest figures\.$/);
    await waitFor(() => expect(screen.queryByTestId('saved-report')).toBeNull());
    forgetInMemory(again);
  });

  it('shows no line on All sales when the staff area is left and opened again in the same tab (#1535)', async () => {
    const { AllSales } = await import('../areas/staff/retail/sales');
    const store = memoryStore();
    const client = newClient();
    const keeper = keepReads(client, store, SCOPE, accessOf(me), () => Date.now(), 0);
    show(client, <AllSales />, true);
    const level = (e: { queryKey: readonly unknown[] }) => e.queryKey.includes('variant-level');
    await waitFor(async () => expect((await store.readCache(SCOPE))?.entries.some(level)).toBe(true));
    keeper.stop();
    cleanup();

    // The same query cache, still holding the live answers the copy was made from.
    restore(client, await store.readCache(SCOPE), Date.now(), accessOf(me));
    expect(client.getQueryCache().getAll().filter((q) => isSavedCopy(q))).toEqual([]);
    show(client, <AllSales />, true);
    expect((await screen.findAllByRole('heading')).length).toBeGreaterThan(0);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.queryByTestId('saved-report')).toBeNull();
    forgetInMemory(client);
  });

  it('keeps the line while a copy put back twice still waits for the server (#1535)', async () => {
    const { AllSales } = await import('../areas/staff/retail/sales');
    const store = memoryStore();
    routes['/api/v1/retail/sales/summary'] = { items: [{ key: '2026', label: '2026', sales_count: 3, total_minor: 150_000 }], has_more: false };
    const client = await openOffline(<AllSales />, '3 sales', store);
    restore(client, await store.readCache(SCOPE), Date.now(), accessOf(me));
    expect((await screen.findByTestId('saved-report')).textContent).toMatch(SAVED);
    forgetInMemory(client);
  });

  it('keeps a saved list read only: no Record payment under a sale offline', async () => {
    const { CreditSales } = await import('../areas/staff/retail/sales');
    const sale = { id: 's-1', sale_no: 'S-000101', branch_id: branch, sale_date: TODAY, status: 'completed', payment_method: 'credit', total_minor: 50_000, paid_minor: 10_000, balance_minor: 40_000, lines: [] };
    routes['/api/v1/retail/sales'] = { items: [sale], next_cursor: null };
    const ui = <CreditSales />;
    online = true;
    const store = memoryStore();
    const first = newClient();
    const keeper = keepReads(first, store, SCOPE, accessOf(me), () => Date.now(), 0);
    window.history.replaceState(null, '', '/?show=owing');
    show(first, ui, true);
    expect(await screen.findByRole('button', { name: 'Record payment' })).toBeTruthy();
    await waitFor(async () => expect((await store.readCache(SCOPE))?.entries.some((e) => e.queryKey[1] === 'sales' && typeof e.queryKey[2] === 'object') ?? false).toBe(true));
    keeper.stop();
    cleanup();

    online = false;
    onlineManager.setOnline(false);
    const second = newClient();
    restore(second, await store.readCache(SCOPE), Date.now(), accessOf(me));
    window.history.replaceState(null, '', '/?show=owing');
    show(second, ui, false);
    expect((await screen.findAllByText(says(/still owes UGX 40,000/))).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Record payment' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mark as paid' })).toBeNull();
  });

  it('marks a sale opened from saved All sales as saved and offers nothing to change on it (review of #977)', async () => {
    const { OpenSale } = await import('../areas/staff/retail/sales');
    const sale = { id: 's-2', sale_no: 'S-000102', branch_id: branch, sale_date: TODAY, status: 'completed', payment_method: 'credit', total_minor: 70_000, paid_minor: 20_000, balance_minor: 50_000, lines: [] };
    routes['/api/v1/retail/sales/{sale_id}'] = sale;
    const ui = <OpenSale id="s-2" onClose={() => undefined} />;
    // Online, the live sale: no saved line, and the changes are offered.
    online = true;
    const store = memoryStore();
    const first = newClient();
    const keeper = keepReads(first, store, SCOPE, accessOf(me), () => Date.now(), 0);
    show(first, ui, true);
    expect(await screen.findByRole('button', { name: 'Record payment' })).toBeTruthy();
    expect(screen.queryByTestId('saved-report')).toBeNull();
    await waitFor(async () => expect((await store.readCache(SCOPE))?.entries.some((e) => e.queryKey[1] === 'sale') ?? false).toBe(true));
    keeper.stop();
    cleanup();

    online = false;
    onlineManager.setOnline(false);
    const second = newClient();
    restore(second, await store.readCache(SCOPE), Date.now(), accessOf(me));
    show(second, ui, false);
    expect((await screen.findByTestId('saved-report')).textContent).toMatch(SAVED);
    expect(screen.getAllByText('UGX 70,000', { exact: false }).length).toBeGreaterThan(0);
    for (const name of ['Record payment', 'Mark as paid', 'Delete this sale', 'Write off', 'Return goods']) {
      expect(screen.queryByRole('button', { name }), name).toBeNull();
    }
    expect(screen.queryByText('Return goods')).toBeNull();
    // Nor is a receipt shared from a saved copy (third review of #977).
    expect(screen.queryByText('Share receipt')).toBeNull();
  });

  it('says a sale never saved is not on this phone, instead of loading for ever', async () => {
    const { OpenSale } = await import('../areas/staff/retail/sales');
    online = false;
    onlineManager.setOnline(false);
    show(newClient(), <OpenSale id="s-404" onClose={() => undefined} />, false);
    expect((await screen.findByTestId('nothing-saved')).textContent).toBe('You are offline and this sale is not saved on this phone. A sale opens offline after you have seen it with internet, if it is from the last 30 days or still owes money.');
    expect(screen.queryByText('Loading')).toBeNull();
  });

  it('never promises a saved copy to a person whose phone keeps none (review of #977)', async () => {
    const { ProfitPage } = await import('../areas/staff/retail/profit');
    noSupport = true;
    online = false;
    onlineManager.setOnline(false);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    show(newClient(), <ProfitPage />, false);
    expect((await screen.findByTestId('nothing-saved')).textContent).toBe('You are offline. This report opens when you are back online.');
  });

  it('never promises a copy of a day older than 30 days, which is never kept (second review of #977)', async () => {
    const { NothingSaved } = await import('./saved-report');
    const { trimmed } = await import('./read-cache');
    const old = daysBefore(TODAY, 40);
    // Opened online, that day's sales are not kept at all...
    expect(trimmed(['retail', 'sales', { from: old, to: old }], { pages: [{ items: [{ id: 's-9', sale_date: old, balance_minor: 0 }] }], pageParams: [null] }, Date.now())).toBeUndefined();
    // ...so offline the day says why, and never asks to open it again with internet.
    show(newClient(), <NothingSaved from={old} />, false);
    expect(screen.getByTestId('nothing-saved').textContent).toBe('You are offline. Sales older than 30 days are not saved on this phone, so these open when you are back online.');
    cleanup();
    show(newClient(), <NothingSaved from={daysBefore(TODAY, 3)} />, false);
    expect(screen.getByTestId('nothing-saved').textContent).toContain('Open it once with internet');
  });

  it('offers nothing to change on a saved sale online until the server has answered (second review of #977)', async () => {
    const { OpenSale } = await import('../areas/staff/retail/sales');
    const key = ['retail', 'sale', 's-3'];
    const sale = { id: 's-3', sale_no: 'S-000103', branch_id: branch, sale_date: TODAY, status: 'completed', payment_method: 'credit', total_minor: 60_000, paid_minor: 10_000, balance_minor: 50_000, lines: [] };
    let answer: (v: unknown) => void = () => undefined;
    // The sale itself waits for the server; every other read answers at once.
    vi.spyOn(api, 'GET').mockImplementation(((path: string) => path === '/api/v1/retail/sales/{sale_id}'
      ? new Promise((resolve) => { answer = resolve; })
      : Promise.resolve({ data: { items: [] }, response: new Response(null, { status: 200 }) })) as never);
    const client = newClient();
    const entry = { queryKey: key, queryHash: JSON.stringify(key), state: { data: sale, dataUpdatedAt: Date.now() - 3_600_000, status: 'success', fetchStatus: 'idle', error: null, dataUpdateCount: 1, errorUpdateCount: 0, errorUpdatedAt: 0, fetchFailureCount: 0, fetchFailureReason: null, fetchMeta: null, isInvalidated: false } };
    restore(client, { savedAt: Date.now(), access: accessOf(me), entries: [entry as never] }, Date.now(), accessOf(me));
    show(client, <OpenSale id="s-3" onClose={() => undefined} />, true);
    expect((await screen.findByTestId('saved-report')).textContent).toContain('Getting the latest figures.');
    expect(screen.queryByRole('button', { name: 'Record payment' })).toBeNull();
    // The server answers: the live sale, with its changes.
    answer({ data: sale, response: new Response(null, { status: 200 }) });
    expect(await screen.findByRole('button', { name: 'Record payment' })).toBeTruthy();
    expect(screen.queryByTestId('saved-report')).toBeNull();
    forgetInMemory(client);
  });

  it('says nothing is saved, not a network error, when the phone is online but the server cannot be reached', async () => {
    const { CashSummary } = await import('../areas/staff/retail/cash-summary');
    const { markDropped } = await import('../api/client');
    vi.spyOn(api, 'GET').mockImplementation((() => Promise.reject(markDropped(new TypeError('Failed to fetch')))) as never);
    onlineManager.setOnline(true);
    // The ping says the server cannot be reached, while React Query still takes the phone as online.
    show(newClient(), <CashSummary />, false);
    expect(await screen.findByTestId('nothing-saved')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('offers no Record payment on a saved list online when its refresh fails (third review of #977)', async () => {
    const { CreditSales } = await import('../areas/staff/retail/sales');
    const sale = { id: 's-4', sale_no: 'S-000104', branch_id: branch, sale_date: TODAY, status: 'completed', payment_method: 'credit', total_minor: 80_000, paid_minor: 30_000, balance_minor: 50_000, lines: [] };
    routes['/api/v1/retail/sales'] = { items: [sale], next_cursor: null };
    const store = memoryStore();
    const first = newClient();
    const keeper = keepReads(first, store, SCOPE, accessOf(me), () => Date.now(), 0);
    window.history.replaceState(null, '', '/?show=owing');
    show(first, <CreditSales />, true);
    expect(await screen.findByRole('button', { name: 'Record payment' })).toBeTruthy();
    await waitFor(async () => expect((await store.readCache(SCOPE))?.entries.some((e) => e.queryKey[1] === 'sales' && typeof e.queryKey[2] === 'object') ?? false).toBe(true));
    keeper.stop();
    cleanup();

    // Back online, the copy is put back and its refresh fails with a server error.
    vi.spyOn(api, 'GET').mockImplementation(((path: string) => path === '/api/v1/retail/sales'
      ? Promise.reject(new Error('Server error'))
      : Promise.resolve({ data: { items: [] }, response: new Response(null, { status: 200 }) })) as never);
    const second = newClient();
    restore(second, await store.readCache(SCOPE), Date.now(), accessOf(me));
    window.history.replaceState(null, '', '/?show=owing');
    show(second, <CreditSales />, true);
    expect((await screen.findAllByText(says(/still owes UGX 50,000/))).length).toBeGreaterThan(0);
    await screen.findByText('Server error');
    expect(screen.queryByRole('button', { name: 'Record payment' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mark as paid' })).toBeNull();
    forgetInMemory(second);
  });

  it('opens a day older than 30 days in saved All sales and says it is never saved, through the chain (third review of #977)', async () => {
    const { AllSales } = await import('../areas/staff/retail/sales');
    const { chainUser, writeChain } = await import('../areas/staff/retail/sales-chain-state');
    const old = daysBefore(TODAY, 40);
    writeChain(chainUser(me), 'all', ['day']);
    routes['/api/v1/retail/sales/summary'] = { items: [{ key: old, from: old, to: old, sales_count: 2, total_minor: 90_000 }], has_more: false };
    routes['/api/v1/retail/sales'] = { items: [{ id: 's-5', sale_date: old, status: 'completed', payment_method: 'cash', total_minor: 90_000, paid_minor: 90_000, balance_minor: 0, branch_id: branch, lines: [] }], next_cursor: null };
    const store = memoryStore();
    const first = newClient();
    const keeper = keepReads(first, store, SCOPE, accessOf(me), () => Date.now(), 0);
    show(first, <AllSales />, true);
    // Online: the day's group, opened, lists its sale.
    fireEvent.click(await screen.findByRole('button', { name: notAllRow(/2 sales/) }));
    expect((await screen.findAllByRole('button', { name: /^Open the sale of/ })).length).toBe(1);
    await waitFor(async () => expect((await store.readCache(SCOPE))?.entries.some((e) => e.queryKey[2] === 'summary') ?? false).toBe(true));
    keeper.stop();
    // The day's sales were not kept: the period starts more than 30 days ago.
    expect((await store.readCache(SCOPE))?.entries.some((e) => e.queryKey[1] === 'sales' && typeof e.queryKey[2] === 'object')).toBe(false);
    cleanup();

    // Offline: the saved groups show (the chain's LevelList), and the day opened says it is never saved. The remembered
    // place (issue #1019) already has it open from the first click, with nothing further to click here for it.
    online = false;
    onlineManager.setOnline(false);
    const second = newClient();
    restore(second, await store.readCache(SCOPE), Date.now(), accessOf(me));
    show(second, <AllSales />, false);
    expect((await screen.findByTestId('nothing-saved')).textContent).toBe('You are offline. Sales older than 30 days are not saved on this phone, so these open when you are back online.');
    expect(screen.queryByText('Open it once with internet', { exact: false })).toBeNull();
    writeChain(chainUser(me), 'all', []);
    localStorage.clear();
  });

  it('shows saved figures with no raw network error when the server cannot be reached (third review of #977)', async () => {
    const { ProfitPage } = await import('../areas/staff/retail/profit');
    const { markDropped } = await import('../api/client');
    routes['/api/v1/retail/reports/profit/daily'] = profitReport;
    const store = memoryStore();
    await openOffline(<ProfitPage />, 'Profit for the period', store);
    cleanup();

    // Wi-Fi with no internet: React Query still takes the phone as online and reads again; the network drops the read.
    onlineManager.setOnline(true);
    vi.spyOn(api, 'GET').mockImplementation((() => Promise.reject(markDropped(new TypeError('Failed to fetch')))) as never);
    const client = newClient();
    restore(client, await store.readCache(SCOPE), Date.now(), accessOf(me));
    show(client, <ProfitPage />, false);
    expect((await screen.findByTestId('saved-report')).textContent).toMatch(SAVED);
    await waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ['retail', 'profit'] }).some((q) => q.state.status === 'error')).toBe(true));
    expect(screen.getAllByText('Profit for the period').length).toBeGreaterThan(0);
    expect(screen.queryByRole('alert')).toBeNull();
    forgetInMemory(client);
  });

  it('offers no Record payment on the rows of the last search shown while the next one loads (fourth review of #977), and no such row under another filter (issue #1749)', async () => {
    const { CreditSales } = await import('../areas/staff/retail/sales');
    const sale = { id: 's-6', sale_no: 'S-000106', branch_id: branch, sale_date: TODAY, status: 'completed', payment_method: 'credit', total_minor: 40_000, paid_minor: 10_000, balance_minor: 30_000, lines: [] };
    let calls = 0;
    // The first list answers; every list after it waits for the server.
    vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
      if (path !== '/api/v1/retail/sales') return Promise.resolve({ data: { items: [] }, response: new Response(null, { status: 200 }) });
      calls += 1;
      return calls === 1 ? Promise.resolve({ data: { items: [sale], next_cursor: null }, response: new Response(null, { status: 200 }) }) : new Promise(() => undefined);
    }) as never);
    window.history.replaceState(null, '', '/?show=owing');
    show(newClient(), <CreditSales />, true);
    expect(await screen.findByRole('button', { name: 'Record payment' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Buyer, phone or sale number'), { target: { value: 'Test' } });
    await waitFor(() => expect(calls).toBe(2));
    // The rows stay on screen while the search loads, with nothing to change on them.
    expect(screen.getAllByText(says(/still owes UGX 30,000/)).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Record payment' })).toBeNull();
    pickShow('Still owing', 'Overdue');
    await waitFor(() => expect(screen.queryByText(says(/still owes UGX 30,000/))).toBeNull());
  });

  it('offline, a filter never saved says so instead of keeping the last filter\'s rows (fifth review of #977)', async () => {
    const { CreditSales } = await import('../areas/staff/retail/sales');
    const sale = { id: 's-7', sale_no: 'S-000107', branch_id: branch, sale_date: TODAY, status: 'completed', payment_method: 'credit', total_minor: 45_000, paid_minor: 5_000, balance_minor: 40_000, lines: [] };
    routes['/api/v1/retail/sales'] = { items: [sale], next_cursor: null };
    const store = memoryStore();
    const first = newClient();
    const keeper = keepReads(first, store, SCOPE, accessOf(me), () => Date.now(), 0);
    window.history.replaceState(null, '', '/?show=owing');
    show(first, <CreditSales />, true);
    expect(await screen.findByRole('button', { name: 'Record payment' })).toBeTruthy();
    await waitFor(async () => expect((await store.readCache(SCOPE))?.entries.some((e) => e.queryKey[1] === 'sales' && typeof e.queryKey[2] === 'object') ?? false).toBe(true));
    keeper.stop();
    cleanup();

    online = false;
    onlineManager.setOnline(false);
    const second = newClient();
    restore(second, await store.readCache(SCOPE), Date.now(), accessOf(me));
    window.history.replaceState(null, '', '/?show=owing');
    show(second, <CreditSales />, false);
    expect((await screen.findAllByText(says(/still owes UGX 40,000/))).length).toBeGreaterThan(0);
    // Overdue was never opened online: the owing rows go, and the list says nothing is saved.
    pickShow('Still owing', 'Overdue');
    expect(await screen.findByTestId('nothing-saved')).toBeTruthy();
    expect(screen.queryByText(says(/still owes UGX 40,000/))).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('offline with every shop, the shop totals say Not saved, never Loading for ever (fifth review of #977)', async () => {
    const { AllSales } = await import('../areas/staff/retail/sales');
    const { SalesAnalysisPage } = await import('../areas/staff/retail/sales-analysis');
    const { chainUser, writeChain } = await import('../areas/staff/retail/sales-chain-state');
    // The row of shop chips shows on All sales only once Shop is out of the Group by order (issue #1060): with it in,
    // the shops are the list's own first level, which says Nothing saved the same way.
    writeChain(chainUser(me), 'all', ['year']);
    online = false;
    onlineManager.setOnline(false);
    for (const ui of [<AllSales key="s" />, <SalesAnalysisPage key="a" />]) {
      show(newClient(), ui, false, 'all');
      expect(await screen.findByText('The shop totals are not saved on this phone. They show when you are back online.')).toBeTruthy();
      expect(screen.getAllByText('Not saved').length).toBeGreaterThan(0);
      expect(screen.queryByText('Loading')).toBeNull();
      expect(screen.getAllByTestId('nothing-saved').length).toBeGreaterThan(0);
      cleanup();
    }
    writeChain(chainUser(me), 'all', []);
    localStorage.clear();
  });

  it('offline, All sales grouped by amount offers no Record payment inside the groups (fifth review of #977)', async () => {
    const { AllSales } = await import('../areas/staff/retail/sales');
    const { chainUser, writeChain } = await import('../areas/staff/retail/sales-chain-state');
    writeChain(chainUser(me), 'all', ['day']);
    const sale = { id: 's-8', sale_no: 'S-000108', branch_id: branch, sale_date: TODAY, status: 'completed', payment_method: 'credit', total_minor: 70_000, paid_minor: 20_000, balance_minor: 50_000, lines: [] };
    routes['/api/v1/retail/sales/summary'] = { items: [{ key: TODAY, from: TODAY, to: TODAY, sales_count: 1, total_minor: 70_000 }], has_more: false };
    routes['/api/v1/retail/sales'] = { items: [sale], next_cursor: null };
    // `fresh`: false the second time (issue #1019), when the remembered place has already opened the one day from the
    // first call, with nothing left to click for that step.
    const openGrouped = async (fresh = true) => {
      // The second mount is a reload of the same address, which keeps Group by amount on (issue #1075): tick it only if off.
      await openFilters();
      const byAmount = screen.getByLabelText('Group by amount') as HTMLInputElement;
      if (!byAmount.checked) fireEvent.click(byAmount);
      await shutFilters();
      if (fresh) fireEvent.click(await screen.findByRole('button', { name: notAllRow(/1 sale/) }));
      const expand = await screen.findByRole('button', { name: 'Expand all' }).catch(() => null);
      if (expand && !(expand as HTMLButtonElement).disabled) fireEvent.click(expand);
      else {
        // Expand all is only offered with more than one amount group; the day's one group may already be open by
        // itself (12 or fewer groups start open), so only a still-collapsed one needs its own header clicked.
        const bucket = await screen.findByRole('button', { name: notAllRow(/1 sale/) });
        if (bucket.getAttribute('aria-expanded') === 'false') fireEvent.click(bucket);
      }
    };
    const store = memoryStore();
    const first = newClient();
    const keeper = keepReads(first, store, SCOPE, accessOf(me), () => Date.now(), 0);
    show(first, <AllSales />, true);
    await openGrouped();
    expect(await screen.findByRole('button', { name: 'Record payment' })).toBeTruthy();
    await waitFor(async () => expect((await store.readCache(SCOPE))?.entries.some((e) => e.queryKey[1] === 'sales' && typeof e.queryKey[2] === 'object') ?? false).toBe(true));
    keeper.stop();
    cleanup();

    online = false;
    onlineManager.setOnline(false);
    const second = newClient();
    restore(second, await store.readCache(SCOPE), Date.now(), accessOf(me));
    show(second, <AllSales />, false);
    await openGrouped(false);
    expect((await screen.findAllByText(says(/still owes UGX 50,000/))).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Record payment' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mark as paid' })).toBeNull();
    writeChain(chainUser(me), 'all', []);
    localStorage.clear();
  });

  it('offline, choosing a shop never saved says so instead of keeping every shop\'s groups (fifth review of #977)', async () => {
    const { AllSales } = await import('../areas/staff/retail/sales');
    const { chainUser, writeChain } = await import('../areas/staff/retail/sales-chain-state');
    writeChain(chainUser(me), 'all', ['day']);
    routes['/api/v1/retail/sales/summary'] = { items: [{ key: TODAY, label: 'Test Shop Group', from: TODAY, to: TODAY, sales_count: 4, total_minor: 120_000 }], has_more: false };
    const store = memoryStore();
    const first = newClient();
    const keeper = keepReads(first, store, SCOPE, accessOf(me), () => Date.now(), 0);
    show(first, <AllSales />, true, 'all');
    expect((await screen.findAllByRole('button', { name: /4 sales/ })).length).toBeGreaterThan(0);
    await waitFor(async () => expect((await store.readCache(SCOPE))?.entries.length ?? 0).toBeGreaterThan(0));
    keeper.stop();
    cleanup();

    online = false;
    onlineManager.setOnline(false);
    const second = newClient();
    restore(second, await store.readCache(SCOPE), Date.now(), accessOf(me));
    show(second, <AllSales />, false, 'all');
    expect((await screen.findAllByRole('button', { name: /4 sales/ })).length).toBeGreaterThan(0);
    // One shop of the list, never opened online on its own.
    const chips = screen.getByRole('group', { name: 'Shops' }).querySelectorAll('button');
    const one = [...chips].find((b) => b.getAttribute('aria-pressed') === 'false');
    expect(one).toBeTruthy();
    fireEvent.click(one!);
    expect(await screen.findByTestId('nothing-saved')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /4 sales/ })).toBeNull();
    writeChain(chainUser(me), 'all', []);
    localStorage.clear();
  });
});
