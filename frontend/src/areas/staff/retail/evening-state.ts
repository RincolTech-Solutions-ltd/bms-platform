// The words of the Evening report page (issue #1144, ADR-170), the same as the WhatsApp picture draws them (EveningText on the
// server): a change in whole percent rounded half up, said in words, and nothing against a day with no sales.

/** The change from `then` to `now` in whole percent, or null when `then` is not above zero. */
export function percentChange(now: number, then: number): number | null {
  if (then <= 0) return null;
  const exact = ((now - then) * 100) / then;
  // Half up, away from zero, as BigDecimal HALF_UP on the server.
  return Math.sign(exact) * Math.round(Math.abs(exact));
}

/** `12% more`, `40% less` or `the same`; null when there is nothing to compare with. */
export function changeWords(now: number, then: number): string | null {
  const pct = percentChange(now, then);
  if (pct === null) return null;
  if (pct === 0) return 'the same';
  return `${Math.abs(pct)}% ${pct > 0 ? 'more' : 'less'}`;
}

/** A yyyy-mm-dd day at midnight UTC, so it is read on the calendar whatever the phone's time zone. */
const utc = (day: string): Date => new Date(`${day}T00:00:00Z`);

/** The weekday of a yyyy-mm-dd day, in English. */
export function weekdayOf(day: string): string {
  return utc(day).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
}

/** `Tuesday 15 December 2026`. */
export function longDay(day: string): string {
  return utc(day).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).replace(',', '');
}

/** A sale count in words: `1 sale`, `69 sales`. */
export const salesWord = (n: number): string => `${n} ${n === 1 ? 'sale' : 'sales'}`;
