import { noteLineMoved, REQUEST_DEADLINE_MS } from '../offline/connectivity';
import { notOurServer, ourRefusal } from '../offline/reach';
import { EVENING_REPORT_PATH, eveningLinkPending } from './evening-link';
import { forgetReturn, rememberReturn, takeReturn, type ReturnTo } from './return-to';

// The signed-in session (chapter 7 section 7.4.1, ADR-014). The access token lives in memory only,
// never in local or session storage; the refresh token is an HttpOnly cookie the browser sends to
// /api/v1/auth, so a reload restores the session with one refresh call.

type Listener = () => void;

let accessToken: string | null = null;
/** The person of the last token this tab held, kept after the session ends so the sign-in can go back for them (issue #1348). */
let lastUser: string | null = null;
const listeners = new Set<Listener>();

export function getAccessToken(): string | null {
  return accessToken;
}

/**
 * The person the access token is for (its subject), or null with no token or one this page cannot read. Only to keep the
 * offline outbox from sending one person's items under another's sign-in (issue #852); the server checks the token itself.
 */
export function signedInUser(): string | null {
  return subjectOf(accessToken);
}

/** The person an access token is for (its subject), or null for no token or one this page cannot read. */
export function subjectOf(token: string | null): string | null {
  const payload = token?.split('.')[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: unknown };
    return typeof claims.sub === 'string' ? claims.sub : null;
  } catch {
    return null;
  }
}

// One address per shop (issue #969, ADR-132): set by openMainAddress until the staff shell knows the person and opens their layout.
let mainEntry = false;

/**
 * Opens the staff area as the business's main address does: the shell then opens the layout that fits the screen and the job
 * (areas/staff/layout-choice.ts) once it knows who is signed in. For the landing page and the end of a sign-in, never for a link.
 * Kept here, beside the session, so the landing page and sign-in load none of the staff area to call it.
 */
export function openMainAddress(
  navigate: (options: { to: '/staff' | typeof EVENING_REPORT_PATH; search?: never }) => Promise<void>,
): Promise<void> {
  // An evening message's link opened before the sign-in (issue #1307, ADR-204): the sign-in ends on that report.
  if (eveningLinkPending()) {
    forgetReturn();
    return navigate({ to: EVENING_REPORT_PATH });
  }
  // A session that ended in the middle of work (issue #1348): the same person goes back to the screen they were on.
  const back = takeReturn(signedInUser());
  // The kept path is a staff path this app itself opened (return-to.ts checks it); the router reads it at run time.
  if (back) return navigate({ to: back.to as '/staff', search: back.search as never });
  mainEntry = true;
  return navigate({ to: '/staff' });
}

/** True while the staff area was opened by openMainAddress and has not yet opened the layout. */
export function mainEntryPending(): boolean {
  return mainEntry;
}

/** The layout is open: later visits to /staff are links again. */
export function endMainEntry(): void {
  mainEntry = false;
}

/** Whose figures the app holds in memory now, and what drops them. */
let heldFor: string | null = null;
const droppers = new Set<() => void>();

/**
 * Registers what forgets everything read for a person (the query cache, main.tsx). It runs when a session ends by itself and
 * whenever somebody else signs in, so on a shared phone nobody is shown what the last person read (issue #1393; before, only a
 * sign-out on purpose did it). What a person keeps on the phone for reading offline is their own copy and stays.
 */
export function onPersonLeft(drop: () => void): () => void {
  droppers.add(drop);
  return () => droppers.delete(drop);
}

/** This person's figures are about to be shown: anybody else's go first. */
export function showsFor(userId: string | null): void {
  if (userId === null) return;
  if (heldFor !== null && heldFor !== userId) droppers.forEach((drop) => drop());
  heldFor = userId;
}

/** Renewed tokens in a row that the server may refuse before the next renewal waits (issue #1539). */
export const RENEWALS_REFUSED_MOST = 3;
/** How long the next renewal then waits, unless the person asks for it. */
export const SIGN_IN_PAUSE_MS = 60_000;
/**
 * The renewed tokens refused since the server last took one: a server that gives out tokens and refuses them would be asked without end.
 * Only a refusal counts, each token once: an answer that was lost, or a failure of the server, says nothing about the token.
 */
const refusedTokens = new Set<string>();
/**
 * The token of the last renewal and when it came. A token refused within a minute of that was never good; one refused later has ended,
 * as every token does, also when no answer with it ever came through.
 */
let renewed: { token: string; at: number } | null = null;
/** The time (`performance.now()`, which no change of the phone's clock moves) of the next renewal, while renewing waits. */
let pausedUntil: number | null = null;
const pauseListeners = new Set<Listener>();

function pauseUntil(at: number | null): void {
  if (pausedUntil === at) return;
  pausedUntil = at;
  pauseListeners.forEach((l) => l());
}

