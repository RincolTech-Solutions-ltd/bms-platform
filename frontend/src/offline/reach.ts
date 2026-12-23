// Whether an answer came from our API at all (ADR-222). With the server or its tunnel down, the phone still has internet and fetch
// succeeds: Cloudflare or the proxy answers for us with 502 to 504, 52x or 530, mostly an HTML page. That is no answer of ours, so it
// is read as no connection. No imports, so the session, the client and the connectivity watch can all ask it.

/** What a person is told when the server cannot be reached and nothing on the phone can stand in for it. */
export const UNREACHABLE_WORDS = 'BMS cannot be reached right now. Your work on this phone is safe. Try again in a few minutes.';

/** True for a refusal our own API made: the only answer that may end a session. A failure or "too many tries" is none. */
export function ourRefusal(response: Response): boolean {
  return Boolean(response.headers?.get('Bms-Build')) && response.status >= 400 && response.status < 500 && ![408, 425, 426, 429].includes(response.status);
}

/** True for an answer somebody else gave in our API's place. Every answer of the API itself carries `Bms-Build` (ADR-088). */
export function notOurServer(response: Response): boolean {
  if (response.headers?.get('Bms-Build')) return false;
  if (response.headers?.get('Bms-Not-Delivered') === '1') return true;
  const type = response.headers?.get('content-type') ?? '';
  // Cloudflare's own statuses, which our API never sends.
  if (response.status >= 520 && response.status <= 530) return true;
  if ([502, 503, 504].includes(response.status)) return !type.includes('json');
  return type.includes('text/html');
}
