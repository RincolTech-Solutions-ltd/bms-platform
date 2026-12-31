import type { Me } from '../api/client';
import type { Customer, Product } from '../api/retail';
import { mayLeave, newItemRef, type OutboxItem } from './outbox';
import type { SavedPriceList } from './price-lists';
import type { ReadCache } from './read-cache';

// Where the device keeps what it needs to sell offline (issue #458, ADR-067 decisions 2, 3 and 9): IndexedDB database
// `bms-offline`, two stores. `outbox` holds the queued sales, keyed by client sale id with an index on the scope (the business
// host and the person). `kv` holds, per scope, the catalogue copy, the profile and the figures last read (issue #763,
// read-cache.ts), and per host the last person signed in. Nothing of lending is ever written here. Tests use the memory store, which behaves the same.

/** What the sale screen needs with no network, for one person on one business. */
export interface Catalogue {
  /** When the copy was last refreshed in full (ISO), by the server's clock (its Date header): the "prices as of" time. */
  pricesAsOf: string;
  /** When this phone read it, by its own clock (ms), to compare with what else it read (issue #1508); absent on an older copy. */
  readAt?: number;
  /** The active items of each branch the person may sell at, with their packs and stock when refreshed. */
  products: Record<string, Product[]>;
  customers: Customer[];
  /** Issue #1613 (ADR-243): the price lists that are switched on, for whoever sets them; absent for anyone else and on an older copy. */
  priceLists?: SavedPriceList[];
  /** The business has lists and all are switched off, so none is made on the phone. */
  listsOff?: boolean;
}

/** What became of an entry that its maker took off the phone (issue #1734): Fix opened it in its form under a new key, or it was discarded. */
export type SettledHow = 'fixed' | 'discarded';
/**
 * The sign it leaves under its old id, so no other tab, and none after a restart, sends it again under the old key. Nothing of the entry is in it.
 * `at`: when, by the server's clock; put in later when that was not known.
 */
export interface Settled { how: SettledHow; at?: number }

export interface OfflineStore {
  outbox(scope: string): Promise<OutboxItem[]>;
  /** Every queued item on this device, whoever made it (to say what other people left waiting on a shared phone). */
  allOutbox(): Promise<OutboxItem[]>;
  putItem(item: OutboxItem): Promise<void>;
  /** Adds a new item; rejects with a `ConstraintError` when one with its id is there already, or was taken off the phone. */
  addItem(item: OutboxItem): Promise<void>;
  deleteItem(id: string): Promise<void>;
  /**
   * Writes what `to` makes of the item as it is on the phone now, in one step, so no other tab changes it in between (issue #1741). Undefined, and
   * nothing done, when it is gone, was taken off, or `to` gives nothing.
   */
  changeItem(scope: string, id: string, to: (now: OutboxItem) => OutboxItem | undefined): Promise<OutboxItem | undefined>;
  /** Takes an entry off the phone and leaves its sign, both or neither; undefined, and nothing done, when it may not leave (any more). */
  settle(scope: string, id: string, sign: Settled): Promise<OutboxItem | undefined>;
  /** The signs of a person, by the old id of each entry. */
  settled(scope: string): Promise<Record<string, Settled>>;
  /** Takes away every sign older than `keepMs`, of whichever person, at `now` by the server's clock. */
  sweepSettled(now: number, keepMs: number): Promise<void>;
  catalogue(scope: string): Promise<Catalogue | null>;
  putCatalogue(scope: string, catalogue: Catalogue): Promise<void>;
  deleteCatalogue(scope: string): Promise<void>;
  profile(scope: string): Promise<Me | null>;
  putProfile(scope: string, me: Me): Promise<void>;
  deleteProfile(scope: string): Promise<void>;
  /** The person last signed in on this host, for opening the app with no network; null after a sign-out. */
  lastPerson(host: string): Promise<string | null>;
  setLastPerson(host: string, userId: string | null): Promise<void>;
  /** The figures last loaded on the screens a shop reads every day, for reading offline (issue #763, read-cache.ts). */
  readCache(scope: string): Promise<ReadCache | null>;
  putReadCache(scope: string, cache: ReadCache): Promise<void>;
  deleteReadCache(scope: string): Promise<void>;
}

/** The scope of a person on a business: the host names the business (ADR-018), the user id the person. */
export function scopeOf(host: string, userId: string): string {
  return `${host}|${userId}`;
}

