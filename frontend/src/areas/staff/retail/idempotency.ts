import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { businessToday } from '../../../api/retail';
import { forgetKey, keyMayBeRecorded } from '../../../api/sent-keys';
import { businessNow, serverTimeNow } from '../../../api/server-time';
import { sentEarlierFrom, sentFromDraft, tabWork, type SentEarlier } from '../../../app/tab-work';
import { useByClock } from '../../../app/ui/useBusinessToday';
import { useUnsavedWork } from '../../../app/unsaved-work';

/** A fresh key for one attempt at a money-moving write (chapter 7 section 7.8). */
export function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Where a form's draft and its key are kept: in this tab, surviving a reload (#77), and beside it on the phone for the person's next tab (#1734). */
export interface DraftStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function tabStore(): DraftStore | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : tabWork;
  } catch {
    return null;
  }
}

/**
 * When a form was opened (issue #1842): by the clock of the phone, and, once the server's time was known, the business day that was. From then on nothing moves
 * that day, neither a midnight nor a clock.
 */
export interface Opened { at: number; day?: string }
const openedNow = (): Opened => ({ at: Date.now(), ...(serverTimeNow() === undefined ? {} : { day: businessToday() }) });
/** Settled while the clock of the phone ran ahead, before the server was heard again: no form was opened on a day that has not come. */
const tooLate = ({ day }: Opened): boolean => day !== undefined && serverTimeNow() !== undefined && day > businessToday();
/**
 * The business day a form was opened on. Until the server was heard it is the day on the phone; then the moment of opening is put right by as much as the phone
 * is wrong. Never later than now, as it would be where a clock that was ahead is right again.
 */
const openedOn = (o: Opened): string => (tooLate(o) ? businessToday() : o.day) ?? businessToday(new Date(Math.min(businessNow(o.at), businessNow())));
/** Today by the clock of the phone, right or wrong. */
const dayOfPhone = (): string => businessToday(new Date(Date.now()));
const settled = (o: Opened): Opened => ({ ...o, day: openedOn(o) });

/**
 * `sent`: the business day the key first went to the server; from then on its body must not change under it (#670). Of a form with a day that nobody need choose
 * (`useDayDraft`): `opened`; `sentFor`, the day it was for as it went; `askDay`, a day that came back from the phone and may not be the right one.
 * `fixes`: the refused entry that Fix is taking off the phone (issue #1824). It goes from the draft as soon as that is done. `lookFirst`: nobody knows what became of
 * that entry, so the form asks to look for it before it is saved.
 */
interface Saved<T> { key: string; draft: T; sent?: string; opened?: Opened; sentFor?: string; askDay?: string; fixes?: string; lookFirst?: boolean }

/**
 * The drafts that Fix has kept in the tab while their entries are still being taken off the phone (issue #1815). Until that is done no form reads one, writes
 * over it or drops it, whichever page opens meanwhile: were the entry to stay after all, it would stand in the list and in a form at once. The draft itself
 * is in the tab all along, so an app that closes in between loses nothing. It says itself which entry it is of (`fixes`), so the next start holds it too, until
 * `useFinishFix` has done the rest (issue #1824).
 */
