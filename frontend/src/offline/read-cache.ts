import { hashKey, hydrate, onlineManager, type DehydratedState, type Query, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { droppedConnection, type Me } from '../api/client';
import { businessToday, businessZone, daysBefore, showDayMonth } from '../api/business-day';
import type { Connectivity } from './connectivity';
import type { OfflineStore } from './store';
import { newerRead } from './read-order';
import { CATEGORIES_KEY, saysMore, searchedStock, stockAsk, unfilteredKey, type Whole } from './stock-lists';

// Reading offline (issue #763, ADR-116, building on ADR-067): the figures last loaded on the screens a shop reads every day
// are kept in the device store beside the catalogue copy, per business host and person, so the app opened with no network
// still shows them, read only, with the time they are from. Kept: the Home and Retail summaries, sales of the last 30 days
// (and older credit sales still owing), stock, customers and what they owe, past usage and damage, the open orders count, and
// the reports already made (Download my data, and the report runs other than lending ones). Never kept: lending, the profile,
// tokens or anything of sign-in, any read not named below, and anything the app wrote into the cache itself (an optimistic
// change, a sale not yet sent): only answers fetched from the server by this person, and the server's own row of an item just
// changed, put into a list already read (issue #1603, ADR-240). The copy carries what the person was
// allowed to see when it was made, and is thrown away when that changes. It is capped in size, newest reads first, and goes at
// sign-out, with the reads it put back.

/** One kept read, in the shape React Query hydrates: its key, hash, kind and a success state with the data. */
export type ReadEntry = DehydratedState['queries'][number];

/** The kept reads of one person on one business, newest first, within the size cap. */
export interface ReadCache {
  /** When the copy was last written (epoch milliseconds). */
  savedAt: number;
  /** What the person was allowed to see when the copy was made ({@link accessOf}); a copy made under other rights is not used. */
  access?: string;
  entries: ReadEntry[];
  /** Of the record of the whole stock list only (issue #1391): the list is longer than {@link STOCK_MAX_BYTES}, so it is not kept and its pages say so. */
  tooLong?: boolean;
}

/** The most the copy may take, as JSON characters: a few hundred sales and the stock of a shop fit many times over. */
export const READ_CACHE_MAX_BYTES = 2_000_000;
/** Sales older than this are dropped from the copy, unless still owing; any read older than this is dropped too. */
export const KEEP_DAYS = 30;
/** Reads arriving together (a page opening) are written once, this long after the first. */
export const SAVE_AFTER_MS = 2_000;
const DAY_MS = 86_400_000;

/** The second part of the retail query keys kept: the screens of the issue and the reads those screens wait on. */
const RETAIL_READS = new Set([
  'home', // Home summary
  'dashboard', // Retail summary
  'home-cash', // its cash book cards
  'own-sales', // a seller's own figures
  'sales', // Sales history and Credit sales
  'sale', // a sale opened from the list
  'stock', // My stock, one branch and every branch
  'stock-level', // the ids of the items low and out there, never their rows (issue #1512, ADR-235)
  'categories', // the stock page's category chips
  'branch-roles', // which branches are stores and which are shops
  'accounts', // Customer accounts and what each owes
  'customers', // the customers who buy on credit
  'customer-ageing', // what customers owe, by how late
  'usage-history', // Past usage and damage
  'item-stock', // the item page's stock in each shop (issue #813)
  'item-movements', // the item page's movements with the balance after each
  'damage-share', // Stock health's damage and use share, asked for only by a profit reader (issue #822, ADR-127)
  // The lists the daily forms kept on the phone offline wait on (issue #812, ADR-067 decision 13).
  'expense-categories', // the expense form's categories and items
  'cash-parties', // the beneficiary picker
  'suppliers', // Buy stock's supplier picker
  'restocks', // Past purchases, with what each delivery should sell for for an owner (issue #821, ADR-126)
  'savings-suggestion', // the savings form's suggestion and its token
  'banking-expected', // the banking form's cash expected
  // The reports a shop owner reads offline, each for the period and shop it was loaded with (issue #976, ADR-133).
  'profit', // Daily profit
  'sales-analysis', // Sales analysis
  'cash-daily', // Cash summary
  // The forms kept on the phone offline in the second slice of issue #1055 (ADR-152) and the reads they wait on.
  'account', // a customer's account page: its name and terms
  'account-balance', // what the buyer owes and the open sales a payment is shared over
  'account-payments', // the payments taken, each reversed from there
  'advances', // the advances list and the open advances a repayment chooses from
]);

/**
 * Every other money and stock report and list a shop reads (issue #1864, ADR-261), each for the period and shop it was loaded with. They are kept
 * in a space of their own, so they never push out the reads above, which the daily work needs.
 */
const REPORT_PARTS = new Set([
  'expenses', 'expenses-report', 'savings', 'savings-report', 'savings-groups', 'bankings', 'banking-report', 'withdrawals', 'repayments', 'advance', 'advances-report', // the cash book
  'cash-why', 'evening-report', 'controls', // the day, and what was changed
  'evaluation', 'valuation', 'profit-explain', 'margins', 'leakage', 'item-by-shop', // What my stock is worth, and profit
  'stock-by-location', 'stock-health', 'in-flight', 'transfers', 'transfer', 'reorder', 'stock-history', // stock
  'credit-control', 'account-statement', 'returns', // customers
  'supplier-payables', 'supplier-statement', 'supplier-bills', 'supplier-payments', 'supplier-credits', 'goods-receipts', 'landed-costs', // suppliers
]);
/** The steps (year, month, day) of the cash lists and of Past usage: totals, so they are kept for any period. */
const STEPS = new Set(['usage', ...['expenses', 'expensesReport', 'savings', 'bankings', 'withdrawals', 'advances', 'repayments'].map((list) => `cash-${list}`)]);
/** The records of those lists: several years of them are thousands of rows, so they are kept for a period that starts inside the last days only. */
const CASH_RECORDS = new Set(['expenses', 'savings', 'bankings', 'withdrawals', 'advances', 'repayments']);
export const RECORD_DAYS = 92;

/**
 * Whether a read of a kept kind is left out: a stock list that was searched, for the whole list is searched on the phone (issue #1391, ADR-262), or
 * records whose period starts too long ago: whole or not at all, as the sales (ADR-133 decision 2).
 */
export function neverKept(key: QueryKey, now: number): boolean {
  if (searchedStock(key)) return true;
  const [area, part, ...rest] = key;
  if (area !== 'retail' || !CASH_RECORDS.has(String(part))) return false;
  const from = rest.find((p): p is string => typeof p === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p));
  return from !== undefined && from < daysBefore(businessToday(new Date(now)), RECORD_DAYS);
}

