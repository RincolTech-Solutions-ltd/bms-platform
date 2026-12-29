import { useEffect, useState } from 'react';
import { buildOf, newestNoted, savedOf, type SavedBuild } from '../offline/readiness';

// How far the phone is with a new version (issue #1594, ADR-088 decision 9), read from the phone's own caches: the page needs no word from
// the new worker about it, so it also works with a worker of a release from before this. Only the update screen looks, and only while it is
// shown. It only reads, each look has a limit, and a look that fails says nothing: the bar then moves without a number, and the update itself
// goes on as if nobody had looked.

/** How often the screen looks, and how long one look may take. */
export const LOOK_EVERY_MS = 1_000;
export const LOOK_LIMIT_MS = 5_000;
/** Seconds with nothing new saved after which the screen says that the internet is slow. */
export const SLOW_AFTER = 10;
/** The same once Try again was pressed, after which the screen says to close the app (issue #1717): a person left in the dark for minutes gives up. */
export const STUCK_AFTER = 60;

/** What a worker said its build is, and how often it was asked. A worker from before #1541 never says. */
const asked = new WeakMap<ServiceWorker, { build: string; times: number }>();
const ASK_TIMES = 2;

/** The build of the new worker of this phone, installing or waiting to take over; empty when there is none or it is not known. */
async function newWorkersBuild(): Promise<string> {
  const regs = await navigator.serviceWorker.getRegistrations();
  const reg = regs.find((r) => r.installing ?? r.waiting);
  const worker = reg?.installing ?? reg?.waiting;
  if (!worker) return '';
  const known = asked.get(worker) ?? { build: '', times: 0 };
  asked.set(worker, known);
  if (!known.build && known.times < ASK_TIMES) {
    known.times += 1;
    known.build = await buildOf(worker);
  }
  return known.build || newestNoted();
}

/** What is saved now of the new build; `last` is the build of the look before, read on once its worker has taken over. */
async function look(last: string): Promise<SavedBuild | null> {
  const build = (await newWorkersBuild()) || last;
  return build ? savedOf(build) : null;
}

/** What the screen shows. `share` is null while it is not known; `top` is the most it ever said, which it never goes back from. */
export interface Progress {
  share: number | null;
  top: number;
  build: string;
  saved: number;
  /** Everything is on the phone. */
  whole: boolean;
  /** Seconds since something was saved. */
  still: number;
}
export const NOTHING_YET: Progress = { share: null, top: 0, build: '', saved: 0, whole: false, still: 0 };

/**
 * The next thing to show after a look. The share is rounded down and stops at 99 until everything is there. Should less be saved than was
 * said before (an even newer version, or a phone that cleared its storage), there is no number until it is past that again.
 */
export function progressAfter(before: Progress, seen: SavedBuild | null): Progress {
  // Everything saved stays said, unless an even newer version has begun since.
  if (!seen || (before.whole && seen.build === before.build)) return before;
  const moved = seen.whole || (seen.build === before.build ? seen.saved > before.saved : seen.saved > 0);
  const share = seen.whole ? 100 : Math.min(99, Math.floor((100 * seen.saved) / seen.needed));
  return {
    share: share > 0 && share >= before.top ? share : null,
    top: Math.max(before.top, share),
    build: seen.build,
    saved: seen.saved,
    whole: seen.whole,
    still: moved ? 0 : before.still,
  };
}

/** What phoneIsFull tries to keep for a moment: as much as the biggest file of a build, so a phone that refuses it has no room for one. */
const PROBE_BYTES = 1_000_000;
const PROBE_CACHE = 'bms-room-probe';

/** Takes away what phoneIsFull was trying to keep if the app was closed in the middle of it: done at every start, so it never holds room. */
export async function clearRoomTry(): Promise<void> {
  try {
    await caches.delete(PROBE_CACHE);
  } catch {
    // A browser with no such storage has kept nothing.
  }
}

/**
 * Whether this phone is known to have no room left, asked once an update has failed: it tries to keep a file and takes it away again. The
 * browser's own figure of what is free is no use here, since it leaves out what the rest of the phone takes. Never asked while a new worker is
 * still saving, whose room the try would take. Anything but the browser's word for a full storage counts as not known.
 */
export async function phoneIsFull(): Promise<boolean> {
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    if (regs.some((r) => r.installing)) return false;
    try {
      const probe = await caches.open(PROBE_CACHE);
      await probe.put('/room', new Response(new Uint8Array(PROBE_BYTES)));
      return false;
    } finally {
      await clearRoomTry();
    }
  } catch (e) {
    return (e as { name?: string } | null)?.name === 'QuotaExceededError';
  }
}

/** Whether a new worker of this phone is still saving, or saved and not in charge. A browser that does not say counts as no. */
export async function workerStillThere(): Promise<boolean> {
  try {
    return (await navigator.serviceWorker.getRegistrations()).some((r) => r.installing ?? r.waiting);
  } catch {
    return false;
  }
}

let advances = 0;
/** Counts up each time a shown screen saw that more was saved: loadFreshApp waits on while it does (stale-app.tsx). */
export const savedSoFar = (): number => advances;

/** The progress of the new version while `on`, looked at each second. Another `round` starts from nothing again. */
export function useUpdateProgress(on: boolean, round = 0): Progress {
  const [progress, setProgress] = useState(NOTHING_YET);
  useEffect(() => {
    if (!on) return;
    let over = false;
    let now = NOTHING_YET;
    let next: ReturnType<typeof setTimeout> | undefined;
    let limit: ReturnType<typeof setTimeout> | undefined;
    const show = (to: Progress) => {
      now = to;
      setProgress(to);
    };
    const again = async () => {
      const late = new Promise<null>((resolve) => (limit = setTimeout(() => resolve(null), LOOK_LIMIT_MS)));
      const seen = await Promise.race([look(now.build).catch(() => null), late]);
      clearTimeout(limit);
      if (over) return;
      const to = progressAfter(now, seen);
      if (to.build === now.build && to.saved > now.saved) advances += 1;
      if (to !== now) show(to);
      next = setTimeout(() => void again(), LOOK_EVERY_MS);
    };
    show(NOTHING_YET);
    void again();
    // Counted and not read from the clock: a phone that slept has not waited.
    const seconds = setInterval(() => show({ ...now, still: now.still + 1 }), 1_000);
    return () => {
      over = true;
      clearTimeout(next);
      clearTimeout(limit);
      clearInterval(seconds);
    };
  }, [on, round]);
  return progress;
}
