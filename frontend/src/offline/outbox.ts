import type { components } from '../api/schema';
import type { Product, SalePayment, SaleRequest, WholesaleSaved } from '../api/retail';
import { BUSY_CODES } from '../api/retail-errors';
import { SALE_ANSWER_MS } from './connectivity';

// The outbox of sales made offline (issue #458, ADR-067): what one queued sale holds, the order they go in, the backoff
// between tries, and how an answer from the server changes an item. Pure, so the sync engine and the tests share it.

/**
 * queued: waiting its turn; sending: on its way (sent again with the same key after a reload); failed: refused; sent: done;
 * discarded: a manager discarded it, so it is never sent again and goes after a day; held: the server keeps its key under the
 * person who made it and a try went out under someone else's sign-in (issue #852), so it waits, unchanged, for its maker.
 */
export type OutboxState = 'queued' | 'sending' | 'failed' | 'sent' | 'discarded' | 'held';

/** A line as the provisional receipt shows it. */
export interface OutboxLine {
  description: string;
  qty: string;
  unitPriceMinor: number;
  totalMinor: number;
}

/** The amount and the day on the server's own record of an entry (issue #1740), so a difference with the phone's is seen. */
export interface ServerRecord { amountMinor?: number; day?: string }

/** How an entry sent again late was found (issue #1740): recorded before, and changed since. */
export type SinceRecorded = 'voided' | 'undone' | 'reversed' | 'cancelled' | 'not approved';

/** The same in words, after "Sent.": the server had the entry already, so it is neither refused nor recorded twice. */
export function sinceWords(since: SinceRecorded): string {
  // date-ok: a word, voided or cancelled
  return since === 'not approved' ? 'It was not approved, so it is not recorded.' : `It was recorded before and has been ${since} since.`;
}

/** The other daily forms kept on the phone while offline (issue #812, ADR-067 decision 13); a list of items (issue #870). */
export type EntryKind =
  | 'expense' | 'savings' | 'banking' | 'withdrawal' | 'purchase' | 'transfer' | 'usage' | 'items' | 'item'
  // Issue #1055, second slice (ADR-152): payments on a credit sale and on a customer's account, the reversal of an account
  // payment, a price change, an advance and its repayment.
  | 'sale-payment' | 'account-payment' | 'payment-reversal' | 'price' | 'advance' | 'repayment'
  // Issue #1055, last slice (ADR-153): Quick add, and a category, unit, beneficiary or party, supplier or customer added in
  // the shared add sheet, each under a temporary id.
  | 'quick-add' | 'category' | 'unit' | 'party' | 'supplier' | 'customer'
  // Issue #1055, final slice (ADR-154): the whole stock count, created and committed once online.
  | 'stocktake';

/**
 * The kinds that make a record under a temporary id (`client_ref` of the body) that later entries may name (ADR-151, ADR-153);
 * an advance too (ADR-154), which a repayment kept on the phone names in its route.
 */
export const RECORD_KINDS: readonly EntryKind[] = ['item', 'quick-add', 'category', 'unit', 'party', 'supplier', 'customer', 'advance'];

/** The kinds a refused record is renamed in place for (ADR-153); a refused advance is fixed in its own form (ADR-154). */
export const RENAMED_KINDS: readonly EntryKind[] = ['item', 'quick-add', 'category', 'unit', 'party', 'supplier', 'customer'];

/** A record added on the phone as its pickers show it until the server has it: its temporary id and its name (ADR-153). */
export interface NewRecord {
  id: string;
  name: string;
  /** A beneficiary or party's kind (owner, staff, supplier, other). */
  kind?: string;
  contact?: string;
  active?: boolean;
}

/** An entry that is not a sale: the route it goes to, the body as the form built it, and how to show and fix it. */
export interface OutboxEntry {
  kind: EntryKind;
  path: string;
  body: Record<string, unknown>;
  /** Headers its route needs besides the Idempotency-Key: a price change's If-Match (issue #1055, ADR-152). */
  headers?: Record<string, string>;
  /** What it is in a few plain words, for the list and the toasts: "Expense, Transport, Fuel". */
  words: string;
  /** Where to fix a refused entry: the form's route, and its draft as it was saved, put back under the form's draft name. */
  /** `dayChosen` (issue #1842): whether a person chose the day in the draft, or the form filled it in. An entry of an older version does not say. */
  fix?: { to: string; search?: Record<string, string>; draftName: string; draft: unknown; dayChosen?: boolean };
  /** Sent online first and its answer lost: the server may record it under its key yet, so a first refusal is not final. */
  lost?: boolean;
  /**
   * A new item added on the phone (issue #1055, ADR-151): the item as the phone shows it in its lists and pickers until the
   * server has it, under its temporary id (`client_ref` of the body). Sales and entries that use it carry that id.
   */
  newItem?: Product;
  /** A category, unit, party, supplier or customer added on the phone (issue #1055, ADR-153), under its temporary id. */
  newRecord?: NewRecord;
}

