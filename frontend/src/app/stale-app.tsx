import { createLazyRoute, type ErrorComponentProps } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { reportPreloadError } from './auto-update';
import { hasUnsavedWork } from './unsaved-work';
import { appKnownOffline } from '../offline/connectivity';
import { otherBuildSaved } from '../offline/readiness';

// After a deploy the screens are split into new files with new names (ADR-009), and the old ones are gone.
// A phone still running the app it loaded before the deploy then fails to open the next screen with
// "Importing a module script failed" (Safari) or "Failed to fetch dynamically imported module" (Chrome).
// Loading the page again picks up the new app, so the app does that once by itself.

// The last two cover a host that answers a missing file with the page itself instead of a 404.
const STALE =
  /Importing a module script failed|Failed to fetch dynamically imported module|error loading dynamically imported module|Unable to preload CSS|is not a valid JavaScript MIME type|disallowed MIME type/i;
const KEY = 'bms.staleReloadAt';
// One reload per minute at most, so a screen that is really broken does not reload for ever.
const QUIET_MS = 60_000;

/** Whether `error` is the browser failing to load a screen file that a newer deploy replaced. */
export const isStaleAppError = (error: unknown) => STALE.test(error instanceof Error ? error.message : String(error ?? ''));

/** Session storage, or null where the browser refuses it (blocked site data, some locked-down browsers). */
const sessionStore = (): Storage | null => {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
};

/**
 * Claims the one reload allowed this minute; true when the caller should reload now. Without working
 * storage the reload cannot be counted, so it is never claimed and the person gets the button instead:
 * a missing file that a reload does not fix must not reload for ever.
 */
export function claimReload(now = Date.now(), storage: Storage | null = sessionStore()): boolean {
  if (!storage) return false;
  try {
    const seen = storage.getItem(KEY);
    if (seen && now - Number(seen) < QUIET_MS) return false;
    storage.setItem(KEY, String(now));
    return storage.getItem(KEY) === String(now);
  } catch {
    return false;
  }
}

/**
 * Whether claimReload would succeed now, without claiming (#576): 'free' it would, 'wait' a reload ran less than a minute ago,
 * 'never' the reloads cannot be counted here. A storage that forgets what it is given reads 'free' and fails the claim itself.
 */
export function reloadClaimState(now = Date.now(), storage: Storage | null = sessionStore()): 'free' | 'wait' | 'never' {
  if (!storage) return 'never';
  try {
    const seen = storage.getItem(KEY);
    return seen && now - Number(seen) < QUIET_MS ? 'wait' : 'free';
  } catch {
    return 'never';
  }
}

/**
 * How long the new app may take to arrive before the page reloads anyway. An iPhone saving the ~230 files of a new
 * app over mobile data needs far more than the 3 s first chosen, and a reload stops the download, so every tap of
 * "Load the page again" started it over and the phone never got the new app (Hillary's iPhone, 24 Oct 2026).
 */
const UPDATE_LIMIT_MS = 45_000;
/** How long asking the server for a newer worker may take; a hung request must not hold the page for the full limit. */
const CHECK_LIMIT_MS = 5_000;

/** The Load the page again button's own, on a tap: loads the newest app, or offline the build saved whole on the phone. */
export const loadOnTap = () => loadFreshApp(undefined, undefined, true);

export const OFFLINE_MESSAGE = 'You are offline. The app will update when you are back online.';

/**
 * How long a screen's own file may take to arrive before the screen says so instead of loading for ever (issue #1053). With
 * the service worker the file comes from the phone at once; without one (iOS Chrome, ADR-150) a file never saved on the
 * phone can wait on a network that never answers, and the app stayed on Loading for ever. The request is abandoned, never
 * aborted: a late file still loads for the next try.
 */
export const SCREEN_FILE_MS = 15_000;
export const NOT_SAVED_WORDS = 'No internet, and this screen is not saved on this phone yet. It opens when the internet is back.';

/** A file that did not arrive within its deadline. */
export class ScreenFileMissing extends Error {}

/** `loading`, or a ScreenFileMissing rejection once `ms` pass with no answer. */
export function fileWithin<T>(loading: Promise<T>, ms: number = SCREEN_FILE_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ScreenFileMissing(NOT_SAVED_WORDS)), ms);
  });
  return Promise.race([loading, late]).finally(() => clearTimeout(timer));
}

/** How long the check that the server answers may take, and how often the stand-in screen asks again. */
const ANSWER_MS = 3_000;
const ASK_AGAIN_MS = 30_000;

/** Whether our own server answers now (`/healthz` within ANSWER_MS, abandoned past it, never aborted); never asked offline. */
export async function serverAnswers(): Promise<boolean> {
  if (isOffline()) return false;
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), ANSWER_MS);
    fetch('/healthz', { cache: 'no-store' }).then(
      (r) => {
        clearTimeout(timer);
        resolve(r.ok);
      },
      () => {
        clearTimeout(timer);
        resolve(false);
      },
    );
  });
}

