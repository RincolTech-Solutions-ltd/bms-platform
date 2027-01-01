import { HowPaid } from '../../../app/ui/HowPaid';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { PageTitle } from '../../../app/ui/PageFrame';
import { ActionBar } from '../../../app/ui/ActionBar';
import { BusyButton } from '../../../app/ui/BusyButton';
import { DateField, showDate } from '../../../app/ui/DateField';
import { FieldsNeededNote } from '../../../app/ui/Field';
import { useIsPhone } from '../../../components/side-menu';
import { ExistingLoanError, existingLoans, type ExistingLoan, type ExistingLoansApi, type ExistingLoanSummary, type RecordExistingLoanRequest } from '../../../api/existing-loans';
import { PAYMENT_METHODS } from '../../../api/lending';
import { useStaff } from '../context';
import { newIdempotencyKey } from '../retail/idempotency';
import { Note, Problem, Success } from '../retail/ui';
import { canBringIn, emptyDraft, emptyRepayment, fieldOrder, goLiveWords, onScreenRows, toRequest, type LoanDraft, type RepaymentDraft } from './existing-loans-state';
import { SelectField, TextField, useFormErrors, type FormErrors } from './form-fields';
import { money, words } from './loan-state';
import { MemberPicker } from './member-picker';
import { Hint } from '../../../app/ui/Hint';
import { showsEmptyChoice } from '../../../app/ui/EmptyChoice';
import { Amounts } from '../../../components/Amounts';
import { WideTable } from '../../../app/ui/PhoneRows';
import { Refused, lendingOff } from '../switched-off';

// Record an existing loan (issue #466, FR-EXL-01 to FR-EXL-04, ADR-071), for a business moving off a paper register: the
// member, the product, the amount lent, the real date it was given out, the term, the product's rate or the amount the
// borrower agreed to repay, and the repayments already received. "Check" shows the schedule from the real date, the
// repayments applied and the true balance, next due date and days overdue, saving nothing. "Record", under that answer, keeps
// the figures it was given for waiting for a second person's approval; until then they count nowhere. Below, the loans still
// waiting, to withdraw or ask again.

/** How long Record does nothing after an answer is drawn, so a tap meant for Check never records a loan nobody has read. */
const READ_FIRST_MS = 1000;

/** What a check or a record is sent: the request, and the rows it was made from, to put the server's words back on them. */
interface Sent { body: RecordExistingLoanRequest; rows: readonly RepaymentDraft[]; /** Which loan of this form it is: the next one starts once a loan is recorded. */ round: number }