export interface OutboxItem {
  /** The client sale id, made when the draft started; the server stores it on the sale. For an entry, its Idempotency-Key. */
  id: string;
  /** The business host and the person: an item is only ever seen and sent by the person who made it, on that business. */
  scope: string;
  /** The Idempotency-Key of the request. */
  key: string;
  /** A sale's request; absent for an entry, whose body is in {@link entry}. */
  request?: SaleRequest;
  /** Present for an entry that is not a sale (issue #812). */
  entry?: OutboxEntry;
  /** When the sale or entry was made on this device (ISO). */
  occurredAt: string;
  branchId: string;
  branchName: string;
  /** A sale's payment method; absent for an entry. */
  method?: SalePayment;
  totalMinor: number;
  lines: OutboxLine[];
  /** OFF- and the first eight characters of the client sale id, until the server's number replaces it. */
  provisionalNo: string;
  state: OutboxState;
  attempts: number;
  /** Tries the server answered without taking the sale (a 5xx, 409, 429): after {@link MAX_SERVER_TRIES} it is failed. */
  serverTries?: number;
  /** When the server first answered a try without taking it (epoch ms): after {@link GIVE_UP_AFTER_MS} it is failed. */
  firstServerTryAt?: number;
  /** Not sent before this time (epoch ms). */
  nextAttemptAt: number;
  /** A try under its key got no answer, or none that says what became of it (issue #1734), so a first refusal after it is not final. */
  lost?: boolean;
  /** How many of its tries certainly did not leave the phone, which had no network at all (issue #1741). */
  stayed?: number;
  /** A request of it went out that its tries do not count: from its form, or before they were counted from none again (issue #1741). */
  wasSent?: boolean;
  /**
   * Its maker is changing it in its form (issue #1741): it stays on the phone as it was, in the list, and is not sent until the form saves it, which puts
   * the changed one in its place, or until it is left as it was. The keys of the forms it was opened in: a save under any of them is that change.
   */
  fixing?: string[];
  /** How many times the server refused this item under its key since a try without an answer (issue #812: a lost entry is Fixed only after two). */
  refusals?: number;
  /** The server's refusal of a failed item, or the last reason a try did not go through. */
  /** `time`: refused for when it was made, not for what it says (issue #1829). */
  error?: { code?: string; message: string; time?: boolean };
  /** A failed item reported to the server (POST /retail/offline-failures), and what a manager decided there. */
  failureId?: string;
  decision?: 'open' | 'retry' | 'discarded' | 'recorded';
  /** The server's sale, once sent. */
  sale?: { id: string; saleNo: string };
  /** The sale was recorded first by a request that left its customer out, so it is not on the sale (issue #1803). */
  noCustomer?: boolean;
  /** An entry the server took: its id, and whether it waits for an administrator to approve it (ADR-091). */
  recorded?: { id: string; waiting: boolean; since?: SinceRecorded; server?: ServerRecord; /** Issue #1613: wholesale prices set later than this entry was made, which stay. */ newer?: WholesaleSaved['prices'] };
  sentAt?: number;
  /** When the phone learnt that a manager discarded it (epoch ms). */
  discardedAt?: number;
  /**
   * In flight from the form (issue #844): the form wrote the item at save and its own request waits for an answer until
   * about this time (epoch ms), so no engine, of this tab or another, sends it before then. The form that holds it is known
   * only in memory (the engine's own list): a form that got no answer clears this at once, and an app killed during the
   * wait leaves it to pass, so the next start counts the item as waiting and sends it once this time is over.
   */
  formUntil?: number;
}

/** 5 s, 15 s, 1 min, 5 min, then every 15 min (ADR-067 decision 4). */
export const BACKOFF_MS = [5_000, 15_000, 60_000, 300_000, 900_000];

/**
 * An item the server keeps answering without taking it (a 5xx, a 409, a 429) is failed after this many tries or this long,
 * reported like a refusal, so it never holds up the sales behind it (ADR-067 decision 4). A try that got no answer at all
 * (no network) does not count: a phone offline for a day still sends its sales in order.
 */
export const MAX_SERVER_TRIES = 8;
export const GIVE_UP_AFTER_MS = 24 * 60 * 60 * 1000;
/** The same text as `OfflineSalesService.GAVE_UP` on the server, which goes by it in a report: change both or neither (issue #1770). */
export const GAVE_UP_CODE = 'not_taken_after_retries';

/** A sent item is kept this long so its receipt can show the server's number, then dropped. */
export const KEEP_SENT_MS = 24 * 60 * 60 * 1000;

export function backoff(attempts: number): number {
  return BACKOFF_MS[Math.min(Math.max(attempts, 1), BACKOFF_MS.length) - 1] ?? BACKOFF_MS[BACKOFF_MS.length - 1] ?? 900_000;
}

export function provisionalNumber(clientSaleId: string): string {
  return `OFF-${clientSaleId.replace(/-/g, '').slice(0, 8).toUpperCase()}`;
}