/** Stands in for a screen whose file never arrived: the plain line and Load the page again. Once the server answers again (the
 * browser's online event, or a check every 30 seconds) it loads the app again by itself unless something on the page is unsaved.
 * Never a reload offline, which would show the browser's own page. */
export function ScreenNotSaved() {
  const [getting, setGetting] = useState(false);
  useEffect(() => {
    let done = false;
    const back = async () => {
      if (done || hasUnsavedWork() || !(await serverAnswers())) return;
      done = true;
      void loadFreshApp();
    };
    const timer = window.setInterval(() => void back(), ASK_AGAIN_MS);
    const online = () => void back();
    window.addEventListener('online', online);
    return () => {
      done = true;
      window.clearInterval(timer);
      window.removeEventListener('online', online);
    };
  }, []);
  if (getting) return <p role="status">Getting the new version of the app… This can take a minute on a phone.</p>;
  return (
    <div role="alert" className="alert alert-info">
      <p>{NOT_SAVED_WORDS}</p>
      <button
        type="button"
        className="btn btn-primary"
        onClick={() => {
          setGetting(true);
          void loadOnTap().then(() => setGetting(false));
        }}
      >
        Load the page again
      </button>
    </div>
  );
}

const NOT_SAVED_ROUTE = createLazyRoute('/' as never)({ component: ScreenNotSaved });
/** Whatever export a route asks of a screen file that never arrived (Route, CreditRoute, ...) is the stand-in screen. */
// Never thenable: a promise resolving to it must not take it for another promise.
const NOT_SAVED_MODULE: unknown = new Proxy({}, { get: (_target, key) => (key === 'then' ? undefined : NOT_SAVED_ROUTE) });

/**
 * Every lazily loaded screen of the router goes through this, so its loading always ends with no network (issue #1053): past
 * SCREEN_FILE_MS, when the server does not answer either (`answers`), the screen resolves to the stand-in above rather than
 * rejecting. A rejection was not enough: the router forgets a lazy load that failed and asks for the file again, so each retry
 * started its own deadline and the Loading never ended. On a slow link that still answers it waits on, asking again every
 * SCREEN_FILE_MS: a big screen on 2G is slow, not missing (review of #1054). The stand-in stays until the page loads again.
 */
export function screenFile<T>(loading: Promise<T>, ms: number = SCREEN_FILE_MS, answers: () => Promise<boolean> = serverAnswers): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    loading.then(
      (value) => {
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        settled = true;
        clearTimeout(timer);
        reject(error);
      },
    );
    const check = async () => {
      if (settled) return;
      const alive = await answers().catch(() => false);
      if (settled) return;
      if (alive) {
        timer = setTimeout(() => void check(), ms);
        return;
      }
      settled = true;
      resolve(NOT_SAVED_MODULE as T);
    };
    timer = setTimeout(() => void check(), ms);
  });
}

/** Whether the browser says it has no network. Where it cannot tell, the phone counts as online. */
// The app's own connectivity counts too (issue #1053): a link that never answers keeps navigator.onLine true.
const isOffline = () => (typeof navigator !== 'undefined' && navigator.onLine === false) || appKnownOffline();

/**
 * Asks every registration to fetch the newest worker and, when one is installing or waiting, waits until it takes
 * over. The worker is generated with skipWaiting and clientsClaim on (vite.config.ts, registerType autoUpdate), but Chrome
 * leaves a new worker waiting when the old one was busy as it installed (#1519), so the worker is asked to take over
 * (`BMS_TAKE_OVER`, public/offline-sw.js): a waiting one at once, an installing one as soon as it is installed, and again
 * every TAKE_OVER_EVERY_MS until `limitMs`. Without that ask "Load the page again" waited out the limit and reloaded into the
 * old app, which the server refused again (#1578). `found` hears of a new worker that has not taken over yet.
 */
async function updateWorker(checkMs: number, limitMs: number, found: () => void = () => undefined): Promise<void> {
  const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
  if (!sw) return;
  const regs = await sw.getRegistrations();
  await Promise.race([Promise.all(regs.map((r) => r.update().catch(() => undefined))), wait(checkMs)]);
  const reg = regs.find((r) => r.installing ?? r.waiting);
  const next = reg?.installing ?? reg?.waiting;
  if (!reg || !next) return;
  found();
  let asking: ReturnType<typeof setInterval> | undefined;
  try {
    await new Promise<void>((resolve) => {
      sw.addEventListener('controllerchange', () => resolve(), { once: true });
      const takeOver = () => {
        if (asking !== undefined) return;
        let tries = Math.ceil(limitMs / TAKE_OVER_EVERY_MS);
        const ask = () => {
          next.postMessage?.({ type: 'BMS_TAKE_OVER' });
          if (--tries <= 0) clearInterval(asking);
        };
        asking = setInterval(ask, TAKE_OVER_EVERY_MS);
        ask();
      };
      if (next === reg.waiting || next.state === 'installed') takeOver();
      next.addEventListener?.('statechange', () => {
        if (next.state === 'installed') takeOver();
        // A worker whose install failed never takes over: stop waiting and reload, rather than sit out the limit.
        else if (next.state === 'redundant') resolve();
      });
    });
  } finally {
    clearInterval(asking);
  }
}

