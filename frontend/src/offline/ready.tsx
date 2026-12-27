import { useEffect, useState } from 'react';
import { useDeviceOnline } from '../app/refresh-button';
import { figuresTime } from './read-cache';
import { offlineReadiness, type Readiness } from './readiness';

// Ready for offline (issue #1053, ADR-150): whether the app itself is saved on this phone, so a cold start with the data off
// opens it rather than Chrome's own offline page, and when it was saved. The service worker (public/offline-sw.js) saves
// the build's page and files in a cache of its own, `bms-assets-<build>` (during an update's install, or in the
// background after a first one), and marks the build ready in the cache bms-offline-status; the page reads the same caches, so
// the line on More says what a cold start would find right now, after an eviction or a cleared cache too. The app asks the worker to save on every start,
// when the connection comes back and when a new worker takes over, and asks the browser to keep the storage once installed.

const SAVED_EVENT = 'bms-offline-saved';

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

/** How often it is looked whether the page is quiet, and how many quiet looks in a row are asked for. */
const QUIET_LOOK_MS = 1_000;
const QUIET_LOOKS = 3;
let looking: ReturnType<typeof setInterval> | undefined;

/**
 * Has the worker save the rest (fonts, help pictures, the areas staff do not open) once the page has read what it shows (issue #1622). The
 * worker of a new version asked for them the moment it took over, some 30 files beside the first questions of the screen that opened.
 */
function saveTheRestOnceQuiet(quiet: () => boolean): void {
  clearInterval(looking);
  let seen = 0;
  looking = setInterval(() => {
    seen = quiet() ? seen + 1 : 0;
    if (seen < QUIET_LOOKS) return;
    clearInterval(looking);
    void navigator.serviceWorker.ready.then((registration) => registration.active?.postMessage({ type: 'BMS_SAVE_THE_REST' })).catch(() => {});
  }, QUIET_LOOK_MS);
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

/**
 * Started once by main.tsx: keep the storage, save for offline now, again when back online and when a new worker takes over; the rest each time
 * once the page is `quiet`, with nothing more to read.
 */
export function startOfflineSaving(quiet: () => boolean = () => true): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  keepOnPhone();
  navigator.serviceWorker.addEventListener('message', (event: MessageEvent<{ type?: string } | null>) => {
    if (event.data?.type === 'BMS_OFFLINE_SAVED') window.dispatchEvent(new Event(SAVED_EVENT));
  });
  const save = () => {
    saveForOffline();
    saveTheRestOnceQuiet(quiet);
  };
  navigator.serviceWorker.addEventListener('controllerchange', save);
  window.addEventListener('online', save);
  save();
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
