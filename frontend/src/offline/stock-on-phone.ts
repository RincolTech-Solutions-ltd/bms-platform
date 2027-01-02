import { useQueryClient, type Query, type QueryClient, type QueryKey } from '@tanstack/react-query';
import type { Me } from '../api/client';
import { retail } from '../api/retail';
import type { Connectivity } from './connectivity';
import { figuresOf, holdInBackground, stockScope } from './item-figures';
import { markSaved, putServerRows } from './read-cache';
import { newerRead } from './read-order';
import { CATEGORIES_KEY, stockAsk, unfilteredKey, type StockAsk, type Whole } from './stock-lists';
import { addedSince, averagesIn, madeFrom, rowOf, wholeShop, withItemAt, withNewer } from './whole-stock';

// The whole stock list in the app (issue #1391, ADR-262): it is read quietly while there is internet, put right by every stock list read after
// it, and with no internet every stock list the phone does not hold is made from it. The rules are in whole-stock.ts, the keeping in read-cache.ts.

/**
 * How old the list may be before it is read again in the background. The app looks every 15 minutes, with its items copy, so it is read every half
 * hour: about 60 KB each time for 1,200 items in three shops, compressed.
 */
export const STOCK_AGE_MS = 25 * 60_000;
/** The first screen starts alone. */
export const STOCK_STARTS_AFTER_MS = 3_000;
/** Then the list waits until nothing else is being read, this many looks at most. */
const QUIET_LOOKS = 30;
const LOOK_MS = 1_000;
/** After a read that failed. */
const AGAIN_AFTER_MS = 2 * 60_000;

/** The lists made on the phone, with no internet, from the whole list, each with the time it was given; an answer of the server has another. */
const MADE = new WeakMap<Query, { at: number; averages: boolean }>();
const isMade = (query: Query | undefined): boolean => query?.state.data !== undefined && MADE.get(query)?.at === query.state.dataUpdatedAt;
/** Whole lists that a newer list has shown to miss an item: read again at the next look, however young. */
const MISSES = new WeakSet<Query>();

/** {@link isMade} for a page that reads the list under `queryKey`; the page is drawn again when the list changes. */
export function useMadeHere(queryKey: QueryKey): boolean {
  return isMade(useQueryClient().getQueryCache().find({ queryKey, exact: true }));
}

/** Whether the buying prices of the list under `queryKey` are the averages of every shop, because it was made from the list of them all. */
export function useAverages(queryKey: QueryKey): boolean {
  const query = useQueryClient().getQueryCache().find({ queryKey, exact: true });
  return isMade(query) && MADE.get(query!)?.averages === true;
}

/** An item by its id as the whole list has it, for a link to one item: its code finds it in the list, and its name is said, before or without the server. */
export function useHeldItem(me: Me): (id: string | undefined) => { id: string; code?: string; description?: string } | undefined {
  const client = useQueryClient();
  return (id) => {
    const shop = wholeShop(me);
    const whole = shop === undefined || id === undefined ? undefined : client.getQueryData<Whole>(unfilteredKey(shop));
    const row = whole && rowOf(whole, id ?? '');
    return row && { id: id ?? '', code: row.code, description: row.description };
  };
}

/** Keeps the whole list in memory however long no screen shows it: the other lists are made from it. And a save brings it the rows read for other lists. */
function hold(query: Query | undefined): void {
  if (!query) return;
  if (stockAsk(query.queryKey)) holdInBackground(query, (data, branchId, row) => withItemAt(data as Whole, branchId, row));
  if (query.gcTime !== Infinity) query.setOptions({ ...query.options, gcTime: Infinity });
}

/**
 * While there is no internet, gives every stock list on screen that the phone does not hold, or holds older, its rows out of the whole list, with
 * the time of that list. And puts what any stock list is answered with in the whole list, when it was asked for after it. Returns how to stop.
 */