/** Oldest first by when the sale happened; the id breaks a tie so the order never changes between reads. */
export function inOrder(items: OutboxItem[]): OutboxItem[] {
  return [...items].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id));
}

/**
 * The temporary id of a new record kept on the phone (issue #1055): a new item (ADR-151), Quick add's item, or a category,
 * unit, party, supplier or customer (ADR-153); undefined for any other item.
 */
export function newItemRef(item: OutboxItem): string | undefined {
  const ref = item.entry && RECORD_KINDS.includes(item.entry.kind) ? item.entry.body.client_ref : undefined;
  return typeof ref === 'string' && ref !== '' ? ref : undefined;
}

/** What a new record is, in a word: item, category, unit, name (a beneficiary or party), supplier or customer. */
export function recordNoun(item: OutboxItem): string {
  const kind = item.entry?.kind;
  if (kind === 'stocktake') return 'count';
  return !kind || kind === 'item' || kind === 'quick-add' ? 'item' : kind === 'party' ? 'name' : kind;
}

/** What a new record is called in the waiting words: "the new supplier Test Depot". */
export function newRecordWords(item: OutboxItem): string {
  const e = item.entry;
  if (e?.kind === 'stocktake') return 'the stock count';
  // Issue #1613: the delivery whose first wholesale price makes the list a sale uses.
  if (e?.kind === 'purchase') return 'the delivery with the wholesale prices';
  const name = e?.newItem?.description ?? e?.newRecord?.name ?? '';
  return name ? `the new ${recordNoun(item)} ${name}` : `a new ${recordNoun(item)}`;
}

/**
 * The new items on the phone that `item` uses and that the server does not have yet (issue #1055, ADR-151): a sale or an
 * entry naming the temporary id of a new item not yet sent goes only after it, so the server can name the real item. A new
 * item sent, or no longer on the phone, holds nothing up.
 */
export function waitsOn(item: OutboxItem, items: OutboxItem[]): OutboxItem[] {
  // A record never waits on another entry of itself (a refused advance being fixed under the same temporary id, ADR-154).
  const own = newItemRef(item);
  const parents = items.filter((i) => i.id !== item.id && i.state !== 'sent' && i.state !== 'discarded' && newItemRef(i) !== undefined && newItemRef(i) !== own);
  // The route too (ADR-154): a repayment names the advance it repays in its path, as `/advances/<id>/repayments`.
  const text = JSON.stringify([item.request ?? item.entry?.body ?? {}, ...(item.entry?.path.split(/[/?]/) ?? [])]);
  const named = parents.filter((p) => text.includes(`"${newItemRef(p) ?? ''}"`));
  // Issue #1613 (ADR-243): a sale at the list Wholesale made on this phone goes after the entry that makes it. A refused one made nothing, one that is being
  // changed may take long (issue #1741),
  // and the server records such a sale as a clash, so it never holds a sale back.
  const list = item.request?.price_list_id;
  const makes = list ? items.filter((i) => makesList(i, list) && !beingChanged(i) && i.state !== 'sent' && i.state !== 'discarded' && i.state !== 'failed') : [];
  return inOrder([...new Set([...named, ...makes, ...countsBefore(item, items, text)])]);
}

/** The kinds that move stock, besides a sale, and so wait behind an earlier count of their items still on the phone. */
const STOCK_KINDS: readonly EntryKind[] = ['purchase', 'transfer', 'usage', 'quick-add', 'stocktake', 'items'];

/**
 * Review of #1059 (ADR-154): a count kept on the phone and not sent yet holds back the stock entries made after it that name a
 * counted item, so the count always reaches the server before them and never undoes them (a count waits on a refused new
 * item, say, while a later sale would otherwise go). The sale or entry says it waits for the stock count.
 */
function countsBefore(item: OutboxItem, items: OutboxItem[], text: string): OutboxItem[] {
  if (item.entry && !STOCK_KINDS.includes(item.entry.kind)) return [];
  const order = inOrder(items);
  const at = order.findIndex((i) => i.id === item.id);
  // A refused count recorded nothing, so a sale is not held behind it (review of #1059, round 3: a day's sales never sit only
  // on the phone): a count fixed is made later, and one sent again as it was meets the sale as the counter's own later sale,
  // a clash the server refuses. Other stock entries, which the server cannot tell apart so, stay behind it until it is fixed.
  // One that is being changed (issue #1741) is counted again at its own time, so nothing waits for the person to finish it.
  const held = (c: OutboxItem) => c.state !== 'sent' && c.state !== 'discarded' && !beingChanged(c) && !(c.state === 'failed' && !item.entry);
  return order.filter((c, n) => n < at && c.entry?.kind === 'stocktake' && held(c)
    && ((c.entry.body.lines ?? []) as { product_id?: string }[]).some((l) => typeof l.product_id === 'string' && text.includes(`"${l.product_id}"`)));
}

/**
 * What a sale or an entry waiting on a new item says (issue #1055): which item, and whether it is only waiting its turn or was
 * refused, so its maker knows to fix that item first. Empty when it waits on nothing.
 */
