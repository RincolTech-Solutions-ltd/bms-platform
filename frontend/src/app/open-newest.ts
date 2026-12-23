import { deviceStore } from '../offline/store';
import { appKnownOffline } from '../offline/connectivity';
import { logoutPending, refreshing, refreshSettled } from '../auth/session';
import { forcedUpdate, showOpening, updater } from './auto-update';
import { claimReload, reloadClaimState } from './stale-app';
import { askWorker, pageBuild, pageHasItsFigures, within } from './this-page';

// Opening the app after a release shows the new version the first time (#1425, ADR-088 amended). The service worker answers
// every open from the build saved on the phone, so a person sent a link to a new screen saw the old one. Right after opening,
// nothing is typed and nothing is unsaved: the safest moment there is. So, beside the app's own start and never before it:
// 1. the page asks the web server which build it serves (/app-build.json, a few bytes, never cached), for at most OPEN_CHECK_MS;
// 2. another build than this page's own, with nothing touched, typed, kept, waiting or being sent: the worker fetches the new build's
//    page and every file the opened screen needs (public/offline-sw.js, BMS_OPEN_BUILD), behind the page that is open and in use;
// 3. all of it on the phone within OPEN_LIMIT_MS and still nothing touched: one reload under the app's loading screen, at the address
//    the person opened, which the worker answers with the new page. A touch at any time before that keeps the page as it is. The
//    whole new build is still saved by its own worker's install as before (ADR-150), and until that ends the
//    build already saved is what opens offline, from the app's own Load the page again too (toSavedBuild in stale-app.tsx).
// A browser with no service worker gets its page from the server at every open; its open tabs are without-worker.ts's.
// Anything else (slow, offline, in doubt) leaves the page that is open and #1031's safe moments, exactly as before.

/**
 * How long the server may take to say its build. A few bytes that take longer mean a link on which a screen's files cannot come in
 * time, and fetching them would only slow the figures the person is waiting for: nothing is fetched, and the update comes later.
 */
export const OPEN_CHECK_MS = 700;
/** The whole of it, from the start of the app to the reload. */
export const OPEN_LIMIT_MS = 3_000;
/** Coming back after this long in the background counts as opening the app. */
export const LONG_AWAY_MS = 30 * 60_000;

export type Opened = 'not-asked' | 'same' | 'busy' | 'late' | 'reloaded';

export interface OpenDeps {
  /** The build this page runs (the mark in its index.html); empty in development, where nothing is asked. */
  build: string;
  /** Whether a reload may be made for this open at all, and be counted. */
  mayReload: () => boolean;
  /** Whether this tab reloaded for that build before: never twice. */
  tried: (build: string) => boolean;
  /** The build the web server serves, or null when it does not say. */
  serverBuild: () => Promise<string | null>;
  /** Nothing touched since the open, and nothing unsaved, typed or on its way on this page. */
  pageSafe: () => boolean;
  /** Nothing kept on the phone that waits for the person or for the server; false when it cannot be read. */
  storesSafe: () => Promise<boolean>;
  /** Gets the new page and its first files ready on the phone; false when they could not be had. */
  prepare: (build: string, ms: number) => Promise<boolean>;
  /** Resolves once no refresh of the session is on its way: a reload would lose the new cookie, and with it the sign-in. */
  sessionSettled: () => Promise<void>;
  sessionBusy: () => boolean;
  /** The app's loading screen over the page, for the moment of the reload. */
  cover: () => void;
  /** Counts the one reload, in a way that outlives it; false when it may not be made. */
  claim: (build: string) => boolean;
  reload: () => void;
  now: () => number;
}

