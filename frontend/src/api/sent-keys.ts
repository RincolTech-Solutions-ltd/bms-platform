import { APP_UPDATING, IDEMPOTENCY_UNSURE_CODES } from './retail-errors';

// Issue #1571: which Idempotency-Keys went out with no certain answer. A form that is closed and opened again, or a page that is
// reloaded, no longer has the error it was shown, while the key it kept may stand for a payment that was recorded. The mark is kept
// beside the draft, in this tab, and says no more than the key itself.

const MARK = 'bms-key-sent:';
/** For a browser that keeps nothing: the marks of this page. */
const here = new Set<string>();

function mark(key: string, sent: boolean): void {
  if (sent) here.add(key);
  else here.delete(key);
  try {
    if (sent) sessionStorage.setItem(MARK + key, '1');
    else sessionStorage.removeItem(MARK + key);
  } catch {
    // Full or blocked storage: the mark lasts as long as the page.
  }
}

/** A request under `key` went out, and no answer has said for certain that it was not recorded. */
export function keyMayBeRecorded(key: string): boolean {
  if (here.has(key)) return true;
  try {
    return sessionStorage.getItem(MARK + key) !== null;
  } catch {
    return false;
  }
}

/** Keys being sent, one of whose tries got no certain answer: the client sends once more by itself (ADR-083). */
const lost = new Set<string>();
export function tryWasLost(key: string): void {
  lost.add(key);
}

/**
 * Sends a request that carries `key`, marked from before it goes until an answer settles it: saved, refused for certain, or a key
 * already used for another entry, which the person is then told. A 5xx, a lost answer or a key still being worked on leaves the mark.
 *
 * A refusal speaks for its own request alone, never for an earlier one under the key, nor for the client's own first try. Much is refused before the server looks at the key:
 * not signed in, no permission, a feature switched off, a business that is read only, a field that is not valid, too many requests.
 */
export async function markSent<T>(key: string, send: () => Promise<T>): Promise<T> {
  const before = keyMayBeRecorded(key);
  lost.delete(key);
  mark(key, true);
  const answer = await send();
  const { response, error } = answer as { response?: Response; error?: { code?: string; detail?: string } };
  const status = response?.status ?? 0;
  if (response?.ok || error?.code === 'idempotency_key_reused') mark(key, false);
  else if (error?.detail === APP_UPDATING || refusedStatus(status, error?.code)) mark(key, before || lost.has(key));
  return answer;
}

/** A 4xx refusal other than the key's own answers, and other than the words the app puts in place of one while it updates. */
export const refusedStatus = (status: number, code: string | undefined): boolean =>
  status >= 400 && status < 500 && code !== 'app_updating' && !IDEMPOTENCY_UNSURE_CODES.includes(code ?? '');
