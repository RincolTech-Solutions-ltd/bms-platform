import { useEffect, useState } from 'react';

// What a tab holds that a closed app would lose (issue #1734, ADR-251): the drafts of the money forms, their keys, and what went out under
// a key with no certain answer. The tab works on sessionStorage as before. Beside it one record for each tab stands in localStorage, under
// the person it belongs to. A tab holds a browser lock as long as it lives; at the start a tab takes over what the same person's tabs left
// that are gone, one tab at a time, so a key is never in two tabs that live. Without locks or storage it is as before: this tab only.

export const DRAFT = 'retail-draft:';
export const BUSY = 'retail-draft-busy:';
export const MARK = 'bms-key-sent:';
export const BODIES = 'bms-key-body:';
const WORK = [DRAFT, BUSY, MARK, BODIES];

/** This tab's name and its person, kept over a page load. */
const TAB = 'bms-tab';
const RECORD = 'bms-tab-work:';
const LOCK = 'bms-tab:';
const HANDOVER = 'bms-tabs-handover';

/** A draft that was never sent goes after a day, as the kept forms do (ADR-137). */
export const DRAFT_FOR_MS = 24 * 60 * 60_000;
/** A save without an answer is only there to be checked once it is old, and goes with a person who never comes back. */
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
  /** When the record first held it, by the phone. */
  at: number;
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
}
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
let me: { id: string; person: string; release: () => void } | null = null;
/** Nothing of this tab is missing from its record. */
let allKept = false;
/** The record as last written, so a change of nothing writes nothing. */
let last: string | null = null;
/** When each draft was first kept, by its key. */
const since = new Map<string, number>();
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
    const at = since.get(key) ?? Date.now();
    since.set(key, at);
    items.push({ name, key, draft, busy, at, ...(sent.length === 0 ? {} : { sent }) });
  }
  return items;
}

/** Writes this tab's record at once, before a request goes. With no room for all of it, what was sent comes first. */
function mirror(): void {
  if (!me) return;
  const name = recordKey(me.person, me.id);
  const items = itemsHere();
  const open = marked().length > 0;
  const full: TabRecord = { items, ...(open ? { open } : {}) };
  const text = JSON.stringify(full);
  if (text === last) return;
  allKept = writeRecord(name, full);
  last = text;
  if (allKept) return;
  // An older record must not stay in its place: it may miss that a key was sent since.
  drop(local(), name);
  last = null;
  if (!writeRecord(name, { ...full, items: items.filter((i) => i.sent), unkept: true })) writeRecord(name, { items: [], open, unkept: true });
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
  },
  removeItem(key: string): void {
    if (key.startsWith(MARK)) dropMark(key);
    else {
      if (sessionStorage.getItem(key) === null) return;
      sessionStorage.removeItem(key);
    }
    mirror();
  },
};