/** Not null while renewing waits because the server refuses the tokens it gives out: the sign-in cannot be checked, and nobody is signed out. */
export function signInPause(): number | null {
  return pausedUntil;
}

export function onSignInPause(listener: Listener): () => void {
  pauseListeners.add(listener);
  return () => pauseListeners.delete(listener);
}

/** Said wherever something waits for that: also by what is sent outside the API client (an upload, feedback). */
export const SIGN_IN_UNCHECKED = 'Your sign-in could not be checked. You are still signed in and nothing you saved is lost.';

/** The server took a token just renewed, or answered with the profile: the sign-in is good. */
export function signInTaken(): void {
  refusedTokens.clear();
  renewed = null;
  pauseUntil(null);
}

/** The server refused this token. If it was just renewed it counts, and after a few in a row renewing waits. */
export function signInRefused(token: string): void {
  if (pausedUntil !== null || renewed?.token !== token || performance.now() - renewed.at > SIGN_IN_PAUSE_MS) return;
  refusedTokens.add(token);
  if (refusedTokens.size >= RENEWALS_REFUSED_MOST) pauseUntil(performance.now() + SIGN_IN_PAUSE_MS);
}

/** The person pressed Try again: the next request refused may renew once, now. */
export function trySignInNow(): void {
  if (pausedUntil !== null) pauseUntil(performance.now());
}

export function setAccessToken(token: string | null): void {
  // A new sign-in replaced the refresh cookie: the session left behind by an offline sign-out is no longer this device's.
  if (token !== null) {
    cancelPendingLogout();
    clearLogoutPending();
  }
  accessToken = token;
  if (token === null) signInTaken(); // Nobody's sign-in is left to check: the next one starts anew.
  if (token !== null) {
    lastUser = subjectOf(token);
    // Before anybody is told of the new token, so no screen draws the last person's figures under it.
    showsFor(lastUser);
  }
  listeners.forEach((l) => l());
}

/**
 * The session ended without the person asking (a refused refresh): keeps `screen`, the one they are being sent away from,
 * for the person this tab last held a token for, so the sign-in opens it again for them alone (issue #1348).
 */
export function sentToSignIn(screen: ReturnTo): void {
  rememberReturn(screen, lastUser);
  // The session is over, though nobody pressed Sign out: the next one at this phone may be somebody else.
  droppers.forEach((drop) => drop());
  heldFor = null;
}

/**
 * A deliberate sign-out: nothing is kept to go back to, and the tab forgets whose it was. What was read or told goes here too, not at the
 * next refresh: with no answer of the server to the sign-out there is none (issue #1568).
 */
export function signedOutOnPurpose(): void {
  droppers.forEach((drop) => drop());
  lastUser = null;
  heldFor = null;
  forgetReturn();
}

export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

let inFlight: Promise<boolean> | null = null;
let unreachable = false;

/** True when the last refresh got no answer of our API (no network, or the server down), rather than a refusal (ADR-067 decision 9, ADR-222). */
export function refreshFailedOffline(): boolean {
  return unreachable;
}
/** Whether a refresh is on its way: a page left now could lose the new cookie (issue #1519). */
export const refreshing = (): boolean => inFlight !== null;
let refreshPath = '/api/v1/auth/refresh';

/**
 * Which session this page restores: staff on a tenant host, or a platform operator on the platform
 * host, whose refresh cookie belongs to /api/v1/platform/auth (ADR-014). The operator portal sets it.
 */
export function setSessionScope(scope: 'staff' | 'platform'): void {
  refreshPath = scope === 'platform' ? '/api/v1/platform/auth/refresh' : '/api/v1/auth/refresh';
}

/**
 * Rotates the refresh cookie and stores the new access token. Concurrent callers share one
 * request: two rotations of the same token would look like reuse and revoke the session.
 * A hang is the same as no answer at all (issue #1032): the caller is given up on after
 * REQUEST_DEADLINE_MS, but the real request is not aborted then, only abandoned, so a late
 * rotation can still land and store its token (ADR-146 decision 1); aborting it early would risk
 * the very reuse the comment above warns about, the new cookie lost with the request that set it.
 * It is ended only after REFRESH_LOCK_HOLD_MS (`rotation`, issue #1348), so a hung call cannot hold
 * the lock the other tabs wait on.
 * `startup` (issue #1032 review) says whether the whole app's own offline state
 * (`refreshFailedOffline`) is at stake here, and whether a caller is even given up on at the
 * deadline at all. A start-up or a reconnect restores the session itself behind a loader that
 * must not hang (ADR-146 decision 3), so it alone races REQUEST_DEADLINE_MS and reads a miss as
 * `false`. A mid-session 401 retry (`client.ts`, `lending-forms.ts`, `feedback.ts`,
 * `sync-engine.ts`) is about one unrelated request on an otherwise working connection (its last
 * request got an actual 401, not silence): `false` there is the codebase's own signal for "the
 * server refused this cookie", which sends the person to sign-in or stops the outbox, so a mid-
 * session caller is never given a timed-out `false` that would read the same way. It instead
 * shares the one real rotation with no deadline of its own, exactly as every caller did before
 * this issue; only a genuine rejected fetch (not just this caller's own patience) still resolves
 * it, whoever asked.
 */
