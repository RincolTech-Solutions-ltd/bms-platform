import { useCallback, useEffect, useRef, useState } from 'react';
import { useUnsavedWork } from '../../../app/unsaved-work';
import { businessToday, businessZone } from '../../../api/retail';
import type { DraftStore } from '../retail/idempotency';

// An unfinished new member or new loan application kept on the phone as it is typed (issue #1013, ADR-137), so a reload, a tab the
// phone discarded or a return to the home page loses nothing. It is personal data (names, phone and ID numbers), so it is kept
// per business address, per person and per form, with no photos, for 24 hours at most, and goes when the record is saved, on
// Start again and on sign-out. It reuses the draft store of the money forms (`DraftStore`) and the unsaved work register that
// holds the app's own update back (`useUnsavedWork`); a draft that is complete is a saved entry and belongs to keep-entry's
// outbox instead.

/** The forms that keep a draft; sign-out drops every one of them for the person. */
export const KEPT_FORMS = ['member', 'loan'] as const;
export type KeptForm = (typeof KEPT_FORMS)[number];

/** How long an unfinished form stays on the phone. */
export const KEPT_FOR_MS = 24 * 60 * 60_000;
/** How long after the last key the draft is written. */
export const KEEP_AFTER_MS = 500;

interface Kept<T> { at: number; draft: T }

function phoneStore(): DraftStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** The business address of this app, one part of whose draft key is. */
const hostNow = (): string => (typeof window === 'undefined' ? '' : window.location.host);

/** Where a draft is: this business address, this person, this form. */
export const keptKey = (host: string, userId: string, form: KeptForm): string => `bms-kept-form:${host}|${userId}:${form}`;

/** The kept draft read back through `mend`, or null when there is none, it is older than 24 hours, or it cannot be read (an expired or unreadable one is removed). */
export function readKept<T>(store: DraftStore | null, key: string, mend: (raw: unknown) => T | null, now: number = Date.now()): Kept<T> | null {
  try {
    const raw = store?.getItem(key);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { at?: unknown; draft?: unknown };
    const draft = typeof saved.at === 'number' && now - saved.at < KEPT_FOR_MS && saved.at <= now + 60_000 ? mend(saved.draft) : null;
    if (draft === null) {
      store?.removeItem(key);
      return null;
    }
    return { at: saved.at as number, draft };
  } catch {
    try { store?.removeItem(key); } catch { /* a store that refuses is no failure */ }
    return null;
  }
}

export function writeKept<T>(store: DraftStore | null, key: string, draft: T, now: number = Date.now()): void {
  try {
    store?.setItem(key, JSON.stringify({ at: now, draft }));
  } catch {
    // Full or blocked storage: the form still works, it just does not survive a reload.
  }
}

export function dropKept(store: DraftStore | null, key: string): void {
  try {
    store?.removeItem(key);
  } catch {
    // Nothing to do.
  }
}

/** Every kept form of this person on this business address goes: sign-out, so the next person on the phone finds nothing. */
export function dropKeptFor(userId: string | undefined, store: DraftStore | null = phoneStore(), host: string = hostNow()): void {
  if (!userId) return;
  for (const form of KEPT_FORMS) {
    const key = keptKey(host, userId, form);
    // A form still open as the person signs out must not write itself back as it closes: the key stays shut until a form opens on it again.
    shut.add(key);
    dropKept(store, key);
  }
}

// JUSTIFICATION-A3: review must-fix 1 and 2 of #1016 need the shut keys and the sweep together; neither exists in this file yet.
/** Keys that sign-out dropped and no form has opened on since; a mounted form never writes to one. */
const shut = new Set<string>();

const KEPT_PREFIX = 'bms-kept-form:';

/** A store whose keys can be listed, as `localStorage` is. */
export type ListableStore = DraftStore & { readonly length: number; key(index: number): string | null };

/** Removes every kept form older than 24 hours (or unreadable, or from the future), whoever's it is and whatever form. Returns how many went. */
export function sweepKept(store: ListableStore | null = phoneStore() as ListableStore | null, now: number = Date.now()): number {
  let gone = 0;
  try {
    const keys: string[] = [];
    for (let i = 0; store && i < store.length; i++) {
      const key = store.key(i);
      if (key?.startsWith(KEPT_PREFIX)) keys.push(key);
    }
    for (const key of keys) {
      if (readKept(store, key, (raw) => raw ?? {}, now) === null) gone++;
    }
  } catch {
    // A store that refuses is no failure; the next sweep tries again.
  }
  return gone;
}

/** How often a staff screen that stays open sweeps. */
export const SWEEP_EVERY_MS = 60 * 60_000;

