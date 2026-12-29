import { APP_UPDATING, IDEMPOTENCY_UNSURE_CODES } from './retail-errors';

// Issue #1571: which Idempotency-Keys went out with no certain answer. A form that is closed and opened again, or a page that is
// reloaded, no longer has the error it was shown, while the key it kept may stand for a payment that was recorded. The mark is kept
// beside the draft, in this tab, and says no more than the key itself.

const MARK = 'bms-key-sent:';
/** For a browser that keeps nothing: the marks of this page. */
const here = new Set<string>();

/** Beside a mark: what went out under the key, for each state of the form it went out from (issue #1576). */
const BODIES = 'bms-key-body:';
const bodies = new Map<string, string>();

interface Went { form: string; body: unknown }

function went(key: string): Went[] {
  if (!keyMayBeRecorded(key)) return [];
  try {
    return JSON.parse(sessionStorage.getItem(BODIES + key) ?? bodies.get(key) ?? '[]') as Went[];
  } catch {
    return [];
  }
}

/**
 * Called as a form sends `body` under `key`: `form` is what the person has in the form. Much of a body is worked out as it is sent (the day,
 * how a refund is paid), and comes out otherwise once the entry is recorded or midnight has passed. One key is one entry, so the same form
 * sent again goes out with the body it first had: {@link sentAs}. Kept no longer than the mark that the key may be recorded.
 */
export function keepSent(key: string, form: unknown, body: unknown): void {
  const typed = JSON.stringify(form);
  const before = went(key);
  if (before.some((w) => w.form === typed)) return;
  const all = JSON.stringify([...before, { form: typed, body }]);
  bodies.set(key, all);
  try {
    sessionStorage.setItem(BODIES + key, all);
  } catch {
    // Full or blocked storage: kept as long as the page.
  }
}

/** The body that went out under `key` from a form that stood as `form` does now, while it may be recorded; else null. */
export function sentAs<B>(key: string, form: unknown): B | null {
  const typed = JSON.stringify(form);
  return (went(key).find((w) => w.form === typed)?.body as B | undefined) ?? null;
}

/** Every form that went out under `key` while it may be recorded, the first one first. */
export const sentForms = (key: string): unknown[] => went(key).map((w) => JSON.parse(w.form) as unknown);

function mark(key: string, sent: boolean): void {
  if (!sent) bodies.delete(key);
  if (sent) here.add(key);
  else here.delete(key);
  try {
    if (sent) sessionStorage.setItem(MARK + key, '1');
    else {
      sessionStorage.removeItem(MARK + key);
      sessionStorage.removeItem(BODIES + key);
    }
  } catch {
    // Full or blocked storage: the mark lasts as long as the page.
  }
}

/** The server says that `key` was already used, for this very entry on another route: it is recorded, whatever the next request is told (#1604). */
export const keyIsRecorded = (key: string): void => mark(key, true);

/** A request under `key` went out, and no answer has said for certain that it was not recorded. */
export function keyMayBeRecorded(key: string): boolean {
  if (here.has(key)) return true;
  try {
    return sessionStorage.getItem(MARK + key) !== null;
  } catch {
    return false;
  }
}

/** Whether anything went out from this tab with no certain answer: closing the app would forget its key, and it could be recorded twice (#1717). */
export function somethingUnanswered(): boolean {
  if (here.size > 0) return true;
  try {
    return Object.keys(sessionStorage).some((name) => name.startsWith(MARK));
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