export function ExistingLoanView({ loan }: { loan: ExistingLoan }) {
  const p = loan.position;
  const c = loan.currency;
  return (
    <section aria-label="The loan as the register leaves it" className="rt-card stack">
      <h2>{loan.loan_id ? `${loan.loan_no}: ${words(loan.status)}` : 'What it would be'}</h2>
      {p && (
        <dl className="facts">
          <dt>Still owed</dt>
          <dd><Amounts>{money(p.total_outstanding_minor, c)}</Amounts></dd>
          <dt>Principal still owed</dt>
          <dd><Amounts>{money(p.principal_outstanding_minor, c)}</Amounts></dd>
          <dt>In arrears</dt>
          <dd><Amounts>{money(p.arrears_minor, c)}</Amounts></dd>
          <dt>Days overdue</dt>
          <dd>{p.days_past_due ?? 0}</dd>
          <dt>Next due</dt>
          <dd>{p.next_due_date ? showDate(p.next_due_date) : 'Nothing more'}</dd>
          <dt>Repaid so far</dt>
          <dd><Amounts>{money(p.total_paid_minor, c)}</Amounts></dd>
        </dl>
      )}
      {p?.settled && <p>The register shows this loan repaid in full. It is closed when approved.</p>}
      {(loan.warnings ?? []).map((w) => <Note key={w}>{w}</Note>)}
      <WideTable label="Schedule" heads={['Due', 'To pay']} rows={(loan.schedule ?? []).map((i) => ({
        key: i.no ?? 0,
        title: showDate(i.due_date),
        note: (i.unpaid_minor ?? 0) > 0 && (i.paid_minor ?? 0) > 0 ? `${money(i.unpaid_minor, c)} left` : undefined,
        amount: money((i.principal_due_minor ?? 0) + (i.interest_due_minor ?? 0), c),
        state: words(i.status),
        parts: [
          ['Payment', `Number ${i.no ?? ''}`],
          ['Principal', money(i.principal_due_minor, c)],
          ['Interest', money(i.interest_due_minor, c)],
          ['Paid', money(i.paid_minor, c)],
          ['Unpaid', money(i.unpaid_minor, c)],
        ],
      }))}>
        <table aria-label="Schedule">
          <thead>
            <tr><th>No</th><th>Due</th><th className="num">Principal</th><th className="num">Interest</th><th className="num">Paid</th><th className="num">Unpaid</th><th>Status</th></tr>
          </thead>
          <tbody>
            {(loan.schedule ?? []).map((i) => (
              <tr key={i.no}>
                <td>{i.no}</td>
                <td>{showDate(i.due_date)}</td>
                <td className="num">{money(i.principal_due_minor, c)}</td>
                <td className="num">{money(i.interest_due_minor, c)}</td>
                <td className="num">{money(i.paid_minor, c)}</td>
                <td className="num">{money(i.unpaid_minor, c)}</td>
                <td>{words(i.status)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </WideTable>
    </section>
  );
}

function RepaymentRow({ r, i, form, onChange, onRemove }: {
  r: RepaymentDraft;
  i: number;
  form: FormErrors;
  onChange: (r: RepaymentDraft) => void;
  onRemove: () => void;
}) {
  const name = (f: string) => `repayments[${r.id}].${f}`;
  const wayWrong = form.error(name('payment_method_key'));
  return (
    <fieldset className="rt-card">
      <legend>Repayment {i + 1}</legend>
      <DayBox form={form} name={name('value_date')} label="Date paid" value={r.date} onChange={(date) => onChange({ ...r, date })} />
      <TextField form={form} name={name('amount_minor')} label="Amount paid" required inputMode="decimal" value={r.amount} onChange={(amount) => onChange({ ...r, amount })} />
      <HowPaid id={form.idOf(name('payment_method_key'))} ways={PAYMENT_METHODS} value={r.method} onChange={(method) => { form.edited(name('payment_method_key')); onChange({ ...r, method }); }}
        invalid={wayWrong !== undefined} describedBy={wayWrong ? `${form.idOf(name('payment_method_key'))}-error` : undefined} />
      {wayWrong && <p id={`${form.idOf(name('payment_method_key'))}-error`} className="field-error" role="alert">{wayWrong}</p>}
      <TextField form={form} name={name('note')} label="Receipt number or note" maxLength={100} value={r.note} onChange={(note) => onChange({ ...r, note })} />
      <button type="button" className="btn-sm btn-ghost" onClick={onRemove}>Remove this repayment</button>
    </fieldset>
  );
}

/** A day from the register: never folded to Today, since it is always an earlier one that the person reads off the page. */
function DayBox({ form, name, label, value, onChange }: { form: FormErrors; name: string; label: string; value: string; onChange: (value: string) => void }) {
  return (
    <DateField id={form.idOf(name)} label={<>{label}<span className="field-star" aria-hidden="true"> *</span></>} required value={value} error={form.error(name)}
      onBlur={() => form.touch(name)} onChange={(v) => { form.edited(name); onChange(v); }} />
  );
}

/** `note`: what the go-live date allows; on a phone it stands under the date it is about, so the first box comes first (issue #1407). */
export function ExistingLoanForm({ api = existingLoans, note }: { api?: ExistingLoansApi; note?: ReactNode }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<LoanDraft>(emptyDraft);
  const [chosen, setChosen] = useState<{ id: string; name: string; no: string } | null>(null);
  const [idempotencyKey, setKey] = useState(newIdempotencyKey);
  // The summary line shows once Check was pressed, never on a form nobody has tried to check yet.
  const [tried, setTried] = useState(false);
  // What failed that no box on the form can say.
  const [failure, setFailure] = useState<unknown>(null);
  // An answer is kept with the figures it was given for: Record is offered for those alone, and sends those.
  const [checked, setChecked] = useState<{ sent: Sent; loan: ExistingLoan } | null>(null);
  const [readable, setReadable] = useState<ExistingLoan | null>(null);
  const rowsMade = useRef(0);
  // A check that answers after its loan was recorded says nothing over the empty form of the next one.
  const round = useRef(0);
  const [recorded, setRecorded] = useState<ExistingLoan | null>(null);
  const products = useQuery({ queryKey: ['lending', 'loan-products', 'active'], queryFn: () => api.products() });
  const product = (products.data ?? []).find((p) => p.id === draft.productId);
  const currency = product?.current_version?.currency;
  const request = toRequest(draft, currency);
  const current = checked && request.body && JSON.stringify(checked.sent.body) === JSON.stringify(request.body) ? checked : null;
  const order = fieldOrder(draft);
  const form = useFormErrors(onScreenRows(request.problems, draft.repayments), 'el');
  const set = <K extends keyof LoanDraft>(key: K, value: LoanDraft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setRecorded(null);
  };
  // What was said of the last try goes when a new one starts: the server may have refused one box and another was the one to correct.
  const asked = () => {
    setFailure(null);
    form.accept();
  };
  const refused = (e: unknown, { rows }: Sent) => {
    const fields = onScreenRows(e instanceof ExistingLoanError ? e.fields : {}, rows);
    form.refuse(fields, order);
    setFailure(Object.keys(fields).some((name) => order.includes(name)) ? null : e);
  };
  // toast-exempt: saves nothing: the check saves nothing; the loan it would record shows below the form
  const check = useMutation({
    mutationFn: ({ body }: Sent) => api.check(body),
    onMutate: asked,
    onSuccess: (loan, sent) => { if (sent.round === round.current) setChecked({ sent, loan }); },
    onError: (e, sent) => { if (sent.round === round.current) refused(e, sent); },
  });
  // toast-exempt: waits for approval: the loan waits for a second person's approval, and the Success note on this form says so
  const record = useMutation({
    meta: { what: 'The existing loan', key: idempotencyKey },
    mutationFn: ({ body }: Sent) => api.record(body, idempotencyKey),
    onMutate: asked,
    onSuccess: (loan) => {
      round.current++;
      setRecorded(loan);
      setChecked(null);
      setDraft(emptyDraft());
      setChosen(null);
      setKey(newIdempotencyKey());
      form.reset();
      setTried(false);
      void queryClient.invalidateQueries({ queryKey: ['lending', 'existing-loans'] });
    },
    onError: refused,
  });
  // The person is taken to the answer: they read it on the way to the button under it, which does nothing for the first second.
  const result = useRef<HTMLDivElement>(null);
  const answer = checked?.loan;
  useEffect(() => {
    if (!answer) return;
    result.current?.scrollIntoView?.({ block: 'start' });
    result.current?.focus({ preventScroll: true });
    const timer = setTimeout(() => setReadable(answer), READ_FIRST_MS);
    return () => clearTimeout(timer);
  }, [answer]);
  const unread = readable !== answer;
  // Figures changed after a check, or while it was out, take its answer away: said, so nobody wonders where Record went.
  const changed = checked !== null && !current && !check.isPending && !check.isError && !record.isPending;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!form.attempt(order) || !request.body) return;
    check.mutate({ body: request.body, rows: draft.repayments, round: round.current });
  };
  const setRepayment = (i: number, r: RepaymentDraft) =>
    set('repayments', draft.repayments.map((x, k) => (k === i ? r : x)));
  const unit = product?.current_version?.term_unit;
  const usual = product?.current_version?.default_term_count;
  return (
    <form className="mf" aria-label="Record an existing loan" noValidate {...form.press} onSubmit={submit} data-tour="existing-form">
      <FieldsNeededNote />
      {tried && form.count(order) > 0 && <p role="alert" className="alert alert-danger">Some entries need a look. They are marked below.</p>}
      <div className="mf-boxes">
        <MemberPicker id={form.idOf('member_id')} required chosen={chosen} error={form.error('member_id')} errorId={`${form.idOf('member_id')}-error`}
          onChoose={(m) => { setChosen(m); form.edited('member_id'); set('memberId', m?.id ?? null); }} />
        <SelectField form={form} name="product_id" label="Loan product" required value={draft.productId} onChange={(v) => set('productId', v)} blankLabel="Choose the product"
          options={(products.data ?? []).map((p) => ({ value: p.id ?? '', label: `${p.code}: ${p.name}` }))}
          empty={showsEmptyChoice(products) ? { text: 'No loan products yet.', ask: 'Ask the owner to add a loan product first.', load: products } : undefined} />
        <TextField form={form} name="principal_minor" label="Amount lent" required inputMode="decimal" value={draft.principal} onChange={(v) => set('principal', v)} />
        <DayBox form={form} name="disbursement_date" label="Date the money was given out" value={draft.disbursementDate} onChange={(v) => set('disbursementDate', v)} />
        {note && <div className="mf-note">{note}</div>}
        <TextField form={form} name="term_count" label={`Term${unit ? ` (${unit}s)` : ''}`} inputMode="numeric" value={draft.term} onChange={(v) => set('term', v)}
          hint={usual ? `Leave it empty for the product's usual ${usual}.` : undefined} />
        <TextField form={form} name="agreed_total_minor" label="Amount the borrower agreed to repay (optional)" inputMode="decimal" value={draft.agreedTotal} onChange={(v) => set('agreedTotal', v)}
          hint="Leave it empty to use the product's rate. When given, the difference is spread as interest." />
        <TextField form={form} name="register_ref" label="Number in the register (optional)" maxLength={40} value={draft.registerRef} onChange={(v) => set('registerRef', v)} />
      </div>
      <h2>Repayments already received</h2>
      {draft.repayments.length === 0 && <Hint full>None yet. Add each repayment the register shows, in any order.</Hint>}
      {draft.repayments.map((r, i) => (
        <RepaymentRow key={r.id} r={r} i={i} form={form} onChange={(x) => setRepayment(i, x)}
          onRemove={() => set('repayments', draft.repayments.filter((_, k) => k !== i))} />
      ))}
      <button type="button" className="btn-sm" onClick={() => set('repayments', [...draft.repayments, emptyRepayment(rowsMade.current++)])}>Add a repayment</button>
      {current && <div ref={result} tabIndex={-1} className="mf-answer"><ExistingLoanView loan={current.loan} /></div>}
      <Problem error={failure} />
      {/* Under the answer, never where Check is: a second tap on Check checks again. One brand button at a time (rule 3, issue #798):
          once the loan is checked, Record is the primary and Check a plain button. */}
      {current && (
        <BusyButton busy={record.isPending} aria-disabled={unread} type="button" className="rt-primary" onClick={() => { if (!unread) record.mutate(current.sent); }}>
          Record and send for approval
        </BusyButton>
      )}
      {recorded && (
        <Success>
          Recorded {recorded.loan_no}. It counts once a second person approves it in the approvals inbox.
        </Success>
      )}
      <ActionBar className="mf-actionbar">
        {/* Issue #1412: beside Check, so it is on the screen wherever the changed box is. */}
        <p role="status" className={changed ? 'mf-changed' : 'visually-hidden'}>{changed && 'The figures changed. Check again.'}</p>
        <BusyButton busy={check.isPending} type="submit" className={current ? undefined : 'rt-primary'} data-tour="existing-check">Check</BusyButton>
      </ActionBar>
    </form>
  );
}

function WaitingRow({ loan, api }: { loan: ExistingLoanSummary; api: ExistingLoansApi }) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['lending', 'existing-loans'] });
  const cancel = useMutation({ mutationFn: () => api.cancel(loan.loan_id ?? '', reason.trim()), onSuccess: refresh, meta: { success: `${loan.loan_no ? `Existing loan ${loan.loan_no}` : 'Existing loan'} withdrawn`, what: `The withdrawal of ${loan.loan_no ? `existing loan ${loan.loan_no}` : 'the existing loan'}` } });
  // toast-exempt: waits for approval: it only sends the loan for approval again, and the row then says it waits in the approvals inbox
  const again = useMutation({ meta: { what: `The request to approve ${loan.loan_no ? `existing loan ${loan.loan_no}` : 'the existing loan'}` }, mutationFn: () => api.askAgain(loan.loan_id ?? ''), onSuccess: refresh });
  return (
    <li className="rt-card stack">
      <p>
        <Link to="/staff/lending/loans/$loanId" params={{ loanId: loan.loan_id ?? '' }}><strong>{loan.loan_no}</strong></Link>
        {' '}{loan.member_no}{loan.register_ref ? `, register ${loan.register_ref}` : ''}, given out {showDate(loan.disbursement_date)}
      </p>
      <p>{loan.approval_request_id ? 'Waiting for a second person in the approvals inbox.' : 'Not sent for approval: the last request was rejected, expired or changed.'}</p>
      {!loan.approval_request_id && (
        <BusyButton busy={again.isPending} type="button" className="btn-sm" onClick={() => again.mutate()}>Ask for approval again</BusyButton>
      )}
      <label htmlFor={`el-why-${loan.loan_id}`}>Why withdraw it</label>
      <input id={`el-why-${loan.loan_id}`} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
      <BusyButton busy={cancel.isPending} type="button" className="btn-sm btn-danger" disabled={reason.trim() === ''} onClick={() => cancel.mutate()}>Withdraw</BusyButton>
      <Problem error={cancel.error ?? again.error} />
    </li>
  );
}