export function waitsOnWords(item: OutboxItem, items: OutboxItem[]): string {
  const parent = waitsOn(item, items)[0];
  if (!parent) return '';
  const what = newRecordWords(parent);
  return parent.state === 'failed'
    ? `Waits for ${what}, which was not recorded. Fix that ${recordNoun(parent)} first; this is sent after it.`
    : `Waits for ${what} to be sent first.`;
}

/**
 * The items that may go, oldest first: queued or on their way, and not waiting on a new item still on the phone (issue
 * #1055). One that waits never holds up the ones behind it.
 */
export function sendable(items: OutboxItem[], held: readonly string[] = []): OutboxItem[] {
  // Judged against every item, held ones too: a new item a form is still sending is still waited for.
  return inOrder(items).filter((i) => (i.state === 'queued' || i.state === 'sending') && !beingChanged(i) && !held.includes(i.id) && waitsOn(i, items).length === 0);
}

/**
 * The one item to send now, or undefined. The oldest item still to send is the head of the queue: while it backs off,
 * nothing behind it goes, so sales reach the server in the order they happened. A failed item does not block the queue, and
 * neither does one waiting on a new item that is not sent yet (issue #1055): it goes once that item is.
 */
export function nextToSend(items: OutboxItem[], now: number, held: readonly string[] = []): OutboxItem | undefined {
  const head = sendable(items, held)[0];
  return head && dueAt(head, now) <= now ? head : undefined;
}

/**
 * No request of it can have reached the server (issue #1741), so it may be changed or taken off the phone: it waits its turn, no form sent it, and each
 * try there was, if any, was made with no network at all. Whatever is not known for certain counts as sent.
 */
export const neverSent = (item: OutboxItem): boolean =>
  item.state === 'queued' && !item.wasSent && !item.lost && !item.entry?.lost && item.formUntil === undefined
  && item.attempts === (item.stayed ?? 0) && !item.refusals && item.serverTries === undefined;

/**
 * Its maker is changing it, so it is not sent (issue #1741). One that a tab with an older version sent all the same, which knows no mark, is an entry on its
 * way like any other, though the mark is still on it.
 */
export const beingChanged = (item: OutboxItem): boolean => item.fixing !== undefined && mayChange(item);

/** The payments that are paid on something that owes: its form may be gone by the time one is put right. */
const PAYMENT_KINDS: readonly EntryKind[] = ['sale-payment', 'account-payment', 'repayment'];
/** A payment that the server refused for certain. Fix leaves it where it is, marked, as one that waits (issue #1829); it goes only as its change is saved or it is discarded. */
export const refusedPayment = (item: OutboxItem): boolean =>
  item.state === 'failed' && item.entry !== undefined && PAYMENT_KINDS.includes(item.entry.kind) && !mayBeRecorded(item);
/** How the server's words for such a refusal end, for one that was refused before the phone kept `time`. */
const AS_TODAY = 'to save it as an entry of today.';
/** A payment refused for when it was made: with the same time it is refused for ever, so the changed one is an entry of now (issue #1829). */
export const refusedForItsTime = (item: OutboxItem): boolean => refusedPayment(item) && timeRefused(item);
/** The server did not take the time of this entry, of any kind, and asks for it as an entry of today. */
export const timeRefused = (item: OutboxItem): boolean => item.state === 'failed' && (item.error?.time === true || item.error?.message.includes(AS_TODAY) === true);
/** Its maker may change it where it stands: the server has not got it, for certain. */
export const mayChange = (item: OutboxItem): boolean => neverSent(item) || refusedPayment(item);

/** The entry makes the wholesale list with the temporary id `list` (issue #1613). */
const makesList = (item: OutboxItem, list: string | null | undefined): boolean => !!list && item.entry?.body?.wholesale_list_ref === list;

/** What waits on the phone and names `item`: a sale of a new item, a repayment of an advance. Not what only goes after it, as a sale after a count. */
export function usedBy(item: OutboxItem, items: OutboxItem[]): OutboxItem[] {
  if (item.entry?.kind === 'stocktake' || (!newItemRef(item) && !item.entry?.body.wholesale_list_ref)) return [];
  // A sale at the list of a delivery that is being changed does not wait for it, and uses it all the same.
  return items.filter((i) => i.state !== 'sent' && i.state !== 'discarded' && (waitsOn(i, items).some((p) => p.id === item.id) || (beingChanged(item) && makesList(item, i.request?.price_list_id))));
}

/**
 * Its maker may take it off the phone, to fix it in its form or to discard it: an entry, never a sale, that was refused, or that was never sent and
 * that nothing else on the phone names (issue #1741). What names it would be refused by the server, and a sale of it could not be put right here.
 */
export const mayLeave = (item: OutboxItem, items: OutboxItem[]): boolean =>
  item.entry !== undefined && (item.state === 'failed' || (neverSent(item) && usedBy(item, items).length === 0));

/** How long past the form's own wait an item stays the form's (issue #844): the time the form takes to settle it. */
export const FORM_SLACK_MS = 5_000;

