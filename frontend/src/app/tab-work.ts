import { useEffect, useState } from 'react';
import { serverNow, serverTimeInDoubt } from '../api/server-time';

// What a tab holds that a closed app would lose (issue #1734, ADR-251): the drafts of the money forms, their keys, and what went out under
// a key with no certain answer. The tab works on sessionStorage as before. Beside it one record for each tab stands in localStorage, under
// the person it belongs to. A tab holds a browser lock as long as it lives; at the start a tab takes over what the same person's tabs left
// that are gone, one tab at a time, so a key is never in two tabs that live. Without locks or storage it is as before: this tab only.
// A browser shows another tab's change of localStorage late, also to a tab that got a lock after it (issue #1793). So the locks alone say who
// has an entry, and a record only says what is in it.

export const DRAFT = 'retail-draft:';
export const BUSY = 'retail-draft-busy:';
export const MARK = 'bms-key-sent:';
export const BODIES = 'bms-key-body:';
const WORK = [DRAFT, BUSY, MARK, BODIES];

/** This tab's name and its person, kept over a page load. */
const TAB = 'bms-tab';
const RECORD = 'bms-tab-work:';
const LOCK = 'bms-tab:';
/** Held by the tab that has the entry of this key, from when it took it over. */
const ENTRY = 'bms-tab-entry:';
const HANDOVER = 'bms-tabs-handover';
/** One value for each person, another after each sign-out: a tab that knows an older one still holds drafts from before it. */
const OUT = 'bms-tab-out:';
const NEVER = '--------';

/** A draft that was never sent goes after a day, as the kept forms do (ADR-137). */
export const DRAFT_FOR_MS = 24 * 60 * 60_000;
/** The server keeps a key for 7 days (SDD 7.8). A day before that a save is not sent again, and what was typed for it goes from the phone. */
export const KEY_GOOD_MS = 6 * 24 * 60 * 60_000;
/** Until then only the form, the key and the time are kept, to say that it was sent and is to be checked. */
export const SENT_FOR_MS = 30 * 24 * 60 * 60_000;
/** A page load gives its lock back at once. One still held after this is another tab's: this one is a copy (Duplicate tab). */
const OWN_LOCK_MS = 1_500;
/** The screens wait this long at most. Nothing is taken over later than that, under a form that is open. */
const SETTLE_MS = 3_000;

interface Item {
  name: string;
  key: string;
  /** The draft and its key as the form keeps them (idempotency.ts). */
  draft: string;
  busy: boolean;
  /** When the server was first heard with it here, as a draft or, once it was sent, as a save without an answer: by the server's clock. */
  at?: number;
  /** What went out from it with no certain answer: the key, its mark, and the bodies that went (api/sent-keys.ts). */
  sent?: { key: string; mark: string; bodies?: string }[];
}
interface TabRecord {
  items: Item[];
  /** Something went out from the tab with no certain answer. */
  open?: boolean;
  /** The phone had no room for all of it: closing the browser loses what is missing here. */
  unkept?: boolean;
}

const local = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};
const session = (): Storage | null => {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
};
const locks = (): LockManager | null => {
  const l = typeof navigator === 'undefined' ? undefined : navigator.locks;
  return l && typeof l.request === 'function' && typeof l.query === 'function' ? l : null;
};
const namesOf = (store: Storage | null): string[] => {
  try {
    return store ? Array.from({ length: store.length }, (_, i) => store.key(i) ?? '') : [];
  } catch {
    return [];
  }
};
const get = (store: Storage | null, key: string): string | null => {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
};
const drop = (store: Storage | null, key: string): void => {
  try {
    store?.removeItem(key);
  } catch {
    // Nothing to do.
  }
};
const put = (store: Storage | null, key: string, value: string): boolean => {
  try {
    store?.setItem(key, value);
    // Some take a write and keep nothing, without a word.
    return store !== null && store.getItem(key) === value;
  } catch {
    return false;
  }
};

/**
 * Marks that the tab's storage has no room for, or drops without a word: they last as long as the page. A page load would forget them, and the save could
 * then go again under a new key, so meanwhile nothing loads the page by itself (`marksOnlyHere`), and a button says first what may be lost.
 */
