import type { BankingExpected, CashDailyRow, SavingsSuggestion } from '../../../api/retail';
import { bankingPrefill } from './banking-state';
import { dayClosing, looksWrong } from './cash-state';

// What closing the day still needs (issue #1511, ADR-236): one list worked out from the reads the forms themselves use, so the page
// and a form never disagree. Nothing is kept: a step is done when the server says so. A read that is not in hand leaves its step not
// known, and then the day is never called done.

export const CLOSE_DAY = '/staff/retail/close-day';

export type StepId = 'send' | 'savings' | 'banking' | 'check';
/** `left`: still to do. `done`: recorded. `none`: nothing to do today. `free`: the shop may, and does not usually. */
export type StepState = 'left' | 'done' | 'none' | 'free';
export interface CloseStep { id: StepId; state: StepState; minor?: number; count?: number; /** Already banked of what was expected. */ part?: number }

export interface CloseDayReads {
  /** Entries on this phone that the server does not have yet, of anyone who uses it. */
  unsent: number;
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

export function closeSteps({ unsent, savings, banking, days, today }: CloseDayReads): { steps: CloseStep[]; known: boolean } {
  const steps: CloseStep[] = [];
  if (unsent > 0) steps.push({ id: 'send', state: 'left', count: unsent });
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
  if (row && (looksWrong(row.checks) || (dayClosing(row) ?? 0) < 0)) steps.push({ id: 'check', state: 'left' });
  return { steps, known: savings !== undefined && banking !== undefined && days !== undefined };
}
