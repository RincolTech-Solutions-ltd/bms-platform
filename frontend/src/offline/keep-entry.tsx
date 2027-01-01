import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { droppedConnection } from '../api/client';
import { APP_UPDATING } from '../api/retail-errors';
import { forgetKey, keyMayBeRecorded, refusedStatus, SENT_EARLIER, SENT_EARLIER_WORDS, sentTooLongAgo } from '../api/sent-keys';
import { businessNow, phoneClockWrong, serverTimeNow } from '../api/server-time';
import { useByClock } from '../app/ui/useBusinessToday';
import { LookAgain } from '../app/ui/useOnTime';
import { money, useBranchName } from '../areas/staff/retail/ui';
import { ENTRY_ANSWER_MS, NoAnswer, answerWithin, lastOnline } from './connectivity';
import { DATE_FIELDS, DAY_FIELDS, changedEntry, formDay, isKept, offlineEntry, type EntrySpec, type Kept } from './entries';
import { DISCARDED_WORDS, EntryState, LATE_WORDS, SETTLED_WORDS } from './entry-state';
import { Reach, useCutOffWords, useSentWhenWords } from './not-the-internet';
import { useOffline, useOnline, useOutbox, type Offline } from './offline-context';
import { DiscardedHere, WentMeanwhile } from './store';
import { waitsOn, type EntryKind, type NewRecord, type OutboxItem } from './outbox';
import { draftKey, newIdempotencyKey, spendKey, useWhenRestored, whileSaved } from '../areas/staff/retail/idempotency';
import { useOptionalStaff } from '../areas/staff/context';
import { Amounts } from '../components/Amounts';

// The daily forms with no network (issue #812, ADR-067 decision 13): a form saves through `useEntrySave`, which sends it as
// always while online and keeps it on the phone when the phone is offline or the network drops with no answer. The form
// then shows `KeptOnPhone` in its place: what was kept and its state, plainly, until it is sent.

/**
 * Now, for a payment that is changed and saved as a new one (issue #1829): the time of any new entry (`businessNow`). Online before that is known, the phone
 * may be behind the last answer of the server, and its time would be refused again.
 */
function savedNow(offline: Offline): Date {
  const now = businessNow();
  if (serverTimeNow() !== undefined || !offline.connectivity.online()) return new Date(now);
  const heard = Date.parse(lastOnline(offline.catalogue?.pricesAsOf) ?? '');
  return new Date(Math.max(now, Number.isNaN(heard) ? 0 : heard));
}

/** `formKey`: the key of the form's draft, for a form that sends its entry under another one. */
type FormEntry = Omit<EntrySpec, 'branchName'> & { formKey?: string };

export interface EntrySave {
  /** Offline support is mounted and the phone is offline now: a save is kept on the phone. */
  offlineMode: boolean;
  /**
   * Sends `online()` while online, with the entry on the phone from the moment of save (issue #844) and taken off it once the
   * server answers. Offline, or when the request got no answer at all (the network dropped), the entry stays on the phone
   * and `{ kept }` is returned. Any answer the server gave stays the form's to show.
   */
  save<T>(spec: FormEntry, online: () => Promise<T>): Promise<T | Kept>;
  /** The entry this form last kept on the phone, shown in the form's place until `another` is pressed. */
  kept: OutboxItem | null;
  another(): void;
  /** Shows an entry of this form that is on the phone in the form's place, as after Save (issue #1824). */
  showKept(item: OutboxItem): void;
  /**
   * Fix put another entry in the form while the last `save` had no answer yet (fourth review of #1818): the draft kept under the form's name now has
   * another key than the one that was sent. The end of that save is about what was sent alone, so the form neither drops its draft nor says that it is saved.
   */
  replaced(): boolean;
}

/**
 * This entry was not saved (issue #1558): another one from the same form is on the phone under the same key, as when the form was opened
 * again while its first request was still on its way. What was typed stays, under a new key, so saving again records it.
 */
