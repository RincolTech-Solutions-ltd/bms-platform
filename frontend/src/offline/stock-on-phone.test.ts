import { QueryClient, QueryObserver, onlineManager } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retail } from '../api/retail';
import { READ_CACHE_MAX_BYTES, entryOf, forgetInMemory, keepReads, restore, isSavedCopy, sizeAbout } from './read-cache';
import { STOCK_AGE_MS, STOCK_STARTS_AFTER_MS, answerFromWhole, readInBackground } from './stock-on-phone';
import { memoryStore } from './store';
import { testConnectivity } from './test-kit';
import { CATEGORIES_KEY, unfilteredKey } from './whole-stock';

// Issue #1391 (ADR-262): the whole stock list read in the background, put right, kept in its own record, and answered from. Made-up data.

const [A, B] = ['shop-a', 'shop-b'];
const EVERY = 15 * 60_000;
const START = Date.UTC(2027, 0, 1, 8);
const list = (a: number, b = 3, extra: object = {}) => ({
  branches: [{ id: A, code: 'A', name: 'Test Shop A' }, { id: B, code: 'B', name: 'Test Shop B' }], closed_branches: 0,
  items: [{ product_id: 'p1', code: 'ONE', description: 'Blue sample', category_id: 'c1', sell_minor: 100, total_qty: `${a + b}.000`, negative: false, balances: [{ branch_id: A, qty: `${a}.000`, negative: false }, { branch_id: B, qty: `${b}.000`, negative: false }], ...extra }],
});
const shopRow = (qty: number) => [{ product_id: 'p1', code: 'ONE', description: 'Blue sample', category_id: 'c1', sell_minor: 100, qty: `${qty}.000`, negative: false }];
const me = (over = {}) => ({ permissions: ['retail.stock.read'], branches: [{ id: A }, { id: B }], module_capabilities: {}, ...over }) as never;
const shopKey = (id: string) => [...unfilteredKey(id)];