const leaving = new Set<string>();
export const holdDraft = (name: string): void => void leaving.add(name);
const DRAFT = 'retail-draft:';
function fixesOf(name: string, store: Pick<DraftStore, 'getItem'> | null): string | undefined {
  try {
    const raw = store?.getItem(DRAFT + name);
    // Most drafts have none, and a large one is read at every change of its form.
    return raw?.includes('"fixes"') ? (JSON.parse(raw) as Partial<Saved<unknown>>).fixes : undefined;
  } catch {
    return undefined;
  }
}
const isHeld = (name: string, store: DraftStore | null): boolean => leaving.has(name) || fixesOf(name, store) !== undefined;
/** The drafts of a Fix that an app that closed left halfway, each with the entry it is of. Not one that this tab is at work on. */
export function halfFixed(): { name: string; id: string }[] {
  try {
    return Object.keys(sessionStorage).filter((k) => k.startsWith(DRAFT)).map((k) => k.slice(DRAFT.length))
      .flatMap((name) => { const id = leaving.has(name) ? undefined : fixesOf(name, tabStore()); return id === undefined ? [] : [{ name, id }]; });
  } catch {
    return [];
  }
}
/** The draft is its form's from now on. */
function letGo(name: string, lookFirst: boolean): void {
  leaving.delete(name);
  const store = tabStore();
  if (fixesOf(name, store) === undefined) return;
  try {
    const { fixes: _, ...saved } = JSON.parse(store?.getItem(DRAFT + name) ?? '') as Saved<unknown>;
    store?.setItem(DRAFT + name, JSON.stringify({ ...saved, ...(lookFirst ? { lookFirst } : {}) }));
  } catch {
    // A shorter text fits where the longer one was.
  }
}
/**
 * The saves of the form under each draft name that have no answer yet (fifth review of #1818). Fix opens no form beside one: the end of the save would come to
 * a form that holds another entry by then, or to one that is gone. Kept for the app and not the form, so it holds when the page was left too.
 */
const saves = new Map<string, Set<Promise<void>>>();
export const beingSaved = (name: string): boolean => saves.has(name);
/** Counts `save` as one of the form under `name` until it ends, however it ends. Every request gives up by itself (`answerWithin`, WRITE_DEADLINE_MS). */
export function whileSaved<T>(name: string, save: Promise<T>): Promise<T> {
  const all = saves.get(name) ?? new Set();
  const over = () => {
    all.delete(ended);
    if (all.size === 0) saves.delete(name);
  };
  const ended: Promise<void> = save.then(over, over);
  saves.set(name, all.add(ended));
  return save;
}
/** For a save that began while Fix was at work: resolves once none is left, and the form has done what it does at the end of one. */
export async function savesEnded(name: string): Promise<void> {
  while (beingSaved(name)) {
    await Promise.all(saves.get(name) ?? []);
    await new Promise((done) => setTimeout(done, 0));
  }
}
const DRAFT_DROPPED = 'retail-draft-dropped';
/** The entry stays on the phone: its draft goes, and a form that opened meanwhile keeps what was typed in it as its own. */
export function dropHeldDraft(name: string): void {
  leaving.delete(name);
  removeDraft(tabStore(), name);
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(DRAFT_DROPPED, { detail: name }));
}

/** The saved draft and key under `name`, or a fresh key and `initial` when none is readable. */
export function loadDraft<T>(store: DraftStore | null, name: string, initial: T): Saved<T> {
  try {
    const raw = isHeld(name, store) ? null : store?.getItem(`retail-draft:${name}`);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<Saved<T>>;
      const known = typeof saved.key === 'string' && saved.key !== '';
      if (known && saved.draft !== undefined) {
        const { opened, sentFor, askDay, lookFirst } = saved;
        return {
          key: saved.key!, draft: saved.draft, ...(typeof saved.sent === 'string' && saved.sent !== '' ? { sent: saved.sent } : {}),
          ...(typeof opened?.at === 'number' ? { opened } : {}), ...(sentFor ? { sentFor } : {}), ...(askDay ? { askDay } : {}), ...(lookFirst ? { lookFirst } : {}),
        };
      }
    }
  } catch {
    // Unreadable or blocked storage: start a fresh form.
  }
  return { key: newIdempotencyKey(), draft: initial };
}

export function saveDraft<T>(store: DraftStore | null, name: string, saved: Saved<T>): void {
  if (isHeld(name, store)) return;
  try {
    store?.setItem(`retail-draft:${name}`, JSON.stringify(saved));
  } catch {
    // Full or blocked storage: the form still works, it just does not survive a reload.
  }
}

/** The event a form under `detail` (its draft name) hears when a draft was put back for it while it is open. */
export const DRAFT_RESTORED = 'retail-draft-restored';

/**
 * Puts a draft back under `name` with a fresh key, for a refused entry kept on the phone that its maker fixes (issue #812):
 * the form opens on it, or, already open, reads it again. The new key makes the fixed entry a new request.
 */