/** How often a new worker that has not taken over yet is asked again (#1519: a busy old worker lets an ask go by). */
const TAKE_OVER_EVERY_MS = 1_000;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Loads the newest app, also when the phone's offline copy (the service worker) still holds the old one
 * (Hillary, 24 Oct 2026: refreshing kept showing "A new version of the app is ready"). It lets the new worker take
 * over first, for at most UPDATE_LIMIT_MS, then always reloads. It deletes no saved app files and keeps the worker
 * registered, so the app still opens offline and the phone keeps its push notices sign-up (ADR-050); the server
 * keeps the old app files for a phone that is still behind (#525). Offline it reloads nothing and returns 'offline':
 * a reload without network would not get a newer app. Only when the worker holds another build whole than this page's (an old page
 * whose files are gone) does a tap reload offline: every screen of that build opens from the phone. With `stayIfOld` (the too-old
 * screen, #1578) it reloads nothing and returns 'waiting' when the limit passes with the new worker still not in charge.
 */
export async function loadFreshApp(
  reload: () => void = () => location.reload(),
  limitMs = UPDATE_LIMIT_MS,
  tapped = false,
  stayIfOld = false,
): Promise<'reloaded' | 'offline' | 'waiting'> {
  if (isOffline()) {
    // The one reload that needs no network, and only on a tap: the worker answers it with its own build, saved whole.
    if (!tapped || !(await otherBuildSaved())) return 'offline';
    reload();
    return 'reloaded';
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, limitMs);
  });
  // A browser that refuses any of this still gets the plain reload.
  // True while a new worker has been found and has not taken over (or failed) yet.
  let behind = false;
  const updated = updateWorker(Math.min(CHECK_LIMIT_MS, limitMs), limitMs, () => void (behind = true)).then(
    () => void (behind = false),
    () => void (behind = false),
  );
  await Promise.race([updated, limit]);
  clearTimeout(timer);
  // #1578: a reload now would land in the old app, which the server refuses again; the caller says so and offers the button,
  // while the new app goes on saving in the background.
  if (behind && stayIfOld) return 'waiting';
  reload();
  return 'reloaded';
}

/** Reloads the page when a reload can be claimed; true when it reloads. */
export function reloadOnce(now = Date.now(), storage: Storage | null = sessionStore(), reload = () => void loadFreshApp()): boolean {
  if (isOffline() || !claimReload(now, storage)) return false;
  reload();
  return true;
}

/**
 * The router's error screen: a stale app reloads itself; anything else says so in plain words. With something unsaved on the
 * page (#1031) a stale app never reloads by itself either: the drafts kept for forms come back on a reload, but a reload no
 * one asked for would still interrupt whatever was being typed or sent. That notice is the app's one shared notice (rule 32),
 * built once in AutoUpdateLayer and never duplicated by a screen of its own, so this calls reportPreloadError and renders
 * nothing rather than drawing a second "This screen could not open" of its own.
 */
export function RouteError({ error }: ErrorComponentProps) {
  const stale = isStaleAppError(error);
  // Frozen at the first render, like offline and reloading below (review of #1031): read live, clearing the cart while
  // this screen is up would flip it from rendering nothing to drawing its own alert over the still-shown notice, duplicating
  // it (rule 32).
  const [unsaved] = useState(() => stale && hasUnsavedWork());
  // The decision is made once, at the first render; the reload itself runs after rendering.
  const [offline, setOffline] = useState(() => stale && isOffline());
  const [reloading] = useState(() => stale && !unsaved && !offline && claimReload());
  // While the new app downloads the page must not be reloaded again, so a tap shows progress instead of the button.
  const [getting, setGetting] = useState(false);
  const load = () => {
    setGetting(true);
    void loadOnTap().then((r) => {
      setOffline(r === 'offline');
      setGetting(false);
    });
  };
  useEffect(() => {
    if (unsaved) reportPreloadError();
    else if (reloading) void loadFreshApp();
    else if (!stale) console.error('Screen error', error);
  }, [unsaved, reloading, stale, error]);
  // Back online, the waiting app updates by itself, as the offline message promises; but never with something unsaved
  // (review of #1031), since this screen renders nothing itself then and the person never agreed to the reload the
  // offline message was promising in the first place.
  useEffect(() => {
    if (!offline || unsaved) return;
    const back = () => void loadFreshApp();
    window.addEventListener('online', back, { once: true });
    return () => window.removeEventListener('online', back);
  }, [offline, unsaved]);
  if (unsaved) return null;
  if (reloading || getting) return <p role="status">Getting the new version of the app… This can take a minute on a phone.</p>;
  return (
    <div role="alert" className={stale ? 'alert alert-info' : 'alert alert-danger'}>
      <p>{offline ? OFFLINE_MESSAGE : stale ? 'A new version of the app is ready.' : 'This screen could not open.'}</p>
      <button type="button" className="btn btn-primary" onClick={load}>
        Load the page again
      </button>
    </div>
  );
}
