// The business's own day (issues #667 and #1438): today in its time zone, never the phone's, and the days counted from it. A file of
// its own that imports only the server's time, so the date parts may read it without the whole shop api; api/retail.ts hands the same names on.

import { businessNow } from './server-time';

/**
 * The server dates events in Africa/Kampala unless the tenant profile says otherwise (BusinessClock). The forms take the
 * tenant's own zone from /me once it loads (setBusinessZone) and this one until then.
 */
export const RETAIL_ZONE = 'Africa/Kampala';

let zoneNow = RETAIL_ZONE;

/**
 * The signed-in business's own time zone, `tenant_timezone` on /me, set by the staff shell once the profile loads (#667). The
 * server dates events in it (BusinessClock), so every default date does too; an empty or unknown zone keeps Africa/Kampala.
 */
export function setBusinessZone(zone: string | undefined | null): void {
  zoneNow = RETAIL_ZONE;
  if (!zone) return;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: zone });
    zoneNow = zone;
  } catch {
    // An unknown zone name: Africa/Kampala stays.
  }
}

/** The signed-in business's time zone (setBusinessZone), for showing its moments on its own clock. */
export const businessZone = (): string => zoneNow;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The date at the start of `iso`, on the calendar, as "5 Sep 2026": the words of the reports. A browser's own British words say "Sept". */
export function showDate(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : '';
}

/** The same without its year, as "5 Sep", for a date near today (issue #1683). */
export const showDayMonth = (iso: string | null | undefined): string => showDate(iso).slice(0, -5);

/** A moment as "6 Oct 2026, 14:05" in the business's time zone (or `zone`), not the browser's, and never in the browser's own words (issue #1663). */
export function showWhen(iso: string | null | undefined, zone: string = zoneNow): string {
  if (!iso) return '';
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return iso;
  const t = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hour12: false }).format(when);
  return `${showDate(businessToday(when, zone))}, ${t}`;
}

/** Today as yyyy-mm-dd in the business's timezone, not the browser's or UTC (#112 items 3 and 9, #667), by the server's time where it is known (issue #1842). */
export function businessToday(now: Date = new Date(businessNow()), zone: string = zoneNow): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** A yyyy-mm-dd date `days` before `date`, on the calendar (no timezone involved). */
export function daysBefore(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10); // business-day-ok: a calendar sum on a UTC midnight
}

/**
 * The last `days` days with `today` one of them, both ends counted (issue #1438): 7 is today and the six days before it, as the
 * server's own defaults, the exports and the PDF count them. Every window a page opens on is made here.
 */
export function lastDays(days: number, today: string = businessToday()): { from: string; to: string } {
  return { from: daysBefore(today, days - 1), to: today };
}