export function restoreDraft<T>(name: string, draft: T, store: DraftStore | null = tabStore()): boolean {
  if (keepForFix(name, draft, store) === null) return false;
  sayRestored(name);
  return true;
}

/** What Fix knows of the day in a draft besides the draft (issue #1842). */
export type FixDay = Pick<Saved<unknown>, 'opened' | 'askDay'>;
/**
 * The first half of {@link restoreDraft}: the new key, once the draft can be read back under it (issue #1741); null when it cannot. `fixes`: the entry that is
 * taken off the phone next. The draft is held until then, also by an app that closes in between (issue #1824).
 */
export function keepForFix<T>(name: string, draft: T, store: DraftStore | null = tabStore(), key = newIdempotencyKey(), day: FixDay = {}, fixes?: string): string | null {
  // A form with work in it is never written over (review of #839): the person finishes or clears it first.
  if (draftInProgress(name, store)) return null;
  // The draft last, with its mark in it: an app that closes at any moment never leaves one that a form reads and nobody knows is half of a Fix.
  markInProgress(store, name, true);
  saveDraft(store, name, { key, draft, ...day, ...(fixes === undefined ? {} : { fixes }) });
  if (fixes === undefined ? loadDraft<T | null>(store, name, null).key === key : fixesOf(name, store) === fixes) return key;
  markInProgress(store, name, false);
  return null;
}

/** The key of the draft kept under `name` in this tab; null when there is none. */
export function draftKey(name: string, store: DraftStore | null = tabStore()): string | null {
  const saved = loadDraft<unknown>(store, name, null);
  return saved.draft === null ? null : saved.key;
}

let lastRestored: string | null = null;
/** Fix put this draft back last, and it is still there: for a page that opens for it and does not show its form at once. */
export const wasRestored = (name: string): boolean => lastRestored === name && !isHeld(name, tabStore()) && draftInProgress(name);

/** The second half: the draft can be read, and a form under `name` that is open reads it. `lookFirst`: see {@link Saved}. */
export function sayRestored(name: string, lookFirst = false): void {
  letGo(name, lookFirst);
  lastRestored = name;
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(DRAFT_RESTORED, { detail: name }));
}

/**
 * Fix put the draft of a form back while the page of that form is open: `then` takes away what stands in the place of the form (the last one is saved, or
 * waits on the phone), or opens the form, which reads the draft as it opens. `mine`: the name of the draft, or a test of it for a page of many records.
 */
export function useWhenRestored(mine: string | undefined | ((name: string) => boolean), then: (name: string) => void): void {
  const latest = useRef({ mine, then });
  latest.current = { mine, then };
  useEffect(() => {
    const hear = (e: Event) => {
      const name = (e as CustomEvent<string>).detail;
      const { mine: which, then: act } = latest.current;
      // The same event says that a form is emptied (Send as it was): then there is no draft.
      if ((typeof which === 'function' ? which(name) : which === name) && draftInProgress(name)) act(name);
    };
    window.addEventListener(DRAFT_RESTORED, hear);
    return () => window.removeEventListener(DRAFT_RESTORED, hear);
  }, []);
}

/** How many forms of each name are on the screen. */
const openForms = new Map<string, number>();
/** A form of this name is on the screen: what Fix puts back is read there (issue #1844). */
export const formOpen = (name: string): boolean => (openForms.get(name) ?? 0) > 0;

/** The form that has each key, so the parts it draws with its key find what went from it earlier. */
const formOf = new Map<string, string>();
export const formNameOf = (key: string): string | undefined => formOf.get(key);
/** The draft under `name` came back to its form, and nobody knows what became of its entry (issue #1824). */
export const isToLookFirst = (name: string | undefined): boolean => name !== undefined && loadDraft<unknown>(tabStore(), name, null).lookFirst === true;
/** What went from the form of `key` more than 6 days ago with no answer (issue #1734). */
export const sentEarlierBy = (key: string): SentEarlier[] => (tabStore() === null ? [] : sentEarlierFrom(formOf.get(key) ?? ''));
/** The person has looked: nothing waits for its answer any more. What is typed in the form stays. */
export function forgetSentEarlier({ key, name }: SentEarlier): void {
  forgetKey(key);
  dropDraft(tabStore(), name);
}