export class NotSaved extends Error {
  /** `again`: what was typed has a new key, so the next save records it. */
  constructor(readonly earlier: OutboxItem, again = true) {
    const amount = earlier.totalMinor > 0 ? `, ${money(earlier.totalMinor)}` : '';
    const first = `${earlier.entry?.words ?? 'a sale'}${amount}`;
    const why = earlier.state === 'discarded' ? `A manager discarded what this form saved before: ${first}.` : `This form already saved another entry on this phone: ${first}.`;
    super(`Not saved. ${why} Check it first. ${again ? 'If this is one more, save it again.' : 'To enter one more, clear this form first.'}`);
  }
}

/**
 * The server answered for certain that nothing was done: a 4xx refusal other than the key's own answers. A 5xx, a gateway timeout,
 * a lost answer, a key still being worked on or a key sent with another body may hide a request that went through.
 */
export function refusedForCertain(error: unknown): boolean {
  if (error instanceof NotSaved || error instanceof NamesDiscarded || error instanceof LookAgain) return true;
  // Every API error of the app carries the status and the code: a loan's and a savings account's as much as a sale's.
  const { status, code } = (error ?? {}) as { status?: unknown; code?: string };
  return error instanceof Error && typeof status === 'number' && refusedStatus(status, code);
}

/**
 * Issue #1571: whether a form may throw its key away when the person clears or cancels it. Not while an entry sent under the key may be
 * recorded, since the same entry typed again would go under a new key and be recorded twice: the last error, and what is known of
 * the key itself, for a form opened again since. A key already used for another entry may go: the person is told so, and it saves nothing more.
 */
export function mayForget(error: unknown, key: string): boolean {
  const { code } = (error ?? {}) as { code?: string };
  const settled = !error || refusedForCertain(error) || code === 'idempotency_key_reused' || (error as Error).message === APP_UPDATING;
  return settled && !keyMayBeRecorded(key);
}

/** The forms in which a person chooses the day of an entry. */
const DATED: EntryKind[] = ['expense', 'savings', 'withdrawal', 'banking', 'advance', 'repayment', 'transfer', 'purchase'];

/**
 * The day an entry is for: the one it sends, else the one its form holds. None of these forms sends a day for today, and most send none with no
 * internet, so "today" and "yesterday" can leave with the same body (issues #1604, #1605 and #1737).
 */
function dayOf(item: OutboxItem): unknown {
  const body = item.entry?.body ?? {};
  return DAY_FIELDS.map((f) => body[f]).find((day) => day !== undefined) ?? formDay(item.entry?.fix?.draft);
}

/**
 * Two entries that are one. The day chosen is compared first, also when neither sends it: another day is another entry, never the old one
 * without a word. The same day, its reason and the offline block may stand in one of them alone (entries.ts). Where the phone was is read again
 * at each save and is no part of an entry, as the server's key leaves it out (ADR-122).
 */
function sameEntry(a: OutboxItem, b: OutboxItem): boolean {
  const day = dayOf(a) === dayOf(b);
  if (!day && a.entry && DATED.includes(a.entry.kind)) return false;
  const mine = a.entry?.body ?? {};
  const theirs = b.entry?.body ?? {};
  const same = (field: string) => field === 'offline' || field === 'location' || (day && DAY_FIELDS.includes(field)) || JSON.stringify(mine[field]) === JSON.stringify(theirs[field])
    || (DATE_FIELDS.includes(field) && (mine[field] === undefined || theirs[field] === undefined));
  return a.entry?.path === b.entry?.path && Object.keys({ ...mine, ...theirs }).every(same);
}

/**
 * What was sold, as the server tells one sale from another (ADR-067 decision 5): the item and the pack by their ids, never by the words shown, which
 * change when an item is renamed.
 */
const soldIn = ({ branchId, method, request, lines }: OutboxItem) =>
  JSON.stringify([branchId, method, lines.map((l, i) => [request?.lines[i]?.product_id, request?.lines[i]?.unit_id ?? null, Number(l.qty), l.unitPriceMinor])]);