const onlyHere = new Map<string, string>();
export const marksOnlyHere = (): boolean => onlyHere.size > 0;
function putMark(key: string, value: string): void {
  if (put(session(), key, value)) onlyHere.delete(key);
  else onlyHere.set(key, value);
}
function dropMark(key: string): void {
  drop(session(), key);
  onlyHere.delete(key);
  // The note of an answered save holds nothing but its key.
  namesOf(session()).filter((n) => n.startsWith(`${DRAFT}${NOTE}${key.slice(MARK.length)}:`)).forEach((n) => drop(session(), n));
}
/** The older of two marks for one key: the server counts from the first time it went. */
const older = (a: string | null, b: string): string => (a !== null && Number(a) <= Number(b) ? a : b);
const markAt = (sent: string): string | null => onlyHere.get(MARK + sent) ?? get(session(), MARK + sent);

const recordKey = (person: string, id: string): string => `${RECORD}${person}|${id}`;
const tabOf = (name: string): string => name.slice(name.lastIndexOf('|') + 1);
const recordNames = (person?: string): string[] => namesOf(local()).filter((n) => n.startsWith(person === undefined ? RECORD : `${RECORD}${person}|`));
function readRecord(name: string): TabRecord | null {
  try {
    const read = JSON.parse(get(local(), name) ?? 'null') as TabRecord | null;
    return read && Array.isArray(read.items) ? read : null;
  } catch {
    return null;
  }
}
function writeRecord(name: string, record: TabRecord): boolean {
  if (record.items.length > 0 || record.open || record.unkept) return put(local(), name, JSON.stringify(record));
  drop(local(), name);
  return true;
}

/** This tab once its record is its own; null: as before, nothing is kept beyond the tab. */
let me: { id: string; person: string; out: string; release: () => void } | null = null;
/** Nothing of this tab is missing from its record. */
let allKept = false;
/** The record as last written, so a change of nothing writes nothing. */
let last: string | null = null;
/** `at` of each entry here. Sent, it counts anew. */
const since = new Map<string, number>();
const sinceOf = (i: Pick<Item, 'key' | 'sent'>): string => (i.sent ? MARK : '') + i.key;
function keepSince(i: Item): void {
  if (i.at !== undefined) since.set(sinceOf(i), i.at);
}
/** The time of the server, while it is known. */
export const serverTimeNow = (): number | undefined => (serverTimeInDoubt() ? undefined : (serverNow() ?? undefined));
/** Goes up when the person of this tab leaves it: an answer that comes later is not of the next one. */
let epoch = 0;
export const tabEpoch = (): number => epoch;
const leaving = new Set<() => void>();
/** `forget` runs when what this tab holds passes from one person to nobody. */
export function onTabLeft(forget: () => void): void {
  leaving.add(forget);
}
/** The tab names this page had for the people who left it. */
const left: string[] = [];

const keyOf = (draft: string): string | null => {
  try {
    const { key } = JSON.parse(draft) as { key?: unknown };
    return typeof key === 'string' && key !== '' ? key : null;
  } catch {
    return null;
  }
};

/** The marked keys of this tab. */
const marked = (): string[] => [...new Set([...namesOf(session()).filter((n) => n.startsWith(MARK)), ...onlyHere.keys()])].map((n) => n.slice(MARK.length));
/** Whether `sent` is a key of this draft: its own, one made from it (`pay-` and the key), or one it holds beside it (a list's). */
const isOf = (sent: string, key: string, draft: string): boolean => sent.endsWith(key) || draft.includes(JSON.stringify(sent));

/** What this tab holds that is worth keeping: a draft somebody typed in, and one whose save has no certain answer. */
function itemsHere(): Item[] {
  const store = session();
  const items: Item[] = [];
  const marks = marked();
  for (const name of namesOf(store).filter((n) => n.startsWith(DRAFT)).map((n) => n.slice(DRAFT.length))) {
    const draft = get(store, DRAFT + name) ?? '';
    const key = keyOf(draft);
    if (key === null) continue;
    const sent = marks.filter((k) => isOf(k, key, draft)).map((k) => {
      const bodies = get(store, BODIES + k);
      return { key: k, mark: markAt(k) ?? NO_TIME, ...(bodies === null ? {} : { bodies }) };
    });
    const busy = get(store, BUSY + name) === '1';
    if (sent.length === 0 && !busy) continue;
    const item: Item = { name, key, draft, busy, ...(sent.length === 0 ? {} : { sent }) };
    const at = since.get(sinceOf(item)) ?? serverTimeNow();
    if (at !== undefined) item.at = at;
    keepSince(item);
    items.push(item);
  }
  return items;
}