/** The most those reports may take beside {@link READ_CACHE_MAX_BYTES}. */
export const REPORTS_MAX_BYTES = 1_000_000;

/**
 * The most the whole stock list may take, in a space and a record of its own (issue #1391, ADR-262): nothing pushes it out and it pushes nothing out.
 * 5,000 items in 6 shops, each with two packages, are 4,750,000 characters. A longer list is not kept and its pages say so.
 */
export const STOCK_MAX_BYTES = 6_000_000;

/** Rows put in the whole list are written at most this often, and when the app is left: each time the whole record is written. */
export const STOCK_WRITE_EVERY_MS = 5 * 60_000;

/** About how many characters a list of rows takes, by every so many of them: a long list is not written out only to be counted. */
export function sizeAbout(entry: ReadEntry): number {
  const data = entry.state.data as { items?: unknown[] } | unknown[] | undefined;
  const rows = Array.isArray(data) ? data : data?.items;
  if (!Array.isArray(rows) || rows.length < 200) return JSON.stringify(entry).length;
  const step = Math.floor(rows.length / 100);
  const some = rows.filter((_, i) => i % step === 0);
  return Math.ceil((JSON.stringify(some).length / some.length) * rows.length);
}

/** Whether a read is one of {@link REPORT_PARTS}, or the fees and the cancelled orders of Orders report. */
function keptReport([area, part, third]: QueryKey): boolean {
  if (area !== 'retail' || typeof part !== 'string') return false;
  // An evening report opened from its link is not this person's read.
  if (part === 'evening-report') return third !== 'link';
  if (STEPS.has(part)) return third === 'summary';
  return REPORT_PARTS.has(part) || (part === 'orders' && (third === 'fees' || third === 'cancellations'));
}

/** The first business day whose sales are kept: a chosen period starting before it is not kept at all (issue #976, ADR-133). */
export function keptFrom(now: number): string {
  return daysBefore(businessToday(new Date(now)), KEEP_DAYS);
}