/** One open of the app: the decisions, with the browser behind `deps` so they can be tested. */
export async function openNewest(deps: OpenDeps): Promise<Opened> {
  const started = deps.now();
  const left = () => OPEN_LIMIT_MS - (deps.now() - started);
  if (!deps.build || !deps.mayReload()) return 'not-asked';
  const build = await within(deps.serverBuild(), OPEN_CHECK_MS, null);
  if (!build || build === deps.build) return 'same';
  if (deps.tried(build) || !deps.pageSafe()) return 'busy';
  // The page that is open stays in use meanwhile: a slow phone loses nothing by asking, and any touch keeps the page as it is.
  if (!(await within(deps.storesSafe(), left(), false)) || !deps.pageSafe()) return 'busy';
  const ready = Promise.all([deps.prepare(build, left()), deps.sessionSettled()]).then(([prepared]) => prepared);
  if (!(await within(ready, left(), false))) return 'late';
  // Everything is asked again: the wait was long enough for a key, or for another tab to keep a sale.
  if (!(await within(deps.storesSafe(), left(), false))) return 'busy';
  if (!deps.pageSafe() || deps.sessionBusy()) return 'busy';
  if (!deps.claim(build)) return 'not-asked';
  deps.cover();
  deps.reload();
  return 'reloaded';
}

const TRIED = 'bms.openTried';
const SEEN = 'bms.openSeen';

function tabStorage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

const triedBuilds = (storage: Storage): string[] => {
  try {
    const kept: unknown = JSON.parse(storage.getItem(TRIED) ?? '[]');
    return Array.isArray(kept) ? kept.filter((b): b is string => typeof b === 'string') : [];
  } catch {
    return [];
  }
};

/** Whether this tab reloaded for `build` before. A storage that cannot be read says yes: in doubt, no reload. */
export function wasTried(build: string, storage: Storage | null = tabStorage()): boolean {
  if (!storage) return true;
  try {
    return triedBuilds(storage).includes(build);
  } catch {
    return true;
  }
}

/**
 * Counts the reload for `build` in this tab's storage, which outlives it, together with the app's one reload a minute. False
 * when the storage does not hold it: a reload that cannot be counted is never made.
 */
export function claimOpen(build: string, storage: Storage | null = tabStorage(), now = Date.now()): boolean {
  if (!storage || wasTried(build, storage) || reloadClaimState(now, storage) !== 'free') return false;
  try {
    storage.setItem(TRIED, JSON.stringify([...triedBuilds(storage), build].slice(-10)));
  } catch {
    return false;
  }
  return wasTried(build, storage) && claimReload(now, storage);
}

/**
 * Whether this tab's storage outlives a reload. Every start of the app leaves a mark; a page that says it was reloaded and finds
 * none has a storage that forgets, where a reload could never be counted.
 */
export function storageHolds(reloaded: boolean, storage: Storage | null = tabStorage()): boolean {
  if (!storage) return false;
  try {
    const seen = storage.getItem(SEEN) === '1';
    storage.setItem(SEEN, '1');
    return storage.getItem(SEEN) === '1' && (seen || !reloaded);
  } catch {
    return false;
  }
}

// What the stores of the app's own forms say. Read by name rather than through those modules, which would pull the shop's and the
// lender's screens into the app's first file; open-newest.dom.test.tsx fills each store with its own code, so a renamed key fails there.
const BUSY_DRAFT = 'retail-draft-busy:';
const DRAFT = 'retail-draft:';
const KEPT_FORM = 'bms-kept-form:';
const COUNT = 'bms.count.';

function entries(storage: Storage): [string, string][] {
  const all: [string, string][] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key !== null) all.push([key, storage.getItem(key) ?? '']);
  }
  return all;
}

/** A cart or money form in this tab, or one whose request went out with no answer yet known. */
export function draftKept(storage: Storage): boolean {
  return entries(storage).some(([key, value]) => {
    if (key.startsWith(BUSY_DRAFT)) return value === '1';
    return key.startsWith(DRAFT) && Boolean((JSON.parse(value) as { sent?: unknown } | null)?.sent);
  });
}

/** An unfinished member or loan form, or a stock count in progress, on this phone. */
export function phoneWorkKept(storage: Storage): boolean {
  return entries(storage).some(([key, value]) => {
    if (key.startsWith(KEPT_FORM)) return true;
    if (!key.startsWith(COUNT)) return false;
    const saved = JSON.parse(value) as { counts?: object; packCounts?: object } | null;
    return Object.keys(saved?.counts ?? {}).length + Object.keys(saved?.packCounts ?? {}).length > 0;
  });
}

