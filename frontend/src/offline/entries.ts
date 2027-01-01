import { businessToday } from '../api/business-day';
import type { WholesaleSaved } from '../api/retail';
import { formatMinor } from '../components/money';
import { provisionalNumber, refusedForItsTime, sinceWords, timeRefused, type EntryKind, type OutboxEntry, type OutboxItem } from './outbox';
import { reachWords } from './not-the-internet';

// The other daily forms kept on the phone while offline (issue #812, ADR-067 decision 13): what route each goes to, its name
// in plain words, and the outbox item a form queues. Pure, so the forms, the engine and the tests share it.

/** The route each kind of entry is sent to, as the form sends it online. */
export const ENTRY_PATHS: Record<EntryKind, string> = {
  expense: '/api/v1/retail/expenses',
  savings: '/api/v1/retail/savings',
  banking: '/api/v1/retail/bankings',
  withdrawal: '/api/v1/retail/withdrawals',
  purchase: '/api/v1/retail/purchases',
  transfer: '/api/v1/retail/transfers',
  usage: '/api/v1/retail/usage',
  // Add many items on Import items (issue #870): the whole list is one apply of the import, under one key.
  items: '/api/v1/retail/products/import?dry_run=false',
  // A new item added on the phone (issue #1055, ADR-151), made once under its temporary id (client_ref).
  item: '/api/v1/retail/products',
  // Issue #1055, second slice (ADR-152): each of these goes to the route of its record, given by the form in `path`.
  'sale-payment': '/api/v1/retail/sales',
  'account-payment': '/api/v1/retail/customers',
  'payment-reversal': '/api/v1/retail/customers',
  price: '/api/v1/retail/products',
  advance: '/api/v1/retail/advances',
  repayment: '/api/v1/retail/advances',
  // Issue #1055, last slice (ADR-153): each made once under its temporary id (client_ref); Quick add under its key too.
  'quick-add': '/api/v1/retail/quick-add',
  category: '/api/v1/retail/categories',
  unit: '/api/v1/retail/units',
  party: '/api/v1/retail/cash-parties',
  supplier: '/api/v1/retail/suppliers',
  customer: '/api/v1/retail/customers',
  // Issue #1055, final slice (ADR-154): the whole count, created and committed in one request under its key.
  stocktake: '/api/v1/retail/stocktakes',
};

/** The name of each kind, as the list and the toasts say it. */
export const ENTRY_NAMES: Record<EntryKind, string> = {
  expense: 'Expense',
  savings: 'Savings',
  banking: 'Banking',
  withdrawal: 'Withdrawal',
  purchase: 'Delivery',
  transfer: 'Stock move',
  usage: 'Usage or damage',
  items: 'List of items',
  item: 'New item',
  'sale-payment': 'Payment',
  'account-payment': 'Payment',
  'payment-reversal': 'Payment reversal',
  price: 'Price change',
  advance: 'Advance',
  repayment: 'Advance repayment',
  'quick-add': 'Quick add',
  category: 'New category',
  unit: 'New unit',
  party: 'New name',
  supplier: 'New supplier',
  customer: 'New customer',
  stocktake: 'Stock count',
};

/**
 * The date fields a form may send. An entry made offline sends them only for an earlier day somebody chose: else the server dates it by
 * when it was made (the date rule of #811, judged as an offline sale is). Buy stock's purchased_on is required by its route, so it is kept, and
 * the server does not use it for an entry made offline without its reason (`bookedDay`).
 */
export const DATE_FIELDS = ['business_date', 'occurred_on', 'transfer_date', 'date_reason', 'banked_at', 'withdrawn_at'];
/** The field in which an entry names the day it is for. */
export const DAY_FIELDS = ['business_date', 'transfer_date', 'paid_on', 'purchased_on'];

/**
 * Issue #1041 (ADR-137): an expense or savings carries the earlier day its maker chose in the form (the form sends
 * business_date only for a day before today), and its reason when one was typed, so the server judges that day by the
 * recent day rules and never dates it by the phone instead. Issue #1864: every other form carries a day that has a reason, the
 * owner's choice (ADR-120), which the server then judges as one chosen online.
 */
