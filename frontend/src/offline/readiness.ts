// What the phone's caches say of the build saved on it (issue #1053, ADR-150; the service worker writes them, public/offline-sw.js).
// This file imports nothing, and must stay so: the updater (stale-app.tsx) reads it, the API client imports the updater, and an import from
// here of anything that uses the client would be a circle in which a class is not there yet (issue #1433). readiness.test.ts holds it.

const STATUS_CACHE = 'bms-offline-status';
const READY_KEY = '/__bms-offline-ready';
const ACTIVE_KEY = '/__bms-offline-active';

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
export function buildInCharge(): Promise<string> {
  const worker = typeof navigator === 'undefined' ? null : navigator.serviceWorker?.controller;
  if (!worker?.postMessage || typeof MessageChannel === 'undefined') return Promise.resolve('');
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const end = (build: string) => {
      clearTimeout(timer);
      port1.close();
      resolve(build);
    };
    const timer = setTimeout(() => end(''), WHICH_BUILD_MS);
    port1.onmessage = (event: MessageEvent<unknown>) => end(typeof event.data === 'string' ? event.data : '');
    worker.postMessage({ type: 'BMS_WHICH_BUILD' }, [port2]);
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
