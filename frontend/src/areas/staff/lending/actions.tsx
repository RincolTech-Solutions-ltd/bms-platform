import { HowPaid } from '../../../app/ui/HowPaid';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { PAYMENT_METHODS, lending, type Loan, type LoanTransaction, type PaymentMethod, type RepaymentResult } from '../../../api/lending';
import { useStaff } from '../context';
import { ClearForm, SentEarlier, UnsureEntry } from '../retail/clear-form';
import { useOpeningDay, usePersistedDraft } from '../retail/idempotency';
import { Problem } from '../retail/ui';
import { allocationSummary, isIsoDate, money, onToday, parseAmount, words } from './loan-state';
import { BusyButton } from '../../../app/ui/BusyButton';
import { showDate } from '../../../app/ui/PeriodPicker';
import { DateField } from '../../../app/ui/DateField';
import { Amounts } from '../../../components/Amounts';
import { ActionBar, ActionWords } from '../../../app/ui/ActionBar';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';

// The money-moving forms of the loan page: repayment, disbursement, reversal and write-off, plus
// the payoff quote. Each write keeps its draft and one Idempotency-Key in this tab until the
// server answers with success (retail/idempotency.ts), so a retry or reload posts it once. After
// a write the loan, its schedule and its transactions are fetched again.

function useRefreshLoan(loanId: string) {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ['lending', 'loan', loanId] });
    void queryClient.invalidateQueries({ queryKey: ['lending', 'loans'] });
  };
}

function ReferenceInput({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <>
      <label htmlFor={id}>Reference (optional)</label>
      <input id={id} maxLength={100} value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off" />
      <p className="field-hint">The bank or mobile money transaction number, if there is one.</p>
    </>
  );
}

/** Said under a date that a draft from an earlier day had set back to today (#670), so a back date is not lost unseen. */
export function DateReset() {
  return <p className="field-hint" role="status">This draft was started on an earlier day, so its date is now today. Change it if the money moved on another day.</p>;
}

/**
 * The latest date a money form's date field takes: today, but the draft's own date on a draft whose key was sent with a date after
 * today (#672, #674). That draft keeps the body it went with, so its date (a business in a zone ahead) must not stop the retry that
 * posts it once, yet it cannot be moved to a later future date. `sentDate` is the date of a draft restored with its key already
 * sent (`sentDraft` of `usePersistedDraft`), gone after Clear this form or a finished record; a key sent from this form went with
 * a date no later than today, so its latest is today.
 */
export const sentMax = (today: string, sentDate: string | undefined): string => (sentDate !== undefined && sentDate > today ? sentDate : today);

/** Said above a form whose draft went to the server on an earlier day without an answer (#670): its body is kept as sent. */
export function SentBefore({ kind, on }: { kind: string; on: string | null }) {
  return on ? <p className="alert alert-info" role="status">This {kind} was sent on {showDate(on)} and may already be saved. Send it again to check.</p> : null;
}

interface RepayDraft { amount: string; valueDate: string; method: PaymentMethod; reference: string; startedOn: string }

