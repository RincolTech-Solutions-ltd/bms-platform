// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OfflineStore } from './store';

// Issue #1824: Fix of a refused entry first keeps its draft in the tab and then takes the entry off the phone. An app that closes between the two opens with
// the entry in one place, never in the list and in the form at once. Each start of the app here is a page load: the modules are read again, and only what
// the tab and the phone keep is there. Every person, shop, name and figure is invented.

vi.setConfig({ testTimeout: 60_000 });

const load = async () => {
  const [{ retail, businessToday }, { createMockRetail, mockMe }, { SyncStatus }, { StaffContext }, { StocktakePage }, { RecordExpenseScreen }, { DoneToast }, { COUNT_FIX_DRAFT }, { offlineEntry }, { EntryState }, { OfflineProvider, useOutbox }, { testOffline }, { rememberOnline }] = await Promise.all([
    import('../api/retail'), import('../api/retail-mock'), import('./sync-status'), import('../areas/staff/context'), import('../areas/staff/retail/stocktake'), import('../areas/staff/retail/expenses'),
    import('../areas/staff/retail/toast'), import('../areas/staff/retail/count-save-state'), import('./entries'), import('./entry-state'), import('./offline-context'), import('./test-kit'), import('./connectivity'),
  ]);
  return { retail, businessToday, createMockRetail, mockMe, SyncStatus, StaffContext, StocktakePage, RecordExpenseScreen, DoneToast, COUNT_FIX_DRAFT, offlineEntry, EntryState, OfflineProvider, useOutbox, testOffline, rememberOnline };
};
type App = Awaited<ReturnType<typeof load>>;

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.open = true; };
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(cleanup);

const ID = 'k-refused';
const KINDS = [
  { what: 'an expense', page: (a: App): ReactElement => <a.RecordExpenseScreen />, name: (_: App, uid: string, shop: string) => `expense:${uid}:${shop}`, shows: async (it: boolean) => { await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>(/^Amount/).value).toBe(it ? '400' : '')); } },
  { what: 'a stock count', page: (a: App): ReactElement => <a.StocktakePage />, name: (a: App) => a.COUNT_FIX_DRAFT, shows: async (it: boolean) => { await screen.findByRole('button', { name: it ? /\(1 counted\)/ : /\(0 counted\)/ }); } },
];
type Kind = (typeof KINDS)[number];
const ALL = KINDS.flatMap((k) => [{ ...k, open: true }, { ...k, open: false }]);

