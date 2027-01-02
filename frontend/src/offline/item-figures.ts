import type { Query, QueryClient, QueryKey } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { retail, type Product } from '../api/retail';
import { onItemsSaved, readFirst, type SavedItems } from '../api/saved-items';
import { putServerRows } from './read-cache';
import { nextStep } from './read-order';

// The figures of an item just changed, on every list at once (issue #1603, ADR-240). A list of items is read whole, and on a weak line
// that takes a long time, so after a save the old quantity stood until all of it was in. Now a save the server confirmed does this:
//
// 1. Lists on their way are stopped and asked for again: they may have left before the save and would bring the old number back.
// 2. The rows of the items it changed say they are being read again.
// 3. Those items alone are read, each by its code, from the very routes the lists come from. The row that comes back takes the old one's
//    place in every list held in memory, in the copy kept for reading offline and in the items copy Sell uses.
//
// Nothing is worked out on the phone. A row the small read could not bring keeps saying so until its whole list is in.

type Row = Record<string, unknown>;
/** The branches of a list over several shops, whose balances stand in their order. */
type Branches = { id?: string }[] | undefined;
interface Answer { row: Row; branches?: Branches; /** Counted in steps of this app (read-order.ts), never by the phone's clock. */ step: number; at: number }

/** A list with the same route and the same shops brings the same row of an item: `stock:<shop>`, `stock:all`, `items:<shop>`, `places`. */
export type Scope = string;
export const ALL_SHOPS: Scope = 'stock:all';
export const PLACES: Scope = 'places';
export const stockScope = (branchId: string | null, includeClosed = false): Scope => (branchId === null ? `${ALL_SHOPS}${includeClosed ? '+closed' : ''}` : `stock:${branchId}`);
export const itemsScope = (branchId: string | undefined): Scope => `items:${branchId ?? ''}`;

/** The scope of a list held in memory, or null for a read that is no list of items with their figures. */
export function scopeOfKey(key: QueryKey): Scope | null {
  const [area, part, third] = key;
  if (area !== 'retail') return null;
  if (part === 'stock-by-location') return PLACES;
  if (part === 'stock') {
    if (third === 'all-branches') return stockScope(null, key.length > 5 && key[7] === true);
    return typeof third === 'string' ? stockScope(third) : null;
  }
  if (part === 'products') {
    if (third === 'copy-follows') return null;
    const branch = third === 'all-active' ? key[3] : third === 'all' ? '' : third;
    return itemsScope(typeof branch === 'string' ? branch : '');
  }
  if (part === 'catalogue' && third === 'products') return itemsScope(typeof key[7] === 'string' ? key[7] : '');
  return null;
}

const idOf = (row: Row) => (row.product_id ?? row.id) as string | undefined;

/** The rows of a list in any of its shapes: a bare list, `{items}`, or `{pages: [{items}]}`. */
function rowsOf(data: unknown): Row[] {
  if (Array.isArray(data)) return data as Row[];
  if (data === null || typeof data !== 'object') return [];
  const { items, pages } = data as { items?: Row[]; pages?: unknown[] };
  return pages ? pages.flatMap(rowsOf) : items ?? [];
}

function withRow(data: unknown, id: string, row: Row): unknown {
  if (Array.isArray(data)) return data.map((r: Row) => (idOf(r) === id ? row : r));
  const d = data as { items?: Row[]; pages?: unknown[] };
  if (d.pages) return { ...d, pages: d.pages.map((p) => withRow(p, id, row)) };
  return { ...d, items: (d.items ?? []).map((r) => (idOf(r) === id ? row : r)) };
}

/** The row with its balances in the order of the list's shops, or null when it speaks of other shops (one was closed since). */
function inOrderOf(branches: Branches, { row, branches: own }: Pick<Answer, 'row' | 'branches'>): Row | null {
  if (!branches || !own) return row;
  if (branches.length !== own.length) return null;
  const balances = (row.balances ?? []) as { branch_id?: string }[];
  const ordered = branches.map((b) => balances.find((x) => x.branch_id === b.id));
  return ordered.some((b) => b === undefined) ? null : { ...row, balances: ordered };
}

