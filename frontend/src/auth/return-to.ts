// Back to the screen after a sign-in (issue #1348). When a session really ends in the middle of work (the refresh is refused),
// the app sends the person to sign-in. The screen they were sent away from is kept for this tab only (session storage, never
// local storage), with the person it was theirs as, and the end of the sign-in opens it again for that same person only. The
// form's own draft (usePersistedDraft) is kept the same way, so the form opens with what was typed. A deliberate sign-out keeps
// nothing, and another person signing in on the same tab opens the main address as before.

const KEY = 'bms.return-to';

/** A screen of the staff area: its path and its search, as the router reads them. */
export interface ReturnTo {
  to: string;
  search: Record<string, unknown>;
}

function storage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

/** A path inside the staff area: never a full URL, another origin or another area. */
const staffPath = (path: unknown): path is string => typeof path === 'string' && /^\/staff(?:\/|$)/.test(path);
const plain = (search: unknown): search is Record<string, unknown> => typeof search === 'object' && search !== null && !Array.isArray(search);

/** Keeps `screen` as the one `user` was sent away from. Nothing is kept without a known person or for another area. */
export function rememberReturn(screen: ReturnTo, user: string | null): void {
  if (!user || !staffPath(screen.to)) return;
  try {
    storage()?.setItem(KEY, JSON.stringify({ to: screen.to, search: plain(screen.search) ? screen.search : {}, user }));
  } catch {
    // Full or blocked storage: the sign-in opens the main address, as before.
  }
}

/** The screen a sign-in just brought the person back to, until they move on from it. */
let returnedTo: string | null = null;

/** True while the person is on the screen a sign-in just brought them back to (an add sheet may open again there). */
export function backFromSignIn(): boolean {
  return returnedTo !== null;
}

/** The staff shell's route changed: off the screen a sign-in brought the person back to, nothing opens again any more. */
export function movedTo(path: string): void {
  if (returnedTo !== null && path !== returnedTo) returnedTo = null;
}

/** The kept screen, taken out, when it was `user`'s; null otherwise (and another person's is dropped). */
export function takeReturn(user: string | null): ReturnTo | null {
  type Kept = { to?: unknown; search?: unknown; user?: unknown };
  let kept: Kept | null = null;
  try {
    const raw = storage()?.getItem(KEY);
    kept = raw ? (JSON.parse(raw) as Kept) : null;
  } catch {
    kept = null;
  }
  forgetReturn();
  returnedTo = null;
  if (!kept || !user || kept.user !== user || !staffPath(kept.to)) return null;
  returnedTo = kept.to;
  return { to: kept.to, search: plain(kept.search) ? kept.search : {} };
}

/** Nothing to go back to (a deliberate sign-out). */
export function forgetReturn(): void {
  try {
    storage()?.removeItem(KEY);
  } catch {
    // Nothing kept, nothing to clear.
  }
}