const CHOSEN_DAY_KINDS: EntryKind[] = ['expense', 'savings'];
const CHOSEN_DAY_FIELDS = [...DAY_FIELDS, 'date_reason'];
/** The forms whose earlier day the server takes from an entry kept on the phone only with its reason (ADR-120, OfflineEntry.unlessChosen, issue #1864). */
const REASONED_DAY_KINDS: EntryKind[] = ['banking', 'withdrawal', 'advance', 'repayment', 'transfer', 'purchase'];

// JUSTIFICATION-A3: the review of PR 1885 asks that the day sent, the day said and the day booked come from one rule; these are that rule.
/** An entry kept on the phone carries the day in `body` to the server: an expense or savings always, any other form only with its reason. */
export function carriesDay(body: Record<string, unknown>, kind?: EntryKind): boolean {
  const why = body.date_reason;
  return (kind !== undefined && CHOSEN_DAY_KINDS.includes(kind)) || (typeof why === 'string' && why.trim() !== '');
}

/**
 * The day the server books an entry of the phone on: the day it names when it carries it, else the day it was made. Buy stock always names its day,
 * and a repayment its paid_on, yet without a reason the server dates either by when it was made. Every line that says an entry's day reads it here.
 */
export function bookedDay(item: OutboxItem): string {
  const body = item.entry?.body ?? {};
  const kind = item.entry?.kind;
  const named = DAY_FIELDS.map((f) => body[f]).find((d): d is string => typeof d === 'string' && d !== '');
  const made = businessToday(new Date(item.occurredAt));
  if (named === undefined) return made;
  return kind !== undefined && REASONED_DAY_KINDS.includes(kind) && body.offline !== undefined && !carriesDay(body, kind) ? made : named;
}

/**
 * Kinds that have no day (issue #1055): a new item is not an entry of a day, so it goes exactly as the form sends it online,
 * with no offline block, and its temporary id makes it once. A price change and the reversal of a payment (ADR-152) have no
 * day either: they go as sent online, under their key, and change what the server has when they arrive.
 */
// Issue #1055, last slice (ADR-153): a new record has no day either. Quick add is an entry of a day (review of #1058): its
// opening stock is dated the day it was made, from its offline block, and offline it never takes money from the till.
export const UNDATED_KINDS: EntryKind[] = ['item', 'price', 'payment-reversal', 'category', 'unit', 'party', 'supplier', 'customer'];

/**
 * Issue #1161 (ADR-174), review of #1163: the client rules version this build writes in every offline block. A build that
 * asks a buying price on every add writes 2, so the server takes a Quick add or a list without one only from an older build,
 * whose block has none.
 */
export const OFFLINE_RULES = 2;

function block(occurredAt: string, onlineAsOf?: string): Record<string, unknown> {
  return { occurred_at: occurredAt, ...(onlineAsOf ? { online_as_of: onlineAsOf } : {}), rules: OFFLINE_RULES };
}

/** The body of an entry made offline: the form's body without its dates (but a chosen day of `kind`), with when it was made. */
export function offlineBody(body: Record<string, unknown>, occurredAt: string, onlineAsOf?: string, kind?: EntryKind): Record<string, unknown> {
  const keep = carriesDay(body, kind) ? CHOSEN_DAY_FIELDS : [];
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) if (!DATE_FIELDS.includes(k) || keep.includes(k)) out[k] = v;
  out.offline = block(occurredAt, onlineAsOf);
  return out;
}

export interface EntrySpec {
  kind: EntryKind;
  /** The route when it is not the kind's usual one (savings through the sales staff routes, issue #799). */
  path?: string;
  /** The body exactly as the form sends it online. */
  body: Record<string, unknown>;
  /** The form's Idempotency-Key, kept with the entry so it is recorded once however often it is sent. */
  key: string;
  branchId: string;
  branchName: string;
  /** What it is, after its kind's name: "Transport, Fuel". */
  detail?: string;
  /** The amount, for a money entry (an expense, savings, banking, a withdrawal). */
  amountMinor?: number;
  fix?: OutboxEntry['fix'];
  /** A new item (issue #1055): the item as the phone shows it until the server has it. */
  newItem?: OutboxEntry['newItem'];
  /** A new category, unit, party, supplier or customer (ADR-153), as its pickers show it until the server has it. */
  newRecord?: OutboxEntry['newRecord'];
  /** What it is called in the list when its kind's name does not fit: "New beneficiary" (ADR-153). */
  title?: string;
  /** Headers the route needs besides the key: a price change's If-Match (ADR-152). */
  headers?: Record<string, string>;
  /** When it was made, when that is before the save: a count is made when its difference is reviewed (review of #1059). */
  madeAt?: Date;
  /**
   * The server's time when the phone was last online as of `madeAt` (review of #1059, round 3): a ping answered between the
   * review and Save never moves it later, so a colleague's sale in between is still judged a clash.
   */
  onlineAsOf?: string;
}

