import { businessToday, daysBefore } from '../api/retail';
import { hasUnsavedWork } from '../app/unsaved-work';
import { LAYOUT_HOME } from '../areas/staff/layout-choice';
import { appKnownOffline } from '../offline/connectivity';
import { waiting } from '../offline/outbox';
import { deviceStore, scopeOf, type OfflineStore } from '../offline/store';
import { DISMISSED_KEY } from './install';

// When the install page may ask (issue #1520): once a calendar day on this device, only as Home opens, and never over work.

/** The day the page was last shown on this device, on the business's calendar. */
export const ASKED_KEY = 'bms.install.askedOn';

/** Once installed, a person who stays in the browser is told to open the icon this seldom. */
export const INSTALLED_DAYS = 7;

/**
 * True when the page was shown within `days` (today, unless more is asked), when Not now was tapped today on the card of the sign-in
 * pages, and when storage is blocked: what cannot be remembered is not asked, or it would be asked at every opening.
 */
export function askedToday(now: Date = new Date(), days = 1): boolean {
  try {
    const today = businessToday(now);
    const refused = Number(localStorage.getItem(DISMISSED_KEY));
    if (refused > 0 && businessToday(new Date(refused)) === today) return true;
    const asked = localStorage.getItem(ASKED_KEY);
    return asked !== null && asked <= today && asked > daysBefore(today, days);
  } catch {
    return true;
  }
}

/** The day is given back: the page went before the person could have read it. */
export function forgetAsked(): void {
  try {
    localStorage.removeItem(ASKED_KEY);
  } catch {
    // Blocked storage: nothing was remembered.
  }
}

/** No internet: the new app could not open or sign in, nor could another browser. */
export const phoneOffline = (): boolean => navigator.onLine === false || appKnownOffline();

/** Remembers today; false when it could not be remembered. */
export function rememberAsked(now: Date = new Date()): boolean {
  try {
    localStorage.setItem(ASKED_KEY, businessToday(now));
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

/** A sheet or dialog open over the page. The phone's side menu stays in the page as a dialog while it is closed, inside a hidden part. */
const dialogOpen = (): boolean =>
  [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]')].some((dialog) => dialog.closest('[hidden]') === null);

/** The app is changing to a new version (issue #1519): its cover stands over the page, and the page may be loaded again any moment. */
export const updatingNow = (): boolean => document.documentElement.hasAttribute('data-updating') || document.querySelector('.update-cover-on') !== null;

/** Work in hand: typed changes, a half made sale, or a sheet or dialog open over the page. */
export const busyNow = (): boolean => hasUnsavedWork() || draftInTab() || dialogOpen();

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
