// What the phone's caches say of the build saved on it (issue #1053, ADR-150; the service worker writes them, public/offline-sw.js).
// This file imports nothing, and must stay so: the updater (stale-app.tsx) reads it, the API client imports the updater, and an import from
// here of anything that uses the client would be a circle in which a class is not there yet (issue #1433). readiness.test.ts holds it.

const STATUS_CACHE = 'bms-offline-status';
const READY_KEY = '/__bms-offline-ready';
const ACTIVE_KEY = '/__bms-offline-active';
const BUILDS_KEY = '/__bms-offline-builds';

export interface Readiness {
  ready: boolean;
  /** When the build of the active worker was fully saved (ISO), while ready. */
  savedAt?: string;
  /** That build, while ready. */
  build?: string;
  /** The browser has no service worker, so the app can never be kept for offline here. */
  unsupported?: boolean;
}

/** The build of the page that is open: the mark vite.config.ts writes into index.html; empty in development. */
export const pageBuild = (): string => document.querySelector('meta[name="bms-build"]')?.getAttribute('content') ?? '';

/** How long the worker in charge may take to say its build; one from before #1541 never does. */
export const WHICH_BUILD_MS = 1_500;

/** The build of the worker in charge of this page, asked of the worker itself; empty when it does not say. */
export const buildInCharge = (): Promise<string> => buildOf(inCharge());

/** The build of any worker of this phone, one that is installing too, asked of the worker itself; empty when it does not say. */
export const buildOf = (worker: ServiceWorker | null | undefined): Promise<string> => told(worker, 'BMS_WHICH_BUILD');

/** Asks the worker in charge to leave to the browser for a while what it does not hold, and `files` (issue #1747, public/offline-sw.js); whether it answered. */
export const stepAside = async (files: string[] = []): Promise<boolean> => (await told(navigator.serviceWorker?.controller, 'BMS_STEP_ASIDE', { files })) !== '';

/** Sends the worker `type`; the build it answers with, empty when no answer comes in time. */
function told(worker: ServiceWorker | null | undefined, type: string, more: object = {}, looks = 1, look = WHICH_BUILD_MS): Promise<string> {
  if (!worker?.postMessage || typeof MessageChannel === 'undefined') return Promise.resolve('');
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const end = (build: string) => {
      clearInterval(timer);
      port1.close();
      resolve(build);
    };
    const timer = setInterval(() => --looks <= 0 && end(''), look);
    port1.onmessage = (event: MessageEvent<unknown>) => end(typeof event.data === 'string' ? event.data : '');
    try {
      worker.postMessage({ type, ...more }, [port2]);
    } catch {
      // A browser may refuse a message to a worker that was replaced: no answer comes.
      end('');
    }
  });
}

/** A worker in charge that says nothing for this many looks, 4 seconds in all, is taken for dead. Looks and not one long wait: a phone too busy
 * to run this page, or one that slept, makes none of them meanwhile. */
const DEAD_LOOKS = 16;
const DEAD_LOOK_MS = 250;
/** How long the new worker may take before nobody waits for it any more. */
const NEW_WORKER_MS = 10_000;
/** How long one that is installed may wait to be in charge: WebKit lets it at once, Chromium not before the dead one has ended. */
const TAKES_OVER_MS = 3_000;

/** The new worker of this page, from when it is asked for. Kept once the browser has it, so it happens once in the life of a page. */
let revived: Promise<void> | null = null;

/** The worker in charge of this page. */
export const inCharge = () => (typeof navigator === 'undefined' ? null : (navigator.serviceWorker?.controller ?? null));

/** What became of the worker that something was asked through. */
export type Asked = 'alive' | 'replaced' | 'stuck';

/**
 * Puts a new worker in the place of one that answers nothing at all (issue #1747, ADR-088 decision 16): every request of the page waits for that
 * one, those to the server too. It is asked itself, without the network, so a slow line is never taken for this. The other of two addresses of
 * the same script makes the browser install it anew in the same registration, so all that is saved is taken over; two tabs ask for the same
 * address, which the browser installs once.
 *
 * Judged is `asked`, whoever is in charge by now: 'replaced' when it is dead and another is in charge, this tab's or another tab's; 'stuck' when it
 * is dead and still in charge: the new one could not be fetched, takes long to install, or is kept waiting. It may take over later.
 */