/** The body of an online request whose answer was lost: as it was sent, with when it was made. */
export function lostBody(body: Record<string, unknown>, occurredAt: string, onlineAsOf?: string): Record<string, unknown> {
  // Always with when it was made (the lead's decision on the third review of #839): the server keeps an earlier day the
  // owner chose with its reason (ADR-120) and dates anything else by when the save began.
  return { ...body, offline: block(occurredAt, onlineAsOf) };
}

/**
 * The outbox item of an entry. Made offline (`lost` false), it is dated by when it was made. `lost`: the form sent it online
 * and the answer never came, so the server may have it under its key already: it goes again under the same key, as it was
 * sent plus when it was made (`now`, the moment the save began). The key covers the request without that block (second
 * review of #839), so a request that arrived answers once, and one that never did is dated the day it was made, not the day
 * the phone got it through.
 */
export function offlineEntry(spec: EntrySpec & { scope: string; now: Date; onlineAsOf?: string; lost?: boolean }): OutboxItem {
  const occurredAt = spec.now.toISOString();
  const name = spec.title ?? ENTRY_NAMES[spec.kind];
  return {
    id: spec.key,
    scope: spec.scope,
    key: spec.key,
    entry: {
      kind: spec.kind,
      path: spec.path ?? ENTRY_PATHS[spec.kind],
      body: UNDATED_KINDS.includes(spec.kind) ? { ...spec.body } : spec.lost ? lostBody(spec.body, occurredAt, spec.onlineAsOf) : offlineBody(spec.body, occurredAt, spec.onlineAsOf, spec.kind),
      words: spec.detail ? `${name}, ${spec.detail}` : name,
      ...(spec.fix ? { fix: spec.fix } : {}),
      ...(spec.newItem ? { newItem: spec.newItem } : {}),
      ...(spec.newRecord ? { newRecord: spec.newRecord } : {}),
      ...(spec.headers ? { headers: spec.headers } : {}),
      ...(spec.lost ? { lost: true } : {}),
    },
    occurredAt,
    branchId: spec.branchId,
    branchName: spec.branchName,
    totalMinor: spec.amountMinor ?? 0,
    lines: [],
    provisionalNo: provisionalNumber(spec.key),
    state: 'queued',
    attempts: 0,
    // By the clock of this phone, which the outbox goes by: it may be behind the time of the entry (issue #1842).
    nextAttemptAt: Math.min(spec.now.getTime(), Date.now()),
  };
}

// JUSTIFICATION-A3: the Lead's review of #871 asks a list's skipped rows to come back with Fix; nothing reads an answer's rows yet.
/** A list of items whose answer skipped some rows (issue #870): the entry comes back with Fix, never as sent. */
export const ITEMS_SKIPPED_CODE = 'items_skipped';

/**
 * The Lead on the review of #871: a list of items sent from the outbox whose answer skipped rows (a name already in the
 * items) is never counted sent quietly. Its words say how many and what to do, and Fix opens just those rows, each set to
 * Add to its stock of the item the answer named, with the quantity typed. Null when nothing was skipped. The draft keeps
 * `keys`, the row keys in the order the list's lines were sent (line 2 is the first).
 */