const outOf = (person: string): string => get(local(), OUT + person) ?? NEVER;
/** Names this tab in its own storage. `kept`: what it holds is in its record, so what is missing there later was taken over by another tab. */
interface Before { id: string; person: string; kept?: boolean; out?: string }
let kept = false;
/** Always as long, so a full storage takes it too. */
const nameTab = (id: string, person: string, out: string): boolean => put(session(), TAB, JSON.stringify({ id, person, kept: kept ? 1 : 0, out }));
function setKept(now: boolean): void {
  if (kept === now || !me) return;
  kept = now;
  nameTab(me.id, me.person, me.out);
}

/** Their person signed out in some tab since this one looked: what was only typed goes from here too. */
function dropAfterSignOut(person: string, out: string): string {
  const now = outOf(person);
  if (now !== out) itemsHere().filter((i) => !i.sent).forEach(takeAway);
  return now;
}

/** Marks from another copy of the same entry. That it was sent wins over a copy that does not know it, and the first time over a later one. */
function takeMarks(item: Item): void {
  for (const s of item.sent ?? []) {
    const own = markAt(s.key);
    if (older(own, s.mark) !== own) putMark(MARK + s.key, s.mark);
    if (s.bodies !== undefined && get(session(), BODIES + s.key) === null) put(session(), BODIES + s.key, s.bodies);
  }
}
/** The same, into the record `name` of another tab. False when it has no room there. */
function giveMarks(name: string, item: Item): boolean {
  const record = readRecord(name);
  if (!record || !item.sent) return record !== null;
  const items = record.items.map((i) => {
    if (i.key !== item.key) return i;
    const sent = [...(i.sent ?? [])];
    for (const s of item.sent ?? []) {
      const at = sent.findIndex((x) => x.key === s.key);
      if (at < 0) sent.push(s);
      else sent[at] = { ...s, ...sent[at], mark: older(sent[at]!.mark, s.mark) };
    }
    return { ...i, sent, at: i.sent ? i.at : item.at };
  });
  return writeRecord(name, { ...record, items, open: true });
}

/** Another tab wrote in this one's record: it gave marks of a key that both held. */
function hearOthers(name: string): void {
  if (last === null || get(local(), name) === last) return;
  last = null;
  const mine = new Set(itemsHere().map((i) => i.key));
  readRecord(name)?.items.filter((i) => mine.has(i.key)).forEach(takeMarks);
}

/** Writes this tab's record at once, before a request goes. With no room for all of it, what was sent comes first. */
function mirror(): void {
  if (!me) return;
  const name = recordKey(me.person, me.id);
  const out = dropAfterSignOut(me.person, me.out);
  if (out !== me.out) {
    me.out = out;
    nameTab(me.id, me.person, out);
  }
  hearOthers(name);
  const items = itemsHere();
  const open = marked().length > 0;
  const full: TabRecord = { items, ...(open ? { open } : {}) };
  const text = JSON.stringify(full);
  if (text === last) return;
  allKept = writeRecord(name, full);
  last = text;
  if (allKept) return setKept(true);
  // An older record must not stay in its place: it may miss that a key was sent since.
  setKept(false);
  drop(local(), name);
  last = null;
  if (writeRecord(name, { ...full, items: items.filter((i) => i.sent), unkept: true })) setKept(true);
  else writeRecord(name, { items: [], open, unkept: true });
}

/** This tab's storage for the drafts and the marks. It throws as sessionStorage does, but for a mark, which is never lost (`onlyHere`). */
export const tabWork = {
  getItem: (key: string): string | null => onlyHere.get(key) ?? sessionStorage.getItem(key),
  setItem(key: string, value: string): void {
    if (key.startsWith(MARK)) putMark(key, value);
    else {
      if (sessionStorage.getItem(key) === value) return;
      sessionStorage.setItem(key, value);
    }
    mirror();
    unclaimGone();
  },
  removeItem(key: string): void {
    if (key.startsWith(MARK)) dropMark(key);
    else {
      if (sessionStorage.getItem(key) === null) return;
      sessionStorage.removeItem(key);
    }
    mirror();
    unclaimGone();
  },
};