/** Whether a read is kept for offline reading. Lending, the profile and every other read never are. */
export function keptForReading(key: QueryKey): boolean {
  const [area, part, third] = key;
  if (area === 'retail') {
    // Items and its category chips (issue #1055, ADR-152): an item's price is changed offline from its row. The units too (issue
    // #1584): every form that adds an item asks for one, and a list not kept was empty on the next start with no internet.
    const catalogue = part === 'catalogue' && (third === 'buyers' || third === 'products' || third === 'categories' || third === 'units');
    // The orders board is the open orders count on Home for a session that cannot read the Home summary.
    return typeof part === 'string' && (RETAIL_READS.has(part) || (part === 'orders' && third === 'board') || catalogue || keptReport(key));
  }
  // The reports already made: Download my data (every business), and the report runs of the Reports page.
  return area === 'data-export' || (area === 'reports' && (part === 'runs' || part === 'catalogue'));
}

/**
 * What a person may see, as one string: their permissions with the branches each covers, their branches, modules and
 * capabilities, and whether the owner's savings switch is on (it decides whether Banking's kept answer carries the savings,
 * issue #847). A kept copy made under another value (a manager made a seller, a branch taken away, the switch turned off) is
 * thrown away. How the business's reports open (issue #1861) is no right: switching it throws nothing away.
 */
export function accessOf(me: Pick<Me, 'permissions' | 'permission_scopes' | 'all_branches' | 'branches' | 'modules' | 'module_capabilities' | 'salespeople_see_savings_amount'>): string {
  const sorted = (list: readonly unknown[] | undefined | null) => [...(list ?? [])].map(String).sort();
  const scopes = Object.entries(me.permission_scopes ?? {})
    .map(([p, s]) => `${p}:${(s as { all_branches?: boolean })?.all_branches ? '*' : sorted((s as { branch_ids?: string[] })?.branch_ids).join(',')}`)
    .sort();
  const caps = Object.entries(me.module_capabilities ?? {}).map(([m, c]) => `${m}:${sorted((c as string[]).filter((name) => name !== 'reports_by_levels')).join(',')}`).sort();
  return JSON.stringify([sorted(me.permissions), scopes, me.all_branches === true, sorted((me.branches ?? []).map((b) => b.id)), sorted(me.modules), caps, me.salespeople_see_savings_amount === true]);
}

const lendingReport = (r: unknown) => {
  const row = r as { report_key?: unknown; key?: unknown } | null;
  const key = row?.report_key ?? row?.key;
  return typeof key === 'string' && key.startsWith('lending.');
};

/** A list as the API answers it (a bare list, `{items}` or a paged `{pages: [{items}]}`), with `keep` applied to its rows. */
// The rows are whatever the list holds (`any`); `keep` reads the few fields it needs.
function rowsKept(data: unknown, keep: (row: any) => boolean): unknown {
  if (Array.isArray(data)) return data.filter(keep);
  if (data === null || typeof data !== 'object') return data;
  const d = data as { items?: unknown; pages?: unknown };
  if (Array.isArray(d.pages)) return { ...d, pages: d.pages.map((p) => rowsKept(p, keep)) };
  if (Array.isArray(d.items)) return { ...d, items: d.items.filter(keep) };
  return data;
}

interface SaleLike {
  sale_date?: string;
  balance_minor?: number;
  /** A delivery fee left on the account, still owed when the goods are paid (issue #385). */
  delivery_fee_owed_minor?: number;
}

/**
 * The data as kept, or undefined when it is not kept at all: lending reports left out of the reports lists, sales cut to the
 * last 30 days (credit still owing stays), a single sale older than that dropped unless still owing.
 */
export function trimmed(key: QueryKey, data: unknown, now: number): unknown {
  const [area, part] = key;
  // A lending report is never kept: a lending run or catalogue entry read on its own is dropped whole, and lists lose them.
  if (area === 'reports') return lendingReport(data) ? undefined : rowsKept(data, (r) => !lendingReport(r));
  if (area !== 'retail' || (part !== 'sales' && part !== 'sale')) return data;
  const from = daysBefore(businessToday(new Date(now)), KEEP_DAYS);
  // The sales of a chosen period (All sales opened on a day or a group, issue #976): kept whole while the period starts inside
  // the 30 days, otherwise not at all, so a saved copy never shows part of a period as if it were all of it (ADR-133).
  const chosen = key[2] !== null && typeof key[2] === 'object' ? (key[2] as { from?: unknown }).from : undefined;
  if (part === 'sales' && typeof chosen === 'string' && chosen !== '') return chosen >= from ? data : undefined;
  // Only sales carry a sale date; the groups of the sales chain (their totals) are kept whole.
  const recent = (s: SaleLike) => s.sale_date === undefined || s.sale_date >= from || (s.balance_minor ?? 0) > 0 || (s.delivery_fee_owed_minor ?? 0) > 0;
  if (part === 'sale') return data !== null && typeof data === 'object' && !recent(data as SaleLike) ? undefined : data;
  return rowsKept(data, recent);
}

