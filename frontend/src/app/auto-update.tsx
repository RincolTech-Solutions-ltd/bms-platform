import { useSyncExternalStore } from 'react';
import { Toast } from '../areas/staff/retail/toast';
import { claimReload, loadFreshApp, OFFLINE_MESSAGE, reloadClaimState, reloadOnce } from './stale-app';
import { hasUnsavedWork } from './unsaved-work';

// A phone on an old app updates by itself (#576, ADR-088), but never under the person's hands (#1031, ADR-088 amended).
// Android keeps the app's tab alive for days, and a new service worker that takes over leaves the old JavaScript running until
// the page is loaded again, so the app:
// 1. finds out: every API answer carries the server's build (Bms-Build), and a build other than this app's own asks the browser
//    for the new worker; so does the tab coming back into view, the network coming back, and every 15 minutes;
// 2. waits for a safe moment: once the new worker controls the page, a quiet notice says it is ready and the app applies it only
//    when the person leaves the app or comes back (a visibilitychange, either way), when 3 minutes pass with no touch, key or
//    scroll and nothing is unsaved, typed or on its way to the server, or when the person taps Update now on the notice. It is
//    never applied at a move between screens any more: that used to reload mid-tap and is why #1031 was raised.
// 3. is made to: an API answer 426 app_too_old (BMS_MIN_CLIENT_BUILD on the server) covers the app with "A new version of the app
//    is ready. Updating…" and loads the new app as "Load the page again" does (#543).
// The #543 guards hold throughout: one reload a minute at most, none offline, and the worker is never unregistered (push notices).

/** This app's build (the server's sha tag, injected by the web image's build); empty in development, where nothing is compared. */
export const CLIENT_BUILD = (import.meta.env.VITE_BMS_BUILD ?? '').trim();
/** When this app's commit was made, UTC YYYYMMDDHHMMSS; what the server compares with BMS_MIN_CLIENT_BUILD. */
export const CLIENT_BUILT = (import.meta.env.VITE_BMS_BUILT ?? '').trim();

/** The Bms-Client-Build header value, or null in development. */
export function clientBuildHeader(build = CLIENT_BUILD, built = CLIENT_BUILT): string | null {
  if (!build) return null;
  return /^\d{14}$/.test(built) ? `${build}; built=${built}` : build;
}

export const CHECK_EVERY_MS = 15 * 60_000;
/** Asking for a new worker more often than this, because many answers in a row name another build, only repeats the question. */
const CHECK_QUIET_MS = 60_000;
/** How many times a reload held back by the one-a-minute rule is tried again by itself. */
const MAX_RETRIES = 5;
/** How long the "Updating the app…" toast shows before the page reloads. */
export const TOAST_LEAD_MS = 1_200;
export const UPDATING_TOAST = 'Updating the app…';
/** The third safe moment (#1031): no touch, key or scroll for this long, with nothing unsaved, typed or on its way. */
export const IDLE_MS = 3 * 60_000;
export const NOTICE_WORDS = 'A new version is ready. It starts when you are not busy.';
export const PRELOAD_ERROR_WORDS = 'This screen could not open.';
/** Shown briefly over a notice when its one button does nothing, so it never reads as broken (review of #1031). */
export const NOTICE_BUSY_HINT = 'Finish what you are doing first.';
export const NOTICE_LATER_HINT = 'It will start in a moment.';
export const PRELOAD_RETRY_HINT = 'Just updated a moment ago. Try again shortly.';
const HINT_MS = 3_000;

export interface UpdaterDeps {
  /** This app's build; empty turns the comparison off. */
  build: string;
  /** Asks the browser for a newer worker (registration.update()). */
  update: () => Promise<unknown>;
  /** Loads the page again. */
  reload: () => void;
  /** The #543 one-reload-a-minute claim. */
  claim: () => boolean;
  /** Whether the claim would succeed now, without claiming: 'free', 'wait' (a reload this minute) or 'never' (cannot count). */
  claimState: () => 'free' | 'wait' | 'never';
  online: () => boolean;
  /** Whether a text field has the focus. */
  typing: () => boolean;
  /** Shows the toast, then runs `then` a moment later. */
  announce: (then: () => void) => void;
  /** Takes the toast away again when the reload is called off: the notice stays, since the update still waits for a safe moment. */
  hide: () => void;
  /** Runs `fn` after `ms`: a refused claim is tried again once the minute is over. */
  later: (fn: () => void, ms: number) => void;
  now: () => number;
  /** Shows the persistent "a new version is ready" notice, the moment a new worker has taken over. */
  notify: () => void;
  /** (Re)starts the idle clock: `fn` runs once `ms` pass with no further call to this (a touch, a key or a scroll resets it). */
  armIdleTimer: (fn: () => void, ms: number) => void;
}