/** The longest a form ever holds an item (issue #844): the 8 second wait of a sale or an entry, and the slack. */
export const FORM_HOLD_MAX_MS = SALE_ANSWER_MS + FORM_SLACK_MS;

/**
 * When an item may go: its backoff, and not before its form's hold ends (issue #844). A hold further ahead than any form
 * ever holds (the phone's clock was moved back since) is not believed, so an item is never kept from sending for hours.
 */
export function dueAt(item: OutboxItem, now: number): number {
  return formMayHold(item, now) ? Math.max(item.nextAttemptAt, item.formUntil ?? 0) : item.nextAttemptAt;
}

/** A form's request for it may still be on its way (issue #844): its hold has not passed, and is no further ahead than any form holds. */
export function formMayHold(item: OutboxItem, now: number): boolean {
  const until = item.formUntil ?? 0;
  return until > now && until - now <= FORM_HOLD_MAX_MS;
}

/** An entry that changes what someone owes, or what is still to bank (issue #1575), so the figures are read again once it is sent. */
export const isMoneyOwed = (item: OutboxItem): boolean =>
  item.entry !== undefined && ['sale-payment', 'account-payment', 'payment-reversal', 'advance', 'repayment', 'banking'].includes(item.entry.kind);

/**
 * What waits to sync: queued, failed and held items (a failed one waits for a manager or another try, a held one for its
 * maker). An item a form of this app is still waiting on (`formHeld`, the engine's own list, issue #844) is not, so a
 * normal online save never shows "1 waiting"; one left by an app that was killed is, at once, whatever its `formUntil`.
 */
export function waiting(items: OutboxItem[], formHeld: readonly string[] = []): OutboxItem[] {
  return inOrder(items).filter((i) => i.state !== 'sent' && i.state !== 'discarded' && !formHeld.includes(i.id));
}

/** The items a manager discarded, shown as such until they go after a day. */
export function discarded(items: OutboxItem[]): OutboxItem[] {
  return inOrder(items).filter((i) => i.state === 'discarded');
}

/** The refusal of a sale a manager discarded (ADR-067 decision 8): the phone stops sending it. */
export const DISCARDED_CODE = 'offline_sale_discarded';

export function failedCount(items: OutboxItem[]): number {
  return items.filter((i) => i.state === 'failed').length;
}

/** It does not go by itself: it was refused, or its maker is changing it (issue #1741). */
export const needsSomebody = (item: OutboxItem): boolean => item.state === 'failed' || beingChanged(item);

/** The entry that the form with `key` is changing (issue #1741); undefined for a form that makes a new one. */
export const changedBy = (items: readonly OutboxItem[], key: string): OutboxItem | undefined => items.find((i) => i.fixing?.includes(key));

/** What the server is given of it that may name another record: its body or request, and the parts of its route. */
const namesIn = (item: OutboxItem): string => {
  // The temporary id of a list it makes itself names nothing.
  const { wholesale_list_ref: _makes, ...body } = item.entry?.body ?? {};
  return JSON.stringify([item.request ?? body, ...(item.entry?.path.split(/[/?]/) ?? [])]);
};

/** The id of a record made on this phone and discarded before it was sent that `item` names, which the server would refuse (issue #1741). */
export function discardedIn(item: OutboxItem, signs: Record<string, { how: string }> = {}): string | undefined {
  const gone = Object.keys(signs).filter((id) => signs[id]?.how === 'discarded' && id !== item.id && id !== newItemRef(item));
  if (gone.length === 0) return undefined;
  const text = namesIn(item);
  return gone.find((id) => text.includes(`"${id}"`));
}

/** "3 waiting to sync", or an empty string when nothing waits. */
export function waitingWords(count: number): string {
  return count === 0 ? '' : `${count} waiting to sync`;
}

/** "2 entries need your attention" (issue #1762), or an empty string when none was refused or given up. */
export function attentionWords(failed: number): string {
  return failed === 0 ? '' : failed === 1 ? '1 entry needs your attention' : `${failed} entries need your attention`;
}

/** The same on the button in the bar, where there is less room (issue #1766). */
export const attentionShort = (failed: number): string => (failed === 0 ? '' : failed === 1 ? '1 needs attention' : `${failed} need attention`);

/** 409 codes that mean an earlier request for the same sale has not finished yet (issue #769, ADR-067 decision 4). */
export const IN_PROGRESS_CODES = ['idempotency_in_progress', 'client_sale_in_progress'];

/** 422: another person in the business stored this key (issue #852). For the outbox it is never a refusal: see {@link classify}. */
export const OTHER_USER_CODE = 'idempotency_key_other_user';

/**
 * What a held item says (issue #852): it is kept as it is and goes when its maker signs in again. Never "enter it again":
 * the maker's own request may have recorded it under its key already.
 */
export function heldWords(name?: string): string {
  return `This was saved by ${name?.trim() || 'the person who made it'}; it is sent when they sign in again.`;
}