/** A kept read of a query just fetched from the server, or null when it is not kept. */
export function entryOf(query: Query, now: number): ReadEntry | null {
  if (!keptForReading(query.queryKey) || neverKept(query.queryKey, now) || query.state.data === undefined) return null;
  const data = trimmed(query.queryKey, query.state.data, now);
  if (data === undefined) return null;
  return {
    queryKey: query.queryKey,
    queryHash: query.queryHash,
    ...(query.queryType === 'infinite' && { queryType: 'infinite' as const }),
    dehydratedAt: now,
    state: {
      data,
      dataUpdatedAt: query.state.dataUpdatedAt,
      dataUpdateCount: 1,
      error: null,
      errorUpdateCount: 0,
      errorUpdatedAt: 0,
      fetchFailureCount: 0,
      fetchFailureReason: null,
      fetchMeta: null,
      isInvalidated: false,
      status: 'success',
      fetchStatus: 'idle',
    },
  };
}

/** Whether the whole stock list kept beside the daily reads says all that this stock list does (issue #1391), so it needs no space of theirs. */
function madeFromWhole(e: ReadEntry, whole: ReadEntry | undefined): boolean {
  const ask = whole && stockAsk(e.queryKey);
  return Boolean(ask) && !saysMore(ask!, e.state.data, whole!.state.data as Whole, newerRead(e.state, whole!.state));
}

/** The kept reads with the fresh ones in, newest first, those older than 30 days left out, cut to the size cap: one for the daily reads, one for the reports (issue #1864). */
export function merged(before: ReadEntry[], fresh: ReadEntry[], now: number, maxBytes = READ_CACHE_MAX_BYTES, size: (e: ReadEntry) => number = (e) => JSON.stringify(e).length, maxReports = REPORTS_MAX_BYTES, whole?: ReadEntry): ReadEntry[] {
  const byHash = new Map(before.map((e) => [e.queryHash, e]));
  for (const e of fresh) {
    const old = byHash.get(e.queryHash);
    if (!old || old.state.dataUpdatedAt <= e.state.dataUpdatedAt) byHash.set(e.queryHash, e);
  }
  const newest = [...byHash.values()]
    .filter((e) => keptForReading(e.queryKey) && !searchedStock(e.queryKey) && !madeFromWhole(e, whole) && now - e.state.dataUpdatedAt <= KEEP_DAYS * DAY_MS)
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt);
  const kept: ReadEntry[] = [];
  const left = { daily: maxBytes, reports: maxReports };
  for (const e of newest) {
    const n = size(e);
    const space = keptReport(e.queryKey) ? 'reports' : 'daily';
    if (n > left[space]) continue;
    left[space] -= n;
    kept.push(e);
  }
  return kept;
}

/** Whether a kept copy may be shown to a person with these rights now. */
export function usable(cache: ReadCache | null, access: string): cache is ReadCache {
  return cache !== null && (cache.access === access || cache.access === olderForm(access));
}

/**
 * The same rights as {@link accessOf} wrote them before issue #847 added the savings switch (six parts), so a copy kept before
 * the app was updated is still shown offline and then written again under the new form. The copy lives under this person's
 * own scope (business host and person), so it is never another person's.
 */
function olderForm(access: string): string | undefined {
  try {
    const parts: unknown = JSON.parse(access);
    return Array.isArray(parts) && parts.length === 7 ? JSON.stringify(parts.slice(0, 6)) : undefined;
  } catch {
    return undefined;
  }
}

/** Whether the copy was kept under the older form of these rights and is to be written again under the new one. */
export function keptUnderOlderForm(cache: ReadCache | null, access: string): boolean {
  return cache !== null && cache.access !== access && cache.access === olderForm(access);
}

/**
 * The kept reads that may be used under these rights. A copy of the older form does not say whether the savings switch was on,
 * so with it off now its Banking answers go, as they would have if the switch had been part of the rights (issue #847).
 */
function entriesUnder(cache: ReadCache, access: string): ReadEntry[] {
  if (cache.access === access || savingsSwitchOn(access)) return cache.entries;
  return cache.entries.filter((e) => e.queryKey[1] !== 'banking-expected');
}

function savingsSwitchOn(access: string): boolean {
  try {
    return (JSON.parse(access) as unknown[])[6] === true;
  } catch {
    return false;
  }
}