export type Updater = ReturnType<typeof createUpdater>;

/** The decisions of steps 1 and 2, with the browser behind `deps` so they can be tested. */
export function createUpdater(deps: UpdaterDeps) {
  let ready = false;
  let applying = false;
  let lastCheck = Number.NEGATIVE_INFINITY;
  let writes = 0;
  let retries = 0;
  // The claim failed although the peek allowed it (a storage that forgets, or refuses a write when full): reloads cannot be
  // counted on this page, so it never tries again, and never shows the toast again.
  let claimBroken = false;

  const check = () => {
    const now = deps.now();
    if (!deps.online() || now - lastCheck < CHECK_QUIET_MS) return;
    lastCheck = now;
    void deps.update().catch(() => undefined);
  };
  // Every safe moment, with no exception (#1031): no form holds unsaved work, no save is on its way. Nobody typing is the
  // issue's own extra condition on the idle moment only ("nothing is being typed"), not on hiding the tab or the person's
  // own tap: a field that only kept the focus (a barcode scanner's search box) must not block either of those forever,
  // since a hidden tab's own focus proves nothing about whether anyone is still there (review of #1031).
  const safe = (ignoreTyping = false) => writes === 0 && !hasUnsavedWork() && (ignoreTyping || !deps.typing());
  /**
   * A reload held back by the one-reload-a-minute rule tries again after the minute, since nothing else would wake it; a few times
   * at most, because a phone clock set back keeps that minute from ending for hours. After that the next safe moment tries again.
   */
  const retryLater = () => {
    if (retries >= MAX_RETRIES) return;
    retries++;
    deps.later(trySoon, CHECK_QUIET_MS);
  };
  /**
   * Shows the toast and reloads a moment later. The toast shows only when the reload could be claimed (a peek, so a refused reload
   * never flashes it), and everything is checked again when the moment comes, since the person can start typing or saving while the
   * toast shows; the reload is claimed only then. If anything says no, the toast goes, the notice stays, and the update waits for
   * the next safe moment.
   */
  const apply = (ignoreTyping = false): boolean => {
    if (applying) return true;
    if (!deps.online() || claimBroken) return false;
    const state = deps.claimState();
    if (state !== 'free') {
      if (state === 'wait') retryLater();
      return false;
    }
    applying = true;
    retries = 0;
    deps.announce(() => {
      if (safe(ignoreTyping) && deps.online() && deps.claim()) return deps.reload();
      applying = false;
      deps.hide();
      // Called off (a save or typing started during the toast's second): re-armed the same as any other unsafe moment,
      // since nothing else would wake a held update that was this close (review of #1031).
      deps.armIdleTimer(trySoon, IDLE_MS);
      if (!safe(ignoreTyping) || !deps.online()) return;
      // Another reload took the minute meanwhile: try after it. A claim refused with the minute free cannot ever succeed here.
      if (deps.claimState() === 'wait') retryLater();
      else claimBroken = true;
    });
    return true;
  };
  /**
   * Tried at every safe moment: the tab hidden or shown again, the idle clock, and the notice's Update now button.
   * `ignoreTyping` is true for the tab hiding or showing again and for Update now (the issue ties "nothing is being
   * typed" to the idle moment only, and a tap itself shows intent, review of #1031): a field that only kept the focus
   * (a barcode scanner's search box) must not block either of those for ever, only the idle moment, which still waits
   * for it.
   * 'busy' is "not safe yet" (something unsaved, typed while idle, or on its way), for a caller that wants to say so;
   * 'later' is every other reason it did not go ahead (offline, a refused claim that retries itself within the
   * minute), where telling the person to finish a sale they do not have would be wrong. Either way the idle clock is
   * re-armed, since nothing else would look again until the next touch, key or scroll.
   */
  const trySoon = (ignoreTyping = false): 'applied' | 'busy' | 'later' => {
    if (!ready) return 'later';
    if (!safe(ignoreTyping)) {
      deps.armIdleTimer(trySoon, IDLE_MS);
      return 'busy';
    }
    if (apply(ignoreTyping)) return 'applied';
    deps.armIdleTimer(trySoon, IDLE_MS);
    return 'later';
  };

  return {
    check,
    trySoon,
    /** An API answer's Bms-Build: another build than this app's means a new app is out. */
    serverBuild(build: string | null) {
      if (deps.build && build && build !== 'unknown' && build !== deps.build) check();
    },
    /** The new worker now controls the page: the old JavaScript is all that is left to replace, at the next safe moment. */
    workerChanged() {
      if (ready) return;
      ready = true;
      deps.notify();
      deps.armIdleTimer(trySoon, IDLE_MS);
    },
    /** A touch, a key or a scroll: the idle clock starts over, since the person is still there. */
    activity() {
      if (ready) deps.armIdleTimer(trySoon, IDLE_MS);
    },
    writeStarted() {
      writes++;
    },
    /**
     * No write, however it ends, tries the update again by itself (review of #1031): that is a fourth, unlisted safe
     * moment, and a sale whose POST is still hanging on a weak network would abandon the request the moment
     * WRITE_HOLD_MS force-ends it, mid-tap, exactly what #1031 asked to stop. This only unblocks `safe()` for whichever
     * of the three safe moments comes next (the idle clock keeps running on its own meanwhile); it is never itself one.
     */
    writeEnded() {
      writes = Math.max(0, writes - 1);
    },
    get ready() {
      return ready;
    },
    /** Saves on their way, for tests. */
    get writing() {
      return writes;
    },
  };
}