/** A sale tried online leaves out the customer of a sale paid now without price lists, so only two customers make two sales. */
const sameSale = (a: OutboxItem, b: OutboxItem): boolean =>
  soldIn(a) === soldIn(b) && (!a.request?.customer_id || !b.request?.customer_id || a.request.customer_id === b.request.customer_id);

/** Said where only the buyer was changed, which makes no other sale: the first one is kept as it is. */
export const FIRST_BUYER_STAYS = 'This sale was already saved on this phone. The customer, name and phone saved with it first stay as they were.';

/**
 * The sale that is on the phone under the id of `item`, put there by another tab (issue #1793); undefined for none. When that is another sale, or one a
 * manager discarded, this one is said not to be saved. It goes on under a new key, but not one that was sent and may be recorded.
 * `past`: those that are past their day (issue #1798). The same sale sent then is not on the phone any more, and may go again: the server knows it by its id.
 */
export function saleOnPhone(items: readonly OutboxItem[], item: OutboxItem, past: readonly OutboxItem[] = []): OutboxItem | undefined {
  const here = items.find((i) => i.id === item.id);
  const found = here ?? past.find((i) => i.id === item.id);
  if (!found || (found.state !== 'discarded' && sameSale(found, item))) return here;
  const again = !keyMayBeRecorded(item.id);
  if (again) spendKey(item.id);
  throw new NotSaved(found, again);
}

/**
 * It names a new item, customer or other record that was added on this phone and discarded before it was sent, in this tab or another (issue #1741). The
 * server would refuse it, so nothing was kept and nothing went.
 */
export class NamesDiscarded extends Error {
  constructor(item: OutboxItem, ref: string) {
    const line = item.lines[item.request?.lines?.findIndex((l) => l.product_id === ref) ?? -1];
    super(line ? `Not saved. ${line.description} was discarded on this phone. Take it off, then save again.` : 'Not saved. Something chosen here was added on this phone and then discarded. Choose another one, then save again.');
  }
}
/** What the phone says when it will not take `item`, in the words of the form. */
function inWords(e: unknown, item: OutboxItem): unknown {
  if (e instanceof DiscardedHere) return new NamesDiscarded(item, e.ref);
  return e instanceof WentMeanwhile ? Object.assign(new Error(LATE_WORDS), { code: SENT_EARLIER }) : e;
}
/** Keeps `item` for its form's own request (`SyncEngine.hold`). False when the phone could not write it: the request still goes, as it always did. */
export async function heldFor(engine: Offline['engine'], item: OutboxItem, waitMs: number): Promise<boolean> {
  return engine.hold(item, waitMs).catch((e: unknown) => {
    if (e instanceof DiscardedHere || e instanceof WentMeanwhile) throw inWords(e, item);
    return false;
  });
}

const NOT_KEPT = 'Not saved on this phone. Try again.';
/**
 * Puts `item` in the outbox, or gives the one that is there under its id, as `onPhone` finds it. What stood in the way may be gone once the outbox was read
 * again (one sent over a day ago), so it is added once more. Never given back as kept when it is not there.
 */
async function putOnPhone(engine: Offline['engine'], item: OutboxItem, onPhone: () => OutboxItem | undefined): Promise<OutboxItem> {
  for (let tries = 0; tries < 2; tries += 1) {
    if (await engine.queue(item).catch((e: unknown) => { throw inWords(e, item); })) return item;
    const found = onPhone();
    if (found) return found;
  }
  throw new Error(NOT_KEPT);
}
/** {@link saleOnPhone} by what the outbox knows now. */
export function saleKeptAs(engine: Offline['engine'], item: OutboxItem): OutboxItem | undefined {
  const { items, past } = engine.snapshot();
  return saleOnPhone(items, item, past);
}
export type Buyer = Pick<NonNullable<OutboxItem['request']>, 'customer_id' | 'buyer_name' | 'buyer_contact'>;
/**
 * What the receipt says when the form names a `buyer` that the sale `kept` on the phone does not have, which is the same sale. Not where the form names
 * less: nobody may have changed that (issue #1801).
 */
