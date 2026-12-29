import { createLazyRoute, useRouter, type ErrorComponentProps } from '@tanstack/react-router';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { coverWhileSaving, PRELOAD_OFFLINE_HINT, reportPreloadError, useScreenStands } from './auto-update';
import { appKnownOffline } from '../offline/connectivity';
import { otherBuildSaved } from '../offline/readiness';
import { coverStays } from './update-cover';
import { savedSoFar } from './update-progress';
import { claimOncePerBuild, newVersion, openScreen, pageHoldsWork, ScreenFileLost } from './screen-files';
import { BusyButton } from './ui/BusyButton';
import { TRY_AGAIN, UpdatingScreen, type UpdatingState } from './updating-screen';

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
 * Starts the minute over at the reload itself. The wait for a new worker can take nine times as long as the minute, so a claim taken when it
 * began has run out by then: a page that comes back as the old app, its file still gone, would start all over by itself, for ever, and never
 * show the button (review of #1594).
 */
function countFromNow(): void {
  try {
    sessionStore()?.setItem(KEY, String(Date.now()));
  } catch {
    // Reloads that cannot be counted are never claimed, so nothing starts by itself either.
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
/**
 * While the new worker is still saving, the wait goes on past that limit (issue #1594). Files land a pack at a time, three packs of some
 * 170 KB on their way together, so on a very slow link nothing new shows for minutes while data does arrive. QUIET_ROUNDS limits with no new
 * file, 3 minutes, is enough for three packs at about 23 kbps; MOST_ROUNDS, 9 minutes in all, for the whole 1.2 MB at about 18 kbps, which even
 * the oldest mobile data gives. Past either the wait ends, since a file that never answers would hold the page for ever.
 */
const QUIET_ROUNDS = 4;
const MOST_ROUNDS = 12;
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

/** Whether our own server answers now (`/healthz` within ANSWER_MS, abandoned past it, never aborted); asked offline only when `anyway`. */
export async function serverAnswers(anyway = false): Promise<boolean> {
  if (!anyway && isOffline()) return false;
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

/** For a tap: whether there is a line. A browser can say wrongly that it is offline, so the server is asked before that is believed (issue #1677). */
export const lineWorks = async (): Promise<boolean> => !isOffline() || serverAnswers(true);

/** How long the page may take to go once it was asked to load again; still here after that, the screen offers its button. */
export const LEAVE_MS = 15_000;

/** What became of a load: its own answer, or 'failed' when it threw. */
type Loaded = Awaited<ReturnType<typeof loadFreshApp>> | 'failed';

/**
 * The update screen of a page that loads the newest app (issue #1594): `get` runs the load, and the state says which screen to draw, null
 * for none. It stays until the page is gone, so nothing flashes in between. Offline the page's own words come back: what is saved on the
 * phone can still be used.
 */
function useFreshApp(): [UpdatingState | null, (load: () => Promise<Loaded>) => Promise<Loaded>] {
  const [state, setState] = useState<UpdatingState | null>(null);
  const leaving = useRef<ReturnType<typeof setTimeout>>();
  const get = useCallback(async (load: () => Promise<Loaded>) => {
    clearTimeout(leaving.current);
    setState('getting');
    const loaded = await load().catch(() => 'failed' as const);
    if (loaded === 'offline') setState(null);
    else if (loaded === 'reloaded') leaving.current = setTimeout(() => setState('failed'), LEAVE_MS);
    else setState('failed');
    return loaded;
  }, []);
  useEffect(() => () => clearTimeout(leaving.current), []);
  return [state, get];
}

/** Runs `run` when the server answers again: at the browser's online event, or by a look every 30 seconds; while `on`. */
function useWhenBack(on: boolean, run: () => void): void {
  useEffect(() => {
    if (!on) return;
    let done = false;
    const back = async () => {
      if (done || !(await serverAnswers()) || done) return;
      run();
    };
    const timer = window.setInterval(() => void back(), ASK_AGAIN_MS);
    const online = () => void back();
    window.addEventListener('online', online);
    return () => {
      done = true;
      window.clearInterval(timer);
      window.removeEventListener('online', online);
    };
  }, [on, run]);
}

/** Stands in for a screen whose file never arrived: the plain line and Load the page again. Once the server answers again (the
 * browser's online event, or a check every 30 seconds) it loads the app again by itself unless something on the page is unsaved.
 * Never a reload offline, which would show the browser's own page. The update screen shows only when there is another version (#1670). */
export function ScreenNotSaved() {
  const [getting, get] = useFreshApp();
  const [busy, setBusy] = useState(false);
  const load = useCallback(
    async (tapped: boolean) => {
      if (!tapped && pageHoldsWork()) return;
      setBusy(true);
      await loadPage(tapped, () => get(tapped ? loadOnTap : loadFreshApp));
      setBusy(false);
    },
    [get],
  );
  // Not while it loads already; it looks again should the network go before the new version is here.
  useWhenBack(!getting && !busy, useCallback(() => void load(false), [load]));
  if (getting) return <UpdatingScreen state={getting} onTry={() => void get(loadOnTap)} />;
  return (
    <div role="alert" className="alert alert-info">
      <p>{NOT_SAVED_WORDS}</p>
      <BusyButton type="button" className="btn btn-primary" busy={busy} onClick={() => void load(true)}>
        Load the page again
      </BusyButton>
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
 * SCREEN_FILE_MS: a big screen on 2G is slow, not missing (review of #1054). The stand-in stays until the page loads again. A file that
 * fails is asked for again before anybody hears of it (openScreen, issue #1670).
 */
export function screenFile<T>(load: () => Promise<T>, ms: number = SCREEN_FILE_MS, answers: () => Promise<boolean> = () => serverAnswers()): Promise<T> {
  const loading = openScreen(load);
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
export const isOffline = () => saysOffline() || appKnownOffline();
const saysOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

/**
 * Asks every registration to fetch the newest worker and, when one is installing or waiting, waits until it takes
 * over. The worker is generated with skipWaiting and clientsClaim on (vite.config.ts, registerType autoUpdate), but Chrome
 * leaves a new worker waiting when the old one was busy as it installed (#1519), so the worker is asked to take over
 * (`BMS_TAKE_OVER`, public/offline-sw.js): a waiting one at once, an installing one as soon as it is installed, and again
 * every TAKE_OVER_EVERY_MS until `limitMs`. Without that ask "Load the page again" waited out the limit and reloaded into the
 * old app, which the server refused again (#1578). `found` hears of a new worker that has not taken over yet. Says how it ended: a worker
 * took `over`, there was `none`, or its install `failed`, `away` when the internet was away meanwhile.
 */
async function updateWorker(checkMs: number, limitMs: number, found: (next: ServiceWorker) => void): Promise<'over' | 'none' | 'failed' | 'away'> {
  const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
  if (!sw) return 'none';
  const regs = await sw.getRegistrations();
  await Promise.race([Promise.all(regs.map((r) => r.update().catch(() => undefined))), wait(checkMs)]);
  const reg = regs.find((r) => r.installing ?? r.waiting);
  const next = reg?.installing ?? reg?.waiting;
  if (!reg || !next) return 'none';
  found(next);
  // Failed before anybody could listen: nothing would tell of it any more.
  if (next.state === 'redundant') return 'failed';
  let asking: ReturnType<typeof setInterval> | undefined;
  let tookOver = false;
  let away = false;
  // The browser tells of the shortest moment; a server out of reach is only known by the app's own word.
  const gone = () => void (away = true);
  const page = typeof window === 'undefined' ? undefined : window;
  page?.addEventListener('offline', gone);
  const looking = setInterval(() => isOffline() && gone(), LOOK_EVERY_MS);
  try {
    tookOver = await new Promise<boolean>((resolve) => {
      sw.addEventListener('controllerchange', () => resolve(true), { once: true });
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
        else if (next.state === 'redundant') resolve(false);
      });
    });
  } finally {
    clearInterval(asking);
    clearInterval(looking);
    page?.removeEventListener('offline', gone);
  }
  return tookOver ? 'over' : away ? 'away' : 'failed';
}

/**
 * The same, true when a new worker took over. With `again` an install that failed is asked for once more (issue #1687), and again after one during
 * which the internet was away, MOST_AGAIN times in all: files asked for in such a moment are lost and the install then fails when it is back, while
 * the too-old screen promises to go on by itself. What was saved is kept, so each go fetches only the rest. The first asks for no proof that the
 * internet was away, since a page does not hear of every short moment.
 */
async function updateUntilOver(checkMs: number, limitMs: number, found: (next: ServiceWorker) => void, again: boolean): Promise<boolean> {
  // The app's own check when the internet is back may start a saving too, and that one can take over while nobody waits for it: seen in WebKit,
  // 17 ms after the first had failed. So who is in charge is looked at, not only listened for.
  const inCharge = () => (typeof navigator === 'undefined' ? undefined : navigator.serviceWorker?.controller);
  const before = inCharge();
  for (let times = 0; ; times++) {
    const end = await updateWorker(checkMs, limitMs, found);
    if (end === 'over' || inCharge() !== before) return true;
    if (!again || isOffline() || times === MOST_AGAIN || !(end === 'away' || (end === 'failed' && times === 0))) return false;
    await wait(AGAIN_MS + Math.random() * AGAIN_SPREAD_MS);
    if (inCharge() !== before) return true;
  }
}

/** How often a saving that failed is started again by itself before the button comes. */
const MOST_AGAIN = 3;
/** The wait before that, not the same on every phone: many come back together when a line does, and would ask at the same moment. */
const AGAIN_MS = 500;
const AGAIN_SPREAD_MS = 2_500;

/** How often a wait for a new worker looks whether the server is out of reach by the app's own word. */
const LOOK_EVERY_MS = 1_000;

/** How often a new worker that has not taken over yet is asked again (#1519: a busy old worker lets an ask go by). */
const TAKE_OVER_EVERY_MS = 1_000;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The next page starts under the cover this one ends on (#1519), so the change shows no flash of another screen. */
const reloadCovered = () => {
  coverStays();
  location.reload();
};

/**
 * Loads the newest app, also when the phone's offline copy (the service worker) still holds the old one
 * (Hillary, 24 Oct 2026: refreshing kept showing "A new version of the app is ready"). It lets the new worker take
 * over first, for at most UPDATE_LIMIT_MS, then always reloads. It deletes no saved app files and keeps the worker
 * registered, so the app still opens offline and the phone keeps its push notices sign-up (ADR-050); the server
 * keeps the old app files for a phone that is still behind (#525). Offline it reloads nothing and returns 'offline':
 * a reload without network would not get a newer app. Only when the worker holds another build whole than this page's (an old page
 * whose files are gone) does a tap reload offline: every screen of that build opens from the phone. With `stayIfOld` (the too-old
 * screen, #1578) it reloads nothing and returns 'waiting' when a new worker was found and is not in charge at the end, its install failed
 * or not: a reload would land in the old app, be refused again and, once a minute has passed, start all over by itself.
 *
 * Two things follow from what the update screen says (issue #1594). "Keep the app open, it goes on from here": the limit starts over as long
 * as that screen saw more files saved during it or the new worker is still saving (QUIET_ROUNDS, MOST_ROUNDS), since a reload would cut off a
 * download that is getting there. "The update goes on when the
 * internet is back": with the network gone and the new worker not in charge it reloads nothing and returns 'offline', as at the start.
 */
export async function loadFreshApp(
  reload: () => void = reloadCovered,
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
  // A browser that refuses any of this still gets the plain reload.
  // True while a new worker has been found and has not taken over (or failed) yet.
  let behind = false;
  let inCharge = false;
  let found: ServiceWorker | undefined;
  const updated = updateUntilOver(Math.min(CHECK_LIMIT_MS, limitMs), limitMs, (next) => {
    behind = true;
    found = next;
  }, stayIfOld).then(
    (tookOver) => {
      behind = false;
      inCharge = tookOver;
    },
    () => void (behind = false),
  );
  const stillSaving = () => found?.state === 'installing';
  let quiet = 0;
  for (let round = 1; ; round++) {
    const saved = savedSoFar();
    const saving = stillSaving();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([updated, new Promise<void>((resolve) => (timer = setTimeout(resolve, limitMs)))]);
    clearTimeout(timer);
    quiet = savedSoFar() > saved ? 0 : quiet + 1;
    if (!behind || round === MOST_ROUNDS || quiet === QUIET_ROUNDS) break;
    // One that was installed during this round gets another to take over in.
    if (quiet > 0 && !saving && !stillSaving()) break;
  }
  // The browser's own word only: a server slow to answer a health check is no reason to hold back the reload.
  if (!inCharge && saysOffline()) return 'offline';
  // #1578: a reload now would land in the old app, which the server refuses again; the caller says so and offers the button,
  // while the new app goes on saving in the background. With the internet away again by the app's own word it goes on when that is back.
  if (found && !inCharge && stayIfOld) return isOffline() ? 'offline' : 'waiting';
  // Whoever asked, and whichever app comes: the next page starts nothing by itself for a minute, it offers the button.
  countFromNow();
  reload();
  return 'reloaded';
}

/** Reloads the page when a reload can be claimed; true when it reloads. */
export function reloadOnce(now = Date.now(), storage: Storage | null = sessionStore(), reload: () => void = () => void loadFreshApp()): boolean {
  if (isOffline() || !claimReload(now, storage)) return false;
  reload();
  return true;
}

/**
 * Loads the page again: as an update when there is another version to load, else as it is, with no word of one. Fulfilled once the page should
 * be gone, or at once and false when there is no internet and nothing loads.
 */
async function loadPage(tapped = true, update: () => Promise<Loaded> = loadOnTap): Promise<boolean> {
  const works = async () => (tapped ? lineWorks() : !isOffline());
  if (!(await works())) {
    if ((await update()) === 'offline') return false;
  } else if (!(await newVersion(false, false))) location.reload();
  else if ((await update()) === 'offline') {
    // The phone counts as offline, now or all along: the page loads as it is when the server answers all the same.
    if (!(await works())) return false;
    const uncover = await savingEnds();
    location.reload();
    await wait(LEAVE_MS);
    uncover();
    return true;
  }
  await wait(LEAVE_MS);
  return true;
}

/**
 * Waits while a new version is being saved, which a page load now could cut off (issue #1687), under the update screen, so a tap shows at once that
 * something happens. UPDATE_LIMIT_MS at most: a worker can stand still in its install and never finish, and the page must load all the same.
 * What it returns takes the screen away.
 */
async function savingEnds(): Promise<() => void> {
  const until = Date.now() + UPDATE_LIMIT_MS;
  const saving = async () => (await navigator.serviceWorker?.getRegistrations?.().catch(() => []))?.some((reg) => reg.installing);
  let uncover = () => undefined as void;
  for (let first = true; Date.now() < until && (await Promise.race([saving(), wait(LOOK_EVERY_MS)])); first = false) {
    if (first) uncover = coverWhileSaving();
    await wait(LOOK_EVERY_MS);
  }
  return uncover;
}

/** The words for a screen whose files did not arrive although the internet is there: nothing is known but that. */
export const NOT_LOADED_WORDS = 'This page did not load. Check your internet, then try again.';
/** Before Try again loads the page while something on it is unsaved. */
export const UNSAVED_WORDS = 'The app must load again to open this page. Anything you have not saved may be lost.';
/** For this long after those words appear a tap does nothing: the second tap of a double one would load the page before they can be read. */
const READ_MS = 1_000;
/** Every file is here, and after a page load this browser still says that it cannot read them: too old, or half a file keeps coming. */
export const NOT_READ_WORDS = 'This page does not open in this browser. Try again. If it still does not open, update the browser.';

/**
 * The router's error screen. A screen whose files did not arrive says so and tries again in place (issue #1670); only when there is another
 * version to load does it say that one is ready, and load it. Anything else says so in plain words.
 */
export function RouteError({ error }: ErrorComponentProps) {
  // A part of a screen that asked for its own file and not through screenFile: nothing is known of it, so only the page itself can load again.
  const [lost] = useState(() => {
    const part = (offline: boolean): ScreenFileLost =>
      new ScreenFileLost(false, null, async (tapped) => {
        throw part(tapped ? !(await loadPage()) : isOffline());
      }, error, offline, 'unsaved');
    return error instanceof ScreenFileLost ? error : isStaleAppError(error) ? part(false) : null;
  });
  useEffect(() => {
    console.error('Screen error', error, ...(lost?.cause && lost === error ? [lost.cause] : []));
  }, [lost, error]);
  const [busy, setBusy] = useState(false);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    if (!offline) return;
    const back = () => setOffline(false);
    window.addEventListener('online', back);
    return () => window.removeEventListener('online', back);
  }, [offline]);
  const load = async () => {
    setBusy(true);
    setOffline(!(await loadPage()));
    setBusy(false);
  };
  if (lost) return <FileLost first={lost} />;
  return (
    <div role="alert" className="alert alert-danger">
      <p>This screen could not open.{offline && ` ${PRELOAD_OFFLINE_HINT}`}</p>
      <BusyButton type="button" className="btn btn-primary" busy={busy} onClick={() => void load()}>
        Load the page again
      </BusyButton>
    </div>
  );
}

/** Files that did not arrive: Try again asks for them once more, where the person is, and the screen opens when they are here. */
function FileLost({ first }: { first: ScreenFileLost }) {
  const router = useRouter({ warn: false });
  const [lost, setLost] = useState(first);
  const [busy, setBusy] = useState(false);
  // Waiting for the internet: it opens by itself once the server answers, as its words say.
  const [offline, setOffline] = useState(() => first.offline || isOffline());
  // The person tapped, and only a page load is left while something is unsaved: said first, and done at the next tap. It holds when that was said.
  const [warned, setWarned] = useState<number | null>(null);
  const asks = warned !== null && !offline;
  useEffect(() => {
    if (!asks) return;
    // Saved meanwhile: there is nothing left to warn of.
    const timer = window.setInterval(() => !pageHoldsWork() && setWarned(null), 300);
    return () => window.clearInterval(timer);
  }, [asks]);
  useEffect(() => {
    const gone = () => setOffline(true);
    window.addEventListener('offline', gone);
    return () => window.removeEventListener('offline', gone);
  }, []);
  const again = useCallback(
    async (tapped: boolean) => {
      if (tapped && lost.why === 'unsaved' && pageHoldsWork()) {
        if (asks && Date.now() - warned < READ_MS) return;
        if (!asks) {
          setBusy(true);
          const works = await lineWorks();
          setBusy(false);
          setOffline(!works);
          return setWarned(works ? Date.now() : null);
        }
      }
      setBusy(true);
      let cutOff = false;
      try {
        await lost.again(tapped);
        // The router asks for the screen once more and finds it here.
        await router?.invalidate();
      } catch (e) {
        if (e instanceof ScreenFileLost) {
          setLost(e);
          setWarned(tapped && e.why === 'unsaved' && pageHoldsWork() ? Date.now() : null);
          cutOff = e.offline;
        }
      }
      setOffline(cutOff);
      setBusy(false);
    },
    [lost, router, warned, asks],
  );
  useWhenBack(offline && !busy && !lost.update, useCallback(() => void again(false), [again]));
  if (lost.update) return <NewVersionReady />;
  return (
    <div role="alert" className="alert alert-info">
      <p>{offline ? NOT_SAVED_WORDS : asks ? UNSAVED_WORDS : lost.why === 'not read' ? NOT_READ_WORDS : NOT_LOADED_WORDS}</p>
      {/* A key held down presses the button again and again: only the first one counts. */}
      <BusyButton type="button" className="btn btn-primary" busy={busy} onKeyDown={(e) => e.repeat && e.key === 'Enter' && e.preventDefault()} onClick={() => void again(true)}>
        {asks ? 'Load the page again' : TRY_AGAIN}
      </BusyButton>
    </div>
  );
}

/** The build that loaded a newer version by itself. Not the mark of a file that did not run (screen-files.ts): having used that keeps no update back. */
const VERSION_LOAD_KEY = 'bms.newVersionLoad';

/**
 * Another version is there and this page's own files are not: the page loads it by itself, once a minute at most and once for each build, under
 * the update screen: a page that comes back as the same build, whatever the server names, offers the button. With
 * something unsaved on the page (#1031) it never loads by itself: the drafts kept for forms come back on a reload, but a reload no one asked
 * for would still interrupt whatever was being typed or sent. The notice for that is the app's one shared notice (rule 32), built once in
 * AutoUpdateLayer, so this calls reportPreloadError and renders nothing rather than drawing a second "This screen could not open".
 */
function NewVersionReady() {
  // Frozen at the first render, like offline and reloading below (review of #1031): read live, clearing the cart while
  // this screen is up would flip it from rendering nothing to drawing its own alert over the still-shown notice, duplicating
  // it (rule 32).
  const [unsaved] = useState(pageHoldsWork);
  const [offline, setOffline] = useState(isOffline);
  // While the new app downloads the page must not be reloaded again, so the update screen shows instead of the button.
  const [getting, get] = useFreshApp();
  const load = useCallback((how: () => Promise<Loaded>) => void get(how).then((r) => setOffline(r === 'offline')), [get]);
  // Decided once this screen stands, and not while it is drawn: React draws the screen after an error twice and throws the first one away, which
  // had then used up the one page load of the minute, so the app never updated by itself and the button stood there (#1670). Before the paint,
  // so the button does not flash.
  const decided = useRef(false);
  useLayoutEffect(() => {
    if (decided.current) return;
    decided.current = true;
    if (unsaved) reportPreloadError();
    else if (!isOffline() && claimOncePerBuild(VERSION_LOAD_KEY)) load(loadFreshApp);
  }, [unsaved, load]);
  // While the too-old screen stands over this one it does that work: a second one here would say everything twice.
  const covered = useScreenStands();
  // Back online, the waiting app updates by itself, as the offline message promises; but never with something unsaved
  // (review of #1031), since this screen renders nothing itself then and the person never agreed to the reload the
  // offline message was promising in the first place.
  useEffect(() => {
    if (!offline || unsaved || getting || covered) return;
    // Typed since: the button stays, and the next time the internet is back it looks again.
    const back = () => !pageHoldsWork() && load(loadFreshApp);
    window.addEventListener('online', back);
    return () => window.removeEventListener('online', back);
  }, [offline, unsaved, getting, covered, load]);
  if (unsaved) return null;
  if (getting) return <UpdatingScreen state={getting} onTry={() => load(loadOnTap)} />;
  return (
    <div role="alert" className="alert alert-info">
      <p>{offline ? OFFLINE_MESSAGE : 'A new version of the app is ready.'}</p>
      <button type="button" className="btn btn-primary" onClick={() => load(loadOnTap)}>
        Load the page again
      </button>
    </div>
  );
}
