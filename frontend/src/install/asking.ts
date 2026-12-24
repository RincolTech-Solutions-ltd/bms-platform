import { hasUnsavedWork } from '../app/unsaved-work';
import { LAYOUT_HOME } from '../areas/staff/layout-choice';
import { waiting } from '../offline/outbox';
import { deviceStore, scopeOf, type OfflineStore } from '../offline/store';

// When the install page may ask (issue #1520): once a calendar day on this device, only as Home opens, and never over work.

/** The day the page was last shown on this device, as the phone's calendar has it. */
export const ASKED_KEY = 'bms.install.askedOn';

const dayOf = (now: Date): string => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/** True when the page was shown today, and also when storage is blocked: what cannot be remembered is not asked, or it would be asked at every opening. */
export function askedToday(now: Date = new Date()): boolean {
  try {
    return localStorage.getItem(ASKED_KEY) === dayOf(now);
  } catch {
    return true;
  }
}

/** Remembers today; false when it could not be remembered. */
export function rememberAsked(now: Date = new Date()): boolean {
  try {
    localStorage.setItem(ASKED_KEY, dayOf(now));
    return askedToday(now);
  } catch {
    return false;
  }
}

/** Home of either layout, exactly: a record, a list or a form under it is not Home. */
export const isHome = (pathname: string): boolean => Object.values(LAYOUT_HOME).includes(pathname.replace(/\/+$/, '') as '/staff');

/** A form of this tab holds typed changes, though it is not on the screen (areas/staff/retail/idempotency.ts keeps the mark). */
function draftInTab(): boolean {
  try {
    return Object.keys(sessionStorage).some((key) => key.startsWith('retail-draft-busy:') && sessionStorage.getItem(key) === '1');
  } catch {
    return false;
  }
}

/** Work in hand: typed changes, a half made sale, or a sheet or dialog open over the page. */
export const busyNow = (): boolean => hasUnsavedWork() || draftInTab() || document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]') !== null;

/** Something of this person's is on the phone and not sent. Read from the device itself, since the outbox in memory is empty until it has loaded. */
export async function unsentHere(userId: string | undefined, store: OfflineStore = deviceStore(), host: string = window.location.host): Promise<boolean> {
  if (!userId) return false;
  try {
    return waiting(await store.outbox(scopeOf(host, userId))).length > 0;
  } catch {
    // Not known: not asked.
    return true;
  }
}