const SIGNS = 'settled:';
const takenOff = (item: OutboxItem | undefined, scope: string, all: OutboxItem[]): item is OutboxItem => item?.scope === scope && mayLeave(item, all);
/** The signs with that of `item`; of a discarded new record also under the id that others name it by, so nothing is kept that names it. */
const signed = (signs: Record<string, Settled> | undefined, item: OutboxItem, sign: Settled): Record<string, Settled> => {
  const ref = sign.how === 'discarded' ? newItemRef(item) : undefined;
  return { ...signs, [item.id]: sign, ...(ref ? { [ref]: sign } : {}) };
};
const takenBefore = () => new DOMException('An item with this id was taken off the phone.', 'ConstraintError');
/** What is left of `signs` at `now`. */
const swept = (signs: Record<string, Settled>, now: number, keepMs: number): Record<string, Settled> =>
  Object.fromEntries(Object.entries(signs).map(([id, s]) => [id, { ...s, at: s.at ?? now }] as const).filter(([, s]) => now - s.at < keepMs));

export function memoryStore(): OfflineStore {
  const items = new Map<string, OutboxItem>();
  const kv = new Map<string, unknown>();
  const copy = <T,>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
  return {
    outbox: async (scope) => [...items.values()].filter((i) => i.scope === scope).map(copy),
    allOutbox: async () => [...items.values()].map(copy),
    putItem: async (item) => void items.set(item.id, copy(item)),
    addItem: async (item) => {
      if ((kv.get(SIGNS + item.scope) as Record<string, Settled> | undefined)?.[item.id]) throw takenBefore();
      if (items.has(item.id)) throw new DOMException('An item with this id is queued already.', 'ConstraintError');
      items.set(item.id, copy(item));
    },
    deleteItem: async (id) => void items.delete(id),
    changeItem: async (scope, id, to) => {
      const now = items.get(id);
      const next = now?.scope === scope && !(kv.get(SIGNS + scope) as Record<string, Settled> | undefined)?.[id] ? to(copy(now)) : undefined;
      if (next) items.set(id, copy(next));
      return copy(next);
    },
    settle: async (scope, id, sign) => {
      const item = items.get(id);
      if (!takenOff(item, scope, [...items.values()].filter((i) => i.scope === scope))) return undefined;
      items.delete(id);
      kv.set(SIGNS + scope, signed(kv.get(SIGNS + scope) as Record<string, Settled> | undefined, item, copy(sign)));
      return copy(item);
    },
    settled: async (scope) => copy((kv.get(SIGNS + scope) as Record<string, Settled> | undefined) ?? {}),
    sweepSettled: async (now, keepMs) => [...kv.keys()].filter((k) => k.startsWith(SIGNS)).forEach((k) => kv.set(k, swept(kv.get(k) as Record<string, Settled>, now, keepMs))),
    catalogue: async (scope) => copy((kv.get(`catalogue:${scope}`) as Catalogue | undefined) ?? null),
    putCatalogue: async (scope, c) => void kv.set(`catalogue:${scope}`, copy(c)),
    deleteCatalogue: async (scope) => void kv.delete(`catalogue:${scope}`),
    profile: async (scope) => copy((kv.get(`profile:${scope}`) as Me | undefined) ?? null),
    putProfile: async (scope, me) => void kv.set(`profile:${scope}`, copy(me)),
    deleteProfile: async (scope) => void kv.delete(`profile:${scope}`),
    lastPerson: async (host) => (kv.get(`last:${host}`) as string | undefined) ?? null,
    setLastPerson: async (host, userId) => void (userId ? kv.set(`last:${host}`, userId) : kv.delete(`last:${host}`)),
    readCache: async (scope) => copy((kv.get(`reads:${scope}`) as ReadCache | undefined) ?? null),
    putReadCache: async (scope, c) => void kv.set(`reads:${scope}`, copy(c)),
    deleteReadCache: async (scope) => void kv.delete(`reads:${scope}`),
  };
}

const DB = 'bms-offline';

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function open(factory: IDBFactory): Promise<IDBDatabase> {
  const r = factory.open(DB, 1);
  r.onupgradeneeded = () => {
    const db = r.result;
    if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'id' }).createIndex('scope', 'scope');
    if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
  };
  return request(r);
}

/**
 * The device store on IndexedDB. A call settles when its transaction does: it resolves on `complete`, when the write is
 * durable, and rejects on `abort` or `error`, so a write whose request succeeded but whose transaction then failed (a full
 * disk, a quota) is never taken as saved (ADR-067 decision 3).
 */