let client: QueryClient;
const all = vi.spyOn(retail, 'listStockAllBranches');
const one = vi.spyOn(retail, 'listStock');
const chips = vi.spyOn(retail, 'listCategories');
beforeEach(() => {
  vi.useFakeTimers({ now: START });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.mount();
  onlineManager.setOnline(true);
  all.mockReset().mockResolvedValue(list(2) as never);
  one.mockReset().mockResolvedValue(shopRow(2) as never);
  chips.mockReset().mockResolvedValue([] as never);
});
afterEach(() => {
  client.unmount();
  client.clear();
  vi.useRealTimers();
  onlineManager.setOnline(true);
});
const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('the read in the background', () => {
  it('starts after the first screen, and comes again only when the list is old', async () => {
    const stop = readInBackground(client, me(), testConnectivity(true), { everyMs: EVERY });
    await later(STOCK_STARTS_AFTER_MS - 1);
    expect(all).not.toHaveBeenCalled();
    await later(1000);
    expect(all).toHaveBeenCalledTimes(1);
    await later(EVERY);
    expect(all).toHaveBeenCalledTimes(1);
    await later(EVERY);
    expect(all).toHaveBeenCalledTimes(2);
    expect(STOCK_AGE_MS).toBeLessThan(2 * EVERY);
    stop();
    await later(10 * EVERY);
    expect(all).toHaveBeenCalledTimes(2);
  });
  it('waits for the items copy and for what the screen is reading', async () => {
    let ready = () => {};
    let answered = () => {};
    const stop = readInBackground(client, me(), testConnectivity(true), { everyMs: EVERY, first: () => new Promise<void>((done) => { ready = done; }) });
    await later(60_000);
    expect(all).not.toHaveBeenCalled();
    void client.fetchQuery({ queryKey: ['retail', 'sales'], queryFn: () => new Promise((done) => { answered = () => done([]); }) });
    ready();
    await later(5_000);
    expect(all).not.toHaveBeenCalled();
    answered();
    await later(2_000);
    expect(all).toHaveBeenCalledTimes(1);
    stop();
  });
  it('reads the list of the one shop of a person who has one, and nothing for a person who may not read stock', async () => {
    const stop = readInBackground(client, me({ branches: [{ id: A }] }), testConnectivity(true), { everyMs: EVERY });
    const none = readInBackground(client, me({ permissions: [] }), testConnectivity(true), { everyMs: EVERY });
    await later(10_000);
    expect(one).toHaveBeenCalledTimes(1);
    expect(one.mock.calls[0]![0]).toMatchObject({ branchId: A });
    expect(all).not.toHaveBeenCalled();
    stop();
    none();
  });
  it('a failure is said nowhere, leaves the list of before, and is tried again', async () => {
    all.mockRejectedValueOnce(new Error('made-up failure'));
    const stop = readInBackground(client, me(), testConnectivity(true), { everyMs: EVERY });
    await later(10_000);
    expect(client.getQueryCache().getAll().filter((q) => q.state.status === 'error')).toEqual([]);
    await later(3 * 60_000);
    expect(client.getQueryData(unfilteredKey(null))).toEqual(list(2));
    all.mockRejectedValueOnce(new Error('made-up failure'));
    await later(2 * EVERY - 3 * 60_000);
    expect(client.getQueryState(unfilteredKey(null))).toMatchObject({ status: 'success', error: null, data: list(2) });
    stop();
  });
  it('asks nothing with no internet, and reads when it is back', async () => {
    const line = testConnectivity(false);
    const stop = readInBackground(client, me(), line, { everyMs: EVERY });
    await later(3 * EVERY);
    expect(all).not.toHaveBeenCalled();
    line.set(true);
    await later(10_000);
    expect(all).toHaveBeenCalledTimes(1);
    stop();
  });
  it('is the same read as the page: a list on screen is not read a second time', async () => {
    const page = new QueryObserver(client, { queryKey: unfilteredKey(null), queryFn: () => retail.listStockAllBranches({}) });
    const leave = page.subscribe(() => undefined);
    const stop = readInBackground(client, me(), testConnectivity(true), { everyMs: EVERY });
    await later(4 * EVERY);
    expect(all).toHaveBeenCalledTimes(1);
    leave();
    stop();
  });
});

