import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { draftKey, forgetDraft, formNameOf, isToLookFirst, sayRestored } from '../areas/staff/retail/idempotency';
import { businessToday, daysBefore, showDayMonth } from '../api/business-day';
import { whatItIs } from '../areas/staff/retail/entry-nouns';
import { Amounts } from '../components/Amounts';
import { formDay } from './entries';
import { useOffline, useOnline, useOutbox, type Offline } from './offline-context';
import { beingChanged, changedBy, refusedForItsTime, type OutboxItem } from './outbox';
import type { SyncSnapshot } from './sync-engine';

// Issue #1741: an entry that waits on the phone and is being changed in its form. It stays in the outbox as it was, so it is as safe as while it waited,
// and is not sent until the form is saved. The form knows it by its own Idempotency-Key.

/** The entry that the form with `key` is changing; undefined for a form that makes a new one. */
export const useChanging = (key: string): OutboxItem | undefined => ((i) => (i && beingChanged(i) ? i : undefined))(changedBy(useOutbox().items, key));

/** The day of that entry, which its form keeps without asking why; undefined for a new entry, and for one refused for its time, which is saved as a new one (issue #1829). */
export const useOwnDay = (key: string): string | undefined => ((i) => (i && !refusedForItsTime(i) ? formDay(i.entry?.fix?.draft) : undefined))(useChanging(key));

/** The outbox without what the forms with `keys` are changing: an amount being put right does not count against itself. */
export const withoutOwn = (outbox: SyncSnapshot, ...keys: (string | null | undefined)[]): SyncSnapshot =>
  outbox.items.some(beingChanged) ? { ...outbox, items: outbox.items.filter((i) => !(beingChanged(i) && keys.some((k) => k && i.fixing?.includes(k)))) } : outbox;

/** The form of `item` in this tab holds the change of it. */
export const formHas = (item: OutboxItem): boolean => {
  const name = item.entry?.fix?.draftName;
  const key = name === undefined ? null : draftKey(name);
  return key !== null && beingChanged(item) && item.fixing?.includes(key) === true;
};

/** Empties the form of `item` in this tab when it holds the change of it, also while it is open: that change is not saved any more. */
export function emptyForm(item: OutboxItem): void {
  const name = item.entry?.fix?.draftName;
  if (name === undefined || !formHas(item)) return;
  forgetDraft(name);
  sayRestored(name);
}

/** The event a form hears when the change in it was left: the entry, as the phone has it. */
const LEFT_AS_IT_WAS = 'retail-left-as-it-was';
/**
 * For a payment (issue #1824): the change in the form under `name` was left, in the form or in the list. What stands there then is the payment as it was, and
 * never a fresh form, which looks like a last step and takes a second payment.
 */
export function useWhenLeft(name: string, then: (item: OutboxItem) => void): void {
  const latest = useRef(then);
  latest.current = then;
  useEffect(() => {
    const hear = (e: Event) => {
      const item = (e as CustomEvent<OutboxItem>).detail;
      if (item.entry?.fix?.draftName === name) latest.current(item);
    };
    window.addEventListener(LEFT_AS_IT_WAS, hear);
    return () => window.removeEventListener(LEFT_AS_IT_WAS, hear);
  }, [name]);
}

/** Leaves an entry as it was, and sends it when its turn comes. False when that could not be done. */
export async function leaveAsItWas(offline: Offline, item: OutboxItem, online: boolean): Promise<boolean> {
  const inForm = formHas(item);
  const left = await offline.engine.leaveAsItWas(item.id);
  if (!left) return false;
  emptyForm(item);
  if (inForm) window.dispatchEvent(new CustomEvent(LEFT_AS_IT_WAS, { detail: { ...item, fixing: undefined } }));
  if (online && item.state !== 'failed') void offline.engine.sync();
  return true;
}

export const BEING_CHANGED_WORDS = 'You are changing this entry. It is not sent until you save the change.';
export const LEAVE_IT = 'Send as it was';
/** A refused payment stays refused (issue #1829): it is sent again only by Send again. */
export const leaveWords = (item: OutboxItem): string => (item.state === 'failed' ? 'Leave as it was' : LEAVE_IT);

/**
 * For a payment that waits on the phone and is being changed (issue #1815): saved again it is dated today when `todayOnly`, and not the day the money was
 * taken. Sent as it was, the server keeps that day when the entry was made on it and it is one day back, or older for someone who may enter earlier days
 * (`mayBackdate`; ADR-152 decision 2), and refuses it otherwise. Undefined when the day stays.
 */
export function newDayWords(changing: OutboxItem | undefined, todayOnly: boolean, today: string, mayBackdate: boolean): string | undefined {
  const first = changing?.entry?.body.paid_on;
  if (!todayOnly || typeof first !== 'string' || first === today) return undefined;
  if (changing?.state === 'failed') return `The money was taken on ${showDayMonth(first)}. If you save the change, the payment is dated today.`;
  const madeThen = businessToday(new Date(changing?.occurredAt ?? '')) === first;
  const stays = madeThen && (mayBackdate || first === daysBefore(today, 1));
  return `The money was taken on ${showDayMonth(first)}. If you save the change, the payment is dated today. ${
    !stays ? `${LEAVE_IT} would be refused, because that day cannot be kept.`
      : `To keep the first day, tap ${LEAVE_IT}.${mayBackdate ? '' : ' It must be sent today: tomorrow that day is too far back.'}`}`;
}

/**
 * For a payment that the server refused for when it was made (issue #1829): the changed one is an entry of now. `day`: the day its form gives it, also where the form shows
 * none. Undefined for any other change, which keeps the time of the first one.
 */
export function newTimeWords(changing: OutboxItem | undefined, day: string, today: string): string | undefined {
  if (!changing || !refusedForItsTime(changing)) return undefined;
  return day === today ? 'It will be saved as an entry of today.' : `It will be dated ${showDayMonth(day)}. Check the date before you save it.`;
}

/** What a form says whose entry left the phone in the middle of Fix, when nobody knows what became of it (issue #1824). `shown`: for a form that keeps no draft under its key. */
export function LookFirst({ formKey, shown = isToLookFirst(formNameOf(formKey)) }: { formKey: string; shown?: boolean }) {
  return shown ? <p role="status" className="alert alert-warning">The app closed while you were fixing this. Check the list before you save it: it may be recorded already.</p> : null;
}

/** At the top of a form that changes a waiting entry: which one, that it waits for Save, and the way to leave it. `onLeft`: for a form that keeps no draft; `note`: what else the change does. */
export function BeingChanged({ formKey, onLeft, note }: { formKey: string; onLeft?: () => void; note?: ReactNode }) {
  const offline = useOffline();
  const online = useOnline();
  const item = useChanging(formKey);
  const [failed, setFailed] = useState(false);
  const leave = useCallback(async () => {
    if (!offline || !item) return;
    const left = await leaveAsItWas(offline, item, online).catch(() => false);
    setFailed(!left);
    if (left) onLeft?.();
  }, [offline, item, online, onLeft]);
  if (!item) return null;
  return (
    <div className="alert alert-info stack entry-note" data-testid="being-changed">
      <p role="status">You are changing <Amounts>{whatItIs(item).replace(/^An? /, (a) => a.toLowerCase())}</Amounts> that {item.state === 'failed' ? 'was not recorded' : 'waits on this phone'}. It is not sent until you save the change.</p>
      {note && <p>{note}</p>}
      {failed && <p role="alert">This could not be done. Try again.</p>}
      <button type="button" onClick={() => void leave()}>{leaveWords(item)}</button>
    </div>
  );
}
