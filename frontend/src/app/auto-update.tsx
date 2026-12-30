import { useSyncExternalStore } from 'react';
import { Toast } from '../areas/staff/retail/toast';
import { claimReload, LEAVE_MS, lineWorks, loadFreshApp, loadOnTap, loadSaved, OFFLINE_MESSAGE, reloadClaimState, serverAnswers, UNSAVED_WORDS, useUnsavedWarning, type Loaded } from './stale-app';
import { pageHasWork, watchPageWork } from './page-work';
import { pageHoldsWork } from './screen-files';
import { marksOnlyHere } from './tab-work';
import { hasUnsavedWork } from './unsaved-work';
import { appKnownOffline, askConnection } from '../offline/connectivity';
import { buildInCharge, otherBuildSaved, pageBuild, replacedByWorker } from '../offline/readiness';
import { coverGone, coverStays } from './update-cover';
import { clearRoomTry } from './update-progress';
import { OpeningCover, UpdatingScreen } from './updating-screen';
import { useReachWords } from '../offline/not-the-internet';

// A phone on an old app updates by itself (#576, ADR-088), but never under the person's hands (#1031, ADR-088 amended).
// Android keeps the app's tab alive for days, and a new service worker that takes over leaves the old JavaScript running until
// the page is loaded again, so the app:
// 1. finds out: every API answer carries the server's build (Bms-Build), and a build other than this app's own asks the browser
//    for the new worker; so does the tab coming back into view, the network coming back, and every 15 minutes;
// 2. waits for a safe moment: once the new worker controls the page, a quiet notice says it is ready and the app applies it only
//    when the person leaves the app or comes back (a visibilitychange, either way), when 3 minutes pass with no touch, key or
//    scroll and nothing is unsaved, typed or on its way to the server, or when the person taps Update now on the notice. It is
//    never applied at a move between screens any more: that used to reload mid-tap and is why #1031 was raised.
//    Opening the app and coming back to it stay a safe moment until the first touch (#1519): the new worker needs some seconds to
//    save its files, and a version that arrives within ARRIVE_MS, with nothing touched, applies by itself, with no notice first.
// 3. is made to: an API answer 426 app_too_old (BMS_MIN_CLIENT_BUILD on the server) covers the app with the update screen
//    (updating-screen.tsx, #1594) and loads the new app as "Load the page again" does (#543).
// A browser with no service worker for the app (Chrome on an iPhone, #1425) has nothing that takes over: there the checks of step 1 ask
// the web server for its build (without-worker.ts), and another build is the "ready" of step 2. The reload then needs the network,
// so the server is asked again before the toast shows, and any touch, key or scroll since the safe moment calls it off.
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
/** Coming back is asked for on purpose, so it is held back only by a check made this short a while ago (#1519). */
const RETURN_QUIET_MS = 10_000;
/** A check that failed (a phone that just woke has no network yet) is made once more after this. */
const CHECK_AGAIN_MS = 3_000;
/** How long the update cover shows before the page reloads: long enough to be read as one calm step, short enough not to be a wait. */
export const COVER_LEAD_MS = 600;
/** The same with nobody looking: an iPhone puts a hidden app to sleep within seconds, so only time for a write to the phone to end. */
export const HIDDEN_LEAD_MS = 200;
/** The third safe moment (#1031): no touch, key or scroll for this long, with nothing unsaved, typed or on its way. */
export const IDLE_MS = 3 * 60_000;
export const NOTICE_WORDS = 'A new version is ready. It starts when you are not busy.';
const UPDATE_NOW = 'Update now';
export const PRELOAD_ERROR_WORDS = 'This screen could not open.';
/** Shown briefly over a notice when its one button does nothing, so it never reads as broken (review of #1031). */
export const NOTICE_BUSY_HINT = 'Finish what you are doing first.';
/** A save without an answer that no storage took (#1734): said before a tap loads the page over it. */
export const NOTICE_NO_ANSWER_HINT = 'A save has no answer yet. Check it first, or tap Update now again.';
export const NOTICE_LATER_HINT = 'It will start in a moment.';
export const PRELOAD_RETRY_HINT = 'Just updated a moment ago. Try again shortly.';
/** With work in progress nothing updates by itself, so OFFLINE_MESSAGE would promise too much here. */
export const PRELOAD_OFFLINE_HINT = 'You are offline. Try again when you are back online.';
const HINT_MS = 3_000;
/** Those words stay longer, and for the first second a tap is the second of a double one. */
const NO_ANSWER_MS = 10_000;
const READ_MS = 1_000;

/** Sale or entry waiting to be sent, or no answer with the new page: why a reload with no service worker waits (#1425). */
export type PageAnswer = 'ready' | 'waiting' | 'unreachable';
export const NOTICE_WAITING_HINT = 'Something is still being sent. The new version starts after that.';
export const NOTICE_UNREACHABLE_HINT = 'The new version did not load. Try again in a minute.';
/** A new version found this soon after the person came back, with nothing touched since, still applies as they come back. */
export const RETURN_MS = 12_000;
/**
 * The same with a service worker, also after an opening (#1519). There the new version first has to be saved on the phone: about 1.2 MB
 * in some seven files when every file changed (#1541), seconds on 4G. File by file, when those cannot be had, it was 17 s on 4G and 46 s
 * on 3G from the opening, so a minute and a half stays. On a weaker link, or for somebody still reading after that, it waits for the next
 * moment as before.
 */