/** The entries this tab took, by key, each with what gives its lock back. No other tab takes one of them, whatever it still reads in a record. */
const claims = new Map<string, () => void>();
function unclaim(key: string): void {
  claims.get(key)?.();
  claims.delete(key);
}
/** Whether the entry of `key` is this tab's to have: false while another tab that lives has it, for `ms` at least or, without it, now. */
async function claim(l: LockManager, key: string, ms?: number): Promise<boolean> {
  if (claims.has(key)) return true;
  const release = await hold(l, ENTRY + key, ms);
  if (release) claims.set(key, release);
  return release !== null;
}
/** Entries are being claimed to be taken over, before they are here. */
let taking = false;
/** What is not in this tab, or no longer, is free for the others. */
function unclaimGone(): void {
  if (taking || claims.size === 0) return;
  const here = new Set(itemsHere().map((i) => i.key));
  [...claims.keys()].filter((key) => !here.has(key)).forEach(unclaim);
}

function clearHere(): void {
  const store = session();
  for (const name of namesOf(store).filter((n) => WORK.some((w) => n.startsWith(w)))) drop(store, name);
  onlyHere.clear();
  [...claims.keys()].forEach(unclaim);
}
/** Whether the tab has it now: with no room for the draft it is not taken over. */
function putHere(i: Item): boolean {
  const store = session();
  keepSince(i);
  // The marks first: a draft without its mark would look as if it had never been sent.
  for (const s of i.sent ?? []) {
    putMark(MARK + s.key, s.mark);
    if (s.bodies !== undefined) put(store, BODIES + s.key, s.bodies);
  }
  if (!put(store, DRAFT + i.name, i.draft) || (i.busy && !put(store, BUSY + i.name, '1'))) {
    takeAway(i);
    return false;
  }
  return true;
}
function takeAway(i: Item): void {
  const store = session();
  for (const name of [DRAFT + i.name, BUSY + i.name, ...(i.sent ?? []).map((s) => BODIES + s.key)]) drop(store, name);
  for (const s of i.sent ?? []) dropMark(MARK + s.key);
  unclaim(i.key);
}

/** A mark with no time of the server: how old it is cannot be known once its page is gone (api/sent-keys.ts). */
export const NO_TIME = '1';
/** The mark of a save whose content is gone from the phone: its time with a minus, so it counts as too old wherever it is read. */
export const isCleared = (mark: string | null): boolean => mark !== null && Number(mark) <= 0;

/**
 * What is left of a save after 6 days is a note beside its form, under a name of its own: the form is free for the next entry, which has a key of its own.
 * The name holds the key, so a form can have more than one.
 */
const NOTE = 'sent-earlier:';
const noteName = (key: string, form: string): string => `${NOTE}${key}:${form}`;
export interface SentEarlier { key: string; name: string; form: string }
/** The notes beside the form `form`, by the key each went under. */
export const sentEarlierFrom = (form: string): SentEarlier[] =>
  itemsHere().filter((i) => i.name === noteName(i.key, form)).flatMap((i) => (i.sent ?? []).map((s) => ({ key: s.key, name: i.name, form })));

/** Only that it was sent, from which form and when. Nothing that was typed. */
function onlyThatItWent(i: Item): Item {
  if (i.name.startsWith(NOTE)) return i;
  const own = (i.sent ?? []).filter((s) => s.key.endsWith(i.key));
  // A list goes under a key it holds beside its own; without its content that one is all there is.
  const sent = (own.length > 0 ? own : (i.sent ?? []).slice(0, 1)).map((s) => ({ key: s.key, mark: String(-Math.abs(Number(s.mark))) }));
  const key = own.length > 0 ? i.key : sent[0]!.key;
  return { name: noteName(key, i.name), key, draft: JSON.stringify({ key }), busy: false, at: i.at, sent };
}

/**
 * What may still be kept of `i`: a draft for a day; a save without an answer as it is for 6 days, then only that it went, until day 30; null for
 * nothing. Counted from when the server was first heard with it here. While the server is not heard nothing goes: no clock of the phone decides.
 */
function stillKept(i: Item): Item | null {
  const now = serverTimeNow();
  if (now === undefined) return i;
  const at = i.at ?? now;
  if (now - at >= (i.sent ? SENT_FOR_MS : DRAFT_FOR_MS)) return null;
  if (i.sent && now - at >= KEY_GOOD_MS) return onlyThatItWent({ ...i, at });
  return i.at === undefined ? { ...i, at } : i;
}