export function answerFromWhole(client: QueryClient, connectivity: Pick<Connectivity, 'online' | 'subscribe'>, me: () => Me | undefined): () => void {
  const cache = client.getQueryCache();
  const wholeOf = (): { query: Query; shop: string | null } | undefined => {
    const who = me();
    const shop = who && wholeShop(who);
    if (shop === undefined) return undefined;
    const query = cache.find({ queryKey: unfilteredKey(shop), exact: true });
    return query && { query: query as Query, shop };
  };
  /** The list with no filter of one shop, when a page has read it. */
  const ownOf = (ask: StockAsk): Query | undefined => (ask.branchId === null ? undefined : cache.find({ queryKey: unfilteredKey(ask.branchId), exact: true }) as Query | undefined);
  /** What a list is made from: the whole list, or the list of its own shop when that is newer, which has the items added since. */
  const sourceOf = (ask: StockAsk): Query | undefined => {
    const from = wholeOf();
    const whole = from?.query.state.data === undefined || (from.shop !== null && from.shop !== ask.branchId) ? undefined : from.query;
    const own = ownOf(ask);
    return own?.state.data !== undefined && !isMade(own) && (!whole || newerRead(own.state, whole.state)) ? own : whole;
  };
  const fill = (query: Query) => {
    const ask = stockAsk(query.queryKey);
    const who = me();
    if (!ask || !who || wholeShop(who) === undefined || connectivity.online()) return;
    const source = sourceOf(ask);
    if (!source || query === source || query === wholeOf()?.query) return;
    const { data: before } = query.state;
    // What the phone holds itself stays when it is as new; a list with inactive items or closed shops also when it is older, for only it has them.
    if (before !== undefined && !isMade(query) && (ask.includeInactive || ask.includeClosed || !newerRead(source.state, query.state))) return;
    const whole = source.state.data as Whole;
    const made = madeFrom(whole, ask, who, ownOf(ask)?.state.data, before);
    if (made === undefined) return;
    const at = source.state.dataUpdatedAt;
    client.setQueryData(query.queryKey, made, { updatedAt: at });
    MADE.set(query, { at, averages: averagesIn(whole, ask, made) });
    markSaved(query.queryHash, at);
    // Read again as soon as there is internet.
    query.invalidate();
  };
  const fillAll = () => cache.findAll({ queryKey: ['retail', 'stock'], type: 'active' }).forEach((q) => fill(q as Query));
  /** Puts the figures of these lists in the whole one, where they were asked for after it, the oldest first. A row read on its own: item-figures.ts. */
  const learn = (lists: Query[]) => {
    const from = wholeOf();
    const held = from?.query.state.data as Whole | undefined;
    if (!from || held === undefined) return;
    let whole = held;
    const newer = lists.filter((q) => q !== from.query && q.state.data !== undefined && !isMade(q) && newerRead(q.state, from.query.state))
      .sort((a, b) => (newerRead(a.state, b.state) ? 1 : -1));
    for (const q of newer) {
      const ask = stockAsk(q.queryKey);
      if (!ask || (from.shop !== null && ask.branchId !== from.shop)) continue;
      if (addedSince(whole, ask, q.state.data)) MISSES.add(from.query);
      whole = withNewer(whole, ask.branchId, q.state.data);
    }
    if (whole !== held) putServerRows(client, from.query, whole);
  };
  const answered = (query: Query) => {
    if (query !== wholeOf()?.query) return learn([query]);
    hold(query);
    MISSES.delete(query);
    // Lists asked for while this one was on its way, page after page, are newer than it.
    learn(cache.findAll({ queryKey: ['retail', 'stock'] }) as Query[]);
  };
  let live = true;
  const off = cache.subscribe((event) => {
    const { query } = event;
    if (query.queryKey[0] !== 'retail' || query.queryKey[1] !== 'stock') return;
    if (event.type === 'observerAdded') return fill(query);
    if (event.type === 'added') {
      // The copy put back from the phone.
      if (query.state.data !== undefined && query === wholeOf()?.query) fillAll();
      return;
    }
    if (event.type !== 'updated') return;
    const { action } = event;
    // In a moment: when the read started is noted by another listener of the same answer (read-order.ts).
    if (action.type === 'success' && !action.manual) queueMicrotask(() => { if (live) answered(query); });
    else if (action.type === 'setState' && query === wholeOf()?.query) fillAll();
    else if (action.type === 'fetch' || action.type === 'error') fill(query);
  });
  const offline = connectivity.subscribe(() => {
    if (!connectivity.online()) fillAll();
  });
  hold(wholeOf()?.query);
  fillAll();
  return () => {
    live = false;
    off();
    offline();
  };
}