// The layer the app draws over everything: the quiet notice once an update is ready, the toast while it reloads by itself, the
// full screen when the server says it is too old, and the plain notice when a screen's own file could not load (#1031).
type Shown =
  | { kind: 'none' }
  | { kind: 'notice'; hint?: string }
  | { kind: 'toast' }
  | { kind: 'forced'; state: 'updating' | 'offline' | 'stuck' }
  | { kind: 'preload-error'; hint?: string };
let shown: Shown = { kind: 'none' };
const watchers = new Set<() => void>();
const show = (next: Shown) => {
  shown = next;
  watchers.forEach((w) => w());
};
let hintHandle: ReturnType<typeof setTimeout> | undefined;
/**
 * Flashes `text` over the notice or preload-error pill for a few seconds when its one button did nothing, so a tap never
 * reads as a broken button; only while that same notice is still the one showing, and only ever a flash, not a second one.
 */
function flashHint(kind: 'notice' | 'preload-error', text: string): void {
  if (shown.kind !== kind) return;
  if (hintHandle !== undefined) clearTimeout(hintHandle);
  show({ kind, hint: text });
  hintHandle = setTimeout(() => shown.kind === kind && show({ kind }), HINT_MS);
}

const isTyping = () => {
  const el = typeof document === 'undefined' ? null : document.activeElement;
  if (!el) return false;
  return el instanceof HTMLTextAreaElement || (el as HTMLElement).isContentEditable ||
    (el instanceof HTMLInputElement && !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file'].includes(el.type));
};
const isOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false;

let registration: ServiceWorkerRegistration | undefined;
let idleHandle: ReturnType<typeof setTimeout> | undefined;

/** The app's one updater. */
export const updater = createUpdater({
  build: CLIENT_BUILD,
  update: async () => registration?.update(),
  reload: () => location.reload(),
  claim: () => claimReload(),
  claimState: () => reloadClaimState(),
  online: isOnline,
  typing: isTyping,
  announce: (then) => {
    show({ kind: 'toast' });
    setTimeout(then, TOAST_LEAD_MS);
  },
  hide: () => shown.kind === 'toast' && show({ kind: 'notice' }),
  later: (fn, ms) => void setTimeout(fn, ms),
  now: () => Date.now(),
  // A preload-error notice already up falls back to this one (review of #1031): without it, a worker taking over while a
  // screen could not open (something unsaved) would never be announced at all, since nothing else revisits that state.
  notify: () => shown.kind !== 'forced' && show({ kind: 'notice' }),
  armIdleTimer: (fn, ms) => {
    if (idleHandle !== undefined) clearTimeout(idleHandle);
    idleHandle = setTimeout(fn, ms);
  },
});

/**
 * Step 3: the server refused this app as too old. The screen covers the app so nothing more is typed or sent, and the new app
 * loads as #543's "Load the page again" does: it waits up to 45 s for the new worker, then reloads.
 */
export function forceUpdate(load: () => Promise<'reloaded' | 'offline'> = () => loadFreshApp(), claim: () => boolean = () => claimReload()): void {
  if (shown.kind === 'forced' && shown.state === 'updating') return;
  if (!isOnline()) return show({ kind: 'forced', state: 'offline' });
  // Reloaded less than a minute ago and still too old: the person gets the button rather than a loop.
  if (!claim()) return show({ kind: 'forced', state: 'stuck' });
  getNewApp(load);
}

function getNewApp(load: () => Promise<'reloaded' | 'offline'> = () => loadFreshApp()): void {
  show({ kind: 'forced', state: 'updating' });
  // A load that fails offers the button rather than leaving "Updating…" on screen for ever.
  void load().then(
    (r) => r === 'offline' && show({ kind: 'forced', state: 'offline' }),
    () => show({ kind: 'forced', state: 'stuck' }),
  );
}

/**
 * A screen's own file could not load (#1031, `vite:preloadError`) with something unsaved on the page: never reloaded by
 * itself, since that would lose what was typed before the kept draft catches it. The plain notice and its button take over
 * instead; with nothing unsaved the window listener in main.tsx reloads at once, as it always has.
 */
export function reportPreloadError(): void {
  if (shown.kind !== 'forced') show({ kind: 'preload-error' });
}

/** The service worker's registration, once the browser has made it; until then a check asks nothing. */
export function setWorkerRegistration(reg: ServiceWorkerRegistration | undefined): void {
  registration = reg;
}

/** Wires the updater to the browser: the checks, the idle clock and the tab's visibility. No router wiring any more (#1031): a
 * move between screens never becomes a reload. */
export function startAutoUpdate(): void {
  // Either way counts as a safe moment (#1031): the person left, or came back. Typing is ignored here (only the idle
  // moment waits for it): a field that only kept the focus, a barcode scanner's search box say, must not block this
  // for ever just because the tab being hidden does not blur it.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') updater.check();
    updater.trySoon(true);
  });
  window.addEventListener('online', () => {
    updater.check();
    updater.trySoon();
    if (shown.kind === 'forced' && shown.state === 'offline') forceUpdate();
  });
  setInterval(updater.check, CHECK_EVERY_MS);
  const onActivity = () => updater.activity();
  for (const type of ['touchstart', 'keydown', 'scroll', 'pointerdown', 'mousedown'] as const) {
    document.addEventListener(type, onActivity, { passive: true, capture: true });
  }
}