/** 409: the record changed since the phone read it (If-Match, a price change kept offline, issue #1055). The text of `Versions.java` on the server. */
export const VERSION_CONFLICT = 'version_conflict';

/** What a price change refused for that says: never re-sent over the newer price, its maker looks at it again. */
export const STALE_PRICE_WORDS =
  'The price of this item was changed after this change was made on the phone, so it was not saved. Tap Fix to see the price now and change it again.';

/** The ledger's refusal of a day in a month whose books are closed (JdbcLedgerPosting), and what the queue says of it. */
export const PERIOD_CLOSED = 'period_closed';
export const PERIOD_CLOSED_WORDS = 'The books of that month are closed, so nothing more goes on that day. Tap Fix to choose a later day.';

/** The answer to one try, as the engine reads it. */
export type SendOutcome =
  | { kind: 'sent'; sale?: { id: string; saleNo: string }; noCustomer?: boolean; recorded?: OutboxItem['recorded']; made?: Partial<Product> }
  /** `unanswered`: nobody knows whether the server took it. `stayed`: it did not leave the phone. */
  | { kind: 'retry'; code?: string; message: string; answered?: boolean; unanswered?: boolean; stayed?: boolean }
  | { kind: 'auth' }
  | { kind: 'held' }
  | { kind: 'refused'; code?: string; message: string; time?: boolean; fix?: OutboxEntry['fix'] };

/**
 * A status and body from POST /retail/sales. 2xx sent; 401 the session; 408, 409, 425, 429 and 5xx are tried again later
 * (409 includes a key or a client sale id still in progress); every other answer is a refusal kept with its words.
 * Issue #769: a 409 saying the same sale is still in progress (an earlier request under its key or its client sale id has
 * not finished) means try again later, never a refusal, and does not count towards giving up, so the item is never failed,
 * reported or discarded while that earlier request may still record the sale.
 * Issue #852: a 422 `idempotency_key_other_user` means the try went out under another person's sign-in (a shared phone);
 * the server keeps the key, and maybe the sale or entry, under its maker. The item is held, never failed, re-keyed or
 * sent under anyone else, and goes again with its own key once its maker signs in.
 */
export function classify(status: number, body: unknown): SendOutcome {
  const b = (body ?? {}) as { id?: string; sale_no?: string; code?: string; detail?: string; errors?: { field?: string; message?: string }[] };
  if (status >= 200 && status < 300 && b.id) return { kind: 'sent', sale: { id: b.id, saleNo: b.sale_no ?? '' } };
  // Our server never saw it (ADR-222): waits for as long as the server is down, and is never given up on.
  if (b.code === 'app_updating') return { kind: 'retry', message: 'No connection to the server.', answered: false };
  if (status === 401) return { kind: 'auth' };
  if (status === 422 && b.code === OTHER_USER_CODE) return { kind: 'held' };
  if (status === 409 && IN_PROGRESS_CODES.includes(b.code ?? '')) {
    return { kind: 'retry', code: b.code, message: 'The server is still recording this sale.', answered: false };
  }
  // Issue #1710: nothing was saved, and nothing is wrong with what was sent. It goes again as after any answer that did not take it.
  if (status === 409 && BUSY_CODES.includes(b.code ?? '')) {
    return { kind: 'retry', code: b.code, message: 'The server was busy with other work. It is sent again soon.', answered: true };
  }
  // 426: this app is too old for the server (#576). The sale waits in the outbox for the new app, which sends it, and the answer
  // does not count towards giving up: the server never looked at the sale.
  if (status === 408 || status === 409 || status === 425 || status === 426 || status === 429 || status >= 500 || status === 0) {
    return { kind: 'retry', message: b.detail ?? 'The server could not take it just now.', answered: status !== 0 && status !== 426, unanswered: status === 0 || status === 408 || status >= 500 };
  }
  const fields = (b.errors ?? []).map((e) => e.message).filter(Boolean).join(' ');
  // A refusal whose field says what its detail says (403 date_not_today, issue #1041) is said once.
  const words = fields === b.detail ? [fields] : [b.detail, fields];
  return { kind: 'refused', code: b.code, message: words.filter(Boolean).join(' ') || `Refused by the server (${status}).` };
}

/**
 * The answer to an entry that is not a sale (issue #812): any 2xx took it, with its id, or with the approval it waits for
 * (ADR-091: an expense worth the business's amount waits for an administrator, as it does online). Every other answer reads
 * as a sale's does, so a refusal keeps the server's words and the same answers are tried again later.
 */
/**
 * What became of an entry between its first send and a late second one (issue #1740, ADR-249): the server recorded it under
 * its id before, and answers with the record as it is now. Undefined for an entry that stands as it was made.
 */
