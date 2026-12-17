import type { CollectorBuyer, CollectorPromise } from '../../../api/credit-collector';
import { RETAIL_CURRENCY } from '../../../api/retail';
import { showDate } from '../../../app/ui/PeriodPicker';
import { formatMinor } from '../../../components/money';
import { contactHrefs } from './contact-links';

// The words of the credit collector (issue #1151, ADR-179, FR-RET-126), pure so each is tested alone. The server decides who
// comes first and whether a reminder may go; these only say it in the shop owner's words. No dashes in any of them.

const money = (minor: number): string => formatMinor(minor, RETAIL_CURRENCY);

/** The first line under a buyer's name: what they owe and for how long. */
export function owesWords(b: CollectorBuyer): string {
  const days = b.days_owing ?? 0;
  const since = days <= 0 ? 'since today' : days === 1 ? 'for 1 day' : `for ${days} days`;
  const late = b.oldest_overdue_days ? `, ${b.oldest_overdue_days} ${b.oldest_overdue_days === 1 ? 'day' : 'days'} late` : '';
  return `Owes ${money(b.owed_minor ?? 0)} ${since}${late}.`;
}

/** What the buyer said about reminders. */
export function consentWords(consent: string | undefined): string {
  switch (consent) {
    case 'agreed': return 'Agreed to reminders.';
    case 'stopped': return 'Asked for no reminders.';
    case 'number_changed': return 'Agreed on an old number. Ask again on the new one.';
    default: return 'Not asked about reminders yet.';
  }
}

/** Why a reminder cannot go now, or null when it can. */
export function remindBlockedWords(remind: string | undefined, nextRemindOn?: string): string | null {
  switch (remind) {
    case 'ok': return null;
    case 'nothing_owed': return 'Nothing is owed.';
    case 'no_phone': return 'No phone number on their record. Add one on Customers first.';
    case 'stopped': return 'They asked for no reminders, so none can be sent.';
    case 'number_changed': return 'Their number changed since they agreed. Ask them again first.';
    case 'not_agreed': return 'Ask them first if they agree to get reminders, then record their yes.';
    case 'too_soon': return nextRemindOn ? `Reminded recently. The next reminder can go on ${showDate(nextRemindOn)}.` : 'Reminded recently.';
    case 'quiet_hours': return 'Reminders go between 8 in the morning and 8 in the evening.';
    default: return 'A reminder cannot go now.';
  }
}

/** The promise line: the day, the amount and where it stands. */
export function promiseWords(p: CollectorPromise): string {
  const amount = money(p.amount_minor ?? 0);
  const day = showDate(p.promised_on);
  const paid = p.paid_minor ?? 0;
  switch (p.state) {
    case 'kept': return `Kept: promised ${amount} by ${day}, paid ${money(paid)}.`;
    case 'due_today': return paid > 0 ? `Promised ${amount} today. Paid ${money(paid)} so far.` : `Promised ${amount} today.`;
    case 'broken': return paid > 0 ? `Promise not kept: ${amount} by ${day}, paid ${money(paid)}.` : `Promise not kept: ${amount} by ${day}.`;
    default: return `Promised ${amount} on ${day}.`;
  }
}

/** The line at the top: promises of today and promises not kept, or null when there are none. */
export function promisesSummary(dueToday: number, broken: number): string | null {
  const parts: string[] = [];
  if (dueToday > 0) parts.push(dueToday === 1 ? '1 promise is due today' : `${dueToday} promises are due today`);
  if (broken > 0) parts.push(broken === 1 ? '1 promise was not kept' : `${broken} promises were not kept`);
  if (parts.length === 0) return null;
  const line = parts.join('. ');
  return `${line.charAt(0).toUpperCase()}${line.slice(1)}.`;
}

/** The line every reminder ends with (ADR-179 decision 1): fixed, outside the words the owner may change, always sent. */
export const STOP_LINE = 'Reply STOP if you would rather not get these reminders.';

/** The words the owner may change: the draft without its fixed last line. */
export function reminderBody(draft: string): string {
  const text = draft.trim();
  return text.endsWith(STOP_LINE) ? text.slice(0, text.length - STOP_LINE.length).trim() : text;
}

/** The whole reminder as sent: the owner's words, then the fixed line on how to stop, which is never left out. */
export function reminderText(body: string): string {
  const words = reminderBody(body);
  return words === '' ? STOP_LINE : `${words} ${STOP_LINE}`;
}

/**
 * The WhatsApp and text links that open the owner's own phone with the reminder typed in, the stop line always added, or null
 * for a number it cannot read.
 */
export function reminderHrefs(contact: string | undefined, body: string): { whatsApp: string; sms: string } | null {
  const hrefs = contactHrefs(contact);
  if (!hrefs) return null;
  const text = encodeURIComponent(reminderText(body));
  return { whatsApp: `${hrefs.whatsApp}?text=${text}`, sms: `${hrefs.text}?body=${text}` };
}

/** The most a reminder may hold once the owner edits it, so the link stays short enough for every phone. */
export const REMINDER_MAX = 700;

/** The calendar day `days` after the business day `day` (both yyyy-mm-dd), counted on the calendar, not the device clock. */
export function daysAfter(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const at = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + days));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${at.getUTCFullYear()}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`;
}

/** A promise form's problem, or null when it may be sent: a day from today to 60 days ahead, an amount up to what is owed. */
export function promiseProblem(day: string, amountMinor: number | null, owedMinor: number, today: string): string | null {
  if (day === '') return 'Choose the day they will pay.';
  if (day < today) return 'Choose today or a day ahead.';
  if (day > daysAfter(today, 60)) return 'Choose a day at most 60 days ahead.';
  if (amountMinor === null || amountMinor <= 0) return 'Enter how much they will pay.';
  if (amountMinor > owedMinor) return `They owe ${money(owedMinor)}. A promise is at most that.`;
  return null;
}