/** What the server answered for a repayment: the receipt and where the money went. */
export function RepaymentReceipt({ result, currency, onNew }: { result: RepaymentResult; currency: string | undefined; onNew?: () => void }) {
  const t = result.transaction ?? {};
  const rows = allocationSummary(t.allocations);
  return (
    <section aria-label="Repayment recorded" className="rt-card">
      <h2>{t.txn_type === 'recovery' ? 'Recovery recorded' : 'Repayment recorded'}</h2>
      <p>
        Receipt <strong>{t.receipt_no}</strong>, <Amounts>{money(t.amount_minor, currency)}</Amounts> on {showDate(t.value_date)}.
      </p>
      <div className="table-wrap" tabIndex={0} role="region" aria-label="Where the payment went">
        <table>
          <thead>
            <tr>
              <th>Paid to</th>
              <th className="num">Amount</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label}>
                <td>{r.label}</td>
                <td className="num">{money(r.amountMinor, currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        Still to pay: <strong><Amounts>{money(result.balances?.total_outstanding_minor ?? 0, currency)}</Amounts></strong>. Loan status:{' '}
        {words(result.loan_status)}.
      </p>
      {onNew && (
        <button type="button" className="rt-primary" onClick={onNew}>
          Record another payment
        </button>
      )}
    </section>
  );
}

export function RepaymentForm({ loan, onDone }: { loan: Pick<Loan, 'id' | 'loan_no' | 'currency' | 'status'>; onDone: (r: RepaymentResult) => void }) {
  const { me } = useStaff();
  const loanId = loan.id ?? '';
  const refresh = useRefreshLoan(loanId);
  const today = useBusinessToday();
  const { key, draft, setDraft, finish, discard, sending, mended, unmend, sentBefore, sentDraft } = usePersistedDraft<RepayDraft>(`lending-repay:${me.user_id ?? ''}:${loanId}`, {
    amount: '',
    valueDate: today,
    method: 'cash',
    reference: '',
    startedOn: today,
  }, (d) => onToday(d, 'valueDate', today));
  const update = (patch: Partial<RepayDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const amountMinor = parseAmount(draft.amount, loan.currency);
  const valid = amountMinor !== null && isIsoDate(draft.valueDate);
  // success-screen: the loan page shows the repayment receipt card instead of the form through onDone
  const save = useMutation({
    meta: { success: () => `Repayment${amountMinor != null ? ` of ${money(amountMinor, loan.currency)}` : ''} recorded on ${loan.loan_no ? `loan ${loan.loan_no}` : 'the loan'}`, what: `The repayment on ${loan.loan_no ? `loan ${loan.loan_no}` : 'the loan'}`, key },
    mutationFn: () => {
      sending();
      return lending.repay(
        loanId,
        { amount_minor: amountMinor ?? 0, value_date: draft.valueDate, payment_method_key: draft.method, external_reference: draft.reference.trim() || undefined },
        key,
      );
    },
    onSuccess: (r) => {
      finish();
      refresh();
      onDone(r);
    },
  });
  return (
    <form aria-label="Record a repayment" onSubmit={(e) => { e.preventDefault(); if (valid && !save.isPending) save.mutate(); }}>
      <SentEarlier formKey={key} />
      <SentBefore kind="repayment" on={sentBefore} />
      {loan.status === 'written_off' && <p className="alert alert-info">This loan is written off: the payment is recorded as a recovery.</p>}
      <label htmlFor="repay-amount">Amount ({loan.currency ?? 'UGX'})</label>
      <input id="repay-amount" inputMode="decimal" value={draft.amount} onChange={(e) => update({ amount: e.target.value })}
        aria-invalid={draft.amount !== '' && amountMinor === null} aria-describedby="repay-amount-hint" />
      <p id="repay-amount-hint" className="field-hint">
        <Amounts>{amountMinor !== null ? `Will record ${money(amountMinor, loan.currency)}` : 'Enter an amount above zero.'}</Amounts>
      </p>
      <DateField id="repay-date" label="Date paid" max={sentMax(today, sentDraft?.valueDate)} value={draft.valueDate} onChange={(valueDate) => { update({ valueDate }); unmend(); }} />
      {mended && <DateReset />}
      <HowPaid id="repay-method" ways={PAYMENT_METHODS} value={draft.method} onChange={(m) => update({ method: m })} />
      <ReferenceInput id="repay-ref" value={draft.reference} onChange={(v) => update({ reference: v })} />
      <Problem error={save.error} />
      <ActionBar>
        <BusyButton busy={save.isPending} type="submit" className="rt-primary" notReady={!valid}>
          <ActionWords amount={amountMinor ? money(amountMinor, loan.currency) : undefined}>Record repayment</ActionWords>
        </BusyButton>
      </ActionBar>
      {draft.amount !== '' && (
        <ClearForm save={save} formKey={key} onClear={() => { discard(); save.reset(); }} />
      )}
    </form>
  );
}

interface DisburseDraft { date: string; method: PaymentMethod; reference: string; startedOn: string }

export function DisburseForm({ loan }: { loan: Loan }) {
  const { me } = useStaff();
  const loanId = loan.id ?? '';
  const refresh = useRefreshLoan(loanId);
  const today = useBusinessToday();
  const { key, draft, setDraft, finish, discard, sending, mended, unmend, sentBefore, sentDraft } = usePersistedDraft<DisburseDraft>(`lending-disburse:${me.user_id ?? ''}:${loanId}`, {
    date: today,
    method: 'cash',
    reference: '',
    startedOn: today,
  }, (d) => onToday(d, 'date', today));
  const update = (patch: Partial<DisburseDraft>) => setDraft((d) => ({ ...d, ...patch }));
  // success-screen: the Disbursed screen replaces the form; one sent for approval says so there and raises no toast
  const save = useMutation({
    meta: { success: (r: { executed?: boolean }) => (r?.executed ? `${loan.loan_no ? `Loan ${loan.loan_no}` : 'Loan'} disbursed` : null), what: `The disbursement of ${loan.loan_no ? `loan ${loan.loan_no}` : 'the loan'}`, key },
    mutationFn: () => {
      sending();
      return lending.disburse(loanId, { disbursement_date: draft.date, payment_method_key: draft.method, external_reference: draft.reference.trim() || undefined }, key);
    },
    onSuccess: () => {
      finish();
      refresh();
    },
  });
  if (save.data) {
    return save.data.executed ? (
      <p role="status" className="alert alert-success">Disbursed. The loan is now active and its schedule is below.</p>
    ) : (
      <p role="status" className="alert alert-info">Sent for approval. A checker must approve it in the approvals inbox before the money goes out.</p>
    );
  }
  return (
    <form aria-label="Disburse the loan" onSubmit={(e) => { e.preventDefault(); if (isIsoDate(draft.date) && !save.isPending) save.mutate(); }}>
      <SentEarlier formKey={key} />
      <SentBefore kind="disbursement" on={sentBefore} />
      <p>
        Pays out <Amounts>{money(loan.approved_principal_minor, loan.currency)}</Amounts> to the member.
      </p>
      <DateField id="disburse-date" label="Disbursement date" max={sentMax(today, sentDraft?.date)} value={draft.date} onChange={(date) => { update({ date }); unmend(); }} />
      {mended && <DateReset />}
      <HowPaid id="disburse-method" ways={PAYMENT_METHODS} value={draft.method} onChange={(m) => update({ method: m })} />
      <ReferenceInput id="disburse-ref" value={draft.reference} onChange={(v) => update({ reference: v })} />
      <Problem error={save.error} />
      <UnsureEntry save={save} formKey={key} onClear={() => { discard(); save.reset(); }} />
      <ActionBar>
        <BusyButton busy={save.isPending} type="submit" className="rt-primary" notReady={!isIsoDate(draft.date)}>
          <ActionWords amount={loan.approved_principal_minor ? money(loan.approved_principal_minor, loan.currency) : undefined}>Disburse</ActionWords>
        </BusyButton>
      </ActionBar>
    </form>
  );
}

export function PayoffQuotePanel({ loan }: { loan: Loan }) {
  const loanId = loan.id ?? '';
  // A day nobody chose is the one this was opened on, by the time of the server (issue #1842).
  const [chosen, setChosen] = useState('');
  const opened = useOpeningDay();
  const date = chosen || opened;
  const quote = useQuery({
    queryKey: ['lending', 'loan', loanId, 'payoff', date],
    queryFn: () => lending.payoffQuote(loanId, date),
    enabled: isIsoDate(date),
  });
  const q = quote.data;
  const c = q?.currency ?? loan.currency;
  return (
    <section aria-label="Payoff quote">
      <DateField id="payoff-date" label="Pay off on" value={date} onChange={setChosen} />
      {quote.isFetching && <p className="loading">Working out the payoff</p>}
      <Problem error={quote.error} />
      {q && (
        <dl className="ln-facts">
          <dt>Principal</dt>
          <dd><Amounts>{money(q.principal_minor, c)}</Amounts></dd>
          <dt>Interest</dt>
          <dd><Amounts>{money(q.interest_minor, c)}</Amounts></dd>
          <dt>Fees</dt>
          <dd><Amounts>{money(q.fees_minor, c)}</Amounts></dd>
          <dt>Penalties</dt>
          <dd><Amounts>{money(q.penalties_minor, c)}</Amounts></dd>
          <dt>Rebate</dt>
          <dd><Amounts>{money(q.rebate_minor === undefined ? undefined : -q.rebate_minor, c)}</Amounts></dd>
          <dt className="ln-strong">Total to pay off</dt>
          <dd className="ln-strong"><Amounts>{money(q.total_minor, c)}</Amounts></dd>
        </dl>
      )}
    </section>
  );
}

/** A reason form for an action that a checker approves: a reversal or a write-off. */
function ReasonForm({ id, label, submit, toastWords, what, draftName, send }: {
  id: string;
  label: string;
  submit: string;
  /** What the toast says when it went through (#836), such as 'Payment R-000001 reversed'. */
  toastWords: string;
  /** What it is about, when it fails after the form is gone (issue #1568). */
  what: string;
  draftName: string;
  send: (reason: string, key: string) => Promise<{ executed: boolean }>;
}) {
  const { key, draft, setDraft, finish, discard } = usePersistedDraft<string>(draftName, '');
  const save = useMutation({ mutationFn: () => send(draft.trim(), key), onSuccess: finish, meta: { success: (r: { executed: boolean }) => (r.executed ? toastWords : null), what, key } });
  if (save.data) {
    return save.data.executed ? null : (
      <p role="status" className="alert alert-info">Sent for approval. It is waiting for a checker in the approvals inbox.</p>
    );
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (draft.trim() !== '' && !save.isPending) save.mutate(); }}>
      <SentEarlier formKey={key} />
      <label htmlFor={id}>{label}</label>
      <textarea id={id} rows={2} maxLength={500} value={draft} onChange={(e) => setDraft(e.target.value)} />
      <Problem error={save.error} />
      <UnsureEntry save={save} formKey={key} onClear={() => { discard(); save.reset(); }} />
      <BusyButton busy={save.isPending} type="submit" className="btn-danger btn-block" disabled={draft.trim() === ''}>
        {submit}
      </BusyButton>
    </form>
  );
}