export function itemsSkipped(entry: OutboxEntry, body: unknown): { message: string; fix?: OutboxEntry['fix'] } | null {
  const rows = ((body ?? {}) as { rows?: { line?: number; outcome?: string; existing_code?: string }[] }).rows ?? [];
  const skipped = rows.filter((r) => r.outcome === 'skipped');
  if (skipped.length === 0) return null;
  const n = skipped.length;
  const message = n === 1
    ? '1 item is already in your list, so its stock was not added. Tap Fix to add it to its stock.'
    : `${n} items are already in your list, so their stock was not added. Tap Fix to add it to their stock.`;
  type Row = { key: number; name: string; refused?: unknown };
  const draft = entry.fix?.draft as { rows?: Row[]; keys?: number[] } | undefined;
  if (!entry.fix || !draft?.rows || !draft.keys) return { message };
  const back = new Map<number, string>();
  for (const r of skipped) {
    const key = draft.keys[(r.line ?? 0) - 2];
    if (key !== undefined) back.set(key, r.existing_code ?? '');
  }
  const again = draft.rows.filter((r) => back.has(r.key)).map((r) => {
    const code = back.get(r.key) ?? '';
    return { ...r, refused: undefined, ...(code ? { addTo: { id: code, code, name: r.name.trim() } } : {}) };
  });
  return { message, fix: { ...entry.fix, draft: { ...draft, rows: again, keys: undefined, pending: null } } };
}

/**
 * The draft that Fix of `item` puts in its form. A list of items kept before the review of #1806 does not say how it was paid, which shop it was for, or
 * which rows were in it, so that is read from the entry itself: with no `paid_from` it is stock the shop had, never a purchase.
 */
export function fixDraftOf(item: OutboxItem): unknown {
  const { draft } = item.entry?.fix ?? {};
  if (item.entry?.kind !== 'items') return draft;
  const { body } = item.entry;
  const old = (draft ?? {}) as { rows?: { key: number }[]; keys?: number[]; where?: string | null; paidWith?: string; supplierId?: string };
  return {
    ...old, where: old.where ?? body.branch_id ?? null, paidWith: old.paidWith ?? body.paid_from ?? 'had', supplierId: old.supplierId ?? body.supplier_id,
    ...(old.keys && old.rows ? { rows: old.rows.filter((r) => old.keys?.includes(r.key)) } : {}),
  };
}

/** ADR-257 decision 9. */
const MINUTES_BEHIND_MS = 60 * 60_000;
/**
 * The server refused the entry because the clock of the phone was behind, and the day it was made is also the day on which the phone was last online before it
 * (fourth review of #1843). The clock was behind by at least the time between the two, so only when that is short was it most likely off by minutes, and that day a
 * better guess than today. Hours between them are a phone that is a day behind (review of #1858). Nobody knows it, so the form asks to look at it.
 */
function minutesBehind(item: OutboxItem): boolean {
  const asOf = Date.parse((item.entry?.body.offline as { online_as_of?: string } | undefined)?.online_as_of ?? '');
  const made = Date.parse(item.occurredAt);
  return made < asOf && asOf - made < MINUTES_BEHIND_MS && businessToday(new Date(made)) === businessToday(new Date(asOf));
}

const FORM_DAYS = ['date', 'transferDate', 'purchasedOn', 'paidOn'];
/**
 * What Fix of `item` puts in its form, and what is known of its day (issue #1842). A day nobody chose is empty in the form: of an entry refused for its time, so it
 * is saved as one of today, as the server asks, unless the phone was only minutes behind (`minutesBehind`); any other stays on the day it has (`opened`). An older version did not keep whether the day was chosen: then
 * nobody chose one that was today on the phone as the entry was made, and any other stays, and the form asks to look at it (`askDay`). Payments always kept
 * a chosen day alone.
 */
export function fixOf(item: OutboxItem): { draft: unknown; day: { opened?: { at: number; day?: string }; askDay?: string } } {
  const draft = fixDraftOf(item);
  const day = formDay(draft);
  const field = FORM_DAYS.find((f) => (draft as Record<string, unknown> | undefined)?.[f] !== undefined);
  const refused = timeRefused(item);
  const onItsDay = field !== 'paidOn' && day !== undefined && day === businessToday(new Date(item.occurredAt));
  const dayChosen = item.entry?.fix?.dayChosen ?? (onItsDay ? false : undefined);
  // `opened` marks it as a draft of this version, whose day is known to be chosen or not.
  const opened = { at: Date.now() };
  if (dayChosen === undefined) return { draft, day: refused && day ? { opened, askDay: day } : {} };
  if (dayChosen || !field || !day) return { draft, day: field ? { opened } : {} };
  if (refused && onItsDay && day !== businessToday() && minutesBehind(item)) return { draft, day: { opened, askDay: day } };
  return { draft: { ...(draft as object), [field]: '' }, day: refused ? {} : { opened: { at: Date.parse(item.occurredAt), day } } };
}