describe('a list answered from the whole one', () => {
  const open = (queryKey: readonly unknown[]) => {
    const page = new QueryObserver(client, { queryKey: [...queryKey], queryFn: () => retail.listStock({ branchId: A }) as Promise<unknown> });
    return { page, leave: page.subscribe(() => undefined) };
  };
  const read = (queryKey: readonly unknown[], data: unknown) => client.fetchQuery({ queryKey: [...queryKey], queryFn: async () => data });
  it('has the time of the whole list, is a saved copy, and gives way to the server when the internet is back', async () => {
    await read(unfilteredKey(null), list(2));
    await later(60_000);
    const line = testConnectivity(false);
    onlineManager.setOnline(false);
    const stop = answerFromWhole(client, line, () => me());
    const { page, leave } = open(shopKey(A));
    await later(10);
    expect(page.getCurrentResult().data).toMatchObject([{ code: 'ONE', qty: '2.000' }]);
    expect(page.getCurrentResult().dataUpdatedAt).toBe(START);
    expect(isSavedCopy(client.getQueryCache().find({ queryKey: shopKey(A) })!)).toBe(true);
    one.mockResolvedValue(shopRow(8) as never);
    line.set(true);
    onlineManager.setOnline(true);
    await later(10);
    expect(page.getCurrentResult().data).toMatchObject([{ qty: '8.000' }]);
    leave();
    stop();
  });
  it('a shop list read later than the whole one stays, and the whole one learns from it', async () => {
    const line = testConnectivity(true);
    const stop = answerFromWhole(client, line, () => me());
    await read(unfilteredKey(null), list(2));
    await later(60_000);
    await read(shopKey(A), shopRow(9));
    expect(client.getQueryData(unfilteredKey(null))).toMatchObject({ items: [{ total_qty: '12.000' }] });
    // The rest of it is no newer, so neither is its time.
    expect(client.getQueryState(unfilteredKey(null))!.dataUpdatedAt).toBe(START);
    line.set(false);
    onlineManager.setOnline(false);
    const { page, leave } = open(shopKey(A));
    await later(10);
    expect(page.getCurrentResult()).toMatchObject({ data: [{ qty: '9.000' }], dataUpdatedAt: START + 60_000 });
    leave();
    stop();
  });
  it('an older shop list gives way to a newer whole one', async () => {
    await read(shopKey(A), shopRow(1));
    await later(60_000);
    await read(unfilteredKey(null), list(6));
    onlineManager.setOnline(false);
    const stop = answerFromWhole(client, testConnectivity(false), () => me());
    const { page, leave } = open(shopKey(A));
    await later(10);
    expect(page.getCurrentResult()).toMatchObject({ data: [{ qty: '6.000' }], dataUpdatedAt: START + 60_000 });
    leave();
    stop();
  });
  it('gives nothing to a person who may not read stock, nor for a shop that is no longer theirs', async () => {
    await read(unfilteredKey(null), list(2));
    onlineManager.setOnline(false);
    for (const [who, key] of [[me({ permissions: [] }), shopKey(A)], [me(), shopKey('shop-c')]] as const) {
      const stop = answerFromWhole(client, testConnectivity(false), () => who);
      const { page, leave } = open(key);
      await later(10);
      expect(page.getCurrentResult().data).toBeUndefined();
      leave();
      stop();
    }
  });
});