export function ReverseForm({ loanId, txn }: { loanId: string; txn: LoanTransaction }) {
  const { me } = useStaff();
  const refresh = useRefreshLoan(loanId);
  return (
    <ReasonForm
      id={`reverse-${txn.id ?? ''}`}
      label={`Why reverse ${txn.receipt_no ?? 'this payment'}?`}
      submit="Request reversal"
      what={`The reversal of ${txn.receipt_no ? `payment ${txn.receipt_no}` : 'the payment'}`}
      toastWords={`${txn.receipt_no ? `Payment ${txn.receipt_no}` : 'Payment'}${txn.amount_minor != null ? ` of ${money(txn.amount_minor, txn.currency)}` : ''} reversed`}
      draftName={`lending-reverse:${me.user_id ?? ''}:${txn.id ?? ''}`}
      send={async (reason, key) => {
        const r = await lending.reverse(loanId, txn.id ?? '', reason, key);
        refresh();
        return r;
      }}
    />
  );
}

export function WriteOffForm({ loan }: { loan: Loan }) {
  const { me } = useStaff();
  const loanId = loan.id ?? '';
  const refresh = useRefreshLoan(loanId);
  return (
    <ReasonForm
      id="write-off-reason"
      label="Why write this loan off?"
      submit="Request write-off"
      what={`The write off of ${loan.loan_no ? `loan ${loan.loan_no}` : 'the loan'}`}
      toastWords={`${loan.loan_no ? `Loan ${loan.loan_no}` : 'Loan'} written off`}
      draftName={`lending-write-off:${me.user_id ?? ''}:${loanId}`}
      send={async (reason, key) => {
        const r = await lending.writeOff(loanId, reason, key);
        refresh();
        return r;
      }}
    />
  );
}
