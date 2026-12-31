import type { AskForm } from '../../api/ask-for-a-loan';
import { PURPOSES } from '../../components/loan-purposes';
import { exponentOf } from '../../components/money';
import { phoneProblem } from '../staff/lending/member-state';

// The rules of the public page that asks for a loan (issue #1823): what must be filled in, and the request sent. The server checks all of
// it again.

export interface AskDraft {
  name: string;
  phone: string;
  /** Digits, in whole shillings (or the whole units of the business's currency). */
  amount: string;
  purpose: string;
  purposeText: string;
  term: string;
  unit: 'week' | 'month';
}

export const BLANK_ASK: AskDraft = { name: '', phone: '', amount: '', purpose: '', purposeText: '', term: '', unit: 'month' };

export const PURPOSE_CHOICES = PURPOSES.map((p) => (p.value === 'other' ? { value: p.value, label: 'Something else' } : p));

/** The longest time the server takes, in weeks or in months. */
const LONGEST = 520;

const minorOf = (d: AskDraft, currency: string): number => Number(d.amount || '0') * 10 ** (exponentOf(currency) ?? 2);

/** What was typed or pasted, without control characters and half characters (an emoji cut at the box's limit): the server refuses those. */
const plain = (text: string): string => text.replace(/\p{Cc}/gu, ' ').replace(/\p{Cs}/gu, '').replace(/ {2,}/g, ' ').trim();

/** What is missing or wrong, by the request's own field names. */
export function askProblems(d: AskDraft, currency: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (plain(d.name) === '') out.full_name = 'Type your name.';
  if (d.phone.trim() === '') out.phone = 'Type your phone number.';
  else if (phoneProblem(d.phone)) out.phone = phoneProblem(d.phone) as string;
  if (minorOf(d, currency) <= 0) out.amount_minor = 'Type how much you need.';
  else if (!Number.isSafeInteger(minorOf(d, currency))) out.amount_minor = 'Type a smaller amount.';
  if (d.purpose === '') out.purpose_category = 'Choose what it is for.';
  if (d.purpose === 'other' && plain(d.purposeText) === '') out.purpose_text = 'Say what it is for.';
  if (Number(d.term || '0') <= 0) out.term_count = 'Type a number.';
  else if (Number(d.term) > LONGEST) out.term_count = 'Type a shorter time.';
  return out;
}

/** The request. Call only when `askProblems` is empty. */
export function askBody(d: AskDraft, currency: string, key: string): AskForm {
  return {
    request_key: key,
    full_name: plain(d.name),
    phone: d.phone.trim(),
    amount_minor: minorOf(d, currency),
    purpose_category: d.purpose,
    purpose_text: d.purpose === 'other' ? plain(d.purposeText) : undefined,
    term_count: Number(d.term),
    term_unit: d.unit,
  };
}
