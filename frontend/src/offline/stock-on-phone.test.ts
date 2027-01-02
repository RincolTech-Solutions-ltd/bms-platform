import { QueryClient, QueryObserver, onlineManager } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retail } from '../api/retail';
import { noteAnswered } from '../api/saved-items';
import { figuresOf, followItemFigures, stockScope } from './item-figures';
import { followReads } from './read-order';
import { READ_CACHE_MAX_BYTES, entryOf, forgetInMemory, keepReads, restore, isSavedCopy, sizeAbout } from './read-cache';
import { STOCK_AGE_MS, STOCK_STARTS_AFTER_MS, answerFromWhole, readInBackground } from './stock-on-phone';
import { memoryStore } from './store';
import { testConnectivity } from './test-kit';
import { CATEGORIES_KEY, unfilteredKey } from './stock-lists';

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

describe('which figure is the newer one', () => {
  const two = (p1: number, p2: number) => ({ ...list(p1), items: [...list(p1).items, { ...list(p2).items[0]!, product_id: 'p2', code: 'TWO', description: 'Green sample' }] });
  const inA = () => (client.getQueryData(unfilteredKey(null)) as ReturnType<typeof two>).items.map((i) => i.balances[0]!.qty);
  const copy = vi.spyOn(retail, 'listCatalogue');
  const sale = (shops: string[], item = 'p1') => noteAnswered('/api/v1/retail/sales', {}, { data: { lines: [{ product_id: item }], shops: shops.map((branch_id) => ({ branch_id })) }, response: { ok: true, status: 201 } as Response });
  let ends: (() => void)[] = [];
  const line = () => testConnectivity(true);
  const follow = (at = line()) => ends.push(followItemFigures(client), followReads(client, () => 0), answerFromWhole(client, at, () => me()));
  const wait = <T,>() => {
    let answer = (_: T) => {};
    return { come: new Promise<T>((done) => { answer = done; }), answer: (v: T) => answer(v) };
  };
  const page = (queryKey: readonly unknown[], queryFn: () => Promise<unknown>) => {
    const seen = new QueryObserver(client, { queryKey: [...queryKey], queryFn });
    ends.push(seen.subscribe(() => undefined));
    return seen;
  };
  const fetched = (queryKey: readonly unknown[], data: unknown) => client.fetchQuery({ queryKey: [...queryKey], queryFn: async () => data });
  /** The items copy Sell uses holds the item at these shops. */
  const sells = (...shops: string[]) => ends.push(figuresOf(client)!.follow({ holds: () => shops.map((branchId) => ({ branchId, code: 'ONE' })), idOf: () => undefined, put: () => undefined }));
  beforeEach(() => {
    ends = [];
    copy.mockReset().mockResolvedValue({ items: [{ id: 'p1', code: 'ONE', qty: '1.000', negative: false, sell_minor: 100 }] } as never);
  });
  afterEach(() => ends.reverse().forEach((end) => end()));

  it('one sale brings the row of its item alone, never the rest of an older shop list', async () => {
    client.setQueryData(shopKey(A), [...shopRow(50), { ...shopRow(60)[0]!, product_id: 'p2', code: 'TWO' }], { updatedAt: START - 86_400_000 });
    client.setQueryData(unfilteredKey(null), two(5, 6), { updatedAt: START });
    follow();
    one.mockResolvedValue(shopRow(4) as never);
    all.mockResolvedValue(list(4) as never);
    sale([A]);
    await later(5_000);
    expect(inA()).toEqual(['4.000', '6.000']);
  });
  it('a shop list asked for while the whole list is on its way is newer than it', async () => {
    follow();
    const slow = wait<unknown>();
    void client.fetchQuery({ queryKey: [...unfilteredKey(null)], queryFn: () => slow.come });
    await later(10);
    await fetched(shopKey(A), shopRow(9));
    await later(10);
    slow.answer(two(5, 6));
    await later(10);
    expect(inA()).toEqual(['9.000', '6.000']);
  });
  it('and one asked for before it is older, however late it is answered', async () => {
    const at = line();
    follow(at);
    const slow = wait<unknown>();
    void client.fetchQuery({ queryKey: shopKey(A), queryFn: () => slow.come });
    await later(10);
    await fetched(unfilteredKey(null), two(5, 6));
    await later(10);
    slow.answer(shopRow(9));
    await later(10);
    expect(inA()).toEqual(['5.000', '6.000']);
    at.set(false);
    onlineManager.setOnline(false);
    expect(page(shopKey(A), async () => []).getCurrentResult().data).toMatchObject([{ qty: '5.000' }, { qty: '6.000' }]);
  });
  it('a sale asks nothing more for the whole list, which takes the row read for the shop of the sale', async () => {
    client.setQueryData(unfilteredKey(null), two(5, 6), { updatedAt: START });
    follow();
    sells(A);
    sale([A]);
    await later(5_000);
    expect(copy).toHaveBeenCalledTimes(1);
    expect(all).not.toHaveBeenCalled();
    expect(inA()).toEqual(['1.000', '6.000']);
    expect(figuresOf(client)!.again(stockScope(null)).size).toBe(0);
  });
  it('and waits for both shops when goods were moved', async () => {
    client.setQueryData(unfilteredKey(null), two(5, 6), { updatedAt: START });
    follow();
    sells(A, B);
    copy.mockImplementation((async (q: { branchId?: string }) => (q.branchId === B ? { items: [] } : { items: [{ id: 'p1', code: 'ONE', qty: '1.000' }] })) as never);
    sale([A, B]);
    await later(5_000);
    expect(inA()[0]).toBe('1.000');
    expect(figuresOf(client)!.again(stockScope(null))).toEqual(new Set(['p1']));
  });
  it('a save that no other read covers is read for it after the others, and holds no list on screen back', async () => {
    client.setQueryData(unfilteredKey(null), two(5, 6), { updatedAt: START });
    follow();
    const never = wait<never>();
    all.mockReturnValue(never.come);
    sale([]);
    await later(10);
    expect(all.mock.calls.map((c) => c[0].query)).toEqual(['ONE']);
    const { smallReadsFirst } = await import('../api/saved-items');
    expect(smallReadsFirst()).toBeUndefined();
  });
  it('a list of every shop on screen is read for as before', async () => {
    client.setQueryData(unfilteredKey(null), two(5, 6), { updatedAt: START });
    follow();
    sells(A);
    page(unfilteredKey(null), () => retail.listStockAllBranches({}));
    await later(10);
    all.mockClear();
    sale([A]);
    await later(10);
    expect(all.mock.calls.some((c) => c[0].query === 'ONE')).toBe(true);
  });
  it('a page that joins the read in the background keeps its own second try', async () => {
    client.setDefaultOptions({ queries: { retry: 1 } });
    const first = wait<never>();
    all.mockImplementationOnce(() => first.come.then(() => { throw new Error('made-up drop'); }));
    ends.push(readInBackground(client, me(), line(), { everyMs: EVERY }));
    await later(STOCK_STARTS_AFTER_MS + 10);
    const seen = page(unfilteredKey(null), () => retail.listStockAllBranches({}));
    first.answer(undefined as never);
    await later(5_000);
    expect(seen.getCurrentResult()).toMatchObject({ status: 'success', error: null, data: list(2) });
    expect(all).toHaveBeenCalledTimes(2);
  });
  it('an item added since the whole list is found in the newer list of its shop, and has the whole list read again soon', async () => {
    const at = line();
    follow(at);
    await fetched(unfilteredKey(null), two(5, 6));
    await later(1000);
    await fetched(shopKey(A), [...shopRow(5), { ...shopRow(3)[0]!, product_id: 'p9', code: 'NINE', description: 'Yellow sample' }]);
    await later(10);
    at.set(false);
    onlineManager.setOnline(false);
    expect(page(['retail', 'stock', A, 'yellow', '', false, '', false], async () => []).getCurrentResult().data).toMatchObject([{ code: 'NINE', qty: '3.000' }]);
    at.set(true);
    onlineManager.setOnline(true);
    ends.push(readInBackground(client, me(), at, { everyMs: EVERY }));
    await later(10_000);
    expect(all).toHaveBeenCalledTimes(1);
  });
  it('a search in a shop keeps the buying prices that only its own list may carry', async () => {
    client.setQueryData(shopKey(A), [{ ...shopRow(50)[0]!, cost_minor: 55 }], { updatedAt: START - 1000 });
    client.setQueryData(unfilteredKey(null), two(5, 6), { updatedAt: START });
    const at = testConnectivity(false);
    onlineManager.setOnline(false);
    follow(at);
    expect(page(['retail', 'stock', A, 'blue', '', false, '', false], async () => []).getCurrentResult().data).toMatchObject([{ code: 'ONE', qty: '5.000', cost_minor: 55 }]);
  });

  describe('the writing of it', () => {
    const keep = (store: ReturnType<typeof memoryStore>) => keepReads(client, store, 'me', 'rights', () => Date.now(), 10, async () => true, unfilteredKey(null));
    it('is once every few minutes for sales one after the other, and at once when the app is left', async () => {
      const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
      vi.stubGlobal('document', doc);
      const store = memoryStore();
      const put = vi.spyOn(store, 'putReadCache');
      const times = () => put.mock.calls.filter((c) => c[2] === 'stock').length;
      follow();
      sells(A);
      const keeper = keep(store);
      await fetched(unfilteredKey(null), two(5, 6));
      await fetched(CATEGORIES_KEY, []);
      await later(100);
      expect(times()).toBe(1);
      for (let n = 4; n > 0; n--) {
        copy.mockResolvedValue({ items: [{ id: 'p1', code: 'ONE', qty: `${n}.000` }] } as never);
        sale([A]);
        await fetched(CATEGORIES_KEY, [{ n }]);
        await later(20_000);
      }
      expect(times()).toBe(1);
      await later(5 * 60_000);
      expect(times()).toBe(2);
      copy.mockResolvedValue({ items: [{ id: 'p1', code: 'ONE', qty: '0.000' }] } as never);
      sale([A]);
      await later(1000);
      expect(times()).toBe(2);
      doc.visibilityState = 'hidden';
      doc.dispatchEvent(new Event('visibilitychange'));
      await later(10);
      expect(times()).toBe(3);
      expect(JSON.stringify(await store.readCache('me', 'stock'))).toContain('"0.000"');
      keeper.stop();
      vi.unstubAllGlobals();
    });
  });
});