/** A start of the app on the phone that has `store`, with the page of the form open or another one. */
async function start(k: Kind, { store, at = 0, open = true }: { store?: OfflineStore; at?: number; open?: boolean } = {}) {
  cleanup();
  vi.resetModules();
  const app = await load();
  const me = app.mockMe('admin');
  const shops = (me.branches ?? []).map((b) => b.id ?? '');
  const today = app.businessToday();
  app.rememberOnline(new Date(Date.now() - 60_000).toUTCString());
  Object.assign(app.retail, app.createMockRetail(), { listOpenStocktakes: async () => [], listStock: async () => [{ product_id: 'p1', code: 'P1', description: 'Test item', unit: 'pc', qty: '9.000' }] });
  const phone = app.testOffline(me, { online: false, store })!;
  const draftName = k.name(app, me.user_id ?? '', shops[0]!);
  if (!store) {
    const now = new Date();
    const entry = k.what === 'an expense'
      ? app.offlineEntry({ kind: 'expense', key: ID, scope: phone.scope, branchId: shops[0]!, branchName: 'Test Shop A', body: { branch_id: shops[0]!, amount_minor: 400 }, amountMinor: 400, now, fix: { to: '/staff/retail/expenses/new', draftName, draft: { date: today, categoryId: 'c1', itemId: 'i1', partyId: '', amount: '400', explanation: '' }, dayChosen: false } })
      : app.offlineEntry({ kind: 'stocktake', key: ID, scope: phone.scope, branchId: shops[0]!, branchName: 'Test Shop A', now, body: { branch_id: shops[0]!, commit: true, acknowledged: [], lines: [{ product_id: 'p1', counted_qty: '8.000' }] }, fix: { to: '/staff/retail/stocktake', draftName, draft: { branchId: shops[0]!, counts: { p1: '8' }, packCounts: {}, listed: ['p1'], done: ['p1'], madeAt: now.getTime(), onlineAsOf: new Date(now.getTime() - 60_000).toISOString() } } });
    await phone.store.putItem({ ...entry, state: 'failed', attempts: 1, error: { code: 'validation_failed', message: 'Test refusal.' } });
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['retail', 'expense-categories', true], [{ id: 'c1', name: 'Test Transport', active: true, version: 1, items: [{ id: 'i1', name: 'Test Fuel', requires_explanation: false, active: true, version: 1 }] }]);
  client.setQueryData(['retail', 'cash-parties'], []);
  const root = createRootRoute();
  const router = createRouter({ routeTree: root.addChildren([createRoute({ getParentRoute: () => root, path: '$' })]), history: createMemoryHistory({ initialEntries: ['/staff/retail/stock'] }) });
  const Rows = () => <>{app.useOutbox().items.map((i) => <div key={i.id} data-testid={`row-${i.id}`}><app.EntryState item={i} /></div>)}</>;
  let show: (now: boolean) => void = () => undefined;
  const Shell = () => {
    const [shop, setShop] = useState(shops[at]!);
    const [page, setPage] = useState(open);
    show = setPage;
    return <app.StaffContext.Provider value={{ me, branch: shop, chooseBranch: (id: string) => { setShop(id); return true; } }}><app.SyncStatus /><Rows />{page && k.page(app)}<app.DoneToast /></app.StaffContext.Provider>;
  };
  render(<RouterContextProvider router={router as never}><QueryClientProvider client={client}><app.OfflineProvider value={phone}><Shell /></app.OfflineProvider></QueryClientProvider></RouterContextProvider>);
  await act(async () => { await phone.engine.load(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  return { phone, draftName, openPage: () => act(async () => show(true)), other: () => app.testOffline(me, { online: false, store: phone.store })! };
}
const row = () => screen.queryByTestId(`row-${ID}`);
const fix = () => act(async () => void fireEvent.click(within(row()!).getByRole('button', { name: 'Fix' })));
const inTab = (name: string) => sessionStorage.getItem(`retail-draft-busy:${name}`) === '1';
const toasts = () => [...document.querySelectorAll('.toast-words')].map((t) => t.textContent).join(' ');
const LOOK_FIRST = 'The app closed while you were fixing this. Check the list before you save it: it may be recorded already.';
const NEVER = new Promise<never>(() => undefined);

describe('an app that closes in the middle of Fix of a refused entry', () => {
  it.each(ALL)('$what, before it was taken off the phone: at the next start it is in its form and not in the list (its page is open: $open)', async ({ open, ...k }) => {
    const first = await start(k);
    vi.spyOn(first.phone.engine, 'takeBack').mockReturnValue(NEVER);
    await fix();
    expect(row()).toBeTruthy();
    expect(inTab(first.draftName)).toBe(true);
    const next = await start(k, { store: first.phone.store, open });
    await waitFor(() => expect(row()).toBeNull());
    expect(toasts()).toMatch(/that you were fixing is in its form\. It is not saved yet\./);
    if (!open) await next.openPage();
    await k.shows(true);
    expect(await first.phone.store.allOutbox()).toEqual([]);
  });

  it.each(ALL)('$what, just after it was taken off: nothing of it is lost (its page is open: $open)', async ({ open, ...k }) => {
    const first = await start(k);
    const real = first.phone.engine.takeBack.bind(first.phone.engine);
    vi.spyOn(first.phone.engine, 'takeBack').mockImplementation(async (id, how) => { await real(id, how); return NEVER; });
    await fix();
    const next = await start(k, { store: first.phone.store, open });
    if (!open) await next.openPage();
    await k.shows(true);
    expect(row()).toBeNull();
    // This tab took it off itself, so there is nothing to look for.
    expect(screen.queryByText(LOOK_FIRST)).toBeNull();
  });

  // Review of #1858: another tab sent it again meanwhile and had no answer, so it may be recorded. Under a new key it would be recorded twice.
  it.each(KINDS)('$what that may be recorded by the next start: it stays in the list and its form is empty', async (k) => {
    const first = await start(k);
    vi.spyOn(first.phone.engine, 'takeBack').mockReturnValue(NEVER);
    await fix();
    const [item] = await first.phone.store.allOutbox();
    await first.phone.store.putItem({ ...item!, attempts: 9, error: { code: 'not_taken_after_retries', message: 'Test no answer.' } });
    const next = await start(k, { store: first.phone.store });
    expect(row()).toBeTruthy();
    expect(await first.phone.store.allOutbox()).toHaveLength(1);
    expect(inTab(next.draftName)).toBe(false);
    await k.shows(false);
  });

  it.each(ALL)('$what that is off the phone with no sign of why: its form has it and says to check the list first (its page is open: $open)', async ({ open, ...k }) => {
    const first = await start(k);
    vi.spyOn(first.phone.engine, 'takeBack').mockReturnValue(NEVER);
    await fix();
    await first.phone.store.deleteItem(ID);
    const next = await start(k, { store: first.phone.store, open });
    if (!open) await next.openPage();
    await k.shows(true);
    expect(screen.getAllByText(LOOK_FIRST)).toHaveLength(1);
  });

  it('an expense that is off the phone with no sign of why: the line stays at a later start, and goes with what was typed', async () => {
    const k = KINDS[0]!;
    const first = await start(k);
    vi.spyOn(first.phone.engine, 'takeBack').mockReturnValue(NEVER);
    await fix();
    await first.phone.store.deleteItem(ID);
    await start(k, { store: first.phone.store });
    const next = await start(k, { store: first.phone.store });
    await k.shows(true);
    expect(screen.getByText(LOOK_FIRST)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: '500' } });
    expect(screen.getByText(LOOK_FIRST)).toBeTruthy();
    cleanup();
    await act(async () => { const { forgetDraft } = await import('../areas/staff/retail/idempotency'); forgetDraft(next.draftName); });
    await start(k, { store: first.phone.store });
    await k.shows(false);
    expect(screen.queryByText(LOOK_FIRST)).toBeNull();
  });

  it.each(KINDS)('$what, and the phone cannot write at the next start: it stays in the list and its form is empty, and Fix opens it later', async (k) => {
    const first = await start(k);
    vi.spyOn(first.phone.engine, 'takeBack').mockReturnValue(NEVER);
    await fix();
    const settle = vi.spyOn(first.phone.store, 'settle').mockRejectedValue(new Error('full'));
    await start(k, { store: first.phone.store });
    expect(row()).toBeTruthy();
    await k.shows(false);
    settle.mockRestore();
    await fix();
    await k.shows(true);
    expect(row()).toBeNull();
  });

  it.each(KINDS)('$what, and another tab discarded it before the next start: it is nowhere', async (k) => {
    const first = await start(k);
    vi.spyOn(first.phone.engine, 'takeBack').mockReturnValue(NEVER);
    await fix();
    const tabB = first.other();
    await tabB.engine.load();
    await tabB.engine.takeBack(ID, 'discarded');
    const next = await start(k, { store: first.phone.store });
    await k.shows(false);
    expect(row()).toBeNull();
    expect(inTab(next.draftName)).toBe(false);
  });

  it.each(KINDS)('$what of a shop that is not in use at the next start: it stays in the list, where it says which shop, and no form holds it', async (k) => {
    const first = await start(k);
    vi.spyOn(first.phone.engine, 'takeBack').mockReturnValue(NEVER);
    await fix();
    const next = await start(k, { store: first.phone.store, at: 1 });
    expect(row()).toBeTruthy();
    expect(inTab(next.draftName)).toBe(false);
    await k.shows(false);
    await fix();
    await k.shows(true);
    expect(row()).toBeNull();
  });
});