/** One item's row as the lists of `scope` have it, found by its code; undefined when the answer does not hold it. */
async function readRow(scope: Scope, id: string, code: string): Promise<Pick<Answer, 'row' | 'branches'> | undefined> {
  const found = (rows: unknown[] | undefined, branches?: Branches) => {
    const row = (rows as Row[] | undefined)?.find((r) => idOf(r) === id);
    return row && { row, branches };
  };
  if (scope === PLACES) {
    const report = await retail.stockByLocation({ query: code });
    return found(report.items, report.branches);
  }
  const [kind, where = ''] = scope.split(':');
  if (kind === 'items') return found((await retail.listCatalogue({ query: code, ...(where ? { branchId: where } : {}) })).items);
  if (!where.startsWith('all')) return found(await retail.listStock({ branchId: where, query: code, includeInactive: true }));
  const every = await retail.listStockAllBranches({ query: code, includeClosed: where !== 'all', includeInactive: true });
  return found(every.items, every.branches);
}

/** A copy of the items outside the query cache: the one kept on the phone for selling offline (ADR-067). */
export interface ItemsCopy {
  /** The shops whose copy holds the item, and its code there. */
  holds(id: string): { branchId: string; code?: string }[];
  /** The item of this code, when a copy holds it. */
  idOf(code: string): string | undefined;
  put(branchId: string, row: Product): void;
}

/** More items than this in one save are not read one by one: the whole list is as quick, and until then their rows say they are being read again. */
export const MOST_ITEMS = 20;
/**
 * The most small reads for one save, over all its items and lists: the lists on screen first, then those of the shops the save names. A list
 * that got none says its rows are being read again when it is opened, and is read whole then.
 */
export const MOST_READS = 30;
/** How many small reads are on their way at a time. */
const AT_A_TIME = 6;
const NONE: ReadonlySet<string> = new Set();

/**
 * The lists the app holds without any page asking: the whole stock list (issue #1391, ADR-262). Such a list takes the row of an item from whatever
 * list of one shop it was read for, so a save asks nothing more for it. The function puts the row of a shop in the list's data.
 */
const inBackground = new WeakMap<Query, (data: unknown, branchId: string, row: Record<string, unknown>) => unknown>();
export const holdInBackground = (query: Query, take: (data: unknown, branchId: string, row: Record<string, unknown>) => unknown): void => void inBackground.set(query, take);
/** The shop a scope is of, for the lists whose rows hold a shop's own quantity. */
const shopOf = (scope: Scope): string | null => (/^(stock|items):(?!all)(.+)$/.exec(scope)?.[2] ?? null);

export interface ItemFigures {
  /** The items of a scope whose figure is being read again. */
  again(scope: Scope): ReadonlySet<string>;
  /** When an item's row was read on its own (epoch milliseconds); undefined when it came with its list. */
  readAt(scope: Scope, id: string): number | undefined;
  /**
   * Of these rows of the phone's own copy, those whose figures are not all in yet: being read again, or with a price a save has changed since
   * the copy was read. The copy takes the new quantity alone (ADR-067), so its price is old until the next whole copy.
   */
  againInCopy(scope: Scope, rows: Product[]): ReadonlySet<string>;
  /** Whether the list was read before the last save, so the rest of it is still to be read again. */
  behind(query: Query | undefined): boolean;
  /**
   * A copy of the items of `branchId` whose read started at `step` is in. Returns the rows read on their own since then, which are newer than
   * the copy's, and whether an item saved since then still has none, so the copy is to be read once more.
   */
  copyCame(step: number, branchId: string, rows: Product[]): { newer: Product[]; again: boolean };
  /** Drops everything: another person, or other rights. A small read on its way brings nothing any more. */
  forget(): void;
  follow(copy: ItemsCopy): () => void;
  subscribe(listener: () => void): () => void;
}