/**
 * Takes over what a tab of the same person left. Its lock and the hand-over's are held, and nothing in here waits. An entry this tab could not claim is
 * another open tab's: the record is then an old one, seen late, and it is not written again for that alone.
 */
function takeOver(name: string): void {
  const found = readRecord(name);
  if (!found) return drop(local(), name);
  const own = me && recordKey(me.person, me.id);
  const elsewhere = new Map(recordNames().filter((n) => n !== name).flatMap((n) => readRecord(n)?.items.map((i) => [i.key, n] as const) ?? []));
  const taken: Item[] = [];
  const stays: Item[] = [];
  let theirs = 0;
  for (const item of found.items.flatMap((i) => stillKept(i) ?? []).sort((a, b) => Number(b.sent !== undefined) - Number(a.sent !== undefined))) {
    // A tab that died in the middle of a hand-over left it in two records: the other one counts, with the marks of both.
    const other = elsewhere.get(item.key);
    if (other !== undefined) {
      if (other === own) takeMarks(item);
      else if (!giveMarks(other, item)) stays.push(item);
      continue;
    }
    if (!claims.has(item.key)) {
      theirs += 1;
      stays.push(item);
      continue;
    }
    // A form of this tab has work of its own under that name, which is never written over: the other waits for a later start.
    // Nor is one taken that this tab has no room for.
    if (itemsHere().some((i) => i.name === item.name) || !putHere(item)) stays.push(item);
    else taken.push(item);
  }
  if (theirs > 0 && theirs === found.items.length) return;
  const text = get(local(), name) ?? '';
  // Kept here first and only then taken away there, so a tab that dies in between loses nothing.
  mirror();
  if (!allKept && taken.length > 0) {
    // No room for both at once: the old one goes first.
    drop(local(), name);
    mirror();
    if (!allKept) {
      taken.forEach(takeAway);
      mirror();
      put(local(), name, text);
      return;
    }
  }
  if (!writeRecord(name, { items: stays })) drop(local(), name);
}

/**
 * The tab of `name` is open and holds an entry that this one holds too: it keeps it, with the marks of both. Never one whose lock is this tab's: the other
 * one gives that up itself, and its record may be read late, so both could give it up (issue #1793).
 */
function leaveTo(name: string): void {
  const theirs = new Set(readRecord(name)?.items.map((i) => i.key));
  itemsHere().filter((i) => !claims.has(i.key) && theirs.has(i.key) && giveMarks(name, i)).forEach(takeAway);
  mirror();
}

/** Holds the lock `name` until the returned function is called or the tab ends; null when another tab has it, for `ms` or, without it, now. */
function hold(l: LockManager, name: string, ms?: number): Promise<(() => void) | null> {
  return new Promise((resolve) => {
    const stop = new AbortController();
    const timer = ms === undefined ? undefined : setTimeout(() => stop.abort(), ms);
    l.request(name, ms === undefined ? { ifAvailable: true } : { signal: stop.signal }, (lock) => {
      clearTimeout(timer);
      if (lock === null) return resolve(null);
      return new Promise<void>((release) => resolve(() => release()));
    }).catch(() => {
      clearTimeout(timer);
      resolve(null);
    });
  });
}

const newId = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/** The person of this tab leaves it. What `keep` says stays in the record, which the same person's next tab takes over. */
function leave(keep: (i: Item) => boolean): void {
  const was = me;
  if (!was) return;
  dropAfterSignOut(was.person, was.out);
  const items = itemsHere();
  const written = writeRecord(recordKey(was.person, was.id), { items: items.filter(keep) });
  me = null;
  last = null;
  since.clear();
  epoch += 1;
  leaving.forEach((forget) => forget());
  left.push(recordKey(was.person, was.id));
  // With no room on the phone it stays in this tab, named for its person, as before.
  if (written) {
    clearHere();
    kept = false;
    nameTab('', '', NEVER);
  } else items.filter((i) => !keep(i)).forEach(takeAway);
  was.release();
}

/** Whose tab this was before the page loaded; null for a new one. */
function tabBefore(): Before | null {
  try {
    return JSON.parse(get(session(), TAB) ?? 'null') as Before | null;
  } catch {
    return null;
  }
}