export const buyerNote = (kept: OutboxItem, buyer: Buyer = {}): string | null =>
  (['customer_id', 'buyer_name', 'buyer_contact'] as const).some((f) => (buyer[f] ?? '') !== '' && buyer[f] !== kept.request?.[f]) ? FIRST_BUYER_STAYS : null;
/** Keeps a sale on the phone; `note`, when the one there has another buyer than this one. */
export async function keepSale(engine: Offline['engine'], item: OutboxItem): Promise<{ kept: OutboxItem; note: string | null }> {
  const onPhone = () => saleKeptAs(engine, item);
  // Asked first too: one that is past its day may be gone from the outbox, and then nothing stands in the way of its id.
  onPhone();
  const kept = await putOnPhone(engine, item, onPhone);
  return { kept, note: buyerNote(kept, item.request) };
}

export function useEntrySave(): EntrySave {
  const offline = useOffline();
  const online = useOnline();
  const branchName = useBranchName();
  const [kept, setKept] = useState<OutboxItem | null>(null);
  // Fix of an entry of this form from the list, this one or another: the panel would cover the form that has it now.
  // Asked by the last save and not by `kept`, which may not be drawn yet when Fix opens the form as soon as that save ends.
  const last = useRef<{ name?: string; key: string } | null>(null);
  useWhenRestored((name) => name === last.current?.name, () => setKept(null));
  const replaced = useCallback(() => {
    const now = last.current?.name === undefined ? null : draftKey(last.current.name);
    return now !== null && now !== last.current?.key;
  }, []);
  const send = useCallback(
    async <T,>({ formKey, ...spec }: FormEntry, request: () => Promise<T>): Promise<T | Kept> => {
      last.current = { name: spec.fix?.draftName, key: formKey ?? spec.key };
      // When the save began: an entry kept on the phone is dated by it, even one whose online answer was lost (#839 review).
      const madeAt = spec.madeAt ?? new Date(businessNow());
      if (!offline) return request();
      // Issue #1741: it changes an entry that waits on the phone. That one was never sent, so it goes from the outbox now too, never from here: whatever
      // the answer, what was typed is in the list then, and the two change places in one step.
      const old = await offline.engine.changing(spec.key);
      // `lost`: sent online first, so the server may hold it under its key whatever comes back (decision 13(c)). Online it is
      // set at save, since the item is written before the request goes (issue #844); taken back on any answer, it only ever
      // stays on the phone as the entry whose answer was lost.
      // So may it when an earlier try from the form is unsure (issue #1576), with or without the internet now: it goes with the body it first
      // had, its chosen day in it, or the server would call it another entry, or date it the day it was sent again.
      const tried = keyMayBeRecorded(spec.key);
      const make = (lost = tried || offline.connectivity.online()) => offlineEntry({
        ...spec, branchName: branchName(spec.branchId), scope: offline.scope, now: madeAt, onlineAsOf: spec.onlineAsOf ?? lastOnline(offline.catalogue?.pricesAsOf), lost,
      });
      let item: OutboxItem;
      try {
        item = old ? changedEntry(old, { ...spec, branchName: branchName(spec.branchId), scope: offline.scope }, lastOnline(offline.catalogue?.pricesAsOf), savedNow(offline)) : make();
      } catch (e) {
        // Online, an entry that cannot be made for the phone is still sent as it always was; offline there is nothing to send.
        if (old || !offline.connectivity.online()) throw e;
        return request();
      }
      // The entry already on the phone under this key, if any: the outbox adds and never writes over.
      const earlier = (again = true) => {
        const found = offline.engine.snapshot().items.find((i) => i.id === item.id);
        if (!found || (found.state !== 'discarded' && sameEntry(item, found))) return found;
        if (again) {
          // The form goes on with what was typed, under a new key of its own: no other entry came in.
          last.current = null;
          spendKey(item.key);
        }
        throw new NotSaved(found, again);
      };
      // Fixed or discarded, in any tab and at any time (issue #1734): what was fixed went under a key of its own, so nothing goes under this one any more.
      const failedBefore = offline.engine.snapshot().items.some((i) => i.id === item.id && i.state === 'failed');
      const settled = await offline.engine.settledAs(item.id).catch(() => undefined);
      if (settled) throw Object.assign(new Error(SETTLED_WORDS[settled]), { code: SENT_EARLIER });
      const there = earlier();
      // Taken off by a tab with the version before the signs.
      if (failedBefore && !there) throw Object.assign(new Error(SENT_EARLIER_WORDS), { code: SENT_EARLIER });
      // `sent`: its request went out from here and got no answer, so what was typed keeps its key.
      const queue = async (sent = false) => {
        item = await putOnPhone(offline.engine, item, () => {
          const now = offline.engine.snapshot().settled?.[item.id];
          if (now) throw Object.assign(new Error(SETTLED_WORDS[now]), { code: SENT_EARLIER });
          return earlier(!sent);
        });
      };
      const kept = async (): Promise<Kept> => {
        if (offline.connectivity.online()) void offline.engine.sync();
        // It waits in the list then, and the form asks about it no more.
        if (replaced()) forgetKey(spec.key);
        else setKept(item);
        return { kept: item };
      };
      // Issue #1734: one that the outbox gave up, or that is too old to be sent from here, goes from the outbox, which is its owner, under its key.
      // Nothing that is too old goes in it.
      const tooOld = tried && sentTooLongAgo(spec.key);
      if (there && (tooOld || there.state === 'failed')) {
        item = there;
        if (there.state === 'failed') void offline.engine.sendAgain(there.id);
        return kept();
      }
      if (tooOld && !offline.connectivity.online()) throw Object.assign(new Error(SENT_EARLIER_WORDS), { code: SENT_EARLIER });
      // Issue #1055, review of #1056: an entry that names a new item added on this phone and not sent yet is never sent
      // before it, also online: it is kept on the phone, as made offline, and the outbox sends it after the item.
      if (old) {
        await queue();
        return kept();
      }
      if (offline.connectivity.online() && waitsOn(item, offline.engine.snapshot().items).length > 0) {
        item = make(tried);
        await queue();
        return kept();
      }
      if (!offline.connectivity.online()) {
        await queue();
        return kept();
      }
      // Issue #844: the entry is on the phone before its request goes, in flight from this form, so a phone that dies during
      // the wait still has it and sends it on its next start. A phone that cannot write it now still sends it online.
      const held = await heldFor(offline.engine, item, ENTRY_ANSWER_MS);
      // Another tab put another entry there under this key since this one last read the outbox (issue #1793): nothing goes.
      if (!held) earlier();
      try {
        // A save never waits longer than ENTRY_ANSWER_MS (the 8 seconds a sale waits, issue #812): with no answer by then the
        // entry is left on the phone under the same key, with when it was made, and the late answer and the outbox's send are
        // one record (the key covers the request without its offline block).
        const answer = await answerWithin(request(), ENTRY_ANSWER_MS);
        if (held) await offline.engine.formAnswered(item.id).catch(() => undefined);
        return answer;
      } catch (e) {
        if (droppedConnection(e) || e instanceof NoAnswer) {
          await (held ? offline.engine.formUnanswered(item.id) : queue(true));
          return kept();
        }
        // A refusal the form shows as today: nothing of it stays on the phone.
        if (held) await offline.engine.formAnswered(item.id).catch(() => undefined);
        throw e;
      }
    },
    [offline, branchName, replaced],
  );
  // Fix opens no form of this name until it ends.
  const save = useCallback(<T,>(spec: FormEntry, online: () => Promise<T>): Promise<T | Kept> => {
    const name = spec.fix?.draftName;
    return name === undefined ? send(spec, online) : whileSaved(name, send(spec, online));
  }, [send]);
  const another = useCallback(() => setKept(null), []);
  const showKept = useCallback((item: OutboxItem) => {
    last.current = { name: item.entry?.fix?.draftName, key: item.key };
    setKept(item);
  }, []);
  return { offlineMode: offline !== null && !online, save, kept, another, showKept, replaced };
}

