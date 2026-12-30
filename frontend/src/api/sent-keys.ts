import { answeredAfterLeaving, BODIES, heldByForm, isCleared, KEY_GOOD_MS, MARK, NO_TIME, onTabLeft, tabEpoch, tabWork } from '../app/tab-work';
import { APP_UPDATING, IDEMPOTENCY_UNSURE_CODES } from './retail-errors';
import { bothNow, clocksAgree, learnServerTime, serverAtLeast, serverNow, serverTimeInDoubt, sinceBoth, type Both } from './server-time';

// Issue #1571: which Idempotency-Keys went out with no certain answer. A form that is closed and opened again, or a page that is
// reloaded, no longer has the error it was shown, while the key it kept may stand for a payment that was recorded. The mark is kept
// beside the draft (app/tab-work.ts), and holds when the key first went, by the server's clock.

/** The marks of this page, with when each was set by the clocks of the phone: also for a browser that keeps nothing. */
const here = new Map<string, Both>();
/** For a key that already had its mark when this page came: when it first went, this page cannot say. */
const LONG_AGO: Both = { date: Number.NEGATIVE_INFINITY, page: Number.NEGATIVE_INFINITY };

/** What went out under a key, for each state of the form it went out from (issue #1576). */
const bodies = new Map<string, string>();

interface Went { form: string; body: unknown }

function went(key: string): Went[] {
  if (!keyMayBeRecorded(key)) return [];
  try {
    return JSON.parse(tabWork.getItem(BODIES + key) ?? bodies.get(key) ?? '[]') as Went[];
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
    tabWork.setItem(BODIES + key, all);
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

function storedMark(key: string): string | null {
  try {
    return tabWork.getItem(MARK + key);
  } catch {
    // Blocked storage: the page alone knows.
    return null;
  }
}

function mark(key: string, sent: boolean): void {
  if (!sent) bodies.delete(key);
  // Marked again it keeps its first time: the server counts from there.
  if (sent) here.set(key, here.get(key) ?? (storedMark(key) === null ? bothNow() : LONG_AGO));
  else here.delete(key);
  try {
    if (!sent) {
      tabWork.removeItem(MARK + key);
      tabWork.removeItem(BODIES + key);
    } else if (tabWork.getItem(MARK + key) === null) tabWork.setItem(MARK + key, String(serverAtLeast() ?? NO_TIME));
  } catch {
    // Blocked storage: the mark lasts as long as the page (`here`; app/tab-work.ts says so to what would load it).
  }
}

// The next person on this phone has nothing of the last one's.
onTabLeft(() => {
  here.clear();
  bodies.clear();
});

/** Keys whose request is on its way: their marks stay until it ends. */
const flying = new Set<string>();
/** The person cleared the form that held `key`, so nothing can send it again. */
export function forgetKey(key: string): void {
  if (!flying.has(key)) mark(key, false);
}

/** Said for a save that is too old to be sent again, or whose age is not known (issue #1734). */
export const SENT_EARLIER_WORDS = 'This was sent earlier, so check whether it was recorded before you enter it again.';
export const SENT_EARLIER = 'sent_earlier';

/**
 * Whether what went out under `key` is too old to be sent again: judged by the server's clock, or within one page by the time that passed. What
 * cannot be judged counts as too old: a mark in the future, and one from before the server was heard once its page is gone or a clock was moved.
 */
export function sentTooLongAgo(key: string): boolean {
  const sent = storedMark(key);
  if (isCleared(sent)) return true;
  const set = here.get(key);
  if (set !== undefined && (sent === null || sent === NO_TIME || serverNow() === null)) return sinceBoth(set) >= KEY_GOOD_MS || !clocksAgree(set);
  if (sent === null) return false;
  const now = serverNow();
  if (now === null || sent === NO_TIME) return true;
  // The header has whole seconds, so a mark just made may be a little ahead.
  return now - Number(sent) >= KEY_GOOD_MS || now - Number(sent) < -60_000;
}

/** When `key` went, by the server's clock; null when that is not known. Also of a save whose content is gone from the phone. */
export function sentOn(key: string): number | null {
  const mark = storedMark(key);
  return mark === null || Math.abs(Number(mark)) <= Number(NO_TIME) ? null : Math.abs(Number(mark));
}

/** The server says that `key` was already used, for this very entry on another route: it is recorded, whatever the next request is told (#1604). */
export const keyIsRecorded = (key: string): void => mark(key, true);

/** A request under `key` went out, and no answer has said for certain that it was not recorded. */
export function keyMayBeRecorded(key: string): boolean {
  if (here.has(key)) return true;
  try {
    return tabWork.getItem(MARK + key) !== null;
  } catch {
    return false;
  }
}

/**
 * What a form still has of `key` was fixed or discarded in another tab (issue #1734): it is not sent again under it, since what was fixed went under a key
 * of its own. The form says to check it, as for one that is too old.
 */
export function onlyToCheck(key: string): void {
  const sent = storedMark(key);
  if (sent !== null) tabWork.setItem(MARK + key, String(-Math.abs(Number(sent))));
}

/** Whether anything went out from this tab with no certain answer (#1717). For every open tab: `unansweredInOtherTab` (app/tab-work.ts) beside it. */
export function somethingUnanswered(): boolean {
  if (here.size > 0) return true;
  try {
    return Object.keys(sessionStorage).some((name) => name.startsWith(MARK));
  } catch {
    return false;
  }
}

/** Keys the outbox is sending. It is the owner of what it holds, so what a form of the same key may do is not asked (issue #1734). */
const owned = new Set<string>();
export async function sentByOutbox<T>(key: string, send: () => Promise<T>): Promise<T> {
  owned.add(key);
  try {
    return await send();
  } finally {
    owned.delete(key);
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
  if (before && !owned.has(key) && heldByForm(key)) {
    // Asked when it is not known, when a clock was moved since, and before an entry is called too old.
    const doubt = () => serverTimeInDoubt() || sentTooLongAgo(key);
    if (serverNow() === null || doubt()) await learnServerTime();
    if (doubt()) return { error: { code: SENT_EARLIER, detail: SENT_EARLIER_WORDS }, response: new Response(null, { status: 409 }) } as T;
  }
  lost.delete(key);
  mark(key, true);
  flying.add(key);
  const whose = tabEpoch();
  let answer: T;
  try {
    answer = await send();
  } finally {
    flying.delete(key);
  }
  const settled = settledBy(answer, before || lost.has(key));
  // The person has left this tab meanwhile: nothing is written in it, and what was kept for them is put right.
  if (whose === tabEpoch()) {
    if (settled !== null) mark(key, settled);
  } else if (settled === false) answeredAfterLeaving(key);
  return answer;
}

/** The mark after `answer`: gone, kept because an earlier try may be recorded, or null when the answer says nothing for certain. */
function settledBy(answer: unknown, unsureBefore: boolean): boolean | null {
  const { response, error } = answer as { response?: Response; error?: { code?: string; detail?: string } };
  const status = response?.status ?? 0;
  if (response?.ok || error?.code === 'idempotency_key_reused') return false;
  if (error?.detail === APP_UPDATING || refusedStatus(status, error?.code)) return unsureBefore;
  return null;
}

/** A 4xx refusal other than the key's own answers, and other than the words the app puts in place of one while it updates. */
export const refusedStatus = (status: number, code: string | undefined): boolean =>
  status >= 400 && status < 500 && code !== 'app_updating' && !IDEMPOTENCY_UNSURE_CODES.includes(code ?? '');