const pause = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });

/**
 * Reads the whole list, and the categories its chips are made of, in the background: a moment after sign-in, every `everyMs` when it is old, and when
 * the internet is back. It waits for `first` (the items copy) and for the screen, never shows an error, and stops with the returned call: at
 * sign-out, or when the person or their rights change. The same function and key as the page, so the two are one read.
 */
export function readInBackground(
  client: QueryClient,
  me: Me,
  connectivity: Pick<Connectivity, 'online' | 'subscribe'>,
  { everyMs, first, now = () => Date.now() }: { everyMs: number; first?: () => Promise<unknown> | null; now?: () => number },
): () => void {
  const shop = wholeShop(me);
  if (shop === undefined) return () => undefined;
  const cache = client.getQueryCache();
  let live = true;
  let running = false;
  let again: ReturnType<typeof setTimeout> | undefined;
  const queryOf = (queryKey: QueryKey) => cache.find({ queryKey, exact: true }) as Query | undefined;
  const wanted = (queryKey: QueryKey) => {
    const query = queryOf(queryKey);
    if (query?.state.data === undefined) return true;
    hold(query);
    // On screen it is the page's own to read again, which says so when that fails.
    if (query.isActive()) return false;
    return MISSES.has(query) || now() - query.state.dataUpdatedAt >= STOCK_AGE_MS || (queryKey !== CATEGORIES_KEY && (figuresOf(client)?.again(stockScope(shop)).size ?? 0) > 0);
  };
  const read = async <T,>(queryKey: QueryKey, queryFn: (asked: { signal: AbortSignal }) => Promise<T>): Promise<boolean> => {
    if (!live || !connectivity.online() || !wanted(queryKey)) return true;
    try {
      // A page opened meanwhile joins this read, so it tries again as the page's own would.
      await client.fetchQuery({ queryKey, queryFn, gcTime: Infinity, retry: client.getDefaultOptions().queries?.retry ?? 3 });
      return true;
    } catch {
      // Nobody asked for it, so nobody is told: the list of before stands, or there is none as before.
      const query = queryOf(queryKey);
      if (query && !query.isActive() && query.state.status === 'error') {
        if (query.state.data === undefined) cache.remove(query);
        else query.setState({ status: 'success', error: null, fetchFailureCount: 0, fetchFailureReason: null });
      }
      return false;
    }
  };
  const run = async () => {
    if (running || !live || !connectivity.online()) return;
    running = true;
    clearTimeout(again);
    try {
      await pause(STOCK_STARTS_AFTER_MS);
      await first?.();
      for (let look = 0; look < QUIET_LOOKS && live && client.isFetching() > 0; look++) await pause(LOOK_MS);
      const done = (await read(CATEGORIES_KEY, () => retail.listCategories()))
        && (await read(unfilteredKey(shop), ({ signal }): Promise<Whole> => (shop === null ? retail.listStockAllBranches({ signal }) : retail.listStock({ branchId: shop, signal }))));
      if (!done && live) again = setTimeout(() => void run(), AGAIN_AFTER_MS);
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(() => void run(), everyMs);
  const off = connectivity.subscribe(() => void run());
  return () => {
    live = false;
    clearInterval(timer);
    clearTimeout(again);
    off();
  };
}