/** A record added in the shared add sheet: the server's answer, or the record kept on the phone under its temporary id. */
export type RecordAdded<T> = { row: T; kept: null } | { row: NewRecord; kept: OutboxItem };

/**
 * Issue #1055, last slice (ADR-153): the add of a category, unit, beneficiary or party, supplier or customer in the shared add
 * sheet, on a screen whose routes name it by a temporary id. Each add gets a new temporary id (`client_ref`), sent online too,
 * so a lost answer sent again from the outbox makes the record once. Offline, or when the network drops with no answer, the
 * record is kept on the phone and answered as its picker shows it, under its temporary id, so it is chosen at once; what is
 * saved with it names that id and is sent after it. `ref`: the id it was already sent under, for one whose answer was lost (issue #1756).
 */
export function useRecordAdd(kind: EntryKind) {
  const entries = useEntrySave();
  const branch = useOptionalStaff()?.branch ?? '';
  return useCallback(
    async <T,>(spec: { body: Record<string, unknown>; shown: Omit<NewRecord, 'id'>; title?: string; ref?: string }, send: (clientRef: string) => Promise<T>): Promise<RecordAdded<T>> => {
      const clientRef = spec.ref ?? newIdempotencyKey();
      const newRecord: NewRecord = { ...spec.shown, id: clientRef };
      const answer = await entries.save(
        { kind, body: { ...spec.body, client_ref: clientRef }, key: clientRef, branchId: branch, detail: spec.shown.name, newRecord, ...(spec.title ? { title: spec.title } : {}) },
        () => send(clientRef),
      );
      return isKept(answer) ? { row: newRecord, kept: answer.kept } : { row: answer, kept: null };
    },
    [entries, kind, branch],
  );
}