/** Nothing kept on the phone waits for the person or for the server; anything unreadable counts as work. */
export async function storesSafe(
  read: { tab: () => Storage; phone: () => Storage; outbox: () => Promise<{ state: string }[]> } = {
    tab: () => window.sessionStorage,
    phone: () => window.localStorage,
    outbox: () => deviceStore().allOutbox(),
  },
): Promise<boolean> {
  try {
    if (draftKept(read.tab()) || phoneWorkKept(read.phone())) return false;
    // Whoever's sale it is: a shared phone's outbox is the shop's money.
    return (await read.outbox()).every((item) => item.state === 'sent' || item.state === 'discarded');
  } catch {
    return false;
  }
}

const workers = () => (typeof navigator !== 'undefined' && 'serviceWorker' in navigator ? navigator.serviceWorker : undefined);

const LANDING = /^\/(staff\/?)?$/;

/** Whether the page itself still shows its loader; this check's own cover shows one too, which does not count. */
const pageLoading = () => [...document.querySelectorAll('.brand-loader')].some((loader) => !loader.closest('.app-opening'));

/** The main address and the installed app's start only lead to the person's own screen: that is the one whose files are needed. */
async function landed(until: number): Promise<boolean> {
  if (!LANDING.test(new URL(openedAt).pathname)) return true;
  while (pageLoading() || window.location.search.includes('start=main')) {
    if (Date.now() >= until) return false;
    await new Promise((done) => setTimeout(done, 50));
  }
  return true;
}

/** The page's own requests are over when none was on its way for this long: one answer often asks for the next. */
const QUIET_MS = 200;
const refreshSettledBy = (until: number) => within(refreshSettled().then(() => true), until - Date.now(), false);

/** The new page and the opened screen's files, through the worker in charge, or through the new one if it takes over meanwhile. */
async function prepare(build: string, address: string, ms: number): Promise<boolean> {
  const sw = workers();
  const until = Date.now() + ms;
  // The figures come first: a screen's hundred files on the same link would hold them up for a person on a slow one.
  if (!sw || !(await landed(until)) || !(await refreshSettledBy(until)) || !(await pageHasItsFigures(QUIET_MS, until))) return false;
  performance.mark('bms-open-fetch');
  // Where the app went by itself counts beside what was opened: a sign-in, or the person's own first screen.
  const urls = [...new Set([address, window.location.href].map(withoutHash))];
  return new Promise<boolean>((resolve) => {
    const ask = async () => {
      const asked = sw.controller;
      const left = until - Date.now();
      const answer = await askWorker<{ ok?: boolean }>(asked, { type: 'BMS_OPEN_BUILD', build, urls, within: left }, left);
      // Replaced while it was asked: the new worker's own answer is the one that counts.
      if (sw.controller === asked || answer?.ok) {
        sw.removeEventListener('controllerchange', again);
        resolve(answer?.ok === true);
      }
    };
    const again = () => void ask();
    sw.addEventListener('controllerchange', again);
    void ask();
  });
}

async function askServerBuild(): Promise<string | null> {
  const response = await fetch('/app-build.json', { cache: 'no-store' });
  if (!response.ok) return null;
  // A server from before #1425 answers the page itself, which is no JSON.
  const said = (await response.json()) as { build?: unknown };
  return typeof said.build === 'string' && /^[0-9a-f]{16}$/.test(said.build) ? said.build : null;
}

// The address the person opened, before the app sent them anywhere: an old app does not know a new screen's address, and a link's
// token after the # is taken out of the address as the app starts.
const openedAt = typeof window === 'undefined' ? '' : window.location.href;

const withoutHash = (href: string) => href.split('#')[0] ?? href;

/** Loads the page again at `href`, always as a reload, so the next page can tell. */
function reloadAt(href: string): void {
  if (href !== window.location.href) {
    // The browser's own replaceState: the router wraps history's and would open the screen in the page that is going.
    History.prototype.replaceState.call(window.history, null, '', href);
  }
  window.location.reload();
}