export const ARRIVE_MS = 90_000;
/** While that moment lasts and something short is on its way (a sale being sent at the start), it is tried again this soon. */
const MOMENT_AGAIN_MS = 1_000;
/** A reload waits this long at most for the browser to answer the last question for a new version, inside the cover's own limit. */
export const UNANSWERED_MS = 2_500;
/**
 * The longest the cover may stand over the old page, counted only while somebody can see it. Nothing but the reload it announces may
 * need it, and that takes well under this; whatever else went wrong, the app is usable again after it.
 */
export const COVER_MAX_MS = 5_000;
/** The same with no service worker, where the new page comes over the network and not from the phone (#1425): a slow link needs longer. */
export const COVER_NETWORK_MAX_MS = 15_000;

export interface UpdaterDeps {
  /** With no service worker (#1425): asks the server for the new page before anything shows; null where a worker has it already. */
  ask?: () => Promise<PageAnswer> | null;
  /** With no service worker: this tab was reloaded for this build before and still runs the old one; only Update now tries again. */
  tried?: () => boolean;
  /** This app's build; empty turns the comparison off. */
  build: string;
  /** Asks the browser for a newer worker (registration.update()). */
  update: () => Promise<unknown>;
  /** Loads the page again. */
  reload: () => void;
  /** Gives up a reload that was asked for and has not happened, so it cannot come later under the person's hands. */
  stop?: () => void;
  /** The #543 one-reload-a-minute claim. */
  claim: () => boolean;
  /** Whether the claim would succeed now, without claiming: 'free', 'wait' (a reload this minute) or 'never' (cannot count). */
  claimState: () => 'free' | 'wait' | 'never';
  online: () => boolean;
  /** Whether a text field has the focus. */
  typing: () => boolean;
  /** Whether something typed, chosen or attached on this page, registered or not, is neither saved nor left (page-work.ts). */
  kept?: () => boolean;
  /** Whether nobody can see the page now (another app or tab is in front). */
  hidden?: () => boolean;
  /** Whether the page is on its way out, whoever asked for that: Refresh, a link, or the app itself. */
  leaving?: () => boolean;
  /** Shows the cover, then runs `then` a moment later. */
  announce: (then: () => void) => void;
  /** Takes the cover away again when the reload is called off: the notice stays, since the update still waits for a safe moment. */
  hide: (why: 'busy' | 'later' | PageAnswer) => void;
  now: () => number;
  /** Shows the persistent "a new version is ready" notice, the moment a new worker has taken over. */
  notify: () => void;
  /** Takes that notice away: the worker in charge is of this page's own build after all. */
  forget?: () => void;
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
  // The claim failed although the peek allowed it (a storage that forgets, or refuses a write when full): reloads cannot be
  // counted on this page, so it never tries again, and never shows the toast again.
  let claimBroken = false;
  // Without a worker only (#1425): each touch, key or scroll counts, and each new safe moment replaces a question still unanswered.
  let touches = 0;
  let attempt = 0;
  let asking = false;
  // This page asked to be loaded again and is still here; `twice` once it has asked a second time.
  let reloading = false;
  let twice = false;
  /** The question for a new version that the browser has not answered yet. */
  let unanswered: Promise<void> | null = null;
  // The last opening or return, and the touches there had been by then (#1519).
  let moment = { at: deps.now(), touches: 0 };
  /** The app was just opened or come back to, and nobody has touched it since. */
  const untouchedSince = (ms: number) => moment.touches === touches && deps.now() - moment.at <= ms;