/** The event a form hears when the key in `detail` is on the phone with another entry, so its own draft needs a new one. */
const KEY_SPENT = 'retail-key-spent';
export function spendKey(key: string): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(KEY_SPENT, { detail: key }));
}

/** The form under `name` holds a draft with changes in this tab (kept beside the draft, whose shape stays as it was), or a save with no answer. */
export function draftInProgress(name: string, store: DraftStore | null = tabStore()): boolean {
  try {
    return store?.getItem(`retail-draft-busy:${name}`) === '1' || (store === tabWork && sentFromDraft(name).length > 0);
  } catch {
    return false;
  }
}

/**
 * The draft after a change of the form: only what the person changed goes in. What the form filled in by itself (today, the shop in use,
 * the whole balance) stays out, so it is worked out again each time and never sent as if it had been chosen.
 */
export function withChoices<D extends object, F extends D>(draft: D, shown: F, next: F): D {
  const changed = (Object.keys(next) as (keyof F)[]).filter((k) => next[k] !== shown[k]);
  return { ...draft, ...Object.fromEntries(changed.map((k) => [k, next[k]])) };
}

function markInProgress(store: DraftStore | null, name: string, busy: boolean): void {
  if (isHeld(name, store)) return;
  try {
    if (busy) store?.setItem(`retail-draft-busy:${name}`, '1');
    else store?.removeItem(`retail-draft-busy:${name}`);
  } catch {
    // Blocked storage: Fix then cannot tell, and the form keeps its own draft in memory.
  }
}

/**
 * Issue #1055 (ADR-154): the draft put back under `name` by Fix of an entry kept on the phone, or null when there is none, for a
 * screen that keeps its work elsewhere (Count stock keeps its counts on the device). The screen drops it with `forgetDraft`
 * once it has taken it in, after mounting, so a second render of the same mount still reads it.
 */
export function restoredDraft<T>(name: string, store: DraftStore | null = tabStore()): T | null {
  return loadDraft<T | null>(store, name, null).draft;
}

export function forgetDraft(name: string, store: DraftStore | null = tabStore()): void {
  dropDraft(store, name);
}

export function dropDraft(store: DraftStore | null, name: string): void {
  if (!isHeld(name, store)) removeDraft(store, name);
}

function removeDraft(store: DraftStore | null, name: string): void {
  try {
    store?.removeItem(`retail-draft:${name}`);
    store?.removeItem(`retail-draft-busy:${name}`);
  } catch {
    // Nothing to do.
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(DRAFT_GONE, { detail: name }));
}

/** The event after a draft was dropped, for what stands in the place of a form that closed. */
export const DRAFT_GONE = 'retail-draft-gone';

/**
 * A money-moving form's draft and its one `Idempotency-Key`, kept together in this tab's
 * sessionStorage under `name` until `finish` is called (after the server answered with success, or
 * when the user abandons the draft). A reload, or a retry after a lost answer, restores both, so the
 * same entry posts once. `discard` drops the draft and starts a fresh one with a fresh key. Mount a
 * new form (a new `key` prop) for the next record. A draft other than `initial` is unsaved work (#576): the app does not update
 * itself under it until it is finished, discarded or the form closes. A change after `finish` (a form kept on screen for the next
 * record) starts the next record: a fresh key, kept in the tab again and unsaved work again. `restore`, when given, mends a
 * draft read back from the tab before the form shows it (a date from an earlier day, #670), but only one whose key was never
 * sent: the form calls `sending` as it posts, and a retry of a sent key keeps the body it went with. `mended` says restore
 * changed the draft, until the form calls `unmend` (the person changed what was mended, #672); `sent` says the key went to the
 * server; `sentBefore` is the day a restored draft was sent, when that was an earlier business day; `sentDraft` is a restored draft
 * as it was when its key had already been sent. `finish` and `discard` clear `mended`, `sentBefore` and `sentDraft`, so none of
 * them stays on a fresh blank form (#674).
 */
