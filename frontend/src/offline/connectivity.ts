// Whether the app can reach the server (issue #458, ADR-067 decision 4): the browser's online and offline events, confirmed
// by a cheap ping of GET /healthz every 30 seconds while the page is open. The browser saying offline is believed at once;
// the browser saying online is believed once a ping answers. Issue #769: a ping with no answer within PING_TIMEOUT_MS, twice in
// a row, counts as offline, since on a weak mobile connection a slow answer means a sale would hang.

import { hearServerTime } from '../api/server-time';
import { notOurServer } from './reach';
import { lookAtWorker } from './readiness';

export interface Connectivity {
  online(): boolean;
  subscribe(listener: () => void): () => void;
  /** Pings now and returns the new state. */
  check(): Promise<boolean>;
  start(): void;
  stop(): void;
}

export const PING_EVERY_MS = 30_000;

/** A ping slower than this counts as offline (issue #769). */
export const PING_TIMEOUT_MS = 3_000;

/** A sale sent online with no answer within this goes to the outbox (issue #769). */
export const SALE_ANSWER_MS = 8_000;

/**
 * A daily entry (issue #812) sent online with no answer within this goes to the outbox under the same key: the same wait as a
 * sale (the lead's decision on the review of #839). The time to save is measured in layout/offline-forms.layout.test.ts on a
 * phone with the CPU four times slower: about 1 second on DevTools 3G and about 2.5 on Slow 3G, both answered by the server.
 */
export const ENTRY_ANSWER_MS = SALE_ANSWER_MS;

// JUSTIFICATION-A3: review of #839, finding 8: nothing keeps the server's time for a person who does not sell; one pair of helpers.
const ONLINE_AS_OF = 'bms-online-as-of';

/**
 * The server's time at the last answered ping (its Date header), kept on this phone for every person, seller or not (review of
 * #839): an entry made offline sends it as `online_as_of`, so the server can tell a phone clock that is behind.
 */
export function rememberOnline(serverDate: string | null): void {
  const at = serverDate ? Date.parse(serverDate) : Number.NaN;
  if (Number.isNaN(at)) return;
  try {
    localStorage.setItem(ONLINE_AS_OF, new Date(at).toISOString());
  } catch {
    // Blocked storage: the catalogue's time is used where there is one.
  }
}

/** The later of the last answered ping and `other` (the catalogue's prices-as-of time), or undefined when neither is known. */
export function lastOnline(other?: string): string | undefined {
  let kept: string | null = null;
  try {
    kept = localStorage.getItem(ONLINE_AS_OF);
  } catch {
    kept = null;
  }
  const times = [kept, other].filter((t): t is string => typeof t === 'string' && !Number.isNaN(Date.parse(t)));
  return times.sort((a, b) => Date.parse(b) - Date.parse(a))[0];
}

/** No answer within `ms` (issue #769): the request may still arrive, so what it did is not known. */
export class NoAnswer extends Error {}

/** `asked`, or a NoAnswer rejection once `ms` pass without its answer; a later answer is ignored. */
export function answerWithin<T>(asked: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new NoAnswer('The server did not answer in time.')), ms)));
  return Promise.race([asked, late]).finally(() => clearTimeout(timer));
}

// JUSTIFICATION-A3: issue #1032 needs the deadline constants and the miss/hit bridge the API client calls into,
// beside the ping's own two-miss rule kept as its own separate count; there is no smaller existing hook for it.
// A deadline on every request the app makes: the API client gives every request this long before treating it as the
// same as a dropped connection offline, and the session refresh races its own copy of the same number
// (frontend/src/auth/session.ts) rather than calling into the bridge below, since it shares one request between
// callers and never aborts it. A read keeps REQUEST_DEADLINE_MS; a file read, a sale being sent and every other
// write, keep the longer WRITE_DEADLINE_MS, since the real fetch is only abandoned at its deadline, never aborted
// (its late answer may still be the one that was recorded, as a sale's own race already assumes, decision 14).
export const REQUEST_DEADLINE_MS = 6_000;
export const WRITE_DEADLINE_MS = 30_000;

/** What a live Connectivity exposes to real traffic outside its own ping, registered only while `start()` has run. */
interface LiveConnectivity {
  miss(): void;
  hit(): void;
  unreachable(): void;
  online(): boolean;
  check(): Promise<boolean>;
}
let live: LiveConnectivity | null = null;

/** Only the Connectivity a started instance registers may be told about real traffic; there is one live at a time. */
function registerLiveConnectivity(handlers: LiveConnectivity | null): void {
  live = handlers;
}

/** Whether the app's own connectivity says offline now (issue #1053): also true on a link that never answers while
 * `navigator.onLine` still says connected. A reload or an update applied then would land on no network at all, so the
 * updater and the stale-screen reload ask this beside the browser's own flag. False while no Connectivity has started. */
export function appKnownOffline(): boolean {
  return live !== null && !live.online();
}

/** A read through the API client passed its deadline with no answer (a write's or a file read's miss never counts: slow is
 * slow, not offline): counted beside, not combined with, the
 * health ping's own misses (each channel keeps its own count), so two such requests in a row say offline the same
 * way two slow pings already do. The session refresh never calls this: it keeps its own fallback (ADR-146 decision
 * 3), not this bridge. */
export function noteRequestTimedOut(): void {
  live?.miss();
}

/** Our own server answered a request inside its deadline (the API client calls this only for an answer carrying
 * `Bms-Build`): the state comes back by itself, with no need to wait for the next ping. An answer that lands after its
 * deadline never reaches this (the caller was already given up on); the next ping or request says online instead. */