describe('what the phone keeps', () => {
  const RIGHTS = 'rights of today';
  const read = (queryKey: readonly unknown[], data: unknown) => client.fetchQuery({ queryKey: [...queryKey], queryFn: async () => data });
  const keeper = (store: ReturnType<typeof memoryStore>, max?: number, access = RIGHTS, ping = false) => keepReads(client, store, 'me', access, () => Date.now(), 10, async () => ping, unfilteredKey(null), max);
  const hashes = (c: { entries: { queryKey: readonly unknown[] }[] } | null) => c?.entries.map((e) => e.queryKey.slice(1, 4).join('/'));

  it('the whole list in a record of its own, no searched list, and no shop list that the whole one covers', async () => {
    const store = memoryStore();
    const keep = keeper(store);
    await read(unfilteredKey(null), list(2));
    await read(CATEGORIES_KEY, []);
    await later(1000);
    await read(shopKey(A), shopRow(2));
    await read(['retail', 'stock', A, 'blue', '', false, '', false], shopRow(2));
    await read(['retail', 'stock', A, '', '', false, '', true], shopRow(2));
    await later(100);
    await keep.settled();
    expect(hashes(await store.readCache('me', 'stock'))).toEqual(['stock/all-branches/', 'categories']);
    const daily = (await store.readCache('me'))!.entries;
    expect(daily.map((e) => e.queryKey)).toEqual([['retail', 'stock', A, '', '', false, '', true]]);
    keep.stop();
  });
  it('does not write the long list again for a daily read', async () => {
    const store = memoryStore();
    const put = vi.spyOn(store, 'putReadCache');
    const keep = keeper(store);
    await read(unfilteredKey(null), list(2));
    await later(100);
    await read(['retail', 'sales', { page: 1 }], []);
    await later(100);
    await keep.settled();
    expect(put.mock.calls.filter((c) => c[2] === 'stock')).toHaveLength(1);
    expect(put.mock.calls.filter((c) => c[2] !== 'stock')).toHaveLength(2);
    keep.stop();
  });
  it('is not pushed out by newer daily reads, and pushes none out', async () => {
    const store = memoryStore();
    const keep = keeper(store);
    await read(unfilteredKey(null), list(2, 3, { note: 'x'.repeat(READ_CACHE_MAX_BYTES) }));
    await later(1000);
    for (let n = 0; n < 4; n++) await read(['retail', 'sales', { page: n }], { items: [], note: 'x'.repeat(450_000) });
    await later(100);
    await keep.settled();
    expect(hashes(await store.readCache('me', 'stock'))).toEqual(['stock/all-branches/']);
    expect((await store.readCache('me'))!.entries).toHaveLength(4);
    keep.stop();
  });
  it('a list longer than the cap is not kept, the record says so, and the shop lists are kept as before', async () => {
    const store = memoryStore();
    const keep = keeper(store, 100);
    await read(unfilteredKey(null), list(2));
    await read(shopKey(A), shopRow(2));
    await later(100);
    await keep.settled();
    expect(await store.readCache('me', 'stock')).toMatchObject({ tooLong: true, entries: [] });
    expect(hashes(await store.readCache('me'))).toEqual([`stock/${A}/`]);
    keep.stop();
  });
  it('a copy of before this change is shown, and its shop lists leave it once the whole list is written', async () => {
    const store = memoryStore();
    await read(shopKey(A), shopRow(2));
    await read(['retail', 'stock', A, 'blue', '', false, '', false], shopRow(2));
    const old = client.getQueryCache().getAll().map((q) => entryOf(q, Date.now())).filter((e) => e !== null);
    client.clear();
    await store.putReadCache('me', { savedAt: START, access: RIGHTS, entries: old });
    const keep = keeper(store);
    keep.adopt(restore(client, await store.readCache('me'), Date.now(), RIGHTS));
    expect(client.getQueryData(shopKey(A))).toEqual(shopRow(2));
    await read(['retail', 'sales', { page: 1 }], []);
    await later(100);
    await keep.settled();
    expect(hashes(await store.readCache('me'))).toContain(`stock/${A}/`);
    await later(1000);
    await read(unfilteredKey(null), list(2));
    await later(100);
    await keep.settled();
    expect(hashes(await store.readCache('me'))).toEqual(['sales/[object Object]']);
    keep.stop();
  });
  it('under other rights the record is not shown, is left while the server does not answer, and goes once it does', async () => {
    const store = memoryStore();
    const first = keeper(store);
    await read(unfilteredKey(null), list(2));
    await later(100);
    await first.settled();
    first.stop();
    const copy = await store.readCache('me', 'stock');
    expect(restore(new QueryClient(), copy, Date.now(), 'fewer rights')).toEqual([]);
    const waiting = keeper(store, undefined, 'fewer rights', false);
    await read(unfilteredKey(null), list(7));
    await later(100);
    await waiting.settled();
    expect(await store.readCache('me', 'stock')).toEqual(copy);
    await waiting.dropOther();
    expect(await store.readCache('me', 'stock')).toBeNull();
    waiting.stop();
  });
  it('goes at sign-out, from the phone and from memory', async () => {
    const store = memoryStore();
    const keep = keeper(store);
    await read(unfilteredKey(null), list(2));
    await later(100);
    await keep.forget();
    expect(await store.readCache('me', 'stock')).toBeNull();
    expect(client.getQueryData(unfilteredKey(null))).toBeUndefined();
    forgetInMemory(client);
  });
  it('the size of a long list is told from some of its rows, within a twentieth', () => {
    const items = Array.from({ length: 5000 }, (_, n) => ({ ...list(n % 90).items[0]!, description: `Sample ${'x'.repeat(n % 30)}` }));
    const entry = { queryKey: [], queryHash: '', state: { data: { items } } } as never;
    expect(Math.abs(sizeAbout(entry) / JSON.stringify(entry).length - 1)).toBeLessThan(0.05);
  });
});