async function settle(l: LockManager, person: string, late: () => boolean): Promise<void> {
  // Also when it is late: what another person left in this tab goes from it in any case.
  if (me?.person === person) return;
  leave(() => true);
  const before = tabBefore();
  if (before?.person) dropAfterSignOut(before.person, before.out ?? NEVER);
  let id = newId();
  let release: (() => void) | null = null;
  if (before && before.person === person && before.id) {
    release = await hold(l, LOCK + before.id, OWN_LOCK_MS);
    if (release) id = before.id;
    else if (late()) return;
    // The browser copied a tab with all it held: the drafts and their keys belong to the first one.
    else clearHere();
  } else if (before && before.person !== person) {
    const name = recordKey(before.person, before.id);
    // What was once in a record that is gone was taken over or signed out of: it is not written again.
    if (before.id && !before.kept && !readRecord(name)) {
      const items = itemsHere();
      const short = items.filter((i) => i.sent).map(onlyThatItWent);
      if (!writeRecord(name, { items }) && !writeRecord(name, { items: short })) {
        // No room at all: what was typed goes, and that something was sent stays in this tab, where nothing is kept for anybody.
        items.forEach(takeAway);
        short.forEach(putHere);
        return;
      }
    }
    clearHere();
  }
  release ??= await hold(l, LOCK + id, OWN_LOCK_MS);
  if (!release) return;
  kept = false;
  const out = outOf(person);
  if (!nameTab(id, person, out)) return release();
  const record = readRecord(recordKey(person, id));
  // The phone ended this tab and another took over what it left, or answered it: the copy here is no longer the entry.
  const gone = before?.kept && before.id === id && !record?.unkept ? itemsHere().filter((i) => !record?.items.some((r) => r.key === i.key)) : [];
  // Or it took it this very moment, and the record here is still the old one: it has the entry's lock. It gets the marks. While no record says that it
  // has the entry, it stays here too.
  const mine = itemsHere().filter((i) => !gone.some((g) => g.key === i.key));
  const claimed = await Promise.all(mine.map((i) => claim(l, i.key, OWN_LOCK_MS)));
  gone.push(...mine.filter((i, n) => !claimed[n] && recordNames(person).some((r) => tabOf(r) !== id && readRecord(r)?.items.some((x) => x.key === i.key) && giveMarks(r, i))));
  // Late, the forms are open: then nothing is taken from under them. With nothing to take the tab still gets its record, so no other takes that over.
  if (late() && gone.length > 0) return release();
  gone.forEach(takeAway);
  for (const i of record?.items ?? []) {
    // How long a draft has been kept goes on over a page load, and so does a mark that the page before could only keep in its record.
    keepSince(i);
    if (keyOf(get(session(), DRAFT + i.name) ?? '') === i.key) for (const s of i.sent ?? []) if (markAt(s.key) === null) putMark(MARK + s.key, s.mark);
  }
  for (const i of late() ? [] : itemsHere().filter((x) => x.sent)) {
    const now = stillKept(i);
    if (now === i) continue;
    takeAway(i);
    if (now) putHere(now);
  }
  me = { id, person, out, release };
  last = null;
  mirror();
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), SETTLE_MS);
  await l
    .request(HANDOVER, { signal: stop.signal }, async () => {
      for (const name of recordNames().filter((n) => tabOf(n) !== id)) {
        await l.request(LOCK + tabOf(name), { ifAvailable: true }, async (free) => {
          if (late() || me?.id !== id) return;
          const own = name.startsWith(`${RECORD}${person}|`);
          if (!free) return own ? leaveTo(name) : undefined;
          if (own) {
            taking = true;
            try {
              for (const i of readRecord(name)?.items.flatMap((x) => stillKept(x) ?? []) ?? []) await claim(l, i.key);
              if (!late() && me?.id === id) takeOver(name);
            } finally {
              taking = false;
              unclaimGone();
            }
            return;
          }
          writeRecord(name, { items: readRecord(name)?.items.flatMap((i) => stillKept(i) ?? []) ?? [] });
        });
      }
    })
    .catch(() => undefined);
  clearTimeout(timer);
}

let queue: Promise<void> = Promise.resolve();