/** The notice, the toast and the full screen of the update. Drawn once, beside the router. */
export function AutoUpdateLayer() {
  const now = useSyncExternalStore(
    (w) => {
      watchers.add(w);
      return () => void watchers.delete(w);
    },
    () => shown,
  );
  if (now.kind === 'toast') return <Toast message={UPDATING_TOAST} tone="info" />;
  if (now.kind === 'notice') {
    return (
      <Toast
        message={now.hint ?? NOTICE_WORDS}
        tone="info"
        action={{
          label: 'Update now',
          // The tap itself shows intent, so typing is ignored here too, same as hiding the tab: a field that only kept
          // the focus must not make the button do nothing with no reason given (review of #1031).
          run: () => {
            const result = updater.trySoon(true);
            if (result === 'busy') flashHint('notice', NOTICE_BUSY_HINT);
            else if (result === 'later') flashHint('notice', NOTICE_LATER_HINT);
          },
        }}
      />
    );
  }
  if (now.kind === 'preload-error') {
    // The button still goes through the one-reload-a-minute claim (#543): reloads from several tabs at once stay rare.
    // Rule 32: the same neutral info tone as the update notice, never a coloured dialog; this is routine, not a fault.
    return (
      <Toast
        message={now.hint ?? PRELOAD_ERROR_WORDS}
        tone="info"
        action={{ label: 'Load the page again', run: () => void (reloadOnce() || flashHint('preload-error', PRELOAD_RETRY_HINT)) }}
      />
    );
  }
  if (now.kind !== 'forced') return null;
  return (
    <div className="app-update-screen" role="alertdialog" aria-modal="true" aria-labelledby="app-update-words">
      <p id="app-update-words" className="app-update-words" role="status">
        {now.state === 'offline' ? OFFLINE_MESSAGE : 'A new version of the app is ready. Updating…'}
      </p>
      {now.state === 'updating' && <p className="app-update-hint">This can take a minute on a phone.</p>}
      {now.state === 'stuck' && (
        <button type="button" className="btn btn-primary" onClick={() => getNewApp()}>
          Load the page again
        </button>
      )}
    </div>
  );
}