export const CLOCK_WRONG_WORDS = 'The date or time on this phone is wrong. Set it right in the settings of the phone before you save.';
/** Said offline, where the phone's own clock dates what is saved: with a wrong one the server may refuse it (issue #1842). */
export function ClockWrong() {
  return useByClock(() => phoneClockWrong(lastOnline())) ? <span data-testid="phone-clock-wrong"> {CLOCK_WRONG_WORDS}</span> : null;
}

/** The note at the top of a form while offline. */
export function OfflineFormNote({ what }: { what: string }) {
  return (
    <p role="status" className="alert alert-warning" data-testid="offline-form-note">
      <strong>{useCutOffWords()}</strong> This {what} is kept on this phone and {useSentWhenWords()}<ClockWrong />
    </p>
  );
}

/**
 * Issue #1055, final slice (ADR-154): what stays online (a void, a correction, a sale edit, a write-off, an approval, a user or
 * role change) said where the person would start it, before anything is typed: "Deleting a sale needs the internet. It is not
 * kept on this phone."
 */
export function needsInternetWords(what: string): string {
  return `${what} needs the internet. It is not kept on this phone. Connect, then do it here.`;
}

/** The note at the top of a screen that only works online, shown while offline (ADR-154). */
export function NeedsInternet({ what }: { what: string }) {
  return useOnline() ? null : <NeedsInternetNote what={what} />;
}

/** Drawn only offline, so its opening words count as a note of the page only while they are seen (ADR-261 decision 8). */
function NeedsInternetNote({ what }: { what: string }) {
  const words = useCutOffWords();
  return (
    <p role="status" className="alert alert-warning" data-testid="needs-internet">
      <strong>{words}</strong> <Reach>{needsInternetWords(what)}</Reach>
    </p>
  );
}