function sinceRecorded(body: unknown, kind?: EntryKind): SinceRecorded | undefined {
  const b = (body ?? {}) as { approval_id?: string; status?: string; voided?: boolean; undone?: boolean };
  if (typeof b.approval_id === 'string') return b.status ? 'not approved' : undefined;
  if (b.voided === true || b.status === 'voided') return 'voided';
  if (b.undone === true) return 'undone';
  if (b.status === 'cancelled') return 'cancelled';
  // A reversal answers with the payment it reversed, which is what it was made for.
  return b.status === 'reversed' && kind !== 'payment-reversal' ? 'reversed' : undefined;
}

/** What the server's answer says of the record's amount and day; undefined for a kind that has neither of its own. */
function serverRecord(body: unknown, kind?: EntryKind): ServerRecord | undefined {
  // A reversal answers with the payment it reversed: that amount and day are the payment's, not the reversal's.
  if (kind === 'payment-reversal') return undefined;
  const answer = (body ?? {}) as { payment?: unknown };
  const r = (answer.payment ?? answer) as Partial<Record<'amount_minor' | 'principal_minor' | 'total_minor', number>
    & Record<'business_date' | 'purchased_on' | 'transfer_date' | 'occurred_on' | 'paid_on', string>>;
  const amountMinor = r.amount_minor ?? r.principal_minor ?? r.total_minor;
  const day = r.business_date ?? r.purchased_on ?? r.transfer_date ?? r.occurred_on ?? r.paid_on;
  return amountMinor === undefined && day === undefined ? undefined : { ...(amountMinor !== undefined ? { amountMinor } : {}), ...(day !== undefined ? { day } : {}) };
}

export function classifyEntry(status: number, body: unknown, kind?: EntryKind): SendOutcome {
  const b = (body ?? {}) as { id?: string; approval_id?: string };
  if (status >= 200 && status < 300) {
    // Quick add answers with the item as `product_id` and has no `id`; every other route that makes a record answers with `id`.
    const id = kind === 'quick-add' ? (body as components['schemas']['RetailQuickAdd'] | undefined)?.product_id : b.id;
    const since = sinceRecorded(body, kind);
    const server = typeof b.approval_id === 'string' ? undefined : serverRecord(body, kind);
    const waiting = typeof b.approval_id === 'string' && id === undefined && since === undefined;
    // A new item (issue #1055): the item as the server made it, which the phone then shows (review of #1056: a Fix sent
    // after a lost answer is not the name the server kept).
    const p = (body ?? {}) as { code?: string; description?: string; sell_minor?: number };
    const made = p.description !== undefined && p.code !== undefined ? { code: p.code, description: p.description, sell_minor: p.sell_minor } : undefined;
    const newer = (body as { wholesale?: WholesaleSaved } | undefined)?.wholesale?.prices?.filter((x) => x.newer_kept === true) ?? [];
    return { kind: 'sent', recorded: { id: id ?? b.approval_id ?? '', waiting, ...(since ? { since } : {}), ...(server ? { server } : {}), ...(newer.length > 0 ? { newer } : {}) }, ...(made ? { made } : {}) };
  }
  const read = classify(status, body);
  if (read.kind === 'retry' && IN_PROGRESS_CODES.includes(read.code ?? '')) return { ...read, message: 'The server is still recording this entry.' };
  // Any other 409 of an entry is a clash the person must look at (the savings suggestion changed, the day is saved): a refusal.
  // A server busy with other work (issue #1710) is not one.
  if (status === 409 && !(read.kind === 'retry' && BUSY_CODES.includes(read.code ?? ''))) {
    const b = (body ?? {}) as { code?: string; detail?: string };
    // A price change kept on the phone (issue #1055, ADR-152) whose item changed since the phone last read it.
    if (kind === 'price' && b.code === VERSION_CONFLICT) return { kind: 'refused', code: b.code, message: STALE_PRICE_WORDS };
    return { kind: 'refused', code: b.code, message: b.detail ?? 'The server refused it: something changed since it was made.' };
  }
  // A field problem's own words say what is wrong ("That day's till is closed. Ask the owner to enter it."), not the
  // general line above them.
  const errors = ((body ?? {}) as { errors?: { field?: string; code?: string; message?: string }[] }).errors ?? [];
  const fields = errors.map((e) => e.message).filter(Boolean).join(' ');
  const time = errors.some((e) => TIME_CODES.includes(e.code ?? '') || e.field === 'offline.online_as_of') ? { time: true } : {};
  if (read.kind === 'refused' && read.code === 'validation_failed' && fields) return { ...read, message: fields, ...time };
  // Issue #1864: an earlier day chosen with no internet may fall in a month whose books were closed since.
  if (read.kind === 'refused' && read.code === PERIOD_CLOSED) return { ...read, message: PERIOD_CLOSED_WORDS };
  return read;
}

/**
 * The server's codes for an entry whose time it does not take (OfflineEntry.java): the phone's clock was behind, or it was kept for too long. One made before the phone
 * was ever online has no code of its own, only the field. A day whose till is closed (`offline_day_closed`) is none of these: that time is right, and is not changed.
 */
const TIME_CODES = ['offline_clock_behind', 'offline_entry_too_old'];