export function indexedDbStore(factory: IDBFactory = indexedDB): OfflineStore {
  let db: Promise<IDBDatabase> | null = null;
  const begin = async (names: string | string[], mode: IDBTransactionMode): Promise<IDBTransaction> => {
    const opened = (db ??= open(factory));
    let database: IDBDatabase;
    try {
      database = await opened;
    } catch (e) {
      if (db === opened) db = null;
      throw e;
    }
    return database.transaction(names, mode);
  };
  /** What `result` gives once `t` is written for good. */
  const done = <T,>(t: IDBTransaction, result: () => T, error: () => DOMException | null = () => null): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const failed = () => reject(t.error ?? error() ?? new Error('This phone could not save it.'));
      t.oncomplete = () => resolve(result());
      t.onabort = failed;
      t.onerror = failed;
    });
  const tx = async <T,>(name: 'outbox' | 'kv', mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const t = await begin(name, mode);
    const r = work(t.objectStore(name));
    return done(t, () => r.result, () => r.error);
  };
  const get = async <T,>(key: string): Promise<T | null> => ((await tx('kv', 'readonly', (s) => s.get(key))) as T | undefined) ?? null;
  const put = async (key: string, value: unknown) => void (await tx('kv', 'readwrite', (s) => s.put(value, key)));
  const del = async (key: string) => void (await tx('kv', 'readwrite', (s) => s.delete(key)));
  return {
    outbox: async (scope) => (await tx('outbox', 'readonly', (s) => s.index('scope').getAll(scope))) as OutboxItem[],
    allOutbox: async () => (await tx('outbox', 'readonly', (s) => s.getAll())) as OutboxItem[],
    putItem: async (item) => void (await tx('outbox', 'readwrite', (s) => s.put(item))),
    addItem: async (item) => {
      const t = await begin(['outbox', 'kv'], 'readwrite');
      const signs = t.objectStore('kv').get(SIGNS + item.scope) as IDBRequest<Record<string, Settled> | undefined>;
      let error: DOMException | null = null;
      signs.onsuccess = () => {
        if (signs.result?.[item.id]) error = takenBefore();
        else {
          const added = t.objectStore('outbox').add(item);
          added.onerror = () => void (error = added.error);
          return;
        }
        t.abort();
      };
      return done(t, () => undefined, () => error);
    },
    deleteItem: async (id) => void (await tx('outbox', 'readwrite', (s) => s.delete(id))),
    changeItem: async (scope, id, to) => {
      const t = await begin(['outbox', 'kv'], 'readwrite');
      const outbox = t.objectStore('outbox');
      let next: OutboxItem | undefined;
      const signs = t.objectStore('kv').get(SIGNS + scope) as IDBRequest<Record<string, Settled> | undefined>;
      signs.onsuccess = () => {
        if (signs.result?.[id]) return;
        const read = outbox.get(id) as IDBRequest<OutboxItem | undefined>;
        read.onsuccess = () => {
          next = read.result?.scope === scope ? to(read.result) : undefined;
          if (next) outbox.put(next);
        };
      };
      return done(t, () => next);
    },
    settle: async (scope, id, sign) => {
      const t = await begin(['outbox', 'kv'], 'readwrite');
      const outbox = t.objectStore('outbox');
      const kv = t.objectStore('kv');
      let taken: OutboxItem | undefined;
      const read = outbox.index('scope').getAll(scope) as IDBRequest<OutboxItem[]>;
      read.onsuccess = () => {
        const item = read.result.find((i) => i.id === id);
        if (!takenOff(item, scope, read.result)) return;
        taken = item;
        outbox.delete(id);
        const signs = kv.get(SIGNS + scope) as IDBRequest<Record<string, Settled> | undefined>;
        signs.onsuccess = () => void kv.put(signed(signs.result, item, sign), SIGNS + scope);
      };
      return done(t, () => taken);
    },
    settled: async (scope) => (await get<Record<string, Settled>>(SIGNS + scope)) ?? {},
    sweepSettled: async (now, keepMs) => {
      const t = await begin('kv', 'readwrite');
      const at = t.objectStore('kv').openCursor(IDBKeyRange.bound(SIGNS, `${SIGNS}\uffff`));
      at.onsuccess = () => {
        const here = at.result;
        if (!here) return;
        const left = swept(here.value as Record<string, Settled>, now, keepMs);
        if (Object.keys(left).length === 0) here.delete();
        else here.update(left);
        here.continue();
      };
      return done(t, () => undefined);
    },
    catalogue: (scope) => get<Catalogue>(`catalogue:${scope}`),
    putCatalogue: (scope, c) => put(`catalogue:${scope}`, c),
    deleteCatalogue: (scope) => del(`catalogue:${scope}`),
    profile: (scope) => get<Me>(`profile:${scope}`),
    putProfile: (scope, me) => put(`profile:${scope}`, me),
    deleteProfile: (scope) => del(`profile:${scope}`),
    lastPerson: (host) => get<string>(`last:${host}`),
    setLastPerson: (host, userId) => (userId ? put(`last:${host}`, userId) : del(`last:${host}`)),
    readCache: (scope) => get<ReadCache>(`reads:${scope}`),
    putReadCache: (scope, c) => put(`reads:${scope}`, c),
    deleteReadCache: (scope) => del(`reads:${scope}`),
  };
}

/** IndexedDB where the browser has it, otherwise memory (the outbox then lasts as long as the page). */
export function deviceStore(): OfflineStore {
  return typeof indexedDB === 'undefined' ? memoryStore() : indexedDbStore();
}
