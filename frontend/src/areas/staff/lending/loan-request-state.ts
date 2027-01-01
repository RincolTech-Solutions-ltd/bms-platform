import { businessToday, businessZone, showDate, showDayMonth } from '../../../api/business-day';
import type { LoanRequest, LoanRequestListItem, LoanRequestStatus } from '../../../api/loan-requests';
import { clockTime } from '../retail/cash-state';
import { purposeWords } from './application-state';

// Words of the loan requests (issue #1823, ADR-256): what customers sent from the page the business shares.

export const REQUEST_LISTS: { value: LoanRequestStatus; label: string; empty: string }[] = [
  { value: 'new', label: 'New', empty: 'No new requests.' },
  { value: 'taken', label: 'Taken', empty: 'No request has become an application yet.' },
  { value: 'refused', label: 'Refused', empty: 'No refused requests.' },
];

/** When it came, short: the time today, else the day. */
export function sentShort(iso: string | undefined, today: string = businessToday()): string {
  if (!iso) return '';
  const day = businessToday(new Date(iso), businessZone());
  return day === today ? clockTime(iso) : day.slice(0, 4) === today.slice(0, 4) ? showDayMonth(day) : showDate(day);
}

/** "today at 14:05", "on 5 Sep 2026 at 14:05". */
export function whenWords(iso: string, today: string = businessToday()): string {
  const day = businessToday(new Date(iso), businessZone());
  return `${day === today ? 'today' : `on ${showDate(day)}`} at ${clockTime(iso)}`;
}

/** "Sent today at 14:05", "Sent 3 times, last on 5 Sep 2026 at 14:05". */
export function sentWords(r: Pick<LoanRequestListItem, 'last_sent_at' | 'times_sent'>, today: string = businessToday()): string {
  if (!r.last_sent_at) return '';
  const when = whenWords(r.last_sent_at, today);
  return (r.times_sent ?? 1) > 1 ? `Sent ${r.times_sent} times, last ${when}` : `Sent ${when}`;
}

/** What it is for: the customer's own words where they chose Something else. */
export const requestPurpose = (r: Pick<LoanRequestListItem, 'purpose_category' | 'purpose_text'>): string =>
  (r.purpose_category === 'other' && r.purpose_text) || purposeWords(r.purpose_category);

/** The message a phone opens in WhatsApp with the link in it; the person chooses who gets it. */
export const shareAskLink = (business: string, link: string): string =>
  `https://wa.me/?text=${encodeURIComponent(`Need a loan from ${business}? Tell us how much here and we will call you: ${link}`)}`;

/** Who the number belongs to, as far as this person may know, and so what comes next. */
export type NextStep =
  | { kind: 'member'; id: string; name: string; no: string }
  | { kind: 'inactive'; id: string; name: string; no: string }
  | { kind: 'several' }
  /** Members share the number and none of them is active, so there is nobody to choose. */
  | { kind: 'none-active' }
  | { kind: 'elsewhere' }
  | { kind: 'new' };

export function nextStep(r: LoanRequest): NextStep {
  const members = r.members ?? [];
  const one = members[0];
  if (members.length > 1) return { kind: members.some((m) => m.status === 'active') ? 'several' : 'none-active' };
  if (one) return { kind: one.status === 'active' ? 'member' : 'inactive', id: one.member_id ?? '', name: one.full_name ?? '', no: one.member_no ?? '' };
  return { kind: r.member_elsewhere ? 'elsewhere' : 'new' };
}
