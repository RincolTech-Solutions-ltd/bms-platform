import { QueryClientContext, type QueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { api, type Me } from '../api/client';
import { serverTimeNow } from '../api/server-time';
import { onlyToCheck, sentByOutbox } from '../api/sent-keys';
import { LIST_PRICE_KEYS, retail } from '../api/retail';
import { getAccessToken, refreshFailedOffline, refreshSession, signedInUser, subscribe as onToken } from '../auth/session';
import { onListsChanged, smallReadsFirst, type ListChange } from '../api/saved-items';
import { REFRESH_EVERY_MS, readPriceLists, refreshCatalogue, withNewItems, withQuantities, withoutHiddenCosts, type CatalogueSource } from './catalogue';
import { browserConnectivity, type Connectivity } from './connectivity';
import { useDeviceOnline } from '../app/refresh-button';
import { sayDone } from '../areas/staff/retail/toast';
import { CannotLoad } from '../components/states';
import { sentWords } from './entries';
import { NO_CUSTOMER_WORDS } from './entry-state';
import { GAVE_UP_CODE, formMayHold, isMoneyOwed, mayBeRecorded, waiting, type EntryKind, type NewRecord, type OutboxItem } from './outbox';
import { figuresOf } from './item-figures';
import { NothingHere } from './nothing-here';
import { keepsPriceLists, listToRead, listsFor, savedPriceOf, withKeptPrices, withListChange, type SavedPriceList } from './price-lists';
import { followReads, nextStep, readAgain } from './read-order';
import { accessOf, followConnectivity, forgetInMemory, keepReads, keptUnderOlderForm, rereadUnderNewRights, restore, usable, type ReadKeeper } from './read-cache';
import { answerFromWhole, readInBackground } from './stock-on-phone';
import { unfilteredKey } from './stock-lists';
import { wholeShop } from './whole-stock';
import { deviceStore, scopeOf, type Catalogue, type OfflineStore } from './store';
import { SyncEngine, browserTabLock, type SyncDeps, type SyncSnapshot } from './sync-engine';

/** A sale another person left waiting on this phone, in short, for the managers (ADR-067 decision 9). */
export interface WaitingSummary {
  client_sale_id: string;
  branch_id: string;
  made_by: string;
  occurred_at: string;
  total_minor: number;
}

/** The sales other people left waiting on this phone for this business, from every item on the device. */
export function othersOnPhone(all: OutboxItem[], host: string, scope: string, now: number = Date.now()): OutboxItem[] {
  // Sales only: the managers' list is of sales, by client sale id (an entry waits for its maker, issue #812). A sale whose
  // form's request may still be on its way is not told to the managers yet (issue #844).
  return waiting(all.filter((i) => !i.entry && i.scope !== scope && i.scope.startsWith(`${host}|`) && !formMayHold(i, now)));
}

/** The entries of `kind` for a shop that other people made on this phone and that still wait here for them to sign in (issue #1575). */
export const othersEntries = (all: readonly OutboxItem[], scope: string, kind: EntryKind, branchId: string): OutboxItem[] =>
  all.filter((i) => i.entry?.kind === kind && i.branchId === branchId && i.scope !== scope && i.scope.startsWith(scope.slice(0, scope.indexOf('|') + 1))
    && i.state !== 'sent' && i.state !== 'discarded');

/** The short summary of each, for POST /retail/offline-waiting. */
export function summaries(items: OutboxItem[]): WaitingSummary[] {
  return items.map((i) => ({
    client_sale_id: i.id,
    branch_id: i.branchId,
    made_by: i.scope.slice(i.scope.indexOf('|') + 1),
    occurred_at: i.occurredAt,
    total_minor: i.totalMinor,
  }));
}

// Selling offline in the staff area (issue #458, ADR-067): one engine, one connectivity watch and one catalogue copy for the
// signed-in person on this business, made in the staff layout and given to the sale screen, the status dot and sign-out.
// Only a person who may sell in retail gets one; lending never does.

export interface Offline {
  scope: string;
  /** The signed-in person, whose own refused sales another manager decides. */
  userId: string;
  /** Their name, for an item held for them on a shared phone: "This was saved by ..." (issue #852). */
  name?: string;
  store: OfflineStore;
  engine: SyncEngine;
  connectivity: Connectivity;
  catalogue: Catalogue | null;
  /** True while the copy on the phone is still being read, so no copy yet is not said to be none (issue #769). */
  catalogueLoading?: boolean;
  /** True while the figures kept for reading are still being put back from the phone, so a page is not yet said to be not saved (issue #1864). */
  readsLoading?: boolean;
  /** The stock list is too long to be kept on the phone (issue #1391), so its pages say that it needs the internet. */
  stockTooLong?: boolean;
  /** The person holds retail.offline.resolve somewhere: the sheet shows other people's refused sales and the clashes. */
  manager: boolean;
  /** The person is an administrator (tenant_admin, the Owner included): they may discard their own refused sale with a second reason. */
  admin: boolean;
  /** Sales other people left waiting on this phone for this business (a shared phone): sent when they sign in here again. */
  othersWaiting: number;
  /** Fetches the catalogue copy again (when online). */
  refresh(): Promise<void>;
  /** Reads only the price lists of the copy again (issue #1808): not while they are on their way, nor within two minutes of the last read. */
  refreshLists?(): Promise<void>;
  /** At sign-out: the figures kept for reading, the catalogue copy, the saved profile and its pointer go; the outbox stays for their next sign-in here. */
  forget(): Promise<void>;
}

const OfflineContext = createContext<Offline | null>(null);

/** A payment kept on the phone has reached the server: what is owed is read again, so the figures on screen know of it (ADR-152 decision 7). */
function useReadAgainOnceSent(engine: SyncEngine | undefined) {
  const client = useContext(QueryClientContext);
  // A layout effect, so it listens before the first read of a page under it starts.
  useLayoutEffect(() => {
    if (!engine || !client) return;
    const lastSent = () => {
      const { items, sentSteps } = engine.snapshot();
      return Math.max(0, ...items.filter(isMoneyOwed).map((i) => sentSteps?.[i.id] ?? 0));
    };
    let known = lastSent();
    const offReads = followReads(client, lastSent);
    const offSends = engine.subscribe(() => {
      const last = lastSent();
      if (last <= known) return;
      known = last;
      readAgain(client);
    });
    return () => { offReads(); offSends(); };
  }, [engine, client]);
}

export function OfflineProvider({ value, children }: { value: Offline | null; children: ReactNode }) {
  useReadAgainOnceSent(value?.engine);
  return <OfflineContext.Provider value={value}><WhileCutOff>{children}</WhileCutOff></OfflineContext.Provider>;
}

/** With no internet every loading state says so instead (issue #1864), once the phone's own copies (the figures and the items) have been read. */
function WhileCutOff({ children }: { children: ReactNode }) {
  const offline = useOffline();
  const device = useDeviceOnline();
  const reachable = useOnline();
  const cut = !(device && reachable) && !offline?.readsLoading && !offline?.catalogueLoading;
  const keeps = offline !== null;
  const words = useMemo(() => (cut ? <NothingHere keeps={keeps} /> : null), [cut, keeps]);
  return <CannotLoad.Provider value={words}>{children}</CannotLoad.Provider>;
}

export function useOffline(): Offline | null {
  return useContext(OfflineContext);
}

const ALWAYS = { online: () => true, subscribe: () => () => {} };

/** Whether the server can be reached; always true where no offline support is mounted. */
export function useOnline(): boolean {
  const c = useOffline()?.connectivity ?? ALWAYS;
  return useSyncExternalStore(c.subscribe, c.online, c.online);
}

/** How many entries of `kind` for this shop wait here for someone else; undefined until the phone was looked at. A phone that cannot be read keeps none. */
export function useOthersWaiting(kind: EntryKind, branchId: string): number | undefined {
  const offline = useOffline();
  const [found, setFound] = useState<{ of: string; count: number }>();
  const of = `${offline?.scope ?? ''} ${kind} ${branchId}`;
  const store = offline?.store;
  const scope = offline?.scope;
  useEffect(() => {
    if (!store || !scope) return undefined;
    let live = true;
    void store.allOutbox().then((all) => othersEntries(all, scope, kind, branchId).length, () => 0).then((count) => { if (live) setFound({ of, count }); });
    return () => void (live = false);
  }, [store, scope, kind, branchId, of]);
  if (!offline) return 0;
  return found?.of === of ? found.count : undefined;
}

const EMPTY: SyncSnapshot = { items: [], syncing: false, needsSignIn: false };
const NO_ENGINE = { subscribe: () => () => {}, snapshot: () => EMPTY };

export function useOutbox(): SyncSnapshot {
  const e = useOffline()?.engine ?? NO_ENGINE;
  return useSyncExternalStore(e.subscribe, e.snapshot, e.snapshot);
}

/**
 * The copy on the phone as Sell and Buy stock search it: the saved items with the new items added on the phone, at once
 * (issue #1055, ADR-151); `sentOnly` (online) only those the server already has. Only Sell and Buy stock offer them: they
 * are the screens whose routes resolve a temporary id (review of #1056). Null when nothing is saved yet.
 */
export function useCatalogue(sentOnly = false): Catalogue | null {
  const catalogue = useOffline()?.catalogue ?? null;
  const items = useOutbox().items;
  return useMemo(() => withKeptPrices(withNewItems(catalogue, items, sentOnly), items), [catalogue, items, sentOnly]);
}

/**
 * The records of `kind` added on this phone (issue #1055, ADR-153) that `list` does not hold yet, as their pickers show them:
 * each still waiting or refused under its temporary id, and one the server took until a refresh brings the real record.
 * `sentOnly` (online): only those the server already has, so an online save never names one it does not know yet.
 */
export function keptRecordsOf(items: OutboxItem[], kind: EntryKind, list: { id?: string }[] = [], sentOnly = false): NewRecord[] {
  return items
    .filter((i) => i.entry?.kind === kind && i.entry.newRecord && i.state !== 'discarded' && (!sentOnly || i.state === 'sent'))
    .filter((i) => i.state !== 'sent' || !list.some((r) => r.id === i.recorded?.id))
    .map((i) => i.entry?.newRecord as NewRecord)
    .filter((n) => !list.some((r) => r.id === n.id));
}

/** {@link keptRecordsOf} for a picker on a screen whose routes name such a record by its temporary id; none when `on` is false. */
export function useKeptRecords(kind: EntryKind, list: { id?: string }[] | undefined, on = true): NewRecord[] {
  const items = useOutbox().items;
  const online = useOnline();
  return useMemo(() => (on ? keptRecordsOf(items, kind, list ?? [], online) : []), [on, items, kind, list, online]);
}

/**
 * The person may sell in retail: the only staff work that runs offline. A profile without its modules counts as retail, as
 * the menus count it (issue #769), so everyone the Sell screen lets sell can sell offline.
 */
export function sellsOffline(me: Pick<Me, 'permissions' | 'modules'>): boolean {
  return (!me.modules || me.modules.includes('retail')) && (me.permissions ?? []).includes('retail.sale.create');
}

// JUSTIFICATION-A3: issue #812 widens offline support from sellers to whoever records a daily form; one list and one check.
/** The permissions of the daily forms kept on the phone while offline (issue #812, ADR-067 decision 13). */
// Each saves one of the forms; retail.till.close is only a second gate on savings and banking, never enough alone.
export const ENTRY_PERMISSIONS = ['retail.expense.record', 'retail.savings.record', 'retail.banking.record',
  'retail.withdrawal.record', 'retail.purchase.create', 'retail.stock.transfer', 'retail.usage.report'];

/** Offline support: the person sells, or records a daily form kept on the phone with no network (issue #812). */
export function worksOffline(me: Pick<Me, 'permissions' | 'modules'>): boolean {
  const held = me.permissions ?? [];
  return sellsOffline(me) || ((!me.modules || me.modules.includes('retail')) && ENTRY_PERMISSIONS.some((p) => held.includes(p)));
}

/** An administrator (tenant_admin, the Owner included), who may discard their own refused sale with a second reason (ADR-067 decision 11 d). */
export function isAdmin(me: Pick<Me, 'roles'> | undefined): boolean {
  return (me?.roles ?? []).some((r) => r.role_key === 'tenant_admin');
}

/** What the engine and the catalogue use in the browser; tests pass their own. */
export interface OfflineServices {
  store: OfflineStore;
  connectivity: Connectivity;
  source: CatalogueSource;
  engineDeps(store: OfflineStore, scope: string): SyncDeps;
  /** Tells the server, in short, which sales other people left waiting on this phone. */
  reportWaiting(items: WaitingSummary[]): Promise<void>;
  host: string;
  now(): Date;
}

function bodyOf(item: OutboxItem) {
  // A sale always carries its request; only an entry (sent above by its own route) has none.
  return item.request as NonNullable<OutboxItem['request']>;
}

/** Price lists read less than this ago are not read again because a page opens (issue #1808), as the item picker has it (issue #999). */
const LISTS_FRESH_MS = 2 * 60 * 1000;
/** How often one refresh reads the items copy, when a save made on the way leaves it out of date. */
export const COPY_TRIES = 3;

export function browserServices(): OfflineServices {
  const connectivity = browserConnectivity(refreshFailedOffline);
  return {
    store: deviceStore(),
    connectivity,
    host: window.location.host,
    now: () => new Date(),
    source: {
      products: async (branchId, cursor) => {
        const first = smallReadsFirst();
        if (first) await first;
        const { data, error, response } = await api.GET('/api/v1/retail/products', {
          params: { query: { branch_id: branchId, active: true, limit: 200, cursor } },
        });
        if (error || !data || !response.ok) throw new Error('Could not load the items');
        return { ...data, serverTime: response.headers.get('Date') ?? undefined };
      },
      customers: () => retail.listCustomers(),
      priceLists: async () => {
        const all = await retail.listPriceLists();
        const lists: SavedPriceList[] = [];
        for (const l of all.filter((x) => x.active !== false && x.id)) {
          const prices: SavedPriceList['prices'] = [];
          let cursor: string | undefined;
          do {
            const page = await retail.listPriceListItems(l.id ?? '', { cursor, limit: 200 });
            prices.push(...(page.items ?? []).map(savedPriceOf));
            cursor = page.next_cursor || undefined;
          } while (cursor);
          lists.push({ id: l.id ?? '', name: l.name ?? '', strict: l.strict === true, ...(l.staff_may_use ? { staff: true as const } : {}), prices });
        }
        return { lists, off: all.length > 0 && lists.length === 0 };
      },
    },
    reportWaiting: async (items) => {
      const { error } = await api.POST('/api/v1/retail/offline-waiting', { body: { items } });
      if (error) throw new Error('Could not report the waiting sales');
    },
    engineDeps: (store, scope) => ({
      store,
      scope,
      now: () => Date.now(),
      later: (fn, ms) => {
        const id = window.setTimeout(fn, ms);
        return () => window.clearTimeout(id);
      },
      // Whose sign-in a request goes out under, read as it is sent: a shared phone may have changed hands (issue #852).
      signedInAs: signedInUser,
      refreshSession,
      refreshUnreachable: refreshFailedOffline,
      noNetwork: () => navigator.onLine === false,
      gone: onlyToCheck,
      serverTime: serverTimeNow,
      serverUp: async () => !refreshFailedOffline() && (await connectivity.check()),
      // Two tabs of the app never send the same outbox at once.
      exclusive: browserTabLock(`bms-offline-sync:${scope}`),
      send: async (item) => {
        const { entry, key } = item;
        const { data, error, response } = await sentByOutbox(key, () =>
          entry
            ? // An entry goes to its own route as the form sends it, under its own key (issue #812).
              // A price change carries the version it was made against (If-Match, issue #1055, ADR-152).
              api.POST(entry.path as '/api/v1/retail/expenses', {
                body: entry.body as never,
                params: { header: { ...(entry.headers ?? {}), 'Idempotency-Key': key } as { 'Idempotency-Key': string } },
              })
            : api.POST('/api/v1/retail/sales', { body: bodyOf(item), params: { header: { 'Idempotency-Key': key } } }));
        return { status: response.status, body: data ?? error };
      },
      report: async (item) => {
        const { data, error } = await api.POST('/api/v1/retail/offline-failures', {
          body: {
            client_sale_id: item.id,
            branch_id: item.branchId,
            occurred_at: item.occurredAt,
            payment_method: item.method ?? 'cash',
            total_minor: item.totalMinor,
            // The generated type of an open JSON object is narrower than any real body; the server takes the sale request as is.
            request: item.request as never,
            // A manager is not told "Not recorded" either of a sale that may be (issue #1734).
            code: mayBeRecorded(item) ? GAVE_UP_CODE : (item.error?.code ?? 'refused').slice(0, 60),
            message: (item.error?.message ?? 'Refused by the server.').slice(0, 500),
          },
        });
        if (error || !data?.id) throw new Error('Could not report the sale');
        return { id: data.id, client_sale_id: item.id, status: (data.status ?? 'open') as 'open' };
      },
      decisions: async (ids) => {
        const { data, error } = await api.GET('/api/v1/retail/offline-failures/mine', { params: { query: { client_sale_id: ids } } });
        if (error || !data) throw new Error('Could not read the decisions');
        return (data.items ?? []).map((f) => ({ id: f.id ?? '', client_sale_id: f.client_sale_id ?? '', status: (f.status ?? 'open') as 'open' }));
      },
    }),
  };
}

/**
 * The offline support of the signed-in person, or null when they do not sell. Loads their outbox, watches the connection,
 * refreshes the catalogue when online (at once, then every 15 minutes) and sends the outbox whenever the app comes online.
 */
export function useOfflineSupport(me: Me | undefined, signedIn: boolean, services: () => OfflineServices = browserServices, client?: QueryClient): Offline | null {
  const userId = me?.user_id;
  const sells = me !== undefined && worksOffline(me);
  const svc = useMemo(() => (sells && userId ? services() : null), [sells, userId, services]);
  const scope = svc && userId ? scopeOf(svc.host, userId) : null;
  const engine = useMemo(() => (svc && scope ? new SyncEngine(svc.engineDeps(svc.store, scope)) : null), [svc, scope]);
  const [catalogue, setCatalogue] = useState<Catalogue | null>(null);
  // The scope whose copy on the phone has been read: loading until it is this one, so a new scope reads again first.
  const [readScope, setReadScope] = useState<string | null>(null);
  const [others, setOthers] = useState(0);
  // The latest profile, read when a refresh runs, so a new copy of the same profile does not restart the watch.
  const profile = useRef(me);
  profile.current = me;

  // Sales other people left on this phone: counted for the notice, and while online told to the server in short, so the
  // managers see them waiting on a phone (ADR-067 decision 9).
  const lookAtOthers = useMemo(
    () => async (online: boolean) => {
      if (!svc || !scope) return;
      try {
        const theirs = othersOnPhone(await svc.store.allOutbox(), svc.host, scope);
        setOthers(theirs.length);
        if (online && theirs.length > 0) await svc.reportWaiting(summaries(theirs).slice(0, 200));
      } catch {
        // Told on the next refresh.
      }
    },
    [svc, scope],
  );

  const held = useRef(catalogue);
  held.current = catalogue;
  // Issue #999: the item picker asks for a refresh each time it opens past 2 minutes, so a copy being read is not read again
  // while that read is on its way: a second call gets the same answer. A refresh never invalidates a query, so no read of the
  // items it serves can call it again.
  const reading = useRef<Promise<void> | null>(null);
  // Issue #1613 (ADR-243): the price lists are read after the items are in use, on their own, so the items never wait for them and a read
  // that fails leaves the lists of before. A price saved while they are on their way may not be in the answer, so it is put in it.
  const listsReading = useRef<{ again: boolean; since: ListChange[] } | null>(null);
  const listsReadAt = useRef(0);
  const readLists = useMemo(
    () => async (): Promise<void> => {
      const current = profile.current;
      if (!svc || !scope || !current || !svc.connectivity.online()) return;
      if (listsReading.current) {
        listsReading.current.again = true;
        return;
      }
      const mine = { again: false, since: [] as ListChange[] };
      listsReading.current = mine;
      try {
        const read = await readPriceLists(svc.source, current);
        listsReadAt.current = svc.now().getTime();
        // Another person may have signed in meanwhile: their copy is not this one's.
        if (read && held.current && profile.current?.user_id === current.user_id) {
          held.current = mine.since.reduce<Catalogue>((c, change) => withListChange(c, change), { ...held.current, ...read, priceLists: listsFor(profile.current ?? current, read.priceLists) });
          setCatalogue(held.current);
          await svc.store.putCatalogue(scope, held.current);
        }
      } catch {
        // The lists of before stay; the next refresh tries again.
      } finally {
        listsReading.current = null;
      }
      if (mine.again) await readLists();
    },
    [svc, scope],
  );
  const refresh = useMemo(
    () => () => {
      const current = profile.current;
      if (!svc || !scope || !current || !svc.connectivity.online()) return Promise.resolve();
      if (reading.current) return reading.current;
      const run = (async () => {
        try {
          // Issue #1603: every copy is held against the saves made while it was on its way. An item saved since keeps the quantity read since;
          // one not read since has the copy read again, a few times at most, and a copy that fails then leaves the one before it.
          const known = figuresOf(client);
          const before = held.current;
          const heldTo = (step: number, copy: Catalogue) => Object.entries(copy.products).map(([branch, rows]) => ({ branch, ...(known?.copyCame(step, branch, rows) ?? { newer: [], again: false }) }));
          let step = nextStep();
          let copy = await refreshCatalogue(svc.source, current, scope, svc.store, svc.now(), held.current);
          let tries = 1;
          for (; tries < COPY_TRIES && heldTo(step, copy).some((b) => b.again); tries++) {
            const next = nextStep();
            const newer = await refreshCatalogue(svc.source, current, scope, svc.store, svc.now(), held.current).catch(() => undefined);
            if (!newer) break;
            [step, copy] = [next, newer];
          }
          const came = heldTo(step, copy);
          copy = came.reduce((c, b) => withQuantities(c, b.branch, b.newer), copy);
          // Issue #1613: the lists as they are now, with what was saved while the copy was on its way.
          if (held.current?.priceLists && keepsPriceLists(current)) copy = { ...copy, priceLists: held.current.priceLists, listsOff: held.current.listsOff };
          // What the phone has written may be another: the old copy with a row put in it meanwhile, or one read again.
          // ADR-247: the right to see buying prices may have gone while the copy was on its way.
          const read = copy;
          copy = withoutHiddenCosts(copy, profile.current ?? current);
          const write = copy !== read || tries > 1 || held.current !== before || came.some((b) => b.newer.length > 0);
          // In use before it is written, so a row that comes during the writing goes into this one.
          held.current = copy;
          setCatalogue(copy);
          void readLists();
          if (write) await svc.store.putCatalogue(scope, copy);
          await svc.store.setLastPerson(svc.host, current.user_id ?? null);
        } catch {
          // The last full copy stays; the next refresh tries again.
        }
        await lookAtOthers(true);
      })().finally(() => {
        reading.current = null;
      });
      reading.current = run;
      return run;
    },
    [svc, scope, lookAtOthers, client, readLists],
  );

  // A copy being read has its lists read right after it.
  const refreshLists = useMemo(
    () => async (): Promise<void> => {
      if (!svc || reading.current || listsReading.current || svc.now().getTime() - listsReadAt.current < LISTS_FRESH_MS) return;
      await readLists();
    },
    [svc, readLists],
  );

  // Issue #1603: what a save changed is put in the copy too, as soon as the server has said how many there are.
  useEffect(() => {
    if (!svc || !scope) return undefined;
    let live = true;
    let writing = false;
    let changed = false;
    // One write at a time, of the copy as it then is: twenty rows that come together are not twenty writes of the whole copy.
    const write = () => {
      changed = writing;
      if (writing || !held.current || !live) return;
      writing = true;
      void svc.store.putCatalogue(scope, held.current).catch(() => undefined).finally(() => {
        writing = false;
        if (changed) write();
      });
    };
    const off = figuresOf(client)?.follow({
      holds: (id) => Object.entries(held.current?.products ?? {}).flatMap(([branchId, rows]) => rows.filter((p) => p.id === id).map((p) => ({ branchId, code: p.code }))),
      idOf: (code) => Object.values(held.current?.products ?? {}).flat().find((p) => p.code === code)?.id,
      put: (branchId, row) => {
        if (!held.current) return;
        // Kept here at once, so two rows that come together both stay.
        held.current = withQuantities(held.current, branchId, [row]);
        setCatalogue(held.current);
        write();
      },
    });
    // Issue #1613: a list price saved with an item or a delivery, from its form or from the phone, and every change made on Price lists, is
    // in the copy at once, and what is on screen from the lists is read again.
    const offPrices = onListsChanged((change) => {
      listsReading.current?.since.push(change);
      if (held.current) {
        const read = listToRead(held.current, change);
        held.current = withListChange(held.current, change);
        setCatalogue(held.current);
        write();
        if (read) void readLists();
      }
      for (const key of LIST_PRICE_KEYS) void client?.invalidateQueries({ queryKey: [...key] });
    });
    return () => {
      live = false;
      off?.();
      offPrices();
    };
  }, [svc, scope, client, readLists]);

  useEffect(() => {
    if (!svc || !scope || !engine) return;
    // Sales kept on this phone must survive the browser clearing storage under pressure (ADR-067 decision 3).
    requestPersistence();
    let live = true;
    void svc.store
      .catalogue(scope)
      .then((c) => live && setCatalogue((now) => now ?? c), () => undefined)
      .finally(() => live && setReadScope(scope));
    void lookAtOthers(false);
    void engine.load().then(() => {
      if (svc.connectivity.online()) void engine.sync();
    });
    svc.connectivity.start();
    const off = svc.connectivity.subscribe(() => {
      if (svc.connectivity.online()) {
        void engine.syncNow();
        void refresh();
      }
    });
    return () => {
      live = false;
      off();
      engine.stop();
      svc.connectivity.stop();
    };
  }, [svc, scope, engine, refresh, lookAtOthers]);

  // Reading offline (issue #763, ADR-116): the figures last loaded come back from this person's copy on this business, made
  // under the rights they hold now (a copy made under other rights is thrown away), new ones are written to it, and reads
  // pause while offline instead of failing.
  const access = me ? accessOf(me) : '';
  // ADR-247 (issue #1652): the items copy is kept over a change of rights, so an offline sale goes on; its buying prices are not. They leave
  // the copy at once, in memory and on the phone, and the copy is read again under the new rights.
  const copyAccess = useRef<string | null>(null);
  useEffect(() => {
    const mine = profile.current;
    if (!svc || !scope || !mine || readScope !== scope) return;
    const left = held.current && withoutHiddenCosts(held.current, mine);
    if (left && left !== held.current) {
      held.current = left;
      setCatalogue(left);
      void svc.store.putCatalogue(scope, left).catch(() => undefined);
    }
    if (copyAccess.current !== null && copyAccess.current !== access) void refresh();
    copyAccess.current = access;
  }, [svc, scope, readScope, access, refresh]);
  const reads = useRef<ReadKeeper | null>(null);
  const [stockTooLong, setStockTooLong] = useState(false);
  // Issue #1391 (ADR-262): with no internet every stock list is made from the whole one. Before the copy is put back, so a page that is open
  // already has its rows with it.
  useEffect(() => (svc && client ? answerFromWhole(client, svc.connectivity, () => profile.current) : undefined), [svc, client, access]);
  // The person and rights whose kept reads have been looked for on the phone, found or not.
  const [readsFor, setReadsFor] = useState<string | null>(null);
  // The rights the kept reads in memory were loaded under, to drop them when the rights change in the session.
  const accessBefore = useRef<string | null>(null);
  // Turns off the restore under way, so a copy still being read never comes back after sign-out or unmount (issue #774).
  const stopRestore = useRef<(() => void) | null>(null);
  // A manager made a seller, a branch taken away, selling taken away, signed out: what was read under the old rights leaves
  // memory, never shown offline. Whether or not the person still has offline support, so before anything else.
  useEffect(() => {
    if (!client) return;
    const before = accessBefore.current;
    if (before !== null && before !== access) {
      figuresOf(client)?.forget();
      // The same page goes on under other rights, or the profile comes or goes (nothing to read again for).
      if (before !== '' && access !== '') rereadUnderNewRights(client, before, access);
      else forgetInMemory(client);
    }
    accessBefore.current = access;
  }, [client, access]);
  useEffect(() => {
    if (!svc || !scope || !client) return;
    let live = true;
    // Said of the copy of these rights alone.
    setStockTooLong(false);
    stopRestore.current = () => void (live = false);
    const now = () => svc.now().getTime();
    // The keeper of the old rights may still be writing: its copy is read (and thrown away) only once it has finished.
    const before = reads.current;
    // A copy made under other rights is written over only once a ping confirms the server answers (issue #774).
    const shop = profile.current && wholeShop(profile.current);
    const keeper = keepReads(client, svc.store, scope, access, now, undefined, () => svc.connectivity.check(), unfilteredKey(shop ?? null));
    reads.current = keeper;
    void (before?.settled() ?? Promise.resolve())
      .then(() => Promise.all([svc.store.readCache(scope), svc.store.readCache(scope, 'stock')]))
      .then(
        async ([c, stock]) => {
          if (!live) return;
          // The daily reads first: a shop's own list may carry buying prices that the whole list does not, and the lists made from that take them over.
          keeper.adopt(restore(client, c, now(), access));
          if (usable(stock, access)) {
            keeper.adopt(restore(client, stock, now(), access), stock);
            setStockTooLong(stock.tooLong === true);
          }
          // Kept before the app was updated (issue #847): shown, offline too, and written once under the new form.
          if (keptUnderOlderForm(c, access) && live) await keeper.rekey();
          if ([c, stock].some((copy) => copy && !usable(copy, access))) {
            // Online the rights are the server's own, so a copy made under others goes, once a ping confirms the server
            // answers (Wi-Fi with no internet says online). Opened offline they come from the profile saved on the phone,
            // which may lag the copy: it is not shown, and not destroyed either.
            // In turn with the keeper's writes, and only while the copy is still the other rights' one: a fresh copy the
            // keeper wrote during a slow ping is never removed.
            if ((await svc.connectivity.check().catch(() => false)) && live) await keeper.dropOther();
          }
        },
        () => undefined,
      )
      .finally(() => live && setReadsFor(`${scope} ${access}`));
    return () => {
      live = false;
      keeper.stop();
    };
  }, [svc, scope, client, access]);
  useEffect(() => (svc && client ? followConnectivity(client, svc.connectivity) : undefined), [svc, client]);
  // A person who does not sell has no offline support: a copy left from when they did goes (it holds customers' names). Once
  // per sign-in (not at each refresh of the profile); building the services starts nothing (connectivity starts on start()).
  const known = me !== undefined;
  useEffect(() => {
    if (!userId || sells || !known) return;
    const s = services();
    void s.store.deleteReadCache(scopeOf(s.host, userId)).catch(() => undefined);
  }, [userId, sells, known, services]);

  // Issue #812: a toast when an entry kept on the phone reaches the server (one already sent when the outbox was read says nothing).
  useEffect(() => {
    if (!engine) return;
    const seen = new Map(engine.snapshot().items.map((i) => [i.id, i.state]));
    return engine.subscribe(() => {
      for (const i of engine.snapshot().items) {
        const was = seen.get(i.id);
        seen.set(i.id, i.state);
        if (i.entry && i.state === 'sent' && was !== undefined && was !== 'sent') sayDone(sentWords(i));
        if (i.noCustomer && i.state === 'sent' && was !== undefined && was !== 'sent') sayDone(`Sale ${i.sale?.saleNo ?? ''} is sent. ${NO_CUSTOMER_WORDS}`, undefined, 'info');
      }
    });
  }, [engine]);

  // Whenever a new access token arrives (a sign-in, a refresh by any screen), a stopped engine goes on sending.
  useEffect(() => {
    if (!engine) return;
    return onToken(() => {
      if (getAccessToken()) engine.resume();
    });
  }, [engine]);

  useEffect(() => {
    if (!svc || !signedIn) return;
    engine?.resume();
    void refresh();
    const id = window.setInterval(() => void refresh(), REFRESH_EVERY_MS);
    return () => window.clearInterval(id);
  }, [svc, signedIn, engine, refresh]);

  // Issue #1391 (ADR-262): the whole stock list is read after the items copy, so My stock opens with no internet though nobody opened it before.
  useEffect(() => {
    const mine = profile.current;
    if (!svc || !client || !signedIn || !mine) return undefined;
    return readInBackground(client, mine, svc.connectivity, { everyMs: REFRESH_EVERY_MS, first: () => reading.current, now: () => svc.now().getTime() });
  }, [svc, client, signedIn, access, userId]);

  const manager = (me?.permissions ?? []).includes('retail.offline.resolve');
  const admin = isAdmin(me);
  const name = me?.full_name;
  return useMemo(() => {
    if (!svc || !scope || !engine) return null;
    return {
      manager,
      admin,
      othersWaiting: others,
      scope,
      userId: userId ?? '',
      name,
      store: svc.store,
      engine,
      connectivity: svc.connectivity,
      catalogue,
      catalogueLoading: readScope !== scope,
      readsLoading: client !== undefined && readsFor !== `${scope} ${access}`,
      stockTooLong,
      refresh,
      refreshLists,
      forget: async () => {
        // The kept reads leave memory first, and a restore still reading the copy is turned off, so nothing comes back; a
        // device store that fails here never stops the rest of the sign-out.
        stopRestore.current?.();
        if (client) forgetInMemory(client);
        await reads.current?.forget().catch(() => undefined);
        await svc.store.deleteReadCache(scope).catch(() => undefined);
        await svc.store.deleteCatalogue(scope);
        await svc.store.deleteProfile(scope);
        await svc.store.setLastPerson(svc.host, null);
      },
    };
  }, [svc, scope, engine, catalogue, readScope, readsFor, access, stockTooLong, refresh, refreshLists, manager, admin, userId, name, others, client]);
}

/** Asks the browser to keep this site's storage (the outbox) when space runs low; a refusal or no support changes nothing. */
export function requestPersistence(): void {
  try {
    const storage = typeof navigator === 'undefined' ? undefined : navigator.storage;
    if (storage && typeof storage.persist === 'function') void storage.persist().catch(() => false);
  } catch {
    // Not offered here.
  }
}

/** The number of sales waiting on this device for the signed-in person (queued and failed). */
export function waitingNow(offline: Offline | null): number {
  // Sign-out asks first while any item is on the phone, one a form is still waiting on too (the lead on the review of #859):
  // signing out ends that form's wait, and the item is then the outbox's.
  return offline ? waiting(offline.engine.snapshot().items).length : 0;
}

/**
 * At sign-out of a person with no offline support now (their selling was taken away): their kept figures go all the same,
 * from the device and from memory (issue #763).
 */
export async function forgetReads(userId: string | undefined, client?: QueryClient, store: OfflineStore = deviceStore(), host: string = window.location.host): Promise<void> {
  if (client) forgetInMemory(client);
  if (!userId) return;
  try {
    await store.deleteReadCache(scopeOf(host, userId));
  } catch {
    // Nothing kept, or no store on this browser.
  }
}

/** The profile of the last person signed in on this business, for opening the app with no network; null when none. */
export async function lastProfile(store: OfflineStore = deviceStore(), host: string = window.location.host): Promise<Me | null> {
  try {
    const userId = await store.lastPerson(host);
    return userId ? await store.profile(scopeOf(host, userId)) : null;
  } catch {
    return null;
  }
}