const online = () => navigator.onLine !== false && !appKnownOffline();

let lastTouch = Number.NEGATIVE_INFINITY;
/** The fields the person typed into, for a page that was in use before it went to the background. */
const typedFields = new WeakSet<Element>();

function onTouch(event: Event): void {
  const target = event.target;
  // A tap on the loading screen itself reaches nothing under it.
  if (event.type !== 'keydown' && event.type !== 'input' && target instanceof Element && target.closest('.app-opening')) return;
  lastTouch = performance.now();
  if (event.type === 'input' && target instanceof Element) typedFields.add(target);
}

/** Only fields still on the page are looked at, and none is held: a screen that closed must be free to go (review of #1427). */
const typedLeft = (): boolean =>
  [...document.querySelectorAll<HTMLInputElement>('input, textarea, select')].some((field) => typedFields.has(field) && field.value !== '');

let running = false;

/** Runs the check once, for a cold open or for a return after a long time; never two at a time. */
async function run(cold: boolean): Promise<Opened> {
  if (running) return 'not-asked';
  running = true;
  const since = performance.now();
  const address = () => (cold ? openedAt : window.location.href);
  try {
    const opened = await openNewest({
      build: pageBuild(),
      // With no worker in charge the page came from the server itself a moment ago.
      mayReload: () => Boolean(workers()?.controller) && online() && !logoutPending() && reloadClaimState() === 'free',
      tried: wasTried,
      serverBuild: askServerBuild,
      // On a cold open a write that already went out may have spent the link's one-time token: the address is not opened again.
      pageSafe: () =>
        (cold ? lastTouch === Number.NEGATIVE_INFINITY && !updater.wrote : lastTouch < since) &&
        updater.safe() && !typedLeft() && !forcedUpdate() && online(),
      storesSafe,
      prepare: (build, ms) => prepare(build, address(), ms),
      sessionSettled: refreshSettled,
      sessionBusy: refreshing,
      cover: () => {
        showOpening(true);
        // A browser that does not reload after all gets its page back.
        setTimeout(() => showOpening(false), 10_000);
      },
      claim: claimOpen,
      reload: () => reloadAt(address()),
      now: () => performance.now(),
    });
    // Said in the browser's own timeline, for the tests and for anyone looking into why a phone opened old.
    performance.mark(`bms-open-${opened}`);
    return opened;
  } finally {
    running = false;
  }
}

const buildOf = async (worker: ServiceWorker | null | undefined) => (await askWorker<{ build?: string }>(worker, { type: 'BMS_WHICH_BUILD' }, 2_000))?.build;
/** Whether this page started under a worker of another build: an old page after an update, or a new one opened ahead of its worker. */
let startedUnderOther: Promise<boolean> = Promise.resolve(false);

/**
 * A new worker has taken over. A page of the new build opened ahead of it already runs what that worker brings: there is nothing to
 * replace, so no notice and no second reload. Any other page is an old one, as before.
 */
export async function workerTookOver(): Promise<void> {
  const own = pageBuild();
  if (own && (await startedUnderOther)) {
    const active = await workers()?.getRegistration().then((r) => r?.active, () => undefined);
    if ((await buildOf(active)) === own) return;
  }
  updater.workerChanged();
}

/** Started once by main.tsx: the check of this open, and of every return after a long time in the background. */
export function startOpenNewest(): void {
  for (const type of ['pointerdown', 'touchstart', 'keydown', 'wheel', 'input'] as const) {
    document.addEventListener(type, onTouch, { passive: true, capture: true });
  }
  const controller = workers()?.controller;
  if (controller && pageBuild()) startedUnderOther = buildOf(controller).then((build) => build !== undefined && build !== pageBuild());
  const navigation = performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined;
  const holds = storageHolds(navigation?.type === 'reload');
  let hiddenAt: number | null = null;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') {
      hiddenAt ??= Date.now();
      return;
    }
    const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
    hiddenAt = null;
    if (away >= LONG_AWAY_MS) void run(false);
  });
  if (holds) void run(true);
}