function clearHere(): void {
  const store = session();
  for (const name of namesOf(store).filter((n) => WORK.some((w) => n.startsWith(w)))) drop(store, name);
  onlyHere.clear();
}
/** Whether the tab has it now: with no room for the draft it is not taken over. */
function putHere(i: Item): boolean {
  const store = session();
  since.set(i.key, i.at);
  // The marks first: a draft without its mark would look as if it had never been sent.
  for (const s of i.sent ?? []) {
    putMark(MARK + s.key, s.mark === NO_TIME ? TOO_OLD : s.mark);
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
}

/** A mark with no time of the server. How old it is cannot be known in another tab, so there it becomes one that is too old (api/sent-keys.ts). */
export const NO_TIME = '1';
const TOO_OLD = '0';

const stillGood = (i: Item, now = Date.now()): boolean => now - i.at < (i.sent ? SENT_FOR_MS : DRAFT_FOR_MS) && (i.sent !== undefined || i.at <= now + 60_000);

/** Takes over what a tab of the same person left. Its lock and the hand-over's are held, and nothing in here waits. */
function takeOver(name: string): void {
  const found = readRecord(name);
  if (!found) return drop(local(), name);
  const elsewhere = new Set(recordNames().filter((n) => n !== name).flatMap((n) => readRecord(n)?.items.map((i) => i.key) ?? []));
  const taken: Item[] = [];
  const stays: Item[] = [];
  for (const item of found.items.filter((i) => stillGood(i)).sort((a, b) => Number(b.sent !== undefined) - Number(a.sent !== undefined) || b.at - a.at)) {
    // A tab that died in the middle of a hand-over left it in two records: the other one counts.
    if (elsewhere.has(item.key)) continue;
    // A form of this tab has work of its own under that name, which is never written over: the other waits for a later start.
    // Nor is one taken that this tab has no room for.
    if (itemsHere().some((i) => i.name === item.name) || !putHere(item)) stays.push(item);
    else taken.push(item);
  }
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

/** Holds the lock of the tab name `id` until the returned function is called or the tab ends; null when another tab has it. */
function hold(l: LockManager, id: string, ms: number): Promise<(() => void) | null> {
  return new Promise((resolve) => {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), ms);
    l.request(LOCK + id, { signal: stop.signal }, () => {
      clearTimeout(timer);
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
  const items = itemsHere();
  const kept = writeRecord(recordKey(was.person, was.id), { items: items.filter(keep) });
  me = null;
  last = null;
  since.clear();
  epoch += 1;
  leaving.forEach((forget) => forget());
  left.push(recordKey(was.person, was.id));
  // With no room on the phone it stays in this tab, named for its person, as before.
  if (kept) {
    clearHere();
    put(session(), TAB, JSON.stringify({ id: '', person: '' }));
  } else items.filter((i) => !keep(i)).forEach(takeAway);
  was.release();
}

/** Whose tab this was before the page loaded; null for a new one. */
function tabBefore(): { id: string; person: string } | null {
  try {
    return JSON.parse(get(session(), TAB) ?? 'null') as { id: string; person: string } | null;
  } catch {
    return null;
  }
}

async function settle(l: LockManager, person: string, late: () => boolean): Promise<void> {
  if (me?.person === person || late()) return;
  leave(() => true);
  const before = tabBefore();
  let id = newId();
  let release: (() => void) | null = null;
  if (before && before.person === person && before.id) {
    release = await hold(l, before.id, OWN_LOCK_MS);
    if (late()) return release?.();
    if (release) id = before.id;
    // The browser copied a tab with all it held: the drafts and their keys belong to the first one.
    else clearHere();
  } else if (before && before.person !== person) {
    const theirs = before.id && itemsHere().length > 0 && !readRecord(recordKey(before.person, before.id));
    // Another person's, and no room to keep it: nothing of this tab is kept for anybody.
    if (theirs && !writeRecord(recordKey(before.person, before.id), { items: itemsHere() })) return;
    clearHere();
  }
  release ??= await hold(l, id, OWN_LOCK_MS);
  if (!release) return;
  if (late() || !put(session(), TAB, JSON.stringify({ id, person }))) return release();
  for (const i of readRecord(recordKey(person, id))?.items ?? []) {
    // How long a draft has been kept goes on over a page load, and so does a mark that the page before could only keep in its record.
    since.set(i.key, i.at);
    if (keyOf(get(session(), DRAFT + i.name) ?? '') === i.key) for (const s of i.sent ?? []) if (markAt(s.key) === null) putMark(MARK + s.key, s.mark);
  }
  me = { id, person, release };
  last = null;
  mirror();
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), SETTLE_MS);
  await l
    .request(HANDOVER, { signal: stop.signal }, async () => {
      for (const name of recordNames().filter((n) => tabOf(n) !== id)) {
        await l.request(LOCK + tabOf(name), { ifAvailable: true }, (free) => {
          if (!free || late() || me?.id !== id) return;
          if (name.startsWith(`${RECORD}${person}|`)) return takeOver(name);
          const theirs = readRecord(name);
          writeRecord(name, { items: theirs?.items.filter((i) => stillGood(i)) ?? [] });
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
  for (const name of recordNames(person)) {
    const record = readRecord(name);
    if (record) writeRecord(name, { ...record, items: record.items.filter((i) => i.sent !== undefined) });
  }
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
 * Whether a form of this tab holds `key` and the server knows the entry by it alone. The outbox sends its entries under theirs and has its own
 * rules, and a sale has a number of its own that the server never forgets (ADR-067 decision 5).
 */
export const heldByForm = (key: string): boolean => itemsHere().some((i) => !i.name.startsWith('sale:') && i.sent?.some((s) => s.key === key));

if (typeof window !== 'undefined') {
  window.addEventListener('pageshow', (e) => {
    // Come back to from the browser's own store of pages, which may have let the lock go: what another tab took over meanwhile is no longer here.
    if (!e.persisted || !me || last === null || get(local(), recordKey(me.person, me.id)) === last) return;
    if (JSON.parse(last).items.length === 0) return;
    clearHere();
    window.location.reload();
  });
}