/**
 * The button that starts something that stays online (ADR-154): online, the button itself; offline, in its place, a line saying
 * it needs the internet, so nothing is started and then lost.
 */
export function OnlineOnly({ what, children, quiet = false }: { what: string; children: ReactNode; quiet?: boolean }) {
  const online = useOnline();
  if (online) return <>{children}</>;
  // `quiet`: the screen already says it at the top (NeedsInternet), so the button just goes (review of #1059, round 3).
  return quiet ? null : <p className="hint" data-testid="online-only"><Reach>{needsInternetWords(what)}</Reach></p>;
}

/** The note on a form that changes a saved entry (PR #832), which needs the internet. */
export function EditNeedsInternet() {
  return (
    <p role="alert" className="alert alert-warning" data-testid="edit-needs-internet">
      <Reach>You are offline. Changing a saved entry needs the internet. Your change is not kept on this phone.</Reach>
    </p>
  );
}

/** Tells the page around a form while "Saved on this phone" stands in its place, so the page never takes it away before Done is pressed. */
export function useKeptShown(shown: boolean, tell?: (shown: boolean) => void): void {
  // Before anything else is drawn: the network may come back in the same moment.
  useLayoutEffect(() => {
    if (!shown || !tell) return undefined;
    tell(true);
    return () => tell(false);
  }, [shown, tell]);
}

/** Kept payments that were sent after the figures on screen were read: said until those are read again, so the money never looks lost. */
export function SentNotRead({ minor }: { minor: number }) {
  return <p className="hint" data-testid="payment-sent"><Amounts>{money(minor)}</Amounts> that was saved on this phone is sent. What is owed is being loaded again.</p>;
}

/** In place of a form whose entry was kept on the phone: what was kept, its state as it changes, and a new entry. */
export function KeptOnPhone({ item, onNew, onFix = onNew, newLabel = 'Record another', onDone, note }: { item: OutboxItem; onNew: () => void; /** Shows the form again for Fix, where `onNew` does more, such as leaving the page (issue #1844). */ onFix?: () => void; newLabel?: string; onDone?: () => void; /** What did not go with the entry, such as its photo (issue #1739): it stays here after the toast has gone. */ note?: string | null }) {
  const outbox = useOutbox();
  const now = outbox.items.find((i) => i.id === item.id) ?? item;
  const settled = outbox.settled?.[item.id];
  return (
    <section aria-label="Saved on this phone" data-testid="kept-on-phone">
      <h2>{settled ? 'Not on this phone any more' : now.state === 'sent' ? 'Sent' : 'Saved on this phone'}</h2>
      <p>
        {now.entry?.words}
        <Amounts>{now.totalMinor > 0 ? `, ${money(now.totalMinor)}` : ''}</Amounts>
      </p>
      {settled ? <p role="status">{outbox.discardedHere?.includes(item.id) ? DISCARDED_WORDS : SETTLED_WORDS[settled]}</p> : <EntryState item={now} onFixed={onFix} inPlace />}
      {!settled && outbox.notSent === 'late' && outbox.notSentId === item.id && <p role="status">{LATE_WORDS}</p>}
      {note && !settled && now.state !== 'discarded' && <p className="alert alert-warning" data-testid="kept-photo-note">{note}</p>}
      {/* A form on its own page (issue #1142, review of #1143): Done goes back to the list and is the main button. */}
      {onDone ? (
        <div className="stack kept-next">
          <button type="button" className="rt-primary" onClick={onDone}>Done</button>
          <button type="button" onClick={onNew}>{newLabel}</button>
        </div>
      ) : (
        <div className="kept-next">
          <button type="button" className="rt-primary" onClick={onNew}>
            {newLabel}
          </button>
        </div>
      )}
    </section>
  );
}

export { isKept };