export async function reviveWorker(asked = inCharge()): Promise<Asked> {
  if (!asked || (await told(asked, 'BMS_WHICH_BUILD', {}, DEAD_LOOKS, DEAD_LOOK_MS)) !== '') return 'alive';
  if (inCharge() === asked) await (revived ??= putNewWorker(asked));
  return inCharge() === asked ? 'stuck' : 'replaced';
}

/** Whether the worker in charge answers nothing (issue #1760): then nothing reaches the server, and nobody knows how the internet is. */
let silent = false;
const hearsOfIt = new Set<() => void>();
let looking: Promise<void> | null = null;

/** Only for words. What is kept on the phone goes by the app's connectivity alone, which is off with a dead worker as with a dead line. */
export const workerIsSilent = (): boolean => silent;
export function onWorkerSilent(changed: () => void): () => void {
  hearsOfIt.add(changed);
  return () => void hearsOfIt.delete(changed);
}

/** One function for every time, so the browser keeps one listener however often a worker goes silent and recovers (issue #1770). */
const lookAtTheNewOne = () => void lookAtWorker();

/**
 * Asks the worker in charge, without the network, whether it is there. One that says nothing for WHICH_BUILD_MS is called silent, and asked a few
 * times more, since a slow phone may take longer to start it. Asked with every ping, so it is known before two late pings say offline.
 */
export function lookAtWorker(): Promise<void> {
  const say = (now: boolean) => {
    if (now === silent) return;
    silent = now;
    if (now) navigator.serviceWorker?.addEventListener?.('controllerchange', lookAtTheNewOne, { once: true });
    hearsOfIt.forEach((changed) => changed());
  };
  return (looking ??= (async () => {
    let quiet = 0;
    for (let looks = 0; quiet < 4 && looks < 8; looks += 1) {
      const worker = inCharge();
      const answers = !worker || (await buildOf(worker)) !== '';
      // Another took over meanwhile: what this one said counts for nothing, and the new one is asked next, once this look is over (issue #1766).
      if (inCharge() !== worker) continue;
      say(!answers);
      if (answers) return;
      quiet += 1;
    }
  })().finally(() => (looking = null)));
}

/** Ends when the new worker is in charge, or when nobody waits for it any more. */
async function putNewWorker(dead: ServiceWorker): Promise<void> {
  // The next tap may ask for it again: with no internet it cannot be fetched.
  const failed = () => void (revived = null);
  const sw = navigator.serviceWorker;
  const over = new Promise<void>((resolve) => {
    sw.addEventListener('controllerchange', () => resolve(), { once: true });
    setTimeout(resolve, NEW_WORKER_MS);
  });
  try {
    const asking = sw.register(new URL(dead.scriptURL).search ? '/sw.js' : '/sw.js?again', { scope: '/' });
    // Also when that is known only after nobody waits any more.
    asking.catch(failed);
    const reg = await Promise.race([over, asking]);
    if (reg) await Promise.race([over, heldBack(reg, failed)]);
  } catch {
    failed();
  }
}

/** Ends when the browser keeps the installed worker out of charge, or when it could not be installed, which `failed` hears of. */
function heldBack(reg: ServiceWorkerRegistration, failed: () => void): Promise<void> {
  return new Promise((resolve) => {
    const next = reg.installing ?? reg.waiting;
    const look = () => {
      if (next?.state === 'installed') setTimeout(resolve, TAKES_OVER_MS);
      if (next?.state !== 'redundant') return;
      failed();
      resolve();
    };
    next?.addEventListener('statechange', look);
    look();
  });
}

async function json<T>(response: Response | undefined): Promise<T | null> {
  return response ? ((await response.json()) as T) : null;
}

/**
 * What a cold start with no network would find in this phone's caches now: the active worker's build marked saved, and its
 * own cache (`bms-assets-<build>`, public/offline-sw.js) holding its page, its list and every script and style the list needs.
 */
