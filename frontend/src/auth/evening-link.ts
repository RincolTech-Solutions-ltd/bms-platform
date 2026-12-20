// The evening report's link (issue #1307, ADR-204): the evening WhatsApp message opens /staff/retail/evening-report#link=<token>.
// The token follows a # so the browser never sends it to a server. A person not signed in is taken to sign-in first, which
// would drop the address, so the token is kept for this tab only (session storage, never local storage) and the end of the
// sign-in opens the Evening report, which asks the server for the day the token names. The token alone opens nothing: the
// server answers only someone with profit access in every shop.

export const EVENING_REPORT_PATH = '/staff/retail/evening-report';
const KEY = 'bms.evening-link';
const LINK = /(?:^#|&)link=([A-Za-z0-9_-]{43})(?:&|$)/;

function storage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** The token in an address's hash, or null. */
export function eveningLinkToken(hash: string): string | null {
  return LINK.exec(hash)?.[1] ?? null;
}

/**
 * Keeps the token of an evening link opened in this tab, and takes it out of the address so it is in no history entry or
 * shared copy. Called once as the app starts.
 */
export function keepEveningLink(location: Location = window.location): void {
  if (location.pathname.replace(/\/+$/, '') !== EVENING_REPORT_PATH) return;
  const token = eveningLinkToken(location.hash);
  if (!token) return;
  storage()?.setItem(KEY, token);
  window.history.replaceState(window.history.state, '', location.pathname + location.search);
}

/** True while a link waits to be opened (the end of a sign-in opens the Evening report instead of the main address). */
export function eveningLinkPending(): boolean {
  return Boolean(storage()?.getItem(KEY));
}

/** The waiting token, or null; it stays until forgetEveningLink. */
export function peekEveningLink(): string | null {
  return storage()?.getItem(KEY) ?? null;
}

/** The link was opened (or refused): it waits no longer. */
export function forgetEveningLink(): void {
  storage()?.removeItem(KEY);
}

/**
 * True for an answer that settles a link for good, so it may be forgotten (issue #1313): unknown (404), expired (410) or not
 * this person's to open (403). A network failure or a server error (5xx) is not: the token is kept for another try.
 */
export function linkSettled(error: unknown): boolean {
  const status = typeof error === 'object' && error !== null ? (error as { status?: unknown }).status : undefined;
  return status === 403 || status === 404 || status === 410;
}