export function usePersistedDraft<T>(
  named: string,
  initial: T,
  restore?: (saved: T) => T,
  /** The form remembers when it was opened (`useDayDraft`), and this opens what was kept: `stored`, or a fresh one; `busy`, with something typed or sent. */
  dated?: (saved: Saved<T>, is: { stored: boolean; busy: boolean }) => Saved<T> & { mended?: boolean },
): {
  key: string; draft: T; setDraft: Dispatch<SetStateAction<T>>; finish: () => void; discard: () => void; /** `day`: the one it goes for. What the server refused for certain went nowhere, so it may go for another. */ sending: (day?: string) => void;
  /**
   * Hands what is typed here to the form under another name, as `next`, with its key: the person chose another record in the form, and
   * each record has a draft of its own (ADR-239). What that form already holds is never written over: then both stay where they are. What
   * may be recorded already (api/sent-keys.ts) stays with the record it went for, and the other form starts with nothing of it; what the
   * server refused for certain goes along.
   */
  handTo: (other: string, next: T) => void;
  /**
   * Changes the draft after a save was refused, also when the person has left the form since: then the draft kept in the tab is changed, or
   * what the form filled in as it was sent would come back later as if it had been typed (issue #1576).
   */
  putBack: (next: (draft: T) => T) => void;
  mended: boolean; unmend: () => void; sent: boolean; /** The day `sending` was given. */ sentFor?: string; opened?: Opened; askDay?: string; /** The server's time is known: the day of opening is settled. */ settle: () => void; sentBefore: string | null; sentDraft: T | null;
  /** The draft's name, so an entry kept on the phone can put its draft back here to be fixed (issue #812). */
  name: string;
} {
  // The name the form opened with, whatever it is given later: a form on the screen holds one record's draft and key, and never writes them
  // under another's (review of #1567). Another record needs a new form, by its `key`.
  const [name] = useState(named);
  const store = useRef(tabStore()).current;
  const blank = useRef(initial).current;
  const isDated = dated !== undefined;
  const [start] = useState(() => {
    const was = loadDraft(store, name, blank);
    const { mended = false, ...s } = dated ? dated(was, { stored: was.draft !== blank, busy: draftInProgress(name, store) }) : { ...was };
    const draft = restore && !s.sent ? restore(s.draft) : s.draft;
    return { saved: { ...s, draft }, mended: mended || draft !== s.draft, sentBefore: s.sent && s.sent < businessToday() ? s.sent : null };
  });
  const [saved, setSaved] = useState<Saved<T>>(start.saved);
  const [mended, setMended] = useState(start.mended);
  const unmend = useCallback(() => setMended(false), []);
  // Cleared with `mended` once the record is finished or discarded, so neither hint stays on the next, blank form (#674).
  const [sentBefore, setSentBefore] = useState(start.sentBefore);
  // Only a draft whose key had already gone when it was restored: a key sent from this form went with a date no later than today.
  const [sentDraft, setSentDraft] = useState<T | null>(start.saved.sent ? start.saved.draft : null);
  formOf.set(saved.key, name);
  const current = useRef(saved);
  current.current = saved;
  useEffect(() => {
    openForms.set(name, (openForms.get(name) ?? 0) + 1);
    return () => void openForms.set(name, (openForms.get(name) ?? 1) - 1);
  }, [name]);
  const done = useRef(false);
  const [finished, setFinished] = useState(false);
  const changed = useMemo(() => JSON.stringify(saved.draft) !== JSON.stringify(blank), [saved.draft, blank]);
  useUnsavedWork(changed && !finished, saved.draft);
  useEffect(() => {
    if (!done.current) saveDraft(store, name, saved);
    markInProgress(store, name, changed && !done.current);
  }, [store, name, saved, changed]);
  // A refused entry kept on the phone, put back for fixing while this form is open (issue #812): read it again.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const hear = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== name) return;
      const back = loadDraft(store, name, blank);
      done.current = false;
      setFinished(false);
      setMended(false);
      setSentBefore(null);
      setSentDraft(null);
      setSaved({ key: back.key, draft: back.draft, ...(isDated ? { opened: back.opened ?? openedNow() } : {}), ...(back.askDay ? { askDay: back.askDay } : {}), ...(back.lookFirst ? { lookFirst: true } : {}) });
    };
    window.addEventListener(DRAFT_RESTORED, hear);
    return () => window.removeEventListener(DRAFT_RESTORED, hear);
  }, [store, name, blank, isDated]);
  // What was typed here while Fix held the name was not kept in the tab; it is now.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const hear = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== name || done.current) return;
      saveDraft(store, name, current.current);
      markInProgress(store, name, JSON.stringify(current.current.draft) !== JSON.stringify(blank));
    };
    window.addEventListener(DRAFT_DROPPED, hear);
    return () => window.removeEventListener(DRAFT_DROPPED, hear);
  }, [store, name, blank]);
  // Another entry went on the phone under this key: what is typed here goes on under a new one.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const hear = (e: Event) => {
      if ((e as CustomEvent<string>).detail === current.current.key) setSaved(({ sent: _sent, sentFor: _for, ...s }) => ({ ...s, key: newIdempotencyKey() }));
    };
    window.addEventListener(KEY_SPENT, hear);
    return () => window.removeEventListener(KEY_SPENT, hear);
  }, []);
  const latest = useRef(saved.draft);
  latest.current = saved.draft;
  // The draft as it was finished, so a change that leaves it as it was starts nothing new.
  const finishedAs = useRef<string | null>(null);
  const setDraft = useCallback<Dispatch<SetStateAction<T>>>((next) => {
    if (done.current) {
      const value = typeof next === 'function' ? (next as (d: T) => T)(latest.current) : next;
      if (JSON.stringify(value) === finishedAs.current) return;
      // The finished record's key is spent: the next record on the same form gets its own.
      done.current = false;
      setFinished(false);
      setSaved({ key: newIdempotencyKey(), draft: value, ...(isDated ? { opened: openedNow() } : {}) });
      return;
    }
    setSaved((s) => ({ ...s, draft: typeof next === 'function' ? (next as (d: T) => T)(s.draft) : next }));
  }, [isDated]);
  const settle = useCallback(() => setSaved((s) => (s.opened ? { ...s, opened: settled(s.opened) } : s)), []);
  const sending = useCallback((day?: string) => {
    if (done.current || (current.current.sent && (day === undefined || keyMayBeRecorded(current.current.key)))) return;
    const sent = { ...current.current, sent: businessToday(), ...(day === undefined ? {} : { sentFor: day }) };
    // Kept now, not on the next effect: the request goes out before React renders again.
    saveDraft(store, name, sent);
    setSaved(sent);
  }, [store, name]);
  const handTo = useCallback((other: string, next: T) => {
    const { key, opened, askDay, lookFirst } = current.current;
    if (keyMayBeRecorded(key) || draftInProgress(other, store)) return;
    // It is the same entry still, for the day it was opened on here (third review of #1843).
    saveDraft(store, other, { key, draft: next, ...(opened ? { opened } : {}), ...(askDay ? { askDay } : {}), ...(lookFirst ? { lookFirst } : {}) });
    markInProgress(store, other, true);
    done.current = true;
    finishedAs.current = JSON.stringify(latest.current);
    dropDraft(store, name);
  }, [store, name]);
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  const putBack = useCallback((next: (d: T) => T) => {
    if (here.current) return setDraft(next);
    const left = loadDraft<T | null>(store, name, null);
    if (left.key !== current.current.key || left.draft === null) return;
    const draft = next(left.draft);
    saveDraft(store, name, { ...left, draft });
    markInProgress(store, name, JSON.stringify(draft) !== JSON.stringify(blank));
    // The form may have been opened again before the refusal came.
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(DRAFT_RESTORED, { detail: name }));
  }, [store, name, blank, setDraft]);
  const finish = useCallback(() => {
    done.current = true;
    finishedAs.current = JSON.stringify(latest.current);
    setFinished(true);
    setMended(false);
    setSentBefore(null);
    setSentDraft(null);
    dropDraft(store, name);
  }, [store, name]);
  const discard = useCallback(() => {
    // The person gave it up, after a question where it may be recorded: nothing waits for its answer any more.
    [current.current.key, ...sentFromDraft(name)].forEach(forgetKey);
    done.current = false;
    setFinished(false);
    setMended(false);
    setSentBefore(null);
    setSentDraft(null);
    dropDraft(store, name);
    setSaved({ key: newIdempotencyKey(), draft: blank, ...(isDated ? { opened: openedNow() } : {}) });
  }, [store, name, blank, isDated]);
  return {
    key: saved.key, draft: saved.draft, setDraft, finish, discard, sending, handTo, putBack, mended, unmend, sent: saved.sent !== undefined, sentFor: saved.sentFor, opened: saved.opened, askDay: saved.askDay, settle, sentBefore,
    sentDraft, name,
  };
}