export function noteRequestAnswered(): void {
  live?.hit();
}

/** Who waits on a silent line: told whenever a read goes out or the server's headers come (issue #1587). */
const waiting = new Set<() => void>();

/** Tells `silence` of every sign of life between this app and the server, until the returned function is called. */
export function onLineMoved(silence: () => void): () => void {
  waiting.add(silence);
  return () => void waiting.delete(silence);
}

/** A read went out, first or again, or the headers of an answer came: the line is not silent. */
export function noteLineMoved(): void {
  waiting.forEach((silence) => silence());
}

/** Try again on a list with no internet (issue #1584): the server is pinged now, not at the next half minute, so a connection that
 * came back is seen at once. Nothing to ask while no Connectivity has started. */
export async function askConnection(): Promise<void> {
  await live?.check().catch(() => false);
}

/** Something else answered in our server's place (ADR-222): the ping is asked at once, so the app is offline within seconds, not at the
 * next half minute, and one bad answer beside a working server changes nothing. */
export function noteServerUnreachable(): void {
  live?.unreachable();
}

export interface ConnectivityDeps {
  /** True when the server answered. */
  ping(): Promise<boolean>;
  navigatorOnline(): boolean;
  addListener(type: 'online' | 'offline', fn: () => void): () => void;
  every(fn: () => void, ms: number): () => void;
  /** True when something the app already tried (the session refresh at start-up) passed its own deadline with no
   * answer (issue #1032): `start()` believes this at once instead of re-learning it from its own ping, which needs
   * up to two misses of its own (PING_TIMEOUT_MS each) to say so a second time. */
  knownOffline?(): boolean;
}

export function createConnectivity(deps: ConnectivityDeps): Connectivity {
  let state = deps.navigatorOnline();
  // Real traffic's own two misses in a row (issue #1032), kept apart from the ping's: the ping already retries once by
  // itself below, so one check() call is its own "two in a row"; a request has no such retry, so two separate ones
  // (through noteRequestTimedOut) are asked for instead. An answer from either channel clears both at once.
  let reqMisses = 0;
  const listeners = new Set<() => void>();
  const stops: (() => void)[] = [];
  const set = (next: boolean) => {
    if (next) reqMisses = 0;
    if (next === state) return;
    state = next;
    listeners.forEach((l) => l());
  };
  const miss = () => {
    if (!deps.navigatorOnline()) return set(false);
    reqMisses += 1;
    void lookAtWorker();
    if (reqMisses >= 2) set(false);
  };
  // Never believed over the browser's own offline event: a captive portal or a cached fallback answering a request
  // does not say online while navigator.onLine itself still says otherwise.
  const hit = () => {
    if (deps.navigatorOnline()) set(true);
  };
  let asking = false;
  const unreachable = () => {
    if (asking || !state) return;
    asking = true;
    void check().finally(() => (asking = false));
  };
  const check = async () => {
    if (!deps.navigatorOnline()) {
      set(false);
      return false;
    }
    // Asked beside the ping, for the words alone (issue #1760).
    void lookAtWorker();
    const ping = () => answerWithin(deps.ping(), PING_TIMEOUT_MS);
    let ok = false;
    try {
      // While online, one slow ping (a cold connection) is pinged again at once: two slow in a row are offline, so the
      // state does not flap on a slow but working link.
      ok = await ping().catch((e: unknown) => (e instanceof NoAnswer && state ? ping() : Promise.reject(e)));
    } catch {
      ok = false;
    }
    set(ok);
    return ok;
  };
  return {
    online: () => state,
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    check,
    start: () => {
      if (stops.length > 0) return;
      stops.push(deps.addListener('offline', () => set(false)));
      stops.push(deps.addListener('online', () => void check()));
      stops.push(deps.every(() => void check(), PING_EVERY_MS));
      registerLiveConnectivity({ miss, hit, unreachable, online: () => state, check });
      stops.push(() => registerLiveConnectivity(null));
      if (deps.knownOffline?.()) set(false);
      void check();
    },
    stop: () => stops.splice(0).forEach((s) => s()),
  };
}

/** The browser's own connectivity: window events, navigator.onLine and a fetch of /healthz with no cache, cut off when too slow.
 * `knownOffline` (issue #1032) is the caller's own session refresh: offline support starting only once a profile is known
 * (on a cold start, only after that refresh has already missed its deadline) believes it at once. */
export function browserConnectivity(knownOffline?: () => boolean): Connectivity {
  return createConnectivity({
    knownOffline,
    ping: async () => {
      const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(PING_TIMEOUT_MS) : undefined;
      try {
        const response = await fetch('/healthz', { cache: 'no-store', signal });
        // Reading the server's time never turns an answered ping into a failed one.
        const ours = response.ok && !notOurServer(response);
        if (ours) {
          const date = response.headers?.get?.('Date') ?? null;
          rememberOnline(date);
          hearServerTime(date);
        }
        return ours;
      } catch (e) {
        // The fetch cut off by its own 3 s limit is a slow ping, not a failed one, so it is pinged again (issue #769).
        const name = (e as { name?: string } | null)?.name;
        if (name === 'TimeoutError' || name === 'AbortError') throw new NoAnswer('The server did not answer in time.');
        throw e;
      }
    },
    navigatorOnline: () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
    addListener: (type, fn) => {
      window.addEventListener(type, fn);
      return () => window.removeEventListener(type, fn);
    },
    every: (fn, ms) => {
      const id = window.setInterval(fn, ms);
      return () => window.clearInterval(id);
    },
  });
}
