import { businessNow } from '../../../api/server-time';
import { businessToday, type BankingExpected, type CashDailyRow, type SavingsSuggestion } from '../../../api/retail';
import { bankingPrefill } from './banking-state';
import { dayClosing } from './cash-state';

// What closing the day still needs (issue #1511, ADR-236): one list worked out from the reads the forms themselves use, so the page
// and a form never disagree. Nothing is kept: a step is done when the server says so. A read that is not in hand leaves its step not
// known, and then the day is never called done. A step this person may not see is named as not checked, never passed over.

export const CLOSE_DAY = '/staff/retail/close-day';

export type StepId = 'send' | 'others' | 'earlier' | 'savings' | 'banking' | 'check';
/** `left`: still to do. `done`: recorded. `none`: nothing to do today. `free`: the shop may, and does not usually. */
export type StepState = 'left' | 'done' | 'none' | 'free';
export interface CloseStep { id: StepId; state: StepState; minor?: number; count?: number; /** Already banked of what was expected. */ part?: number; /** `earlier`: the last day before today, when the book names it. */ day?: string }
/** What this person is not shown, so it is said and not taken as done. */
export type NotChecked = 'savings' | 'banking' | 'earlier';

export interface CloseDayReads {
  /** This person's entries on this phone that the server does not have yet, and how many of them it refused or holds. */
  unsent: number;
  stuck?: number;
  /** Entries other people left on this phone: they go when that person signs in here again. */
  others?: number;
  /** Undefined while the read is not in hand; null for a person who does not record it. */
  savings: SavingsSuggestion | undefined | null;
  banking: BankingExpected | undefined | null;
  /** The shop's days of the last week, today among them. */
  days: CashDailyRow[] | undefined;
  today: string;
}

/** Days of cash before today that say whether the shop sets savings aside at all; fewer than three say nothing. */
const ENOUGH_DAYS = 3;

/** A shop that set nothing aside on any day of the last week does not save every day, so its savings are offered, never asked. */
export function savesDaily(days: readonly CashDailyRow[], today: string): boolean {
  const before = days.filter((d) => d.business_date !== today && d.savings_minor !== undefined);
  return before.length < ENOUGH_DAYS || before.some((d) => (d.savings_minor ?? 0) > 0);
}

/**
 * Cash of the days before today that is still not banked (after midnight, or an evening forgotten). Every amount is the cash book's own:
 * its running total to bank at the end of the last day before today, less what today's banking took off it since.
 */
export function earlierCash(days: readonly CashDailyRow[], today: string): { minor: number; day?: string } {
  const runs = days.filter((d) => d.unbanked_running_minor !== undefined).sort((a, b) => ((a.business_date ?? '') < (b.business_date ?? '') ? -1 : 1));
  const before = runs.filter((d) => (d.business_date ?? '') < today).at(-1);
  const now = runs.find((d) => d.business_date === today);
  const running = now?.unbanked_running_minor;
  if (before) return { minor: Math.min(before.unbanked_running_minor ?? 0, running ?? Infinity), day: before.business_date };
  if (!now || running === undefined || now.expected_to_bank_minor === undefined) return { minor: 0 };
  const ofToday = now.expected_to_bank_minor - (now.banked_minor ?? 0) + (now.banking_voids_minor ?? 0);
  return { minor: running - Math.max(0, ofToday) };
}

/** Cash not banked for days is the `earlier` or the `banking` step already; only the other signals say something was entered wrongly. */
const enteredWrongly = (checks: readonly string[] | undefined): boolean => (checks ?? []).some((c) => c !== 'unbanked_growing');

export function closeSteps({ unsent, stuck = 0, others = 0, savings, banking, days, today }: CloseDayReads): { steps: CloseStep[]; known: boolean; notChecked: NotChecked[] } {
  const steps: CloseStep[] = [];
  if (unsent > 0) steps.push({ id: 'send', state: 'left', count: unsent, ...(stuck > 0 ? { part: stuck } : {}) });
  if (others > 0) steps.push({ id: 'others', state: 'left', count: others });
  const earlier = earlierCash(days ?? [], today);
  const bankedToday = banking?.banked_so_far_minor ?? 0;
  if (earlier.minor > 0) steps.push({ id: 'earlier', state: 'left', ...earlier, ...(bankedToday > 0 ? { part: bankedToday } : {}) });
  if (savings) {
    if (savings.existing_id) steps.push({ id: 'savings', state: 'done', minor: savings.existing_amount_minor });
    // Without the amount (a person not shown it) a day with sales has savings to set aside; the form says when there are none.
    else if ((savings.suggested_minor ?? savings.total_sold_minor ?? 0) <= 0) steps.push({ id: 'savings', state: 'none' });
    else steps.push({ id: 'savings', state: savesDaily(days ?? [], today) ? 'left' : 'free', minor: savings.suggested_minor });
  }
  if (banking) {
    const toBank = Number(bankingPrefill(banking) || 0);
    const banked = banking.banked_so_far_minor ?? 0;
    if (toBank > 0) steps.push({ id: 'banking', state: 'left', minor: toBank, ...(banked > 0 ? { part: banked } : {}) });
    else steps.push(banked > 0 ? { id: 'banking', state: 'done', minor: banked } : { id: 'banking', state: 'none' });
  }
  const row = days?.find((d) => d.business_date === today);
  if (row && (enteredWrongly(row.checks) || (dayClosing(row) ?? 0) < 0)) steps.push({ id: 'check', state: 'left' });
  const notChecked: NotChecked[] = [];
  if (savings === null) notChecked.push('savings');
  if (banking === null) notChecked.push('banking');
  // Without the running total (a person not shown it, or a week with no day in the book) nothing is known of the days before.
  if (days && !days.some((d) => d.unbanked_running_minor !== undefined)) notChecked.push('earlier');
  return { steps, known: savings !== undefined && banking !== undefined && days !== undefined, notChecked };
}

/** How long an answer about today counts as just read: a little over one look of the page by itself. */
export const LOOK_AGAIN_MS = 4 * 60_000;
const FRESH_MS = 5 * 60_000;

/**
 * Whether a read says how things are now, the evening report's rule and one step stricter: answered, not being asked again, no failed
 * try, no copy kept on the phone, and read a moment ago. Only then may the page say that nothing is left.
 */
export function justRead(q: { data?: unknown; isError: boolean; failureCount: number; fetchStatus: string; dataUpdatedAt: number }, savedCopy: boolean, now: number, today: string): boolean {
  return q.data !== undefined && !q.isError && q.failureCount === 0 && q.fetchStatus === 'idle' && !savedCopy && now - q.dataUpdatedAt < FRESH_MS && businessToday(new Date(businessNow(q.dataUpdatedAt))) === today;
}