/** Draws again when the day of opening is put right, and settles it once the server's time is known, or known better. */
function useOpenedOn(opened: Opened, settle: () => void): string {
  const known = useByClock(() => serverTimeNow() !== undefined);
  const late = useByClock(() => tooLate(opened));
  const open = known && (opened.day === undefined || late);
  useEffect(() => {
    if (open) settle();
  }, [open, settle]);
  return useByClock(() => openedOn(opened));
}

/** The business day that what is on the screen was opened on, for a form that keeps no draft. */
export function useOpeningDay(): string {
  const [opened, setOpened] = useState(openedNow);
  const settle = useCallback(() => setOpened(settled), []);
  return useOpenedOn(opened, settle);
}

/** It was opened on an earlier business day. Until the server was heard only the phone can say, and both moments are then by its clock. */
const ofEarlierDay = (o: Opened): boolean => openedOn(o) < businessToday() && (serverTimeNow() !== undefined || businessToday(new Date(o.at)) < dayOfPhone());

interface DayRule<T> {
  /** The day in the form of one opened on `day`, where that is another one: the last day of a quotation. */
  from?: (day: string) => string;
  /** What the draft keeps when the person took the day out, in a form that may go without one. Elsewhere that gives the day of opening back. */
  none?: string;
  /** A draft is opened again on a later business day with that day in it, chosen or not, and the form says so (`mended`): the lending forms (issue #670). */
  daily?: (draft: T & { startedOn?: string }, field: keyof T, today: string) => T;
}

