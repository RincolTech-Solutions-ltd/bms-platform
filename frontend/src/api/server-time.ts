// What time it is on the server (issue #1734). A key is good for 7 days of the server's, and a phone's clock can be wrong or be moved, so
// the time is taken from the Date header of the server's own answers. Between two answers it is known only within bounds: `serverAtLeast` is the
// earliest it can be, for the time written in a mark, and `serverNow` the latest, for its age. So no change of the phone's clock makes a save look young.

import { notOurServer } from '../offline/reach';

/** A moment by the phone's two clocks: the date, which can be moved, and the time the page has been open, which can stop while the phone sleeps. */
export interface Both { date: number; page: number }
export const bothNow = (): Both => ({ date: Date.now(), page: performance.now() });
/** The most that can have passed since `then`. */
export const sinceBoth = (then: Both): number => Math.max(0, Date.now() - then.date, performance.now() - then.page);

const byPage = (then: Both): number => Math.max(0, performance.now() - then.page);
/** The two clocks went on together since `then`. Apart by more, the date was moved or the phone slept, and how long it was cannot be known. */
const APART_MS = 60 * 60_000;
export const clocksAgree = (then: Both): boolean => Math.abs(Date.now() - then.date - (performance.now() - then.page)) <= APART_MS;

let heard: { server: number; at: Both } | null = null;

/** The latest it can be on the server now, or null while this page has heard no answer of its own server. */
export const serverNow = (): number | null => (heard === null ? null : Math.round(heard.server + sinceBoth(heard.at)));

/** The earliest it can be: only the clock of the page is counted on, which nobody can move. */
export const serverAtLeast = (): number | null => (heard === null ? null : Math.round(heard.server + byPage(heard.at)));
/** A clock was moved, or the phone slept, since the server was last heard: how late it is there is no longer known. */
export const serverTimeInDoubt = (): boolean => heard !== null && !clocksAgree(heard.at);

/** What the server's clock says, or undefined while that is unknown or in doubt. */
export const serverTimeNow = (): number | undefined => (serverTimeInDoubt() ? undefined : (serverNow() ?? undefined));
/**
 * The time for everything the business dates (issue #1842): the server's where it is known, else the phone's, which may be a day wrong. What is called
 * today and the time of a new entry both come from here, so an entry is saved on the day its form shows. `phone`: another moment of the phone's clock.
 */
export function businessNow(phone?: number): number {
  const server = serverTimeNow();
  if (phone === undefined) return server ?? Date.now();
  return server === undefined ? phone : phone + server - Date.now();
}

const BEHIND_MS = 2 * 60_000;
const AHEAD_MS = 60 * 60_000;
/**
 * The phone's clock is wrong for certain. Behind: by more than the server takes from an entry made offline (`offline_clock_behind`), against the server's
 * time now or when it was last heard (`lastHeard`, which outlives this page). Ahead: by more than an hour, which only this page can know.
 */
export function phoneClockWrong(lastHeard?: string): boolean {
  const phone = Date.now();
  const heardAt = Date.parse(lastHeard ?? '');
  const least = Math.max(serverAtLeast() ?? 0, Number.isNaN(heardAt) ? 0 : heardAt);
  const most = serverNow();
  return phone < least - BEHIND_MS || (most !== null && phone > most + AHEAD_MS);
}

const listeners = new Set<() => void>();
/** Calls `listener` when the server's time turns out to be another than was thought. */
export function onServerTime(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * Hears the Date header of an answer. One from before the earliest it can be was kept somewhere on the way. Any other is believed, also when it is
 * earlier than `serverNow`: that one goes wrong with the phone's clock, and this puts it right.
 */
export function hearServerTime(header: string | null): void {
  const server = header === null ? Number.NaN : Date.parse(header);
  if (Number.isNaN(server) || server < (serverAtLeast() ?? 0) - 60_000) return;
  const before = serverTimeNow();
  heard = { server: Math.max(server, serverAtLeast() ?? 0), at: bothNow() };
  // The header has whole seconds, so a small step is no news.
  if (before === undefined || Math.abs(heard.server - before) > 5_000) for (const listener of [...listeners]) listener();
}

/** As a page that has just been opened: no answer heard yet. For tests, which share one page. */
export function forgetServerTime(): void {
  heard = null;
}

const ASK_MS = 4_000;
/** Asks the server for its time; without an answer it stays unknown. */
export async function learnServerTime(): Promise<void> {
  try {
    const answer = await fetch('/healthz', { cache: 'no-store', signal: AbortSignal.timeout(ASK_MS) });
    // A sign-in page of a shop's wifi, or a proxy, answers in its place with a time of its own.
    if (answer.ok && !notOurServer(answer)) hearServerTime(answer.headers.get('Date'));
  } catch {
    // Not known, which counts as too old.
  }
}
