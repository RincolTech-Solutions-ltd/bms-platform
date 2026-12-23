import { useEffect, useState } from 'react';
import { useDeviceOnline } from '../app/refresh-button';
import { figuresTime } from './read-cache';

// Ready for offline (issue #1053, ADR-150): whether the app itself is saved on this phone, so a cold start with the data off
// opens it rather than Chrome's own offline page, and when it was saved. The service worker (public/offline-sw.js) precaches
// the shell and saves the build's files in a cache of its own, `bms-assets-<build>` (during an update's install, or in the
// background after a first one), and marks the build ready in the cache bms-offline-status; the page reads the same caches, so
// the line on More says what a cold start would find right now, after an eviction or a cleared cache too. The app asks the worker to save on every start,
// when the connection comes back and when a new worker takes over, and asks the browser to keep the storage once installed.

const STATUS_CACHE = 'bms-offline-status';
const READY_KEY = '/__bms-offline-ready';
const ACTIVE_KEY = '/__bms-offline-active';
const SAVED_EVENT = 'bms-offline-saved';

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

/** The one plain line: "Ready for offline: yes, saved today at 14:05", or no and what to do. Null while it is being checked. */
export function readyWords(readiness: Readiness | null, now: number, online: boolean, zone?: string): string {
  if (readiness === null) return 'Ready for offline: checking.';
  if (readiness.unsupported) return 'Ready for offline: no. This browser cannot keep the app on the phone; use Chrome.';
  if (readiness.ready) {
    const at = readiness.savedAt ? Date.parse(readiness.savedAt) : Number.NaN;
    return Number.isNaN(at) ? 'Ready for offline: yes.' : `Ready for offline: yes, saved ${figuresTime(at, Math.max(now, at), zone)}.`;
  }
  return online
    ? 'Ready for offline: no. The app is saving itself on this phone now; keep it open with the internet on.'
    : 'Ready for offline: no. Open the app once with the internet on to save it on this phone.';
}

/** Asks the active service worker to save the files of its build that are not saved yet (it does nothing once all are). */
export function saveForOffline(): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  void navigator.serviceWorker.ready.then((registration) => registration.active?.postMessage({ type: 'BMS_SAVE_FOR_OFFLINE' })).catch(() => {});
}

/** Once the app is installed, asks the browser not to clear its storage under pressure (it may still say no). */
export function keepOnPhone(): void {
  try {
    const shown = (mode: string) => window.matchMedia?.(`(display-mode: ${mode})`).matches === true;
    const installed = shown('standalone') || shown('fullscreen') || shown('minimal-ui') || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    if (installed) void navigator.storage?.persist?.().catch(() => false);
  } catch {
    // A browser without the storage manager keeps what it keeps.
  }
}

/** Started once by main.tsx: keep the storage, save for offline now, again when back online and when a new worker takes over. */
export function startOfflineSaving(): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  keepOnPhone();
  navigator.serviceWorker.addEventListener('message', (event: MessageEvent<{ type?: string } | null>) => {
    if (event.data?.type === 'BMS_OFFLINE_SAVED') window.dispatchEvent(new Event(SAVED_EVENT));
  });
  navigator.serviceWorker.addEventListener('controllerchange', saveForOffline);
  window.addEventListener('online', saveForOffline);
  saveForOffline();
}

/** The line on More: checked when shown, when the worker says it saved, and when the connection changes. */
export function OfflineReady() {
  const online = useDeviceOnline();
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  useEffect(() => {
    let live = true;
    const check = () => {
      void offlineReadiness().then((r) => {
        if (live) setReadiness(r);
      });
    };
    check();
    window.addEventListener(SAVED_EVENT, check);
    return () => {
      live = false;
      window.removeEventListener(SAVED_EVENT, check);
    };
  }, [online]);
  return (
    <p className="more-offline" data-testid="offline-ready">
      {readyWords(readiness, Date.now(), online)}
    </p>
  );
}