/** Makes this tab the person's own and gives back what their closed tabs left, before any form opens. Resolves within SETTLE_MS. */
export function settleTab(person: string): Promise<void> {
  const l = locks();
  if (!l || !local() || !session()) return Promise.resolve();
  let over = false;
  const work = (queue = queue.then(() => settle(l, person, () => over)).catch(() => undefined));
  return Promise.race([work, new Promise<void>((resolve) => setTimeout(resolve, SETTLE_MS))]).then(() => void (over = true));
}

/** False until the forms of `person` may open. Where nothing can be kept there is nothing to wait for. */
export function useTabWork(person: string | undefined): boolean {
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    if (person === undefined) return;
    let gone = false;
    void settleTab(person).then(() => !gone && setSettled(person));
    return () => void (gone = true);
  }, [person]);
  return person === undefined || settled === person || !locks() || me?.person === person;
}

/** Whether a form of this person has a save with no certain answer, in this tab or in one that is gone: sign-out asks first. */
export const saveWithoutAnswer = (person: string | undefined): boolean =>
  person !== undefined && me?.person === person && [itemsHere(), ...recordNames(person).map((n) => readRecord(n)?.items ?? [])].some((items) => items.some((i) => i.sent !== undefined));

/** Signed out on purpose: a draft that was never sent goes from the phone, and a save without an answer stays for this person alone. */
export function signedOutOfTab(person: string | undefined): void {
  if (person === undefined) return;
  leave((i) => i.sent !== undefined);
  // First, so that another open tab, which hears of both, does not write its drafts again. Once more after room was made.
  const now = Math.random().toString(36).slice(2, 10).padEnd(8, '0');
  const said = put(local(), OUT + person, now);
  for (const name of recordNames(person)) {
    const record = readRecord(name);
    if (record) writeRecord(name, { ...record, items: record.items.filter((i) => i.sent !== undefined) });
  }
  if (!said) put(local(), OUT + person, now);
}

/** An answer came for `key` after its person had left this tab: it is no longer without one. */
export function answeredAfterLeaving(key: string): void {
  for (const name of left) {
    const record = readRecord(name);
    if (record?.items.some((i) => i.sent?.some((s) => s.key === key))) writeRecord(name, { ...record, items: record.items.filter((i) => !i.sent?.some((s) => s.key === key)) });
  }
}

/** The records of the other tabs that are open. A browser that does not say which are makes every record count. */
async function otherTabs(): Promise<TabRecord[]> {
  const l = locks();
  const names = recordNames().filter((n) => tabOf(n) !== me?.id);
  if (!l || names.length === 0) return [];
  const held = await l.query().then((q) => new Set((q.held ?? []).map((h) => h.name)), () => null);
  return names.filter((n) => held === null || held.has(LOCK + tabOf(n))).flatMap((n) => readRecord(n) ?? []);
}

/** Something went out from another open tab with no certain answer. */
export const unansweredInOtherTab = async (): Promise<boolean> => (await otherTabs()).some((r) => r.open === true);

/** Something typed in a form, here or in another tab, would be gone if the browser were closed. */
export async function draftWouldBeLost(): Promise<boolean> {
  const here = namesOf(session()).some((n) => n.startsWith(BUSY) && get(session(), n) === '1');
  return (here && !(me && allKept)) || (await otherTabs()).some((r) => r.unkept === true);
}

/** The keys that went out from the draft `name` of this tab with no certain answer. */
export const sentFromDraft = (name: string): string[] => itemsHere().find((i) => i.name === name)?.sent?.map((s) => s.key) ?? [];

/**
 * Whether a form of this tab holds `key` and the server knows the entry by it alone. A sale has a number of its own that the server never forgets
 * (ADR-067 decision 5).
 */
export const heldByForm = (key: string): boolean => itemsHere().some((i) => !i.name.startsWith('sale:') && i.sent?.some((s) => s.key === key));

if (typeof window !== 'undefined') {
  // Another tab signed the person out, or gave this one the marks of an entry that both held.
  window.addEventListener('storage', (e) => {
    if (me && (e.key === OUT + me.person || e.key === recordKey(me.person, me.id))) mirror();
  });
  window.addEventListener('pageshow', (e) => {
    // Come back to from the browser's own store of pages, which may have let the lock go: another tab may have taken over what is here. The page
    // that loads finds out (`settle`).
    if (!e.persisted || !me || last === null || get(local(), recordKey(me.person, me.id)) === last) return;
    if (JSON.parse(last).items.length > 0) window.location.reload();
  });
}
