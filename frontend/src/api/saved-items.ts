// Which items a save changed (issue #1603, ADR-240). Every write goes out through the API client, from a screen or from the entries kept
// on the phone, so it is noticed there, once, when the server has said it is saved; no screen has to say so itself. What is done about
// it is in offline/item-figures.ts.

/** A save the server confirmed: the items its request or answer names, and the records its address names (an undo names only those). */
export interface SavedItems { items: string[]; records: string[] }

/** The writes that change how many there are of an item, what is kept aside, or its prices. */
const CHANGES = /^\/api\/v1\/retail\/(purchases|goods-receipts|landed-costs|supplier-credits|transfers|usage|sales|returns|orders|quick-add|stocktakes|stock\/corrections|products|product-families)(\/|$)/;
/** Of those, what leaves every figure as it was: photos, papers, codes, checks and money taken. */
const LEAVES = /\/(receipt-photo|photos?|documents?|receipt|barcodes|preview|price-floor-check|import|stock-minimum|payments|write-off|fee-payment|discard|send-back)(\/|$)/;

type Listener = (saved: SavedItems) => void;
const listeners = new Set<Listener>();

/** Tells `listener` of each save as its answer comes in, before the screen that sent it hears of it. Returns how to stop. */
export function onItemsSaved(listener: Listener): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Every `product_id` in a body, whatever its shape. A count's lines that made no difference changed nothing. */
function idsIn(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) value.forEach((v) => idsIn(v, into));
  else if (value !== null && typeof value === 'object') {
    const { product_id: id, variance_qty: difference } = value as { product_id?: unknown; variance_qty?: unknown };
    if (typeof difference === 'string' && Number(difference) === 0) return;
    if (typeof id === 'string') into.add(id);
    Object.values(value).forEach((v) => idsIn(v, into));
  }
}

interface Sent { body?: unknown; params?: { path?: Record<string, unknown> } }
interface Answer { data?: unknown; response?: Response }

/** Called by the API client with every write that was answered. */
export function noteAnswered(path: string, sent: Sent | undefined, answer: Answer | undefined): void {
  if (listeners.size === 0 || !answer?.response?.ok || !CHANGES.test(path) || LEAVES.test(path)) return;
  // 202: it waits for someone's approval, so nothing has changed.
  if (answer.response.status === 202) return;
  // A count is saved for review first, and changes the stock only once it is committed.
  if (path.startsWith('/api/v1/retail/stocktakes') && (answer.data as { status?: unknown } | undefined)?.status !== 'committed') return;
  const items = new Set<string>();
  idsIn(answer.data, items);
  if (items.size === 0) idsIn(sent?.body, items);
  // An entry kept on the phone goes out under its whole address, with the ids already in it.
  const { product_id: own = /\/products\/([0-9a-f-]{36})(\/|$)/.exec(path)?.[1], ...others } = sent?.params?.path ?? {};
  if (typeof own === 'string') items.add(own);
  const records = Object.values(others).filter((v): v is string => typeof v === 'string');
  if (items.size > 0 || records.length > 0) listeners.forEach((l) => l({ items: [...items], records }));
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