/**
 * Puts the kept reads in the query cache, kept there for the session, unless the cache already holds something newer.
 * Returns the reads put back; nothing when the copy was made under other rights.
 */
export function restore(client: QueryClient, cache: ReadCache | null, now: number, access: string): ReadEntry[] {
  if (!usable(cache, access)) return [];
  const entries = entriesUnder(cache, access).filter((e) => keptForReading(e.queryKey) && now - e.state.dataUpdatedAt <= KEEP_DAYS * DAY_MS);
  // A read the cache already holds, as new or newer, is not put back: the staff area opened again in the same tab keeps its live
  // answers, which must not be taken for saved ones (#1535). One still unanswered from an earlier copy keeps the mark it has.
  for (const e of entries) {
    const held = client.getQueryCache().get(e.queryHash)?.state;
    if (held?.data === undefined || held.dataUpdatedAt < e.state.dataUpdatedAt) restoredAt.set(e.queryHash, e.state.dataUpdatedAt);
  }
  // Each is marked to be asked for again, however young it is (#1535): a read that counts as fresh for some minutes would
  // otherwise never be asked for, and the Saved at line would wait for ever for an answer nobody requested. Offline it waits.
  const queries = entries.map((e) => ({ ...e, state: { ...e.state, isInvalidated: true } }));
  if (entries.length > 0) hydrate(client, { mutations: [], queries }, { defaultOptions: { queries: { gcTime: Infinity } } });
  return entries;
}

/** Whether what is being written into the query cache now is the server's own answer, for the keeper below. */
let serverRows = false;

/** Puts rows the server has just answered into a list already read. The list keeps its own time and its mark to be read again: the rest of it is no newer. */
export function putServerRows(client: QueryClient, query: Query, data: unknown): void {
  const { isInvalidated, dataUpdatedAt } = query.state;
  // One change can bring another: a shop's row also goes into the whole stock list.
  const within = serverRows;
  serverRows = true;
  try {
    client.setQueryData(query.queryKey, data, { updatedAt: dataUpdatedAt });
  } finally {
    serverRows = within;
  }
  if (isInvalidated) query.invalidate();
}

export interface ReadKeeper {
  /** Takes in the reads put back from this person's own copy, so they stay kept even when no screen reads them again; `stock`: those of its record. */
  adopt(entries: ReadEntry[], stock?: ReadCache | null): void;
  /** Stops writing (the person, the business or their rights changed, or the layout left). */
  stop(): void;
  /** Settles once a write under way has finished (after `stop`, nothing further is written). */
  settled(): Promise<void>;
  /** At sign-out: stops writing, waits for a write under way, removes the copy and the kept reads in memory. */
  forget(): Promise<void>;
  /**
   * Removes the copy only while it is still one made under other rights, in turn with this keeper's writes, so a fresh copy
   * the keeper has just written is never removed in its place (review of #784).
   */
  dropOther(): Promise<void>;
  /** Writes the copy again at once under these rights, in turn with the other writes: a copy of the older form (issue #847). */
  rekey(): Promise<void>;
}

/**
 * Writes this person's kept reads to the device store a moment after any of them is fetched, merged with what was kept
 * before. Only answers fetched from the server while this keeper runs, and the reads it put back, are written: never data
 * the app set in the cache itself, and never a read another person left in memory. A kept copy made under other rights is
 * replaced only once `confirm` (the ping of the server) says the network answers (ADR-116 decision 3): until then the rights
 * may come from a saved profile that lags the copy, so nothing is written over it.
 */
