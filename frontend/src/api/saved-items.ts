// Which items a save changed (issue #1603, ADR-240). Every write goes out through the API client, from a screen or from the entries kept
// on the phone, so it is noticed there, once, when the server has said it is saved; no screen has to say so itself. What is done about
// it is in offline/item-figures.ts.

import type { PriceList, PriceListItem, WholesaleSaved } from './retail';

/**
 * A save the server confirmed: the items its request or answer names, by id or (a list of items sent in at once) by code, the records its
 * address names, which are all an undo or a quotation made a sale says, and the shops it names.
 */
export interface SavedItems { items: string[]; codes: string[]; records: string[]; shops: string[] }

/** The writes that change how many there are of an item, what is kept aside, or its prices. */
const CHANGES = /^\/api\/v1\/retail\/(purchases|goods-receipts|landed-costs|supplier-credits|transfers|usage|sales|quotations\/[^/]+\/convert|returns|orders|quick-add|stocktakes|stock\/corrections|products|product-families)(\/|$)/;
/** Of those, what leaves every figure as it was: photos, papers, codes, checks, money taken and the prices of a price list. */
const LEAVES = /\/(receipt-photo|photos?|documents?|receipt|barcodes|preview|price-floor-check|import\/draft|stock-minimum|payments|wholesale-prices|write-off|fee-payment|discard|send-back)(\/|$)/;

type Listener = (saved: SavedItems) => void;
const listeners = new Set<Listener>();

/** Tells `listener` of each save as its answer comes in, before the screen that sent it hears of it. Returns how to stop. */
export function onItemsSaved(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

interface Named { items: Set<string>; codes: Set<string>; shops: Set<string> }

/** Every item and shop named in a body, whatever its shape. A count's lines that made no difference changed nothing. */
function namesIn(value: unknown, into: Named): void {
  if (Array.isArray(value)) value.forEach((v) => namesIn(v, into));
  else if (value !== null && typeof value === 'object') {
    const { product_id: id, variance_qty: difference, outcome, existing_code: code } = value as Record<string, unknown>;
    if (typeof difference === 'string' && Number(difference) === 0) return;
    if (typeof id === 'string') into.items.add(id);
    // A row of an import that added to an item already in the list (issue #870) says which by its code.
    if (outcome === 'stock' && typeof code === 'string') into.codes.add(code);
    for (const [name, v] of Object.entries(value)) {
      if (name.endsWith('branch_id') && typeof v === 'string') into.shops.add(v);
      else namesIn(v, into);
    }
  }
}

interface Sent { body?: unknown; params?: { path?: Record<string, unknown> } }
interface Answer { data?: unknown; response?: Response }

/** What a write changed in the price lists: the prices saved with an item or a delivery, one price or one list of the Price lists page. */
export type ListChange = { prices: WholesaleSaved } | { item: PriceListItem } | { list: PriceList };
type PriceListener = (change: ListChange) => void;
const priceListeners = new Set<PriceListener>();

/** Tells `listener` of every change to a price list (issue #1613), each as the server has it now. */
export function onListsChanged(listener: PriceListener): () => void {
  priceListeners.add(listener);
  return () => void priceListeners.delete(listener);
}

const LISTS = '/api/v1/retail/price-lists';
/** The wholesale prices of an item's own page (issue #1628), whose whole answer is what was saved. */
const ITEM_PRICES = /^\/api\/v1\/retail\/products\/[^/]+\/wholesale-prices$/;

function listChange(path: string, answer: Answer | undefined): ListChange | undefined {
  const data = answer?.response?.ok ? answer.data as { wholesale?: WholesaleSaved } | null | undefined : undefined;
  if (!data) return undefined;
  if (ITEM_PRICES.test(path)) return { prices: data as WholesaleSaved };
  if (path.startsWith(LISTS)) return path.includes('/items') ? { item: data as PriceListItem } : { list: data as PriceList };
  return data.wholesale ? { prices: data.wholesale } : undefined;
}

function noteLists(path: string, answer: Answer | undefined): void {
  const saved = listChange(path, answer);
  if (!saved) return;
  for (const listener of priceListeners) {
    try {
      listener(saved);
    } catch (error) {
      console.error(error);
    }
  }
}

/** Called by the API client with every write that was answered. */
export function noteAnswered(path: string, sent: Sent | undefined, answer: Answer | undefined): void {
  noteLists(path, answer);
  if (listeners.size === 0 || !answer?.response?.ok || !CHANGES.test(path) || LEAVES.test(path)) return;
  // 202: it waits for someone's approval, so nothing has changed.
  if (answer.response.status === 202) return;
  // A count is saved for review first, and changes the stock only once it is committed.
  if (path.startsWith('/api/v1/retail/stocktakes') && (answer.data as { status?: unknown } | undefined)?.status !== 'committed') return;
  // The trial run of an import only says what it would do.
  if ((answer.data as { dry_run?: unknown } | undefined)?.dry_run === true) return;
  const named: Named = { items: new Set(), codes: new Set(), shops: new Set() };
  const { items, codes, shops } = named;
  namesIn(answer.data, named);
  if (items.size === 0) namesIn(sent?.body, named);
  // An entry kept on the phone goes out under its whole address, with the ids already in it.
  const { product_id: own = /\/products\/([0-9a-f-]{36})(\/|$)/.exec(path)?.[1], ...others } = sent?.params?.path ?? {};
  if (typeof own === 'string') items.add(own);
  const records = Object.values(others).filter((v): v is string => typeof v === 'string');
  if (items.size + codes.size + records.length === 0) return;
  for (const listener of listeners) {
    try {
      listener({ items: [...items], codes: [...codes], records, shops: [...shops] });
    } catch (error) {
      // The server has saved it. What goes wrong in reading the figures again must never tell the person that it was not.
      console.error(error);
    }
  }
}

/** The whole lists wait at most this long for the small reads of the items just changed. */
export const SMALL_FIRST_MS = 3_000;
let small: Promise<unknown> | undefined;

/** Holds the whole lists back while `reads` are on their way: on a weak line they would take the line from them. */
export function readFirst(reads: Promise<unknown>): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = Promise.race([reads, new Promise((done) => { timer = setTimeout(done, SMALL_FIRST_MS); })]).finally(() => {
    clearTimeout(timer);
    if (small === wait) small = undefined;
  });
  small = wait;
}

/**
 * Settles once the small reads are in, or have had their time; undefined when there are none, so a list then goes out in the same moment
 * as ever. A read called off while it waited is not sent.
 */
export const smallReadsFirst = (signal?: AbortSignal): Promise<void> | undefined => small?.then(() => { if (signal?.aborted) throw signal.reason; });