  const check = () => {
    const now = deps.now();
    // Never while this page is on its way out (#1519): WebKit, the browser of every iPhone, leaves a question asked then unanswered, and
    // with it every later one, so no new version came any more. The page that opens asks for itself.
    if (applying || deps.leaving?.() || !deps.online() || now - lastCheck < CHECK_QUIET_MS) return;
    lastCheck = now;
    const answer = deps.update().catch(() => {
      // It asked nobody: the next answer naming another build may ask at once.
      if (lastCheck === now) lastCheck = Number.NEGATIVE_INFINITY;
    }).then(() => {
      if (unanswered === answer) unanswered = null;
    });
    unanswered = answer;
  };
  /** Runs `then` once the browser has answered the last question, or after UNANSWERED_MS: a page that leaves in between could block it. */
  const afterAnswer = (then: () => void) => {
    if (!unanswered) return then();
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      then();
    };
    setTimeout(go, UNANSWERED_MS);
    void unanswered.then(go);
  };
  /** Looks again when the moment of opening or coming back may still take it, else after three quiet minutes. A touch starts the three minutes over. */
  const later = () => deps.armIdleTimer(trySoon, untouchedSince(ARRIVE_MS) && !safe() ? MOMENT_AGAIN_MS : IDLE_MS);
  // Every safe moment, with no exception (#1031): no form holds unsaved work, no save is on its way, nobody is typing.
  // `typing()` itself only counts a focused field that actually carries text (review of #1031), so a field that merely
  // kept the focus with nothing typed into it (a barcode scanner's search box after a scan) never blocks anything, while
  // one with real typed text in it, registered with useUnsavedWork or not, blocks every moment the same way.
  const safe = () => writes === 0 && !hasUnsavedWork() && !deps.typing();
  /**
   * Shows the cover and reloads a moment later. The cover shows only when the reload could be claimed (a peek, so a refused reload
   * never flashes it), and everything is checked again when the moment comes, since the person can start typing or saving while the
   * cover shows; the reload is claimed only then. If anything says no, the cover goes, the notice stays, and the update waits for
   * the next safe moment.
   */
  const apply = (tapped: boolean): boolean => {
    if (applying && !asking) return true;
    if (!deps.online() || claimBroken) return false;
    if (deps.claimState() !== 'free') return false;
    applying = true;
    const asked = deps.ask?.() ?? null;
    const since = touches;
    // By itself also not over what began to stand on the page meanwhile, as in `trySoon`.
    const untouched = () => touches === since && (tapped || !deps.kept?.());
    if (!asked) {
      // Asked for with Update now, a second tap calls nothing off; by itself, any touch does (#1519).
      announce(tapped ? () => true : untouched);
      return true;
    }
    const mine = ++attempt;
    asking = true;
    void asked.then((answer) => {
      if (mine !== attempt) return;
      asking = false;
      if (answer === 'ready' && untouched() && safe() && deps.online() && deps.claimState() === 'free') return announce(untouched);
      applying = false;
      deps.hide(answer !== 'ready' ? answer : untouched() && safe() ? 'later' : 'busy');
      later();
    });
    return true;
  };
  const announce = (untouched: () => boolean) => {
    deps.announce(() => afterAnswer(() => {
      // The cover's own limit may have passed meanwhile.
      if (!applying) return;
      if (untouched() && safe() && deps.online() && deps.claim()) {
        reloading = true;
        return deps.reload();
      }
      applying = false;
      deps.hide(untouched() && safe() ? 'later' : 'busy');
      // Called off (a save or typing started during the cover's moment, or a reload elsewhere took the minute): re-armed
      // the same as any other unsafe moment, since nothing else would wake a held update that was this close (review of
      // #1031). A refused claim here never retries itself blindly a minute later any more (review of #1031): that was a
      // fourth, unlisted safe moment, applying mid-tap the moment the minute happened to be up, whatever the person was
      // doing right then. The next genuine safe moment (the idle clock, just re-armed) finds the minute over by itself.
      later();
      // A claim refused here with the minute already free again means reloads cannot be counted at all on this page
      // (a storage that forgets what it is given, or refuses a write when full): never try to claim again this session.
      if (untouched() && safe() && deps.online() && deps.claimState() !== 'wait') claimBroken = true;
    }));
  };
  /**
   * Tried at every safe moment: the tab hidden or shown again, the idle clock, and the notice's Update now button, all
   * through the one `safe()` (review of #1031: no moment ignores typing any more, since that would lose text in a form
   * that never registered with useUnsavedWork, its only guard; `typing()` itself tells a bare focus from real text).
   * 'busy' is "not safe yet" (something unsaved, typed, or on its way), for a caller that wants to say so; 'later' is
   * every other reason it did not go ahead (offline, a reload claimed elsewhere within the last minute), where telling
   * the person to finish a sale they do not have would be wrong. Either way the idle clock is re-armed, since nothing
   * else would look again until the next touch, key or scroll, the next hide or reopen, or another Update now tap.
   */
  function trySoon(tapped?: boolean): 'applied' | 'busy' | 'later' {
    if (!ready) return 'later';
    if (tapped !== true && deps.tried?.()) {
      deps.armIdleTimer(trySoon, IDLE_MS);
      return 'later';
    }
    // Work on the page that no form registered (#1519): only the person's own Update now loads the page again over it.
    if (tapped !== true && deps.kept?.()) {
      deps.armIdleTimer(trySoon, IDLE_MS);
      return 'busy';
    }
    if (!safe()) {
      later();
      return 'busy';
    }
    if (apply(tapped === true)) return 'applied';
    deps.armIdleTimer(trySoon, IDLE_MS);
    return 'later';
  }

  /** The cover goes and the app is usable again, whatever became of the reload. */
  const giveUp = () => {
    if (!applying) return;
    if (reloading) deps.stop?.();
    reloading = false;
    applying = false;
    asking = false;
    attempt++;
    deps.hide('later');
    deps.armIdleTimer(trySoon, IDLE_MS);
  };

  return {
    check,
    trySoon,
    /** The cover has been in front of the person for COVER_MAX_MS and the page is still here. */
    coverTooLong: giveUp,
    /** An API answer's Bms-Build: another build than this app's means a new app is out. */
    serverBuild(build: string | null) {
      if (deps.build && build && build !== 'unknown' && build !== deps.build) check();
    },
    /** The new worker now controls the page: the old JavaScript is all that is left to replace, at the next safe moment. */
    workerChanged(withoutWorker = false) {
      if (ready) return;
      ready = true;
      // Opened or come back to, and nothing touched since: that is still the safe moment (#1425, and #1519 with a worker). So is a page
      // nobody can see. A notice first would only flash.
      const now = untouchedSince(withoutWorker ? RETURN_MS : ARRIVE_MS) || deps.hidden?.() === true;
      if (now && trySoon() === 'applied') return;
      deps.notify();
      if (!now) deps.armIdleTimer(trySoon, IDLE_MS);
    },
    /** The worker in charge is of the build this page already runs (#1541): nothing is ready any more, and nothing is said. */
    sameBuild() {
      if (!ready || applying) return;
      ready = false;
      deps.forget?.();
    },
    /** The tab is shown again after `away` ms: a check, and a safe moment. */
    shownAgain(away: number) {
      moment = { at: deps.now(), touches };
      if (reloading) {
        // The phone slept through the reload (an iPhone, seconds after the app was left). It is asked for once more at once, however
        // short the time away and whatever the minute says: the person sees the cover end on the new version. Once only, so it cannot
        // go round; after that, or with anything in the way, the cover goes.
        if (!twice && safe() && !deps.kept?.() && deps.online()) {
          twice = true;
          return deps.reload();
        }
        giveUp();
      }
      // The 15-minute check of a phone that just woke may have run with no network yet: it does not count.
      if (away >= CHECK_QUIET_MS || deps.now() - lastCheck >= RETURN_QUIET_MS) lastCheck = Number.NEGATIVE_INFINITY;
      // A version that is ready is applied first, and then there is nothing to ask: the page it opens does.
      if (trySoon() !== 'applied') check();
    },
    /** The page's clock stood still with nobody leaving it (a camera, a photo picker, a phone that woke): it asks, and starts nothing. */
    woke() {
      lastCheck = Number.NEGATIVE_INFINITY;
      check();
    },
    /** A touch, a key or a scroll: the idle clock starts over, since the person is still there. */
    activity() {
      touches++;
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

// The layer the app draws over everything: the quiet notice once an update is ready, the cover while it reloads by itself, the
// full screen when the server says it is too old, and the plain notice when a screen's own file could not load (#1031).
type Shown =
  | { kind: 'none' }
  | { kind: 'notice'; hint?: string; busy?: boolean }
  | { kind: 'updating' }
  /** Load the page again was tapped: the new app is on its way (#1594). `online`: the server answers, whatever the browser says (#1687). */
  | { kind: 'getting'; online?: boolean }
  /** `begun`: this page was already getting the new app when the network went, so it goes on without a new claim. */
  | { kind: 'forced'; state: 'updating' | 'offline' | 'stuck'; begun?: boolean; online?: boolean }
  | { kind: 'preload-error'; hint?: string; busy?: boolean };
let shown: Shown = { kind: 'none' };
const watchers = new Set<() => void>();
const show = (next: Shown) => {
  shown = next;
  watchers.forEach((w) => w());
};
const watch = (w: () => void) => {
  watchers.add(w);
  return () => void watchers.delete(w);
};
/** The update screen stands: nothing but its own end takes it away. */
const screenStands = () => shown.kind === 'forced' || shown.kind === 'getting';
/** The same, for a screen under it that would otherwise draw its own. */
export const useScreenStands = () => useSyncExternalStore(watch, screenStands);
let hintHandle: ReturnType<typeof setTimeout> | undefined;
/**
 * Flashes `text` over the notice or preload-error pill for a few seconds when its one button did nothing, so a tap never
 * reads as a broken button; only while that same notice is still the one showing, and only ever a flash, not a second one.
 */
function flashHint(kind: 'notice' | 'preload-error', text: string, ms = HINT_MS): void {
  if (shown.kind !== kind) return;
  if (hintHandle !== undefined) clearTimeout(hintHandle);
  show({ kind, hint: text });
  hintHandle = setTimeout(() => shown.kind === kind && show({ kind }), ms);
}

/**
 * Whether the focused field actually carries typed text, not merely whether something has the focus (review of #1031):
 * a barcode scanner's search box kept the focus after a scan with nothing typed into it, and must not count the same as
 * a supplier's name half typed into a form that never registered with useUnsavedWork, the only guard it has. A focus
 * with nothing in it blocks nothing; a focus with something in it blocks every safe moment, exactly as unsaved work does.
 */
const isTyping = () => {
  const el = typeof document === 'undefined' ? null : document.activeElement;
  if (!el) return false;
  if ((el as HTMLElement).isContentEditable) return (el.textContent ?? '').trim().length > 0;
  if (el instanceof HTMLTextAreaElement) return el.value.length > 0;
  return el instanceof HTMLInputElement && !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file'].includes(el.type) &&
    el.value.length > 0;
};
// Offline is the browser's flag or the app's own connectivity (issue #1053): on a link that never answers, navigator.onLine
// stays true, and an update applied when the person leaves or comes back would reload into no network at all.
const isOnline = () => (typeof navigator === 'undefined' || navigator.onLine !== false) && !appKnownOffline();

/** Whether the session is being renewed (auth/session.ts, handed in by main.tsx): a page left then could lose the new cookie. */
let busy = () => false;
let registration: ServiceWorkerRegistration | undefined;
/** Whether a registration has a worker in it at all: one whose first install failed, or that was removed, has none left. */
export const hasWorker = (reg: ServiceWorkerRegistration | undefined): boolean =>
  [reg?.active, reg?.waiting, reg?.installing].some((worker) => worker && worker.state !== 'redundant');
let idleHandle: ReturnType<typeof setTimeout> | undefined;
/** From `pagehide` until the page is shown again. The browser can still report a visibility change in between (#1519). */
let leaving = false;

/** What without-worker.ts gives the updater for a browser with no service worker (#1425). */
export interface WithoutWorker {
  look: () => Promise<void>;
  ask: () => Promise<PageAnswer> | null;
  tried: () => boolean;
  /** The reload is about to run: its build is remembered in this tab. */
  trying: () => void;
}
let withoutWorker: WithoutWorker | undefined;
export const setWithoutWorker = (own: WithoutWorker): void => void (withoutWorker = own);
/** Update now was tapped and has not been answered yet: whatever comes of it is said. */
let tapped = false;
/** The server answered that tap although the phone says it is offline (issue #1696): believed until that tap has had its end. */
let phoneIsWrong = false;
const HINTS = { busy: NOTICE_BUSY_HINT, later: NOTICE_LATER_HINT, ready: NOTICE_LATER_HINT, waiting: NOTICE_WAITING_HINT, unreachable: NOTICE_UNREACHABLE_HINT };

let coverTimer: ReturnType<typeof setInterval> | undefined;
const COVER_TICK_MS = 250;
/** The cover's own limit, by a clock that runs only while the page is seen: a page that sleeps does not use it up. */
function limitCover(most = COVER_MAX_MS): void {
  clearInterval(coverTimer);
  let left = most;
  coverTimer = setInterval(() => {
    if (document.visibilityState !== 'hidden') left -= COVER_TICK_MS;
    if (left > 0) return;
    clearInterval(coverTimer);
    updater.coverTooLong();
    if (shown.kind === 'updating') show({ kind: 'notice' });
  }, COVER_TICK_MS);
}

/** The app's one updater. */
export const updater = createUpdater({
  build: CLIENT_BUILD,
  update: async () => {
    if (!hasWorker(registration)) return withoutWorker?.look();
    try {
      await registration?.update();
    } catch {
      await new Promise((done) => setTimeout(done, CHECK_AGAIN_MS));
      if (!leaving) await registration?.update();
    }
  },
  ask: () => withoutWorker?.ask() ?? null,
  tried: () => withoutWorker?.tried() ?? false,
  reload: () => {
    withoutWorker?.trying();
    coverStays();
    limitCover(navigator.serviceWorker?.controller ? COVER_MAX_MS : COVER_NETWORK_MAX_MS);
    location.reload();
  },
  stop: () => {
    coverGone();
    window.stop?.();
  },
  // A save without an answer whose mark is stored holds nothing up: the next page finds it. One that no storage took would be forgotten (#1734).
  kept: () => pageHasWork() || marksOnlyHere(),
  claim: () => claimReload(),
  claimState: () => reloadClaimState(),
  online: () => phoneIsWrong || isOnline(),
  leaving: () => leaving,
  typing: () => isTyping() || busy(),
  hidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
  announce: (then) => {
    show({ kind: 'updating' });
    limitCover();
    setTimeout(then, document.visibilityState === 'hidden' ? HIDDEN_LEAD_MS : COVER_LEAD_MS);
  },
  hide: (why) => {
    clearInterval(coverTimer);
    if (!screenStands() && shown.kind !== 'notice') show({ kind: 'notice' });
    if (tapped) flashHint('notice', HINTS[why]);
    tapped = false;
    phoneIsWrong = false;
  },
  now: () => Date.now(),
  // A preload-error notice already up falls back to this one (review of #1031): without it, a worker taking over while a
  // screen could not open (something unsaved) would never be announced at all, since nothing else revisits that state.
  // The too-old screen that had given up, or waits for the internet, goes on instead (#1687): the browser may start a saving of its own that
  // ends well after the page's did not, and then the new version is in charge while its button still asks for a tap.
  notify: () => {
    goOn();
    if (!screenStands()) show({ kind: 'notice' });
  },
  forget: () => shown.kind === 'notice' && show({ kind: 'none' }),
  armIdleTimer: (fn, ms) => {
    if (idleHandle !== undefined) clearTimeout(idleHandle);
    idleHandle = setTimeout(fn, ms);
  },
});

/**
 * The too-old screen's load (#1578): a reload while the new worker still waits would land in the same old app, refused again, so past
 * the limit it offers the button instead, and the new app goes on saving meanwhile.
 */
const loadPastOld = (phoneWrong: boolean) => loadFreshApp(undefined, undefined, phoneWrong, true);
/** The same on a tap, which asks the server before it believes a phone that says it is offline (issue #1696). */
const tryPastOld = () => getNewApp(() => loadOnTap(undefined, true), !isOnline());

/**
 * Step 3: the server refused this app as too old. The screen covers the app so nothing more is typed or sent, and the new app
 * loads as #543's "Load the page again" does: it waits up to 45 s for the new worker, then reloads. A new worker still not in charge by
 * then gets the button instead of a reload into the same old app (#1578).
 */
export function forceUpdate(load?: (phoneWrong: boolean) => Promise<Loaded>, claim?: () => boolean): void {
  if (shown.kind === 'forced' && shown.state === 'updating') return;
  if (isOnline()) return beginUpdate(false, load, claim);
  if (shown.kind !== 'forced') show({ kind: 'forced', state: 'updating', online: true });
  void onceServerAnswers(() => beginUpdate(true, load, claim));
}

function beginUpdate(phoneWrong: boolean, load?: (phoneWrong: boolean) => Promise<Loaded>, claim: () => boolean = () => claimReload()): void {
  // Reloaded less than a minute ago and still too old: the person gets the button rather than a loop.
  if (!claim()) return show({ kind: 'forced', state: 'stuck' });
  getNewApp(load, phoneWrong);
}

let askingServer = false;
/**
 * The too-old screen on a phone that says it is offline (issue #1715): a phone can say so wrongly, the server has just answered it with the refusal,
 * and this screen has no button while it waits for the internet. So the server is asked, for 3 seconds at most, and `go` runs when it answers, else
 * `silent`, or the screen says that there is no internet.
 */
async function onceServerAnswers(go: () => void, silent?: () => void): Promise<void> {
  if (askingServer) return;
  askingServer = true;
  const mine = shown;
  const answers = await serverAnswers(true);
  askingServer = false;
  if (shown !== mine) return;
  if (answers) go();
  else if (silent) silent();
  else if (mine.kind === 'forced' && mine.state === 'updating') show({ kind: 'forced', state: 'offline' });
}

function getNewApp(load: (phoneWrong: boolean) => Promise<Loaded> = loadPastOld, online = false): void {
  show({ kind: 'forced', state: 'updating', online });
  const mine = shown;
  const stuck = () => shown === mine && show({ kind: 'forced', state: 'stuck' });
  // A load that fails, a new app still not in charge, or a page that never went offers the button rather than leaving "Updating the app"
  // on screen for ever.
  void load(online).then((r) => {
    if (r === 'offline') show({ kind: 'forced', state: 'offline', begun: true });
    else if (r === 'waiting') stuck();
    else setTimeout(stuck, LEAVE_MS);
  }, stuck);
}

/** Looks whether the network is back under the too-old screen, or was there all along: what was begun goes on, else it starts as at the 426. */
function backOnline(): void {
  if (shown.kind !== 'forced' || shown.state !== 'offline') return;
  const start = shown.begun ? (phoneWrong: boolean) => getNewApp(undefined, phoneWrong) : beginUpdate;
  if (isOnline()) start(false);
  else void onceServerAnswers(() => start(true));
}

/**
 * A screen's own file is gone since a newer version came (#1031, RouteError) with something unsaved on the page: never reloaded by
 * itself, since that would lose what was typed before the kept draft catches it. The plain notice and its button take over instead.
 */
export function reportPreloadError(): void {
  if (!screenStands()) show({ kind: 'preload-error' });
}

/**
 * A new worker takes over by itself when it is installed, but Chrome leaves it waiting, for minutes, when the old one was busy at that
 * very moment, as it often is while the app opens (#1519, seen in the browser test of a release taken back). Asked again, it takes over.
 */
function letTakeOver(tries = 10): void {
  if (tries === 0) return;
  setTimeout(() => {
    const waiting = registration?.waiting;
    if (!waiting) return;
    waiting.postMessage({ type: 'BMS_TAKE_OVER' });
    letTakeOver(tries - 1);
  }, TAKE_OVER_MS);
}
const TAKE_OVER_MS = 1_000;
const OPENING_CHECK_MS = 2_000;

/** The service worker's registration, once the browser has made it; until then a check asks nothing. */
export function setWorkerRegistration(reg: ServiceWorkerRegistration | undefined): void {
  registration = reg;
  reg?.addEventListener?.('updatefound', () => {
    const next = reg.installing;
    next?.addEventListener('statechange', () => next.state === 'installed' && letTakeOver());
  });
  letTakeOver();
  // Registering a worker the browser already has asks the server nothing, and not every browser asks by itself: the opening does (#1519),
  // once the screen's own requests have had the link to themselves.
  if (hasWorker(reg)) setTimeout(updater.check, OPENING_CHECK_MS);
}

/** How often the page notes that it is awake, and how long its clock must have stood still for that to be a return. */
const AWAKE_EVERY_MS = 10_000;
const SLEPT_MS = 60_000;

/**
 * A new worker has taken over. Only one of another build than this page's is a new version (#1541): a release can bring a second worker of
 * the same build, and a notice for it would ask the person to update to what is on the screen.
 */
export async function workerTookOver(): Promise<void> {
  const own = pageBuild();
  if (own && (await buildInCharge()) === own) return updater.sameBuild();
  updater.workerChanged();
  // One that was ready before the too-old screen came is not told of again.
  goOn();
}

/**
 * The too-old screen that had given up goes on when a new version is in charge (#1687). Never with anything on the page that a page load could
 * lose, in a form that registers itself or not, nor with a save or a new session on its way: the button stays, and a tap decides.
 * This is for after the button came. "The update goes on when the internet is back" is a promise that `backOnline` keeps whatever is on the page, as
 * the too-old screen itself does when it comes: the server refuses this app, so nothing on it can be saved. Text in a form with no draft is lost (ADR-088).
 */
function goOn(): void {
  if (shown.kind !== 'forced' || shown.state === 'updating') return;
  const go = (phoneWrong: boolean) => {
    if (pageHoldsWork() || isTyping() || updater.writing > 0 || busy()) return;
    getNewApp(undefined, phoneWrong);
  };
  if (isOnline()) go(false);
  else void onceServerAnswers(() => go(true), () => go(false));
}

async function lookForTakeover(): Promise<void> {
  if (!(await replacedByWorker())) return;
  // Ready before, and the browser told of no takeover since: the too-old screen may still show its button (issue #1709).
  if (updater.ready) goOn();
  else updater.workerChanged();
}

/** Wires the updater to the browser: the checks, the idle clock and the tab's visibility. No router wiring any more (#1031): a
 * move between screens never becomes a reload. */
export function startAutoUpdate(renewing: () => boolean = () => false): () => void {
  busy = renewing;
  const over = new AbortController();
  const { signal } = over;
  const unwatch = watchPageWork();
  void clearRoomTry();
  // Either way counts as a safe moment (#1031): the person left, or came back.
  let hiddenAt = Date.now();
  let awake = Date.now();
  const back = (away: number) => {
    awake = Date.now();
    updater.shownAgain(away);
    letTakeOver();
    void lookForTakeover();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') return back(Date.now() - hiddenAt);
    hiddenAt = Date.now();
    updater.trySoon();
  }, { signal });
  // A page restored by the Back button says so itself. A page that finds its own clock stood still, at its next tick or when the window
  // gets the focus, only asks for a new version: it was in sight all along, so the person may be back from the phone's camera or photo
  // picker with a form open, and that is no return (#1519).
  const wake = () => {
    const slept = Date.now() - awake;
    awake = Date.now();
    if (slept < SLEPT_MS || document.visibilityState !== 'visible') return;
    updater.woke();
    letTakeOver();
    void lookForTakeover();
  };
  window.addEventListener('pagehide', () => void (leaving = true), { signal });
  window.addEventListener('pageshow', (event) => {
    leaving = false;
    if (event.persisted) back(Number.POSITIVE_INFINITY);
  }, { signal });
  window.addEventListener('focus', wake, { signal });
  // A server that did not answer for a while brings no online event when it does again: the too-old screen looks by itself.
  const ticks = [setInterval(wake, AWAKE_EVERY_MS), setInterval(backOnline, AWAKE_EVERY_MS), setInterval(updater.check, CHECK_EVERY_MS)];
  // A worker that took over while nobody was told: the page was asleep or still loading, or an earlier install had failed, after which
  // the plugin hears of no other (#1519). Each worker says when its build is saved.
  if (typeof navigator !== 'undefined') {
    navigator.serviceWorker?.addEventListener?.('message', (event: MessageEvent<{ type?: string } | null>) => {
      if (event.data?.type === 'BMS_OFFLINE_SAVED') void lookForTakeover();
    }, { signal });
  }
  window.addEventListener('online', () => {
    updater.check();
    updater.trySoon();
    // The app's own word still says offline at this moment; its ping is answered well before the next tick (issue #1687).
    void askConnection().then(backOnline);
  }, { signal });
  const onActivity = (event: Event) => {
    // A second tap on the notice itself is no work to protect: it must not call off the update it asks for (#1425).
    const pill = event.target instanceof Element ? event.target.closest('.toast') : null;
    if (shown.kind === 'notice' && pill?.querySelector('.toast-action')?.textContent === UPDATE_NOW) return;
    updater.activity();
  };
  // A screen reader or a switch control may send only a click, a scanner or an autofill only an input (#1519).
  for (const type of ['touchstart', 'keydown', 'scroll', 'pointerdown', 'mousedown', 'wheel', 'click', 'input', 'change'] as const) {
    document.addEventListener(type, onActivity, { passive: true, capture: true, signal });
  }
  window.addEventListener('popstate', onActivity, { signal });
  // For the tests: the app itself runs until its page goes.
  return () => {
    over.abort();
    unwatch();
    ticks.forEach(clearInterval);
    clearInterval(coverTimer);
  };
}

/**
 * The preload-error notice's button. Offline it goes to the build saved whole on the phone, when that is another one, else says why not. With
 * something unsaved on the page that the person has not `agreed` to lose, `warn` says so first (issue #1695), and only when the page can load.
 */
async function loadAgain(agreed: boolean, warn: () => void): Promise<void> {
  const go = (load: () => void) => {
    if (agreed || !pageHoldsWork()) return load();
    clearTimeout(hintHandle);
    show({ kind: 'preload-error' });
    warn();
  };
  const update = (phoneWrong: boolean) => (claimReload() ? getNow(phoneWrong) : flashHint('preload-error', PRELOAD_RETRY_HINT));
  if (isOnline()) return reloadClaimState() === 'free' ? go(() => update(false)) : update(false);
  // The server is asked, and offline every saved file looked at, a moment on a slow phone: the button says it is working.
  const mine = showAsking('preload-error');
  const works = await lineWorks();
  if (shown !== mine) return;
  if (works) return reloadClaimState() === 'free' ? go(() => update(true)) : update(true);
  if (!(await otherBuildSaved())) return flashHint('preload-error', PRELOAD_OFFLINE_HINT);
  if (shown === mine) go(() => void loadSaved().then((r) => r === 'offline' && flashHint('preload-error', PRELOAD_OFFLINE_HINT)));
}

/** When a tap was told of a save without an answer. */
let saidAt = 0;

/** Update now on the notice. A phone that says it is offline is believed only once the server does not answer either (issue #1696). */
async function updateNow(): Promise<void> {
  if (marksOnlyHere()) {
    if (shown.kind !== 'notice' || shown.hint !== NOTICE_NO_ANSWER_HINT) {
      saidAt = performance.now();
      return flashHint('notice', NOTICE_NO_ANSWER_HINT, NO_ANSWER_MS);
    }
    if (performance.now() - saidAt < READ_MS) return;
  }
  const first = tryNow();
  if (first !== 'later' || isOnline()) return said(first);
  const mine = showAsking('notice');
  phoneIsWrong = await lineWorks();
  if (shown !== mine) return void (phoneIsWrong = false);
  if (!phoneIsWrong) return flashHint('notice', OFFLINE_MESSAGE);
  show({ kind: 'notice' });
  const then = tryNow();
  if (then !== 'applied') phoneIsWrong = false;
  said(then);
}

type Tried = ReturnType<Updater['trySoon']>;
function tryNow(): Tried {
  tapped = true;
  const result = updater.trySoon(true);
  if (result !== 'applied') tapped = false;
  return result;
}
/** Without a worker the server is asked first (#1425): said at once, and what came of it by `hide`. */
const said = (result: Tried) => flashHint('notice', result === 'busy' ? NOTICE_BUSY_HINT : NOTICE_LATER_HINT);

/** The button of that notice says it is working. A hint still up would take that away again when its time is over. */
function showAsking(kind: 'notice' | 'preload-error'): Shown {
  clearTimeout(hintHandle);
  show({ kind, busy: true });
  return shown;
}

/** The update screen while a tap waits for a new version to be saved (#1687), unless it stands already; what comes back takes it away. */
export function coverWhileSaving(): () => void {
  if (screenStands()) return () => undefined;
  const before = shown;
  show({ kind: 'getting', online: true });
  const mine = shown;
  return () => void (shown === mine && show(before));
}

/** The new app under the update screen (#1594), then the notice again should the page not go: something on the page is unsaved. `phoneWrong`:
 * the server has just answered although the phone says it is offline. */
function getNow(phoneWrong: boolean): void {
  show({ kind: 'getting', online: phoneWrong });
  const mine = shown;
  const back = () => shown === mine && show({ kind: 'preload-error' });
  void loadFreshApp(undefined, undefined, phoneWrong).then((r) => {
    if (r === 'reloaded') return void setTimeout(back, LEAVE_MS);
    back();
    flashHint('preload-error', PRELOAD_OFFLINE_HINT);
  }, back);
}

/**
 * The notice of a screen that could not open, over something unsaved. Its button still goes through the one-reload-a-minute claim (#543): reloads
 * from several tabs at once stay rare. Rule 32: the same neutral info tone as the update notice, never a coloured dialog; this is routine.
 */
function CouldNotOpen({ hint = '', busy }: { hint?: string; busy?: boolean }) {
  const reach = useReachWords();
  const { asks, say, tooSoon } = useUnsavedWarning();
  const run = () => void (tooSoon() || loadAgain(asks, () => say(true)));
  return <Toast message={reach(hint) || (asks ? UNSAVED_WORDS : PRELOAD_ERROR_WORDS)} tone="info" action={{ label: 'Load the page again', run, busy }} />;
}

/** The notice, the cover and the full screen of the update. Drawn once, beside the router. */
export function AutoUpdateLayer() {
  const now = useSyncExternalStore(watch, () => shown);
  const reach = useReachWords();
  if (now.kind === 'updating') return <OpeningCover whole={Boolean(navigator.serviceWorker?.controller)} />;
  if (now.kind === 'notice') {
    return (
      <Toast
        message={reach(now.hint ?? NOTICE_WORDS)}
        tone="info"
        action={{ label: UPDATE_NOW, run: () => void updateNow(), busy: now.busy }}
      />
    );
  }
  if (now.kind === 'preload-error') {
    return <CouldNotOpen hint={now.hint} busy={now.busy} />;
  }
  if (now.kind === 'getting') return <UpdatingScreen online={now.online} />;
  if (now.kind !== 'forced') return null;
  return <UpdatingScreen state={now.state === 'stuck' ? 'failed' : now.state === 'offline' ? 'offline' : 'getting'} online={now.online} onTry={tryPastOld} />;
}