export function keepReads(
  client: QueryClient,
  store: OfflineStore,
  scope: string,
  access: string,
  now: () => number = () => Date.now(),
  delayMs = SAVE_AFTER_MS,
  confirm: () => Promise<boolean> = () => Promise.resolve(false),
  wholeKey: QueryKey = unfilteredKey(null),
  maxStock = STOCK_MAX_BYTES,
): ReadKeeper {
  // The whole stock list and its categories are a record of their own, written only when one of them changed (issue #1391).
  const [wholeHash, stockHashes] = [hashKey(wholeKey), new Set([wholeKey, CATEGORIES_KEY].map((key) => hashKey(key)))];
  let stockWritten: readonly (ReadEntry | undefined)[] = [];
  let tooLong = false;
  // Set while the record was written a moment ago; `due`: it has changed since.
  let resting: ReturnType<typeof setTimeout> | undefined;
  let due = false;
  // Each kept read with its size, and the answer it was made from: a poll that brings the same answer (React Query keeps the
  // same object) only moves the time, without measuring the read again. Measured as it is written: rows put in one after the other cost one.
  const mine = new Map<string, { entry: ReadEntry; size?: number; raw?: unknown }>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let writing: Promise<void> = Promise.resolve();
  // Whether a ping has confirmed the network, so a copy made under other rights may be replaced. Asked by each save that
  // meets such a copy until one ping answers; after that it is not asked again.
  let confirmed = false;
  const take = (entry: ReadEntry, raw?: unknown) => {
    const before = mine.get(entry.queryHash);
    const size = before && raw !== undefined && before.raw === raw ? before.size : undefined;
    mine.set(entry.queryHash, { entry, size, raw });
  };
  /** Whether a copy of these rights, or of others once a ping has said that the network answers, may be written over `before`. */
  const mayWrite = async (before: ReadCache | null): Promise<boolean> => {
    if (before !== null && !usable(before, access) && !confirmed) confirmed = await confirm().catch(() => false);
    // The ping can take seconds: a keeper stopped meanwhile (sign-out, the layout left) writes nothing.
    return !stopped && (before === null || usable(before, access) || confirmed);
  };
  const saveStock = async () => {
    const entriesNow = [...stockHashes].map((hash) => mine.get(hash)?.entry);
    if (entriesNow.every((e, i) => e === stockWritten[i])) return;
    // A list read anew is written at once. A sale that changed a row of it, or the categories read once more, waits for the next ones.
    const anew = entriesNow.some((e, i) => e && !stockWritten[i]) || entriesNow[0]?.state.dataUpdatedAt !== stockWritten[0]?.state.dataUpdatedAt;
    if (!anew && resting !== undefined) return void (due = true);
    // What another start of the app kept is looked at once: after that the record is this keeper's own.
    const before = stockWritten.length === 0 ? await store.readCache(scope, 'stock') : null;
    if (!(await mayWrite(before))) return;
    const kept = new Map((usable(before, access) ? before.entries : []).map((e) => [e.queryHash, e]));
    for (const e of entriesNow) if (e && (kept.get(e.queryHash)?.state.dataUpdatedAt ?? 0) <= e.state.dataUpdatedAt) kept.set(e.queryHash, e);
    const whole = kept.get(wholeHash);
    if (before && usable(before, access)) tooLong = before.tooLong === true;
    if (whole) tooLong = sizeAbout(whole) > maxStock;
    if (tooLong) kept.delete(wholeHash);
    await store.putReadCache(scope, { savedAt: now(), access, entries: [...kept.values()], ...(tooLong && { tooLong }) }, 'stock');
    stockWritten = entriesNow;
    due = false;
    clearTimeout(resting);
    if (!stopped) resting = setTimeout(() => { resting = undefined; if (due) save(); }, STOCK_WRITE_EVERY_MS);
  };
  const save = () => {
    timer = undefined;
    writing = writing
      // A phone too full for the stock list still keeps the daily reads.
      .then(() => (stopped ? undefined : saveStock().catch(() => undefined)))
      .then(async () => {
        if (stopped) return;
        const before = await store.readCache(scope);
        if (!(await mayWrite(before))) return;
        // A copy of the older form of these rights is written again under the new form here (issue #847).
        const kept = usable(before, access) ? entriesUnder(before, access) : [];
        const daily = [...mine].filter(([hash]) => !stockHashes.has(hash)).map(([, m]) => m);
        const sizes = new Map(daily.map((m) => [m.entry, m]));
        const sizeOf = (e: ReadEntry) => { const m = sizes.get(e); return m ? (m.size ??= JSON.stringify(e).length) : JSON.stringify(e).length; };
        // A list is left to the whole one only as that is written.
        const whole = tooLong ? undefined : stockWritten.find((e) => e?.queryHash === wholeHash);
        const entries = merged(kept.filter((e) => !stockWritten.some((w) => w?.queryHash === e.queryHash)), daily.map((m) => m.entry), now(), READ_CACHE_MAX_BYTES, sizeOf, REPORTS_MAX_BYTES, whole);
        if (!stopped) await store.putReadCache(scope, { savedAt: now(), access, entries });
      })
      // A full disk keeps the last copy; the next load tries again.
      .catch(() => undefined);
  };
  const off = client.getQueryCache().subscribe((event) => {
    if (stopped || event.type !== 'updated' || event.action.type !== 'success' || (event.action.manual && !serverRows)) return;
    const entry = entryOf(event.query, now());
    if (entry) take(entry, event.query.state.data);
    else if (keptForReading(event.query.queryKey)) mine.delete(event.query.queryHash);
    else return;
    timer ??= setTimeout(save, delayMs);
  });
  // Left for another app, or about to be closed: nothing waits.
  const left = () => {
    if (document.visibilityState !== 'hidden' || (!due && timer === undefined)) return;
    clearTimeout(timer);
    clearTimeout(resting);
    resting = undefined;
    save();
  };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', left);
  const stop = () => {
    stopped = true;
    off();
    clearTimeout(resting);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', left);
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  return {
    adopt: (entries, stock) => {
      for (const e of entries) if ((mine.get(e.queryHash)?.entry.state.dataUpdatedAt ?? 0) < e.state.dataUpdatedAt) take(e);
      if (!stock || stockWritten.length > 0) return;
      // Written already: an app that is only opened writes no long list.
      stockWritten = [...stockHashes].map((hash) => entries.find((e) => e.queryHash === hash));
      tooLong = stock.tooLong === true;
    },
    stop,
    settled: () => writing,
    forget: async () => {
      stop();
      // Memory first: the next person in this tab never gets these reads, even when the device store then fails.
      forgetInMemory(client);
      await writing;
      await store.deleteReadCache(scope);
    },
    dropOther: () => {
      const drop = writing.then(async () => {
        if (stopped) return;
        for (const part of ['daily', 'stock'] as const) {
          const now = await store.readCache(scope, part);
          if (now !== null && !usable(now, access) && !stopped) await store.deleteReadCache(scope, part);
        }
      });
      writing = drop.catch(() => undefined);
      return drop;
    },
    rekey: () => {
      if (stopped) return writing;
      if (timer !== undefined) clearTimeout(timer);
      save();
      return writing;
    },
  };
}

/** When each read put back from the phone's copy was loaded, by query hash, until the server answers it again (issue #976). */
const restoredAt = new Map<string, number>();

/** A list made on the phone from a saved one is a saved copy too (issue #1391). */
export function markSaved(queryHash: string, at: number): void {
  restoredAt.set(queryHash, at);
}

/**
 * Whether a query on screen still holds the copy put back from the phone, not an answer of the server this session: a saved
 * copy is never shown as live figures, even online while the screen is being read again (ADR-133).
 */
export function isSavedCopy(query: { queryHash: string; state: { data: unknown; dataUpdatedAt: number } }): boolean {
  return query.state.data !== undefined && restoredAt.get(query.queryHash) === query.state.dataUpdatedAt;
}

/** The parts of {@link accessOf}'s "name:list" entries, `*` being every shop. */
function grants(list: unknown): Map<string, string[]> {
  return new Map((list as string[]).map((g) => [g.slice(0, g.indexOf(':')), g.slice(g.indexOf(':') + 1).split(',').filter((x) => x !== '')]));
}

/**
 * Whether the rights `after` (both of {@link accessOf}) hold less than `before`: a permission, a shop, a module or the savings
 * switch. The module's features (part 5) are the business's own choices and show nobody's figures to anyone new: one switched off
 * in Retail settings must not empty the page and what is typed in its other cards (review of #1066).
 */
export function lostAccess(before: string, after: string): boolean {
  try {
    const [was, is] = [JSON.parse(before) as unknown[], JSON.parse(after) as unknown[]];
    const fewer = (i: number) => (was[i] as string[]).some((x) => !(is[i] as string[]).includes(x));
    const narrower = () => {
      const now = grants(is[1]);
      return [...grants(was[1])].some(([name, held]) => {
        const has = now.get(name);
        return has === undefined || (!has.includes('*') && held.some((x) => !has.includes(x)));
      });
    };
    const off = (i: number) => was[i] === true && is[i] !== true;
    return fewer(0) || narrower() || off(2) || fewer(3) || fewer(4) || off(6);
  } catch {
    return true;
  }
}

/** Whether the owner keeps other shops' stock off My stock (issue #1540), as {@link accessOf} wrote it. */
function hidesOtherShops(access: string): boolean {
  try {
    return grants((JSON.parse(access) as unknown[])[5]).get('retail')?.includes('own_shop_stock_only') === true;
  } catch {
    return false;
  }
}

/** Takes the other shops' quantities off every My stock list in memory; its other figures and their time stand until it is read again. */
function dropOtherShops(client: QueryClient): void {
  for (const { queryKey, state } of client.getQueryCache().findAll({ queryKey: ['retail', 'stock'] })) {
    if (!Array.isArray(state.data)) continue;
    const rows = (state.data as { shops?: unknown }[]).map(({ shops: _, ...row }) => row);
    client.setQueryData(queryKey, rows, { updatedAt: state.dataUpdatedAt });
  }
}

/** Reads that do not depend on what the person may see: the profile (just read), and the business's name, colours and logo. */
const NOT_BY_RIGHTS = new Set<unknown>(['me', 'app-config', 'branding', 'branding-logo']);

/**
 * The person's rights changed while they are signed in (issue #1537). The page stays on screen through a renewed sign-in, so it is
 * told here. Rights lost: every answer read under the old ones is dropped, on screen too, and what is on screen is read again; an
 * answer can depend on the rights while its key does not (all sellers' sales, or one's own, ADR-055). Rights only gained: read again
 * quietly, so a form on screen is never taken away from an owner who has just switched something on. The owner hiding other shops'
 * stock is a choice of the business and empties no page: only those quantities go at once (issue #1540).
 */
export function rereadUnderNewRights(client: QueryClient, before: string, after: string): void {
  restoredAt.clear();
  const byRights = (q: Query) => !NOT_BY_RIGHTS.has(q.queryKey[0]);
  if (lostAccess(before, after)) {
    void client.resetQueries({ predicate: byRights });
    return;
  }
  if (hidesOtherShops(after) && !hidesOtherShops(before)) dropOtherShops(client);
  client.removeQueries({ type: 'inactive', predicate: (q) => keptForReading(q.queryKey) });
  void client.invalidateQueries({ predicate: byRights });
}

/** Removes every kept read from the query cache: at sign-out, and when the person's rights change (ADR-116 decisions 3 and 5). */
export function forgetInMemory(client: QueryClient): void {
  restoredAt.clear();
  client.removeQueries({ predicate: (q) => keptForReading(q.queryKey) });
}

/**
 * React Query takes the app as offline when the offline support does (the browser's events and the ping of /healthz), so
 * reads pause instead of failing. Returns the undo, which puts back the browser's own online and offline events and state.
 */
export function followConnectivity(client: QueryClient, connectivity: Connectivity): () => void {
  // A kept read that fails for a dropped connection while already offline (one that does not pause, or fails between two
  // pings) is quieted as it fails, so the banner stays the page's one notice.
  const off = client.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && event.action.type === 'error' && !connectivity.online() && quietable(event.query)) quiet(event.query);
  });
  onlineManager.setEventListener((setOnline) => {
    const tell = () => {
      const online = connectivity.online();
      if (!online) showKeptFigures(client);
      setOnline(online);
    };
    tell();
    return connectivity.subscribe(tell);
  });
  return () => {
    off();
    onlineManager.setEventListener(browserEvents);
    // The browser's own state again, so a later sign-in never starts paused by the last person's ping.
    onlineManager.setOnline(typeof navigator === 'undefined' || navigator.onLine !== false);
  };
}

