import { QueryClientContext, type Query, type QueryKey } from '@tanstack/react-query';
import { useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { keptForReading } from './read-cache';
import { useDeviceOnline } from '../app/refresh-button';
import { useOnline } from './offline-context';

// An older period in place of a choice not kept (issue #1864, ADR-261 decision 7). "This month" opened yesterday is another period today, as its
// last day is today. With no internet, when the phone keeps no copy of the chosen days but keeps an older copy of the same report for the same shop
// (the copy is this person's own, ADR-116), the page moves to the days of that copy: its days button and its Saved at line say those days, so it is
// never taken for today's. Periods are never mixed: every dated read of the page must have a copy of the same days. Back online, the choice returns.

/**
 * How long the server must stay out of reach, on a phone that says it has internet, before older days stand in. A request cut off because the app
 * loads again for a new version looks the same for a moment, and must not leave yesterday's days in the address of the page that opens next.
 */
export const UNREACHED_MS = 2_000;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The days of `kept` where `wanted` has `from` and `to`, when the two keys are the same report and shop and differ only in those days; else null. */
export function otherDays(wanted: QueryKey, kept: QueryKey, from: string, to: string): { from: string; to: string } | null {
  let f: string | undefined;
  let t: string | undefined;
  // One day chosen (Today, or This month on the 1st): the key says the day once, or as first and last day, in that order.
  let seen = 0;
  const same = (a: unknown, b: unknown): boolean => {
    if (typeof a === 'string' && DAY.test(a)) {
      if (typeof b !== 'string' || !DAY.test(b)) return false;
      if (a === from && from === to) {
        const first = seen++ % 2 === 0;
        if (first) f ??= b;
        else t ??= b;
        return first ? f === b : t === b;
      }
      if (a === from) f ??= b;
      if (a === to) t ??= b;
      return (a !== from || f === b) && (a !== to || t === b) && (a === from || a === to || a === b);
    }
    if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
    if (a !== null && typeof a === 'object') {
      if (b === null || typeof b !== 'object' || Array.isArray(b)) return false;
      const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined).sort();
      const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined).sort();
      return ka.join() === kb.join() && ka.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
    }
    return Object.is(a, b);
  };
  if (!same(wanted, kept)) return null;
  if (from === to) t ??= f;
  if (f === undefined || t === undefined || f > t || (f === from && t === to)) return null;
  return { from: f, to: t };
}

const holds = (key: QueryKey, day: string): boolean => key.some(function has(p: unknown): boolean {
  if (p === day) return true;
  if (Array.isArray(p)) return p.some(has);
  return p !== null && typeof p === 'object' && Object.values(p).some(has);
});

/**
 * The newest days, as "from~to", for which every read of the page asked for `from` to `to` has a kept copy, when at least one of them has no
 * answer; '' otherwise. Only reads the phone keeps count (lending and the rest never do).
 */
export function olderDays(queries: readonly Query[], from: string, to: string): string {
  if (!DAY.test(from) || !DAY.test(to)) return '';
  const dated = (q: Query) => q.queryKey[0] === 'retail' && keptForReading(q.queryKey) && holds(q.queryKey, from) && holds(q.queryKey, to);
  // Reads waiting to be switched on (Explain this, before its tap) are not part of the page yet.
  const wanted = queries.filter((q) => q.isActive() && dated(q));
  if (wanted.length === 0 || wanted.every((q) => q.state.data !== undefined)) return '';
  const copies = queries.filter((q) => q.state.data !== undefined && q.queryKey[0] === 'retail' && keptForReading(q.queryKey));
  // Each period found, with the time of its oldest copy, as the Saved at line says it.
  const periods = new Map<string, { reads: Set<Query>; at: number }>();
  for (const w of wanted) {
    for (const c of copies) {
      const days = otherDays(w.queryKey, c.queryKey, from, to);
      if (!days) continue;
      const id = `${days.from}~${days.to}`;
      const p = periods.get(id) ?? { reads: new Set<Query>(), at: Infinity };
      p.reads.add(w);
      p.at = Math.min(p.at, c.state.dataUpdatedAt);
      periods.set(id, p);
    }
  }
  const whole = [...periods].filter(([, p]) => p.reads.size === wanted.length).sort((a, b) => b[1].at - a[1].at);
  return whole[0]?.[0] ?? '';
}

/** The older days on screen in place of a choice, for the Saved at line: one page at a time. */
export interface OlderPeriod {
  /** The choice the person has ("This month"). */
  choice: string;
  from: string;
  to: string;
}
let shown: OlderPeriod | null = null;
const listeners = new Set<() => void>();
const tell = (next: OlderPeriod | null) => {
  shown = next;
  listeners.forEach((l) => l());
};
const follow = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The older days the page shows in place of its choice, or null. */
export function useOlderPeriodShown(): OlderPeriod | null {
  return useSyncExternalStore(follow, () => shown, () => null);
}

/**
 * For a days button: with no internet and the choice `choice` (a name such as "This month", none for days picked by hand) not kept, moves the page to
 * the newest older days kept, through `move` (no name: those days are not the choice). Back online, or on a new choice, the choice comes back.
 * Returns `picked`, to be called when the person takes other days, so the choice is not brought back over them and, until the phone is online
 * again, no older days are put in place of what they took.
 */
export function useOlderPeriod(from: string, to: string, choice: string | undefined, move: (range: { from: string; to: string }, name?: string) => void, choiceDays: (name: string) => { from: string; to: string } | undefined): () => void {
  // The same check as the offline banner and the Saved at line (useReportOffline).
  const device = useDeviceOnline();
  const reachable = useOnline();
  const offline = !(device && reachable);
  const [lasting, setLasting] = useState(false);
  useEffect(() => {
    if (reachable) {
      setLasting(false);
      return;
    }
    const t = setTimeout(() => setLasting(true), UNREACHED_MS);
    return () => clearTimeout(t);
  }, [reachable]);
  const settled = offline && (!device || lasting);
  // A days button drawn with no query cache (a part tested on its own) has nothing kept to look at.
  const cache = useContext(QueryClientContext)?.getQueryCache();
  const [instead, setInstead] = useState<OlderPeriod | null>(null);
  // Days the person takes with no internet are their own tap: they say that they need the internet, never older days (issue #1749).
  const [chose, setChose] = useState(false);
  const subscribe = useCallback((notify: () => void) => cache?.subscribe(notify) ?? (() => undefined), [cache]);
  const found = useSyncExternalStore(subscribe, () => (cache && settled && !chose && instead === null && choice !== undefined ? olderDays(cache.getAll(), from, to) : ''), () => '');
  useEffect(() => {
    if (!offline) setChose(false);
  }, [offline]);
  const moveRef = useRef(move);
  moveRef.current = move;
  const daysRef = useRef(choiceDays);
  daysRef.current = choiceDays;
  useEffect(() => {
    if (found === '' || choice === undefined) return;
    const [f = '', t = ''] = found.split('~');
    const next = { choice, from: f, to: t };
    setInstead(next);
    tell(next);
    moveRef.current({ from: f, to: t });
  }, [found, choice]);
  useEffect(() => {
    if (offline || instead === null) return;
    setInstead(null);
    tell(null);
    const days = daysRef.current(instead.choice);
    if (days) moveRef.current(days, instead.choice);
  }, [offline, instead]);
  useEffect(() => () => {
    if (shown !== null && shown === instead) tell(null);
  }, [instead]);
  return useCallback(() => {
    setInstead(null);
    tell(null);
    setChose(true);
  }, []);
}