/** The day that a form shows for its entry, by its draft; undefined for a form without one. */
export function formDay(draft: unknown): string | undefined {
  const d = (draft ?? {}) as { date?: string; transferDate?: string; purchasedOn?: string; paidOn?: string };
  return d.date ?? d.transferDate ?? d.purchasedOn ?? d.paidOn;
}

/**
 * The outbox item of an entry that was changed in its form while it waited on the phone (issue #1741). It was made when `old` was: it keeps that time, the
 * server's time when the phone was last online then, and the day fields, so it is recorded on that day and before what came after it. Another day chosen
 * in the form is a new choice: then it is dated now, with that day in it. So is a payment that the server refused for its time (issue #1829): the same time
 * would be refused again. A count says itself when it was made (`madeAt`). `now`: see `savedNow`.
 */
export function changedEntry(old: OutboxItem, spec: EntrySpec & { scope: string }, nowOnlineAsOf?: string, now = new Date()): OutboxItem {
  const same = !refusedForItsTime(old) && formDay(spec.fix?.draft) === formDay(old.entry?.fix?.draft);
  const was = old.entry?.body ?? {};
  const first = (was.offline as { online_as_of?: string } | undefined)?.online_as_of;
  const made = offlineEntry({ ...spec, now: spec.madeAt ?? (same ? new Date(old.occurredAt) : now), onlineAsOf: spec.onlineAsOf ?? (same ? first : nowOnlineAsOf) });
  if (!made.entry || UNDATED_KINDS.includes(spec.kind)) return made;
  const dates = [...new Set([...DATE_FIELDS, ...DAY_FIELDS])];
  // Another day chosen: only what the entry carries to the server, so its body never names a day the server does not book (review of PR 1885).
  const from = same ? was : offlineBody(spec.body, made.occurredAt, undefined, spec.kind);
  const body = { ...Object.fromEntries(Object.entries(made.entry.body).filter(([k]) => !dates.includes(k))), ...Object.fromEntries(dates.filter((f) => from[f] !== undefined).map((f) => [f, from[f]])) };
  // The reason of a chosen day may be put right too.
  if (same && was.date_reason !== undefined && spec.body.date_reason) body.date_reason = spec.body.date_reason;
  // Stock used says where the phone was when it was made (ADR-122), as it says when.
  if (spec.kind === 'usage') {
    if (was.location) body.location = was.location;
    else delete body.location;
  }
  return { ...made, entry: { ...made.entry, body } };
}

/** What a form's save returns when the entry was kept on the phone instead of answered by the server. */
export interface Kept {
  kept: OutboxItem;
}

export function isKept(x: unknown): x is Kept {
  return typeof x === 'object' && x !== null && 'kept' in x && typeof (x as Kept).kept === 'object';
}

/** The toast when an entry is kept on the phone. */
export function keptWords(item: OutboxItem): string {
  return reachWords(`${item.entry?.words ?? 'Entry'} saved on this phone. It is sent when the phone is back online.`);
}

type WholesaleSavedPrice = NonNullable<WholesaleSaved['prices']>[number];

/** A wholesale price typed with no network that was not saved, since the price was changed after that (issue #1613, ADR-243). */
export function newerWords(p: WholesaleSavedPrice): string {
  const unit = (p.unit ?? 'item').toLowerCase();
  return p.price_minor === undefined
    ? `${p.description}: no wholesale price for one ${unit}. It was taken off after you typed yours.`
    : `${p.description}: the wholesale price for one ${unit} stays ${formatMinor(p.price_minor, 'UGX')}. It was changed after you typed yours.`;
}

/** The toast when an entry kept on the phone has reached the server. */
export function sentWords(item: OutboxItem): string {
  const name = item.entry ? ENTRY_NAMES[item.entry.kind] : 'Entry';
  if (item.recorded?.since) return `${name} sent. ${sinceWords(item.recorded.since)}`;
  if (item.recorded?.waiting) return `${name} sent. It waits for an administrator to approve it.`;
  const newer = item.recorded?.newer ?? [];
  return newer.length > 0 ? `${name} sent. ${newer.map(newerWords).join(' ')}` : `${name} sent`;
}