/** Sweeps when the staff layout opens and then every hour, so an old draft goes though its form is never opened again. */
export function useKeptSweep(): void {
  useEffect(() => {
    sweepKept();
    const t = setInterval(() => sweepKept(), SWEEP_EVERY_MS);
    return () => clearInterval(t);
  }, []);
}

/** "14:32", or "yesterday at 14:32" when the draft was kept on an earlier business day. */
export function keptWhen(at: number, now: Date = new Date(), zone: string = businessZone()): string {
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
  return businessToday(new Date(at), zone) === businessToday(now, zone) ? time : `yesterday at ${time}`;
}

export interface KeptFormState<T> {
  /** The unfinished form found on opening, until the person answers; the form shows only the offer meanwhile. */
  offer: { at: number; draft: T } | null;
  /** Continue: the kept draft, which the form takes as its own. */
  continueIt(): T | null;
  /** Start again: the kept draft is removed. */
  startAgain(): void;
  /** The record was saved: the draft is removed and nothing is kept again from this form. */
  saved(): void;
}

/**
 * Keeps `draft` as it is typed (after a pause, and at once when the page is hidden or closed) while `active`, offers an earlier
 * one when the form opens, and registers the unsaved work so the app does not update itself under it. `blank` is what an
 * untouched form holds: a draft equal to it is never kept. `mend` rebuilds a stored draft or answers null when it is not one.
 */
export function useKeptForm<T>(form: KeptForm, userId: string | undefined, draft: T, blank: T, mend: (raw: unknown) => T | null, active: boolean): KeptFormState<T> {
  const store = useRef(phoneStore()).current;
  const key = userId ? keptKey(hostNow(), userId, form) : null;
  const [offer, setOffer] = useState<{ at: number; draft: T } | null>(() => (active && key ? readKept(store, key, mend) : null));
  // A ref as well as state: a save that navigates away unmounts the form before it renders again, and its last flush must see it.
  const closedNow = useRef(false);
  // A form opening on a key makes it usable again after an earlier sign-out: once, not on every render.
  const opened = useRef(false);
  if (!opened.current) {
    opened.current = true;
    if (key) shut.delete(key);
  }
  // When the draft was first written: a later write keeps it, so typing or Continue never stretches the 24 hours.
  const startedAt = useRef<number | null>(offer?.at ?? null);
  const [closed, setClosed] = useState(false);
  const latest = useRef(draft);
  latest.current = draft;
  const blankText = useRef(JSON.stringify(blank)).current;
  const typed = JSON.stringify(draft);
  const dirty = typed !== blankText;
  // While the offer waits nothing is written, so the older draft is not overwritten by a blank form.
  const writing = active && key !== null && offer === null;
  useUnsavedWork(writing && dirty && !closed, typed);

  const flush = useCallback(() => {
    if (!writing || closedNow.current || !key || shut.has(key)) return;
    if (JSON.stringify(latest.current) === blankText) {
      startedAt.current = null;
      dropKept(store, key);
    } else {
      startedAt.current ??= Date.now();
      writeKept(store, key, latest.current, startedAt.current);
    }
  }, [writing, key, store, blankText]);

  useEffect(() => {
    if (!writing) return;
    const t = setTimeout(flush, KEEP_AFTER_MS);
    return () => clearTimeout(t);
  }, [writing, draft, flush]);

  // A phone that switches to the camera or another app may discard the page without a further word: write as it is hidden.
  useEffect(() => {
    if (!writing) return;
    const hide = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', flush);
      // The form closes (a move to the home page): what is typed stays, unless the record was saved.
      flush();
    };
  }, [writing, flush]);

  const continueIt = useCallback(() => {
    const kept = offer?.draft ?? null;
    setOffer(null);
    return kept;
  }, [offer]);
  const startAgain = useCallback(() => {
    if (key) dropKept(store, key);
    startedAt.current = null;
    setOffer(null);
  }, [key, store]);
  const saved = useCallback(() => {
    closedNow.current = true;
    setClosed(true);
    if (key) dropKept(store, key);
  }, [key, store]);
  return { offer, continueIt, startAgain, saved };
}

/** Shown in place of the form until the person chooses. `note` says what is not kept. */
export function KeptFormOffer({ what, at, note, onContinue, onStartAgain }: { what: string; at: number; note?: string; onContinue: () => void; onStartAgain: () => void }) {
  return (
    <section className="rt-card stack" aria-labelledby="kept-form-title" data-testid="kept-form-offer">
      <h2 id="kept-form-title">Unfinished {what}</h2>
      <p role="status">You have an unfinished {what} from {keptWhen(at)}. Continue or start again?</p>
      {note && <p className="field-hint">{note}</p>}
      <button type="button" className="btn btn-block rt-primary" onClick={onContinue}>Continue</button>
      <button type="button" className="btn btn-block" onClick={onStartAgain}>Start again</button>
    </section>
  );
}
