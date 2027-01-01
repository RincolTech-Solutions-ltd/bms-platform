import { Link } from '@tanstack/react-router';
import type { Ageing } from '../../../api/retail-analytics';
import { oldestLateWords } from './account-state';
import { money } from './ui';

// What Credit control and Customer ageing both say of a buyer who owes: the ages of the debt, and its row on a phone (issue #1810).

export const BUCKETS: { key: keyof Ageing; label: string }[] = [
  { key: 'not_due_minor', label: 'Not yet due' },
  { key: 'days1_to30_minor', label: '1 to 30 days late' },
  { key: 'days31_to60_minor', label: '31 to 60 days late' },
  { key: 'days61_to90_minor', label: '61 to 90 days late' },
  { key: 'over90_minor', label: 'Over 90 days late' },
];

/** What opens under the buyer: the limit, and only the ages with something in them. */
export const ageParts = (ageing: Ageing | undefined, limit: number | undefined): [string, string][] => [
  ...(limit !== undefined ? [['Limit', money(limit)] as [string, string]] : []),
  ...BUCKETS.filter((b) => ageing?.[b.key]).map((b): [string, string] => [b.label, money(ageing?.[b.key] ?? 0)]),
];

/** The days a buyer has to pay, beside its name among the parts; the computer says it as a sentence (`termsWords`). */
export const termsPart = (days: number | undefined): [string, string] => ['Time to pay', days === undefined ? 'Not agreed' : days === 0 ? 'The day of the sale' : `${days} ${days === 1 ? 'day' : 'days'}`];

/** Under what a buyer owes: how late the oldest of it is. */
export const lateState = (days: number | undefined): string | undefined => (days !== undefined && days > 0 ? `${oldestLateWords(days)} late` : oldestLateWords(days) || undefined);

/** The way to a buyer's account: the name itself, or a button under what the name opened on a phone. */
export function AccountLink({ customerId, name, button = false }: { customerId: string; name: string | undefined; button?: boolean }) {
  return (
    <Link className={button ? 'btn btn-sm' : 'figure-link'} to="/staff/retail/accounts/$customerId" params={{ customerId }} aria-label={`Open the account of ${name}`}>
      {button ? 'Open the account' : name}
    </Link>
  );
}