// One rotation at a time across the tabs of this browser too (review of #1349). Every tab sends the same refresh cookie, and two
// tabs rotating it at the same moment would send one token twice, which the server reads as reuse and answers by revoking
// the whole session, everywhere (ADR-014). A browser lock (navigator.locks, shared by the tabs of one origin) lets one tab
// rotate at a time; the next tab then sends the cookie the first one was given, an ordinary rotation. Without the Web Locks
// API (an old browser) the rotation runs as before. The lock is held while the rotation is in flight but never longer than
// REFRESH_LOCK_HOLD_MS, so a hung call in one tab never stops the others for good.
export const REFRESH_LOCK = 'bms.session-refresh';
export const REFRESH_LOCK_HOLD_MS = 15_000;

/**
 * The rotation call itself, ended after REFRESH_LOCK_HOLD_MS (review of #1350): a hidden tab's timers are throttled, so the cap
 * on the lock alone could hold it for a minute; the network call ends with it. An ended call reads as no answer at all
 * (`refreshFailedOffline`), as a dropped one always has. A rotation the server still took after it ended leaves this tab with
 * the old cookie; the server accepts it again for a limited time, since nobody used what that rotation gave (issue #1489).
 */
let rotating: AbortController | null = null;
function rotation(): Promise<Response> {
  const stop = new AbortController();
  rotating = stop;
  const timer = setTimeout(() => stop.abort(new DOMException('The refresh took too long.', 'TimeoutError')), REFRESH_LOCK_HOLD_MS);
  return fetch(refreshPath, { method: 'POST', credentials: 'same-origin', headers: tenantHeaders(), signal: stop.signal }).finally(() => clearTimeout(timer));
}

function acrossTabs(rotate: () => Promise<Response>): Promise<Response> {
  const locks = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { locks?: LockManager }).locks;
  if (!locks || typeof locks.request !== 'function') return rotate();
  return new Promise<Response>((resolve, reject) => {
    let started = false;
    locks
      .request(REFRESH_LOCK, () => {
        started = true;
        const call = rotate();
        call.then(resolve, reject);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const cap = new Promise<void>((done) => {
          timer = setTimeout(done, REFRESH_LOCK_HOLD_MS);
        });
        return Promise.race([call.then(() => undefined, () => undefined), cap]).finally(() => clearTimeout(timer));
      })
      .catch((error: unknown) => {
        // The lock itself was refused (a sandboxed frame): rotate without it rather than not at all.
        if (!started) rotate().then(resolve, reject);
        else reject(error);
      });
  });
}

export function refreshSession(startup = false): Promise<boolean> {
  // The person signed out offline: their cookie never restores a session (ADR-067 decision 9).
  if (logoutPending()) {
    unreachable = false;
    return Promise.resolve(false);
  }
  if (!inFlight && accessToken !== null && pausedUntil !== null) {
    const now = performance.now();
    if (now >= pausedUntil) {
      // The one try let through starts the next wait itself, so requests refused together never bring two.
      pauseUntil(now + SIGN_IN_PAUSE_MS);
    } else {
      // Read as no answer, never as a refusal: nobody is signed out and what is being saved stays on the phone (ADR-222).
      unreachable = true;
      return Promise.resolve(false);
    }
  }
  if (!inFlight) {
    const generation = signInGeneration;
    inFlight = acrossTabs(() => rotation())
      .then(async (response) => {
        // Somebody signs in meanwhile: this answer is for whoever was here before, and is ignored. Theirs is the session, once it is there.
        if (generation !== signInGeneration) return accessToken !== null;
        // Only our API's own refusal of the cookie ends a session (ADR-222). Any other failure (whoever answers in its place, a failure
        // of the server, "too many tries") says nothing about the session, so it reads as no answer.
        if (response.ok ? notOurServer(response) : !ourRefusal(response)) throw new TypeError('The server could not be reached.');
        noteLineMoved();
        unreachable = false;
        if (!response.ok) {
          setAccessToken(null);
          return false;
        }
        const body = (await response.json()) as { access_token?: string | null };
        renewed = body.access_token ? { token: body.access_token, at: performance.now() } : null;
        setAccessToken(body.access_token ?? null);
        return Boolean(body.access_token);
      })
      .catch(() => {
        if (generation !== signInGeneration) return accessToken !== null;
        unreachable = true;
        return false;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  const real = inFlight;
  if (!startup) return real;
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      unreachable = true;
      resolve(false);
    }, REQUEST_DEADLINE_MS);
    void real.then((ok) => {
      clearTimeout(timer);
      resolve(ok);
    });
  });
}