/**
 * Going offline, a kept read that failed because the network dropped (the API client marks it, `droppedConnection`) stops saying so,
 * the banner under the bar being the one notice: with figures it shows them again, without it waits as if loading, and both
 * are read again once back online. Any answer the server sent (a refusal, a 5xx) and every read not kept stay as they are.
 */
function showKeptFigures(client: QueryClient): void {
  client.getQueryCache().findAll({ predicate: quietable }).forEach(quiet);
}

const quietable = (q: Query) => keptForReading(q.queryKey) && q.state.status === 'error' && droppedConnection(q.state.error);

function quiet(q: Query): void {
  q.setState(q.state.data !== undefined ? { status: 'success', error: null, fetchStatus: 'idle' } : { status: 'pending', error: null, fetchStatus: 'idle' });
}

function browserEvents(setOnline: (online: boolean) => void): (() => void) | undefined {
  if (typeof window === 'undefined' || !window.addEventListener) return undefined;
  const on = () => setOnline(true);
  const off = () => setOnline(false);
  window.addEventListener('online', on);
  window.addEventListener('offline', off);
  return () => {
    window.removeEventListener('online', on);
    window.removeEventListener('offline', off);
  };
}

/** "today at 14:05", or "2 Nov at 14:05" for an earlier day, in the business's time zone. */
export function figuresTime(at: number, now: number, zone: string = businessZone()): string {
  const day = (t: number) => businessToday(new Date(t), zone);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(at));
  return `${day(at) === day(now) ? 'today' : showDayMonth(day(at))} at ${time}`;
}