/** The first entry under the key is saved and this one is not (issue #1576): the server's own words for it say nothing to a shopkeeper.
 * The same text as `Idempotency.KEY_REUSED` on the server. */
export const KEY_REUSED_CODE = 'idempotency_key_reused';

/**
 * The server may have recorded it: it gave up answering, or was still recording. So it may when any try had no answer, the form's own or the
 * outbox's, until the server has refused its key again after Send again (the lead's decision on the fourth review of #839; for a sale too since #1734).
 */
export const mayBeRecorded = (item: OutboxItem): boolean => item.state === 'failed' && !(item.error?.code === KEY_REUSED_CODE) && (
  item.error?.code === GAVE_UP_CODE || IN_PROGRESS_CODES.includes(item.error?.code ?? '') || ((item.lost === true || item.entry?.lost === true) && (item.refusals ?? 0) < 2));

/** The item after one try. */
export function applyOutcome(item: OutboxItem, outcome: SendOutcome, now: number): OutboxItem {
  switch (outcome.kind) {
    case 'sent': {
      const newItem = item.entry?.newItem;
      const entry = newItem && outcome.made && item.entry
        ? { ...item.entry, newItem: { ...newItem, ...Object.fromEntries(Object.entries(outcome.made).filter(([, v]) => v !== undefined)) } }
        : item.entry;
      return { ...item, state: 'sent', sale: outcome.sale, ...(outcome.noCustomer ? { noCustomer: true } : {}), recorded: outcome.recorded, sentAt: now, error: undefined, ...(entry ? { entry } : {}) };
    }
    case 'retry': {
      const attempts = item.attempts + 1;
      const lost = outcome.unanswered ? { lost: true, refusals: 0 } : outcome.stayed ? { stayed: (item.stayed ?? 0) + 1 } : {};
      if (outcome.answered) {
        const serverTries = (item.serverTries ?? 0) + 1;
        const firstServerTryAt = item.firstServerTryAt ?? now;
        if (serverTries >= MAX_SERVER_TRIES || now - firstServerTryAt >= GIVE_UP_AFTER_MS) {
          return {
            ...item,
            ...lost,
            state: 'failed',
            attempts,
            serverTries,
            firstServerTryAt,
            error: { code: GAVE_UP_CODE, message: `The server did not take this ${item.entry ? 'entry' : 'sale'} after ${serverTries} tries: ${outcome.message}` },
            decision: undefined,
            failureId: undefined,
          };
        }
        return { ...item, ...lost, state: 'queued', attempts, serverTries, firstServerTryAt, nextAttemptAt: now + backoff(attempts), error: { message: outcome.message } };
      }
      return { ...item, ...lost, state: 'queued', attempts, nextAttemptAt: now + backoff(attempts), error: { code: outcome.code, message: outcome.message } };
    }
    case 'auth':
      return { ...item, state: 'queued' };
    case 'held':
      // The same id, key and request; no try or refusal is counted against it (issue #852).
      return { ...item, state: 'held', error: { code: OTHER_USER_CODE, message: heldWords() } };
    case 'refused':
      if (outcome.code === DISCARDED_CODE) return markDiscarded(item, now, outcome.message);
      return {
        ...item, state: 'failed', attempts: item.attempts + 1, refusals: (item.refusals ?? 0) + 1, error: { code: outcome.code, message: outcome.message, ...(outcome.time ? { time: true } : {}) }, decision: undefined, failureId: undefined,
        // Issue #870: what Fix opens may be narrowed by the answer, as a list's rows the server skipped.
        ...(outcome.fix && item.entry ? { entry: { ...item.entry, fix: outcome.fix } } : {}),
      };
  }
}

/** A failed item sent again (by its seller, or because a manager asked): queued now, with the same client sale id and key. */
export function requeue(item: OutboxItem, now: number): OutboxItem {
  return { ...item, fixing: undefined, state: 'queued', attempts: 0, stayed: 0, wasSent: true, serverTries: 0, firstServerTryAt: undefined, nextAttemptAt: now };
}

/** An item a manager discarded: kept to show for a day, never sent again. */
export function markDiscarded(item: OutboxItem, now: number, message?: string): OutboxItem {
  return {
    ...item,
    state: 'discarded',
    decision: 'discarded',
    discardedAt: now,
    error: { code: DISCARDED_CODE, message: message ?? 'A manager discarded this sale, so it is not recorded.' },
  };
}

/** Entries sent in the last day, newest first, so the sheet can say they were sent; of the sales only one that went without its customer. */
export function sentEntries(items: OutboxItem[]): OutboxItem[] {
  return inOrder(items).filter((i) => (i.entry || i.noCustomer) && i.state === 'sent').reverse();
}

/** Sent and discarded items past {@link KEEP_SENT_MS} are shown no more. */
export function expired(item: OutboxItem, now: number): boolean {
  if (item.state === 'sent') return (item.sentAt ?? 0) + KEEP_SENT_MS < now;
  if (item.state === 'discarded') return (item.discardedAt ?? 0) + KEEP_SENT_MS < now;
  return false;
}