const LOGOUT_PENDING = 'bms.logout_pending';

/**
 * A sign-out that could not reach the server (ADR-067 decision 9): the refresh cookie is HttpOnly, so only the logout call
 * ends that session. Until it does, no refresh restores it and the app stays on sign-in. False when it cannot be kept, so
 * the caller refuses to sign out.
 */
export function markLogoutPending(): boolean {
  try {
    window.localStorage.setItem(LOGOUT_PENDING, '1');
    return window.localStorage.getItem(LOGOUT_PENDING) === '1';
  } catch {
    return false;
  }
}

export function logoutPending(): boolean {
  try {
    return window.localStorage.getItem(LOGOUT_PENDING) === '1';
  } catch {
    return false;
  }
}

function clearLogoutPending(): void {
  try {
    window.localStorage.removeItem(LOGOUT_PENDING);
  } catch {
    // Nothing kept, nothing to clear.
  }
}

// A stalled connection (a captive portal, a weak signal) must not hold the installed app, which has no address bar, on a loader.
const PENDING_LOGOUT_TIMEOUT_MS = 10_000;

function deadline(ms: number): { controller: AbortController; clear: () => void } {
  const controller = new AbortController();
  if (typeof AbortSignal.timeout === 'function') {
    const timeout = AbortSignal.timeout(ms);
    const onTimeout = () => controller.abort(timeout.reason);
    timeout.addEventListener('abort', onTimeout);
    return { controller, clear: () => timeout.removeEventListener('abort', onTimeout) };
  }
  const timer = setTimeout(() => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms);
  return { controller, clear: () => clearTimeout(timer) };
}

// Moved on by every sign-in, so a pending-logout call that began before one never touches the note after it: its late
// answer would otherwise put back, or clear, the note for a cookie that is no longer the last person's.
let signInGeneration = 0;
let pendingLogoutCall: AbortController | null = null;

/** A sign-in is starting: abort any pending-logout call and any refresh first, so its answer cannot replace the new person's cookie or token. */
export function cancelPendingLogout(): void {
  signInGeneration += 1;
  rotating?.abort(new DOMException('A sign-in started.', 'AbortError'));
  rotating = null;
  pendingLogoutCall?.abort(new DOMException('A sign-in started.', 'AbortError'));
  pendingLogoutCall = null;
}

/**
 * Ends the session an offline sign-out left on the server, before anything restores it. The logout call needs an access
 * token, so the cookie is rotated for that one call; the token is never stored or shown. True once the session is gone
 * (also when the server already refuses the cookie); false with no answer within 10 seconds, and the sign-out stays pending.
 * False as well, with the note left alone, when a sign-in began meanwhile: that sign-in owns the note from then on.
 */
export async function endPendingLogout(): Promise<boolean> {
  if (!logoutPending()) return true;
  // One deadline for both calls, so the person waits 10 seconds at most.
  const limit = deadline(PENDING_LOGOUT_TIMEOUT_MS);
  const generation = signInGeneration;
  pendingLogoutCall = limit.controller;
  try {
    const refreshed = await fetch(refreshPath, {
      method: 'POST',
      credentials: 'same-origin',
      headers: tenantHeaders(),
      signal: limit.controller.signal,
    });
    // 401: the server already refuses the cookie, so the session is gone; any other refusal may be passing.
    if (refreshed.ok ? notOurServer(refreshed) : refreshed.status !== 401 || !ourRefusal(refreshed)) return false;
    const token = refreshed.ok ? ((await refreshed.json()) as { access_token?: string | null }).access_token : null;
    if (token) {
      const out = await fetch('/api/v1/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { ...tenantHeaders(), Authorization: `Bearer ${token}` },
        signal: limit.controller.signal,
      });
      if (!out.ok || notOurServer(out)) return false;
    }
    if (generation !== signInGeneration) return false;
    clearLogoutPending();
    return true;
  } catch {
    return false;
  } finally {
    limit.clear();
    if (pendingLogoutCall === limit.controller) pendingLogoutCall = null;
  }
}

/** Local development only: the tenant from X-Tenant when the host carries no slug (chapter 7). */
export function tenantHeaders(): Record<string, string> {
  const env = import.meta.env;
  return env.DEV && env.VITE_DEV_TENANT ? { 'X-Tenant': env.VITE_DEV_TENANT } : {};
}