export async function offlineReadiness(
  store: CacheStorage | undefined = typeof caches === 'undefined' ? undefined : caches,
  hasWorker: boolean = typeof navigator !== 'undefined' && 'serviceWorker' in navigator,
): Promise<Readiness> {
  if (store === undefined || !hasWorker) return { ready: false, unsupported: true };
  try {
    const active = await json<{ build?: string }>(await store.match(ACTIVE_KEY, { cacheName: STATUS_CACHE }));
    const mark = await json<{ build?: string; savedAt?: string }>(await store.match(READY_KEY, { cacheName: STATUS_CACHE }));
    if (!active?.build || mark?.build !== active.build) return { ready: false };
    const name = `bms-assets-${active.build}`;
    if (!(await store.has(name))) return { ready: false };
    const own = await store.open(name);
    const files = await json<{ build?: string; shell?: string[]; required?: string[] }>(await own.match('/offline-files.json'));
    if (!(await own.match('/index.html')) || files?.build !== active.build) return { ready: false };
    for (const path of [...(files.shell ?? []).filter((p) => p.startsWith('assets/')), ...(files.required ?? [])]) {
      if (!(await own.match(`/${path}`))) return { ready: false };
    }
    return { ready: true, savedAt: mark.savedAt, build: active.build };
  } catch {
    return { ready: false };
  }
}

/**
 * The newest build a worker of this phone noted, which it does before it saves the first file (public/offline-sw.js); empty when that is
 * the build in charge, so nothing new is known. For a new worker that does not say its build itself.
 */
export async function newestNoted(store: CacheStorage = caches): Promise<string> {
  const builds = await json<string[]>(await store.match(BUILDS_KEY, { cacheName: STATUS_CACHE }));
  const active = await json<{ build?: string }>(await store.match(ACTIVE_KEY, { cacheName: STATUS_CACHE }));
  const newest = builds?.[builds.length - 1] ?? '';
  return newest === active?.build ? '' : newest;
}

/** How much of a build is on this phone: the files saved out of the files it needs, and whether that is all of it, its page included. */
export interface SavedBuild {
  build: string;
  saved: number;
  needed: number;
  whole: boolean;
}

/**
 * Counts what the phone holds of `build` (issue #1594), from the list the worker writes there first and the files themselves. A file copied
 * from an older build and one kept from a try that was cut short are there like any other; what the list does not name is not counted. Null
 * while there is nothing to count. It only reads: a cache that is not there is never made.
 */
export async function savedOf(build: string, store: CacheStorage = caches): Promise<SavedBuild | null> {
  const name = `bms-assets-${build}`;
  if (!build || !(await store.has(name))) return null;
  const own = await store.open(name);
  const files = await json<{ build?: string; shell?: string[]; required?: string[] }>(await own.match('/offline-files.json'));
  const needed = [...(files?.shell ?? []), ...(files?.required ?? [])].map((path) => `/${path}`);
  if (files?.build !== build || needed.length === 0) return null;
  const held = new Set((await own.keys()).map((request) => new URL(request.url).pathname));
  const saved = needed.filter((path) => held.has(path)).length;
  return { build, saved, needed: needed.length, whole: saved === needed.length && held.has('/index.html') };
}

/**
 * Whether loading the page again with no network would open another build than this page's, saved whole on the phone: an old page kept
 * open over later updates may ask for a screen file that is gone, while the worker in charge can open every screen of its own build.
 */
export async function otherBuildSaved(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.serviceWorker?.controller) return false;
  const own = pageBuild();
  const { ready, build } = await offlineReadiness();
  return own !== '' && ready && build !== own;
}

/**
 * Whether the worker in charge is a newer one than this page's: its build is saved whole, and this page's is one it says
 * was on this phone before it (all of them, since a page may sleep through more than one release). A page loaded past the worker (a forced reload) is of a build the worker never replaced, so it is never called old.
 */
export async function replacedByWorker(): Promise<boolean> {
  if (!(await otherBuildSaved())) return false;
  try {
    const mark = await json<{ previous?: string | null; older?: string[] }>(await caches.match(READY_KEY, { cacheName: STATUS_CACHE }));
    return mark?.previous === pageBuild() || (mark?.older ?? []).includes(pageBuild());
  } catch {
    return false;
  }
}