const figures = new WeakMap<QueryClient, ItemFigures>();
export const figuresOf = (client: QueryClient | undefined): ItemFigures | undefined => client && figures.get(client);

/** The records read on this phone that an address can name: what an undone, voided or replaced one held is known only from there. */
const RECORDS = new Set(['sale', 'sales', 'quotations', 'restocks', 'usage-history', 'transfer', 'transfers', 'goods-receipt', 'return', 'returns']);

function itemsOfRecords(client: QueryClient, records: string[]): string[] {
  const found: string[] = [];
  const look = (value: unknown, inside: boolean): void => {
    if (Array.isArray(value)) value.forEach((v) => look(v, inside));
    else if (value !== null && typeof value === 'object') {
      const row = value as Row;
      const its = inside || records.includes(row.id as string) || records.includes(row.source_id as string);
      if (its && typeof row.product_id === 'string') found.push(row.product_id);
      Object.values(row).forEach((v) => { if (v !== null && typeof v === 'object') look(v, its); });
    }
  };
  if (records.length > 0) for (const q of client.getQueryCache().findAll({ queryKey: ['retail'] })) if (RECORDS.has(String(q.queryKey[1]))) look(q.state.data, false);
  return found;
}

/** Watches the saves for as long as the app is open (main.tsx). Returns how to stop. */
export function followItemFigures(client: QueryClient): () => void {
  const cache = client.getQueryCache();
  const started = new WeakMap<Query, number>();
  const landed = new WeakMap<Query, number>();
  /** The step of the last save of each item, and of any. */
  const saved = new Map<string, number>();
  let lastSave = 0;
  /** The newest row of each item read on its own, by scope and item. */
  const answers = new Map<string, Answer>();
  const waiting = new Map<Scope, ReadonlySet<string>>();
  /** The shops of the last save of an item whose rows are still to come, for the lists held in the background. */
  const shopsLeft = new Map<string, Set<string>>();
  /** The step at which the items copy of each shop was read. */
  const copied = new Map<Scope, number>();
  const listeners = new Set<() => void>();
  const copies = new Set<ItemsCopy>();
  const keyOf = (scope: Scope, id: string) => `${scope}|${id}`;
  const lists = (scope?: Scope) => cache.findAll({ queryKey: ['retail'] }).filter((q) => {
    const own = scopeOfKey(q.queryKey);
    return own !== null && (scope === undefined || own === scope);
  });
  const tell = () => listeners.forEach((l) => l());
  const mark = (scope: Scope, id: string, on: boolean) => {
    const before = waiting.get(scope) ?? NONE;
    if (before.has(id) === on) return;
    const next = new Set(before);
    if (on) next.add(id);
    else next.delete(id);
    waiting.set(scope, next);
    tell();
  };

  /** Puts a row in a list read before it. False when the list cannot take it, so its own row still says it is being read again. */
  const put = (query: Query, id: string, answer: Answer): boolean => {
    if (query.state.data === undefined || (landed.get(query) ?? 0) > answer.step || !rowsOf(query.state.data).some((r) => idOf(r) === id)) return true;
    const row = inOrderOf((query.state.data as { branches?: Branches }).branches, answer);
    if (row) putServerRows(client, query, withRow(query.state.data, id, row));
    // A list of other shops, on no screen: it is read afresh when it is opened.
    else if (!query.isActive()) cache.remove(query);
    else return false;
    return true;
  };
  /** Whether only lists held in the background, which no page shows, are of this scope. The items copies are of theirs too. */
  const quiet = (scope: Scope) => !scope.startsWith('items:') && lists(scope).every((q) => inBackground.has(q) && !q.isActive());
  /** The row of one shop goes into the lists held in the background too. */
  const takeInBackground = (shop: string, id: string, from: Scope, { row, step }: Answer) => {
    const left = shopsLeft.get(id);
    left?.delete(shop);
    for (const q of lists()) {
      const take = inBackground.get(q);
      const scope = scopeOfKey(q.queryKey) as Scope;
      if (!take || scope === from) continue;
      if (q.state.data !== undefined && (landed.get(q) ?? 0) <= step) {
        const next = take(q.state.data, shop, row);
        if (next !== q.state.data) putServerRows(client, q, next);
      }
      if (left?.size === 0 && quiet(scope)) mark(scope, id, false);
    }
  };
  const settle = (scope: Scope, id: string, answer: Answer) => {
    // Saved again since this was asked: it does not know of that save, and a later read is on its way.
    if ((saved.get(id) ?? 0) > answer.step || (answers.get(keyOf(scope, id))?.step ?? 0) > answer.step) return;
    answers.set(keyOf(scope, id), answer);
    const all = lists(scope).map((q) => put(q, id, answer)).every(Boolean);
    const shop = shopOf(scope);
    if (shop !== null) takeInBackground(shop, id, scope, answer);
    if (scope.startsWith('items:')) for (const copy of copies) for (const { branchId } of copy.holds(id)) if (itemsScope(branchId) === scope) copy.put(branchId, answer.row as Product);
    if (all) mark(scope, id, false);
    // The price in it may be newer than the copy's.
    tell();
  };

  const idsOfCodes = (codes: string[]): string[] => {
    if (codes.length === 0) return [];
    const wanted = new Set(codes);
    const inLists = lists().flatMap((q) => rowsOf(q.state.data)).filter((r) => typeof r.code === 'string' && wanted.has(r.code)).map(idOf);
    return [...inLists, ...codes.flatMap((code) => [...copies].map((copy) => copy.idOf(code)))].filter((id) => id !== undefined);
  };

  const onSaved = ({ items, codes: named, records, shops }: SavedItems) => {
    const ids = [...new Set([...items, ...idsOfCodes(named), ...itemsOfRecords(client, records)])];
    // An item in no list here has no old number to put right, but a list on its way may still bring one.
    const step = nextStep();
    lastSave = step;
    ids.forEach((id) => saved.set(id, step));
    // A list on its way may have left before the save. What it held before is put back, with the rows read since.
    const stopped = lists().filter((q) => q.state.fetchStatus !== 'idle');
    for (const q of stopped) {
      void q.cancel({ revert: true });
      const scope = scopeOfKey(q.queryKey) as Scope;
      for (const r of rowsOf(q.state.data)) {
        const answer = answers.get(keyOf(scope, idOf(r) ?? ''));
        if (answer) put(q, idOf(r) ?? '', answer);
      }
    }
    // Which lists hold them, and their codes: an item in none has no old number to put right.
    const wanted = new Map<Scope, { ids: Set<string>; shown: boolean }>();
    const codes = new Map<string, string>();
    const want = (scope: Scope, id: string, code: unknown, shown: boolean) => {
      const at = wanted.get(scope) ?? { ids: new Set<string>(), shown: false };
      at.ids.add(id);
      at.shown ||= shown;
      wanted.set(scope, at);
      if (typeof code === 'string' && code !== '') codes.set(id, code);
    };
    const changed = new Set(ids);
    for (const q of lists()) for (const r of rowsOf(q.state.data)) if (changed.has(idOf(r) ?? '')) want(scopeOfKey(q.queryKey) as Scope, idOf(r) as string, r.code, q.isActive());
    for (const copy of copies) for (const id of ids) for (const { branchId, code } of copy.holds(id)) want(itemsScope(branchId), id, code, false);
    for (const [scope, at] of wanted) at.ids.forEach((id) => mark(scope, id, true));

    const few = new Set(ids.slice(0, MOST_ITEMS));
    const rank = ([scope, at]: [Scope, { shown: boolean }]) => (at.shown ? 0 : shops.some((s) => scope.endsWith(`:${s}`)) ? 1 : 2);
    const all = [...wanted].sort((a, b) => rank(a) - rank(b))
      .flatMap(([scope, at]) => [...at.ids].filter((id) => few.has(id) && codes.has(id)).map((id) => ({ scope, id, quiet: quiet(scope) })));
    const tasks = all.filter((t) => !t.quiet).slice(0, MOST_READS);
    // Such a list waits for the rows of the shops the save names, when each is read anyway; otherwise it is read for after the others.
    const asked = new Set(tasks.map((t) => `${shopOf(t.scope) ?? ''}|${t.id}`));
    const covered = (id: string) => shops.length > 0 && shops.every((s) => asked.has(`${s}|${id}`));
    ids.forEach((id) => (covered(id) ? shopsLeft.set(id, new Set(shops)) : shopsLeft.delete(id)));
    const after = all.filter((t) => t.quiet && !covered(t.id)).slice(0, MOST_READS - tasks.length);
    const next = async (from = tasks): Promise<void> => {
      const task = from.shift();
      if (!task) return;
      const { scope, id } = task;
      if (saved.get(id) === step) {
        const answer = await readRow(scope, id, codes.get(id) ?? '').catch(() => undefined);
        // Forgotten meanwhile (another person): the step is gone with the rest.
        if (answer && saved.has(id)) settle(scope, id, { ...answer, step, at: Date.now() });
      }
      await next(from);
    };
    const some = tasks.length > 0;
    const firsts = some ? Promise.all(Array.from({ length: AT_A_TIME }, () => next())).then(() => reread([...wanted.keys()])) : Promise.resolve();
    if (some) readFirst(firsts);
    if (after.length > 0) void firsts.then(() => next(after));
    // Every list is older than the save now; those that were stopped start again, and the screen that saved asks for the others.
    for (const q of lists()) void client.invalidateQueries({ queryKey: q.queryKey, exact: true, refetchType: stopped.includes(q) ? 'active' : 'none' });
    if (!some) reread([...wanted.keys()]);
    tell();
  };
  const isBehind = (query: Query | undefined) => query?.state.data !== undefined && lastSave > (landed.get(query) ?? 0);
  /**
   * A list on screen with a row still waiting is read whole, unless it is being read already. So is one whose totals wait for it: a kept
   * entry the outbox sent has no screen that asks.
   */
  const reread = (scopes: Scope[]) => {
    for (const q of lists(PLACES)) if (q.isActive() && q.state.fetchStatus === 'idle' && isBehind(q)) void client.refetchQueries({ queryKey: q.queryKey, exact: true });
    for (const scope of scopes) {
      const left = waiting.get(scope);
      if (!left?.size) continue;
      for (const q of lists(scope)) {
        if (q.isActive() && q.state.fetchStatus === 'idle' && rowsOf(q.state.data).some((r) => left.has(idOf(r) ?? ''))) void client.refetchQueries({ queryKey: q.queryKey, exact: true });
      }
    }
  };

  const offReads = cache.subscribe((event) => {
    if (event.type !== 'updated') return;
    const { query, action } = event;
    // A read called off, as when its screen is left, puts back the state from before it began, where the list was not yet marked to be read
    // again.
    if (action.type === 'setState' && !query.state.isInvalidated && scopeOfKey(query.queryKey) !== null && isBehind(query)) query.invalidate();
    // Show more adds to the pages already read, so the list is as old as its first page.
    if (action.type === 'fetch') started.set(query, action.meta?.fetchMore ? landed.get(query) ?? 0 : nextStep());
    if (action.type !== 'success' || action.manual) return;
    const scope = scopeOfKey(query.queryKey);
    if (scope === null) return;
    const step = started.get(query) ?? 0;
    landed.set(query, step);
    const left = waiting.get(scope);
    if (!left?.size) return;
    const branches = (query.state.data as { branches?: Branches }).branches;
    // Read after the save, so its rows are as good as the small read's: the other lists take them too.
    for (const row of rowsOf(query.state.data)) {
      const id = idOf(row) ?? '';
      if (left.has(id)) settle(scope, id, { row, branches, step, at: query.state.dataUpdatedAt });
    }
  });
  const offSaves = onItemsSaved(onSaved);

  figures.set(client, {
    again: (scope) => waiting.get(scope) ?? NONE,
    readAt: (scope, id) => answers.get(keyOf(scope, id))?.at,
    againInCopy: (scope, rows) => {
      // Over every shop, the copy of any of them may have given the row.
      const own = scope === itemsScope(undefined) ? [...new Set([scope, ...copied.keys(), ...waiting.keys()])].filter((s) => s.startsWith('items:')) : [scope];
      // One refresh reads the copies of every shop.
      const readAt = (s: Scope) => (s === itemsScope(undefined) ? Math.max(0, ...copied.values()) : copied.get(s) ?? 0);
      const old = ({ id = '', sell_minor: sell, cost_minor: cost }: Product) => own.some((s) => {
        if (waiting.get(s)?.has(id)) return true;
        const newer = answers.get(keyOf(s, id));
        return newer !== undefined && newer.step > readAt(s) && (newer.row.sell_minor !== sell || newer.row.cost_minor !== cost);
      });
      const found = rows.filter(old).map((r) => r.id ?? '');
      return found.length === 0 ? NONE : new Set(found);
    },
    behind: isBehind,
    copyCame: (step, branchId, rows) => {
      const scope = itemsScope(branchId);
      copied.set(scope, step);
      const left = waiting.get(scope) ?? NONE;
      for (const row of rows) if (left.has(row.id ?? '')) settle(scope, row.id ?? '', { row, step, at: Date.now() });
      return {
        newer: rows.flatMap((row) => { const a = answers.get(keyOf(scope, row.id ?? '')); return a && a.step > step ? [a.row as Product] : []; }),
        again: rows.some((row) => (saved.get(row.id ?? '') ?? 0) > step && (waiting.get(scope) ?? NONE).has(row.id ?? '')),
      };
    },
    forget: () => {
      saved.clear();
      answers.clear();
      waiting.clear();
      shopsLeft.clear();
      copied.clear();
      lastSave = 0;
      tell();
    },
    follow: (copy) => {
      copies.add(copy);
      return () => void copies.delete(copy);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  });
  return () => {
    offReads();
    offSaves();
    figures.delete(client);
  };
}

const NO_FIGURES = () => () => {};

/** The items of these lists whose figure is being read again: their rows say so instead of passing an old number off as new. */
export function useReadingAgain(scope: Scope): ReadonlySet<string> {
  const known = figuresOf(useQueryClient());
  const now = useCallback(() => known?.again(scope) ?? NONE, [known, scope]);
  return useSyncExternalStore(known?.subscribe ?? NO_FIGURES, now, now);
}

/**
 * For a form that puts an item of a shop on a line, where its quantity stays as it was then (issue #1618): an item still being read again goes
 * without one, so the line never says Out of stock, or how many are left, by the number from before the save.
 */
export function useStockKnown(branchId: string | undefined): (product: Product) => Product {
  const again = useReadingAgain(itemsScope(branchId));
  return (product) => (again.has(product.id ?? '') ? { ...product, qty: undefined } : product);
}

/** Of these rows of the phone's own copy, the items that still say they are being read again (see `againInCopy`). */
export function useCopyAgain(scope: Scope, rows: Product[] | undefined): ReadonlySet<string> {
  const known = figuresOf(useQueryClient());
  // Said in words, so the same items are the same answer.
  const now = useCallback(() => [...((rows && known?.againInCopy(scope, rows)) ?? NONE)].join(' '), [known, scope, rows]);
  const key = useSyncExternalStore(known?.subscribe ?? NO_FIGURES, now, now);
  return useMemo(() => (key === '' ? NONE : new Set(key.split(' '))), [key]);
}

/** Whether the list under `queryKey` was read before the last save, whether or not it is being read now: what counts all of it is out of date. */
export function useListBehind(queryKey: QueryKey): boolean {
  const client = useQueryClient();
  const known = figuresOf(client);
  const now = () => known?.behind(client.getQueryCache().find({ queryKey, exact: true })) === true;
  return useSyncExternalStore(known?.subscribe ?? NO_FIGURES, now, now);
}
