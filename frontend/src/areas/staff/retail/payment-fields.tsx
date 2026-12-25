import { DateField } from '../../../app/ui/DateField';
import { HowPaid, MONEY_WAYS } from '../../../app/ui/HowPaid';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import type { PaymentForm } from './account-state';

// What every payment from a buyer asks (issue #1510): how much, how it was paid and the day it was received. The payment on one sale and
// the payment on a customer's account draw these same three, so a payment looks the same wherever it is taken.

/** The three answers both forms keep. */
export type PaymentAnswers = Pick<PaymentForm, 'amount' | 'method' | 'paidOn'>;

export function PaymentFields({ id, value, today, from, todayOnly = false, fixedAmount = false, noteId, onChange }: {
  id: string;
  /** As it is sent: the day is today's when `todayOnly`. */
  value: PaymentAnswers;
  today: string;
  /** The first day that may be chosen: the sale's own. */
  from?: string;
  /** Under the rule "when the buyer pays" a payment counts on the day it is entered, so it is dated today (ADR-043). */
  todayOnly?: boolean;
  fixedAmount?: boolean;
  noteId: string;
  onChange: (change: Partial<PaymentAnswers>) => void;
}) {
  return (
    <>
      <label htmlFor={`${id}-amount`}>Amount received</label>
      <MoneyAmountInput id={`${id}-amount`} value={value.amount} readOnly={fixedAmount} onChange={(amount) => onChange({ amount })} />
      <HowPaid id={`${id}-method`} ways={MONEY_WAYS} value={value.method} onChange={(method) => onChange({ method })} />
      <DateField id={`${id}-date`} label="Date received" value={value.paidOn} min={todayOnly ? today : from} max={today} readOnly={todayOnly} onChange={(paidOn) => onChange({ paidOn })} />
      {todayOnly && <p className="hint" data-testid={noteId}>A payment is dated today. If you took the money earlier, ask your administrator.</p>}
    </>
  );
}