/**
 * The draft of a form with a date (issue #1842). One rule for all of them: `field` of the draft holds a day only when the person chose it. A day nobody chose
 * is empty there, and is the business day the form was opened on, by the time of the server, also when that is heard later. Only that moves it, never a normal
 * midnight: what was opened in the evening is of the evening, and then the form shows Yesterday. Once sent, and for as long as it may be recorded, it is the
 * day it went for, since one key is one entry; for that the form calls `sending` as it saves.
 *
 * `initial` has the day empty, unless the form opens on a record that has one (an edit).
 */
export function useDayDraft<F extends string, T extends Record<F, string>>(named: string, field: F, initial: T, restore?: (saved: T) => T, { from = (day) => day, none, daily }: DayRule<T> = {}) {
  const as = (draft: T, day: string): T => ({ ...draft, [field]: day });
  /**
   * A draft of the version before, which kept the day a form was opened on as if it had been chosen. Where that is the day such a form has today on this phone,
   * it was so too as the draft was kept, since no cash form takes a later day: nobody chose it. Of any other day nobody can tell, so it stays and the form asks
   * to look at it. The lending forms kept the day they were started on (`startedOn`), so there it is known.
   */
  const unmarked = (s: Saved<T>): Saved<T> & { mended?: boolean } => {
    const day = s.draft[field];
    if (initial[field] !== '') return s;
    if (daily) {
      const { startedOn, ...typed } = s.draft as T & { startedOn?: string };
      const today = startedOn === dayOfPhone() ? startedOn : businessToday();
      const again = daily(s.draft, field, today);
      if (again !== s.draft) return { ...s, draft: again, mended: true };
      return day === today ? { ...s, draft: as(typed as unknown as T, '') } : s;
    }
    if (!day) return none === undefined ? s : { ...s, draft: as(s.draft, none) };
    return day === from(dayOfPhone()) ? { ...s, draft: as(s.draft, '') } : { ...s, askDay: day };
  };
  const held = usePersistedDraft<T>(named, initial, (kept) => {
    const saved = restore ? restore(kept) : kept;
    // An older version kept the day the form was opened on. In a form only looked at nobody chose it; of any other, `unmarked`.
    const untouched = initial[field] === '' && saved[field] !== '' && !draftInProgress(named) && JSON.stringify(as(saved, '')) === JSON.stringify(initial);
    return untouched ? as(saved, '') : saved;
  }, (was, { stored, busy }) => {
    const sent = keyMayBeRecorded(was.key) || (daily !== undefined && was.sent !== undefined);
    if (!was.opened && stored && (busy || daily)) {
      const s = sent ? was : unmarked(was);
      // With `startedOn` in it a lending draft goes on as it was kept.
      return daily && s.draft[field] !== '' ? s : { ...s, opened: openedNow() };
    }
    // A form that was only looked at is opened anew; one with something typed in it is the same form still.
    if (!busy || !was.opened) return { ...was, opened: openedNow() };
    return daily && !sent && ofEarlierDay(was.opened) ? { ...was, draft: as(was.draft, ''), opened: openedNow(), mended: true } : was;
  });
  const { draft, setDraft, key, sentFor, askDay, mended } = held;
  const [late, setLate] = useState(openedNow);
  const opened = held.opened ?? late;
  const settle = useCallback(() => setLate(settled), []);
  const openingDay = useOpenedOn(opened, held.opened ? held.settle : settle);
  const went = sentFor && keyMayBeRecorded(key) ? sentFor : undefined;
  /** The day in the draft that the person chose. One put on today as the draft was opened again is nobody's. */
  const chosen = daily && mended ? '' : draft[field];
  const shown = (opening: () => string): string => ((d) => (d === none ? '' : d))(chosen || (went ?? from(opening())));
  const day = shown(() => openingDay);
  const filled = (form: T): T => (form[field] && form[field] !== none && !(daily && mended) ? form : as(form, day));
  return {
    ...held,
    sending: () => {
      // Sent by the version before: its body stays as it went.
      if (daily && held.sent && !sentFor) return;
      held.sending(day || none);
      // What goes is what the draft keeps, for a later day.
      if (daily && mended && draft[field]) setDraft((d) => as(d, day));
    },
    /** The day the form is for, chosen or not. */
    day,
    /** The same at the moment of the call, also once the form is gone. */
    dayNow: (): string => shown(() => openedOn(opened)),
    /** The day that a draft opened again with its key already sent went with. */
    sentDay: held.sentDraft ? held.sentDraft[field] || sentFor : undefined,
    /** The day in the form came back from the phone, and nobody knows whether it was chosen: the form asks to look at it. */
    askDay: askDay !== undefined && draft[field] === askDay,
    /** A form with its day filled in, to show it or to send it. */
    filled,
    /** What an entry on the phone keeps of the form, for Fix: whether somebody chose the day is not to be seen in the day itself. */
    forFix: (form: T) => ({ draft: filled(form), dayChosen: form[field] !== '' }),
    /** The day picked in the date box. */
    chooseDay: (value: string) => {
      setDraft((d) => as(d, value || (none ?? '')));
      held.unmend();
    },
    /** Keeps the whole form as it was shown and changed, its day only when that was chosen. */
    keep: (next: T) => setDraft((d) => (next[field] === day ? as(next, d[field]) : next)),
  };
}