export function WaitingLoans({ api = existingLoans }: { api?: ExistingLoansApi }) {
  const waiting = useQuery({ queryKey: ['lending', 'existing-loans', 'brought_in'], queryFn: () => api.list('brought_in') });
  return (
    <section aria-label="Waiting for approval" data-tour="existing-waiting">
      <h2>Waiting for approval</h2>
      <Problem error={waiting.error} />
      {waiting.data && waiting.data.length === 0 && <p className="empty-state">No existing loan is waiting.</p>}
      <ul style={{ listStyle: 'none', padding: 0 }}>
        {(waiting.data ?? []).map((l) => <WaitingRow key={l.loan_id} loan={l} api={api} />)}
      </ul>
    </section>
  );
}

export function ExistingLoansPage({ api = existingLoans }: { api?: ExistingLoansApi }) {
  const { me } = useStaff();
  const goLive = useQuery({ queryKey: ['lending', 'go-live'], queryFn: () => api.goLive(), enabled: canBringIn(me) });
  const phone = useIsPhone();
  const note = (
    <div data-tour="existing-go-live">
      <Note>{goLiveWords(goLive.data)} No penalty is charged for the time before a loan is brought in.</Note>
    </div>
  );
  const many = <p data-tour="existing-import-link"><Link to="/staff/lending/existing-loans/import">Import many loans from a CSV file</Link></p>;
  return (
    <main className="rt ln">
      <PageTitle title="Existing loans" />
      {!canBringIn(me) ? (
        <Refused off={lendingOff(me, canBringIn)} />
      ) : (
        <>
          {!phone && note}
          {!phone && many}
          <ExistingLoanForm api={api} note={phone && note} />
          {phone && many}
          <WaitingLoans api={api} />
        </>
      )}
    </main>
  );
}

export const Route = createLazyRoute('/staff/lending/existing-loans')({ component: () => <ExistingLoansPage /> });
