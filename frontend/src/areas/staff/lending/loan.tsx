import { useQuery } from '@tanstack/react-query';
import { Link, createLazyRoute, getRouteApi } from '@tanstack/react-router';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { lending, type Loan, type LoanSchedule, type LoanScheduleRow, type LoanTransaction, type RepaymentResult } from '../../../api/lending';
import { businessToday } from '../../../api/retail';
import { useCrumbLabel } from '../../../components/breadcrumbs';
import { useFromTheTop } from '../../../app/ui/kept-place';
import { HelpTip } from '../../../app/ui/HelpTip';
import { Sheet } from '../../../app/ui/Sheet';
import { useIsPhone } from '../../../components/side-menu';
import { useStaff } from '../context';
import { Problem } from '../retail/ui';
import { APPLICATION_STATUSES, ApplicationPanel } from './application-view';
import { CollectPanel } from './collect';
import { DisburseForm, PayoffQuotePanel, RepaymentForm, RepaymentReceipt, ReverseForm, WriteOffForm } from './actions';
import { LendingGate } from './loans';
import { showDate } from '../../../app/ui/PeriodPicker';
import { loanStatusWords, methodWords, money, statusBadge, txnWords, words } from './loan-state';
import { MemberLink } from './member-ui';
import { RenewPanel } from './renew';
import { actionsFor, canReverse, mayDo, mayWaiveItem, type LoanAction } from './permissions';
import { HeldFeePanel, handBackDue, heldFee } from './held-fee';
import { showSavings } from './savings-permissions';
import { WaiveItemSheet } from './waive-item';
import { CallButton, StillOwed, borrowerOf } from './loan-top';
import { PhoneRows } from '../../../app/ui/PhoneRows';
import { waivable } from './waive-state';
import { Amounts } from '../../../components/Amounts';
import { ActionBar } from '../../../app/ui/ActionBar';

// One loan (FR-DIS-04, FR-REP): its status and balances, the schedule with its totals row, and
// its money events. The actions the session may take on a loan in this status sit under the
// header; each opens its form in place. The server checks every action again. The page is headed by the borrower's name, then what
// is still owed, what is late and the next payment (issue #1405); on a phone each payment is one row that opens to its parts.

const ACTION_LABELS: Record<LoanAction, string> = {
  disburse: 'Disburse',
  repay: 'Record repayment',
  collect: 'Collect by mobile money or card',
  payoff: 'Payoff quote',
  renew: 'Renew',
  write_off: 'Request write-off',
  reverse: 'Reverse',
};

const MEMBERS_READ = 'lending.members.read';

export function LoanHeader({ loan, memberName, phone, schedule }: { loan: Loan; memberName?: string; phone?: string; schedule?: LoanSchedule }) {
  const { me } = useStaff();
  return (
    <section aria-label="Loan" className="rt-card ln-head">
      <p className="ln-item-head">
        <span>Loan {loan.loan_no}, member <MemberLink memberId={loan.member_id ?? ''}>{loan.member_no}</MemberLink></span>
        <span className={statusBadge(loan.status)}>{loanStatusWords(loan.status)}</span>
      </p>
      <StillOwed loan={loan} schedule={schedule} />
      <CallButton phone={phone} name={memberName ?? 'the borrower'} />
      {loan.renewal?.renewed_from_loan_id && (
        <p>
          Renewal {loan.renewal.renewal_no} of loan{' '}
          <Link to="/staff/lending/loans/$loanId" params={{ loanId: loan.renewal.renewed_from_loan_id }}>{loan.renewal.renewed_from_loan_no}</Link>
        </p>
      )}
      {loan.renewal?.renewed_to_loan_id && (
        <p>
          Renewed on {showDate(loan.renewal.renewed_on)} into loan{' '}
          <Link to="/staff/lending/loans/$loanId" params={{ loanId: loan.renewal.renewed_to_loan_id }}>{loan.renewal.renewed_to_loan_no}</Link>
        </p>
      )}
      {showSavings(me) && loan.member_id && (
        <p>
          <Link to="/staff/lending/members/$memberId/savings" params={{ memberId: loan.member_id }}>
            The member's savings
          </Link>
        </p>
      )}
      <p className="ln-muted">
        Product {loan.product_code}, principal <span className="num"><Amounts>{money(loan.approved_principal_minor ?? loan.requested_principal_minor, loan.currency)}</Amounts></span>
      </p>
    </section>
  );
}

const date = (d: string | undefined) => (d ? showDate(d) : 'None');

export function BalancesCard({ loan }: { loan: Loan }) {
  const b = loan.balances;
  const c = loan.currency;
  if (!b) return <p className="empty-state">No balances yet: the loan has not been disbursed.</p>;
  const dpd = b.days_past_due ?? 0;
  return (
    <section aria-labelledby="ln-balances" className="rt-card" data-tour="loan-balances">
      <h2 id="ln-balances">Balances</h2>
      <dl className="ln-facts">
        <dt>Principal still to pay</dt>
        <dd><Amounts>{money(b.principal_outstanding_minor, c)}</Amounts></dd>
        <dt>Interest still to pay</dt>
        <dd><Amounts>{money(b.interest_outstanding_minor, c)}</Amounts></dd>
        <dt>Fees still to pay</dt>
        <dd><Amounts>{money(b.fees_outstanding_minor, c)}</Amounts></dd>
        <dt>Penalties still to pay</dt>
        <dd><Amounts>{money(b.penalties_outstanding_minor, c)}</Amounts></dd>
        <dt className="ln-strong">Still to pay</dt>
        <dd className="ln-strong"><Amounts>{money(b.total_outstanding_minor, c)}</Amounts></dd>
        <dt>Late</dt>
        <dd>{(b.arrears_minor ?? 0) > 0 ? <span className="rt-flag"><Amounts>{money(b.arrears_minor, c)}</Amounts></span> : <Amounts>{money(b.arrears_minor ?? 0, c)}</Amounts>}</dd>
        <dt>Days late</dt>
        <dd>{dpd > 0 ? <span className="rt-flag">{dpd}</span> : '0'}</dd>
        <dt>Next due date</dt>
        <dd>{date(b.next_due_date)}</dd>
        <dt>Total paid</dt>
        <dd><Amounts>{money(b.total_paid_minor ?? 0, c)}</Amounts></dd>
        <dt>Credit balance</dt>
        <dd><Amounts>{money(b.credit_balance_minor ?? 0, c)}</Amounts></dd>
        <dt>Disbursed on</dt>
        <dd>{date(b.disbursed_on)}</dd>
        <dt>Last payment due</dt>
        <dd>{date(b.maturity_date)}</dd>
        {b.closed_on && (
          <>
            <dt>Closed on</dt>
            <dd>{showDate(b.closed_on)}</dd>
          </>
        )}
        {b.written_off_on && (
          <>
            <dt>Written off on</dt>
            <dd>{showDate(b.written_off_on)}</dd>
          </>
        )}
      </dl>
    </section>
  );
}

/** The schedule; with `onWaive`, a row with fees or interest still due offers Waive fee or interest (FR-ARR-04, #265). */
export function ScheduleTable({ schedule, currency, onWaive }: { schedule: LoanSchedule; currency: string | undefined; onWaive?: (row: LoanScheduleRow) => void }) {
  const c = schedule.currency ?? currency;
  const rows = schedule.items ?? [];
  const t = schedule.totals;
  if (rows.length === 0) return <p className="empty-state">No schedule yet.</p>;
  const carried = (rows[0]?.carried_arrears_minor ?? 0) > 0 && (
    <>Not collected when the old loan was renewed, noted here and never added to what is due: <Amounts>{money(rows[0]?.carried_arrears_minor, c)}</Amounts>.</>
  );
  return (
    <>
    <div className="table-wrap has-phone-rows" tabIndex={0} role="region" aria-labelledby="ln-schedule">
      <table>
        {carried && <caption className="ln-muted">{carried}</caption>}
        <thead>
          <tr>
            <th className="num">No</th>
            <th>Due date</th>
            {onWaive && <th>Waive fee or interest</th>}
            <th className="num">Principal</th>
            <th className="num">Interest</th>
            <th className="num">Fees</th>
            <th className="num">Total due</th>
            <th className="num">Paid</th>
            <th className="num" aria-label="Still to pay">Still to pay <HelpTip tip="outstanding" /></th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.no}>
              <td className="num">{r.no}</td>
              <td className="nowrap">{showDate(r.due_date)}</td>
              {onWaive && (
                <td>
                  {waivable(r) && (
                    <button type="button" className="ln-row-action" onClick={() => onWaive(r)} aria-label={`Waive fee or interest on item ${r.no ?? ''}`}>
                      Waive
                    </button>
                  )}
                </td>
              )}
              <td className="num">{money(r.principal_due_minor, c)}</td>
              <td className="num">{money(r.interest_due_minor, c)}</td>
              <td className="num">{money(r.fees_due_minor, c)}</td>
              <td className="num">{money(r.total_due_minor, c)}</td>
              <td className="num">{money(r.total_paid_minor, c)}</td>
              <td className="num">{money(r.outstanding_minor, c)}</td>
              <td>{isLate(r) ? <span className="rt-flag">Late</span> : itemWords(r)}</td>
            </tr>
          ))}
        </tbody>
        {t && (
          <tfoot>
            <tr>
              <td colSpan={onWaive ? 3 : 2}>Totals</td>
              <td className="num">{money(t.principal_due_minor, c)}</td>
              <td className="num">{money(t.interest_due_minor, c)}</td>
              <td className="num">{money(t.fees_due_minor, c)}</td>
              <td className="num">{money(t.total_due_minor, c)}</td>
              <td className="num">{money(t.total_paid_minor, c)}</td>
              <td className="num">{money(t.outstanding_minor, c)}</td>
              <td />
            </tr>
          </tfoot>
        )}
      </table>
    </div>
    {carried && <p className="ln-muted phone-only">{carried}</p>}
    <PhoneRows label="Payments" rows={rows.map((r) => ({
      key: r.no ?? 0,
      title: showDate(r.due_date),
      // Whenever that is not the whole payment: some was paid, waived, or moved to a renewal.
      note: (r.outstanding_minor ?? 0) > 0 && (r.outstanding_minor ?? 0) < (r.total_due_minor ?? 0) ? <><Amounts>{money(r.outstanding_minor, c)}</Amounts> left</> : undefined,
      amount: money(r.total_due_minor, c),
      state: isLate(r) ? <span className="rt-flag">Late</span> : itemWords(r),
      parts: [
        ['Payment', `Number ${r.no ?? ''}`],
        ['Principal', money(r.principal_due_minor, c)],
        ['Interest', money(r.interest_due_minor, c)],
        ['Fees', money(r.fees_due_minor, c)],
        ...((r.penalties_due_minor ?? 0) > 0 ? [['Penalties', money(r.penalties_due_minor, c)] as [string, string]] : []),
        ['Paid', money(r.total_paid_minor, c)],
        ['Still to pay', money(r.outstanding_minor, c)],
      ],
      action: onWaive && waivable(r) ? (
        <button type="button" onClick={() => onWaive(r)} aria-label={`Waive fee or interest on item ${r.no ?? ''}`}>Waive fee or interest</button>
      ) : undefined,
    }))}
      total={t && { key: 'total', title: 'All payments', note: `Paid ${money(t.total_paid_minor, c)}`, amount: money(t.total_due_minor, c), state: `${money(t.outstanding_minor, c)} left` }} />
    </>
  );
}

/** Due and not touched yet: the server moves these two on at night, so today's date says which it is, not the stored word. */
const waits = (r: LoanScheduleRow): boolean => r.status === 'pending' || r.status === 'due';
const isLate = (r: LoanScheduleRow): boolean => r.status === 'overdue' || (waits(r) && (r.due_date ?? '') < businessToday());

/** A payment's state in words. */
const itemWords = (r: LoanScheduleRow): string =>
  r.status === 'restructured' ? 'Moved to the renewal' : waits(r) ? (r.due_date === businessToday() ? 'Due today' : 'Not due yet') : words(r.status);

export function TransactionList({ loan, items }: { loan: Loan; items: LoanTransaction[] }) {
  const { me } = useStaff();
  const [reversing, setReversing] = useState<string | null>(null);
  if (items.length === 0) return <p className="empty-state">No money has moved on this loan yet.</p>;
  return (
    <ul className="ln-list">
      {items.map((t) => (
        <li key={t.id} className="rt-card">
          <p className="ln-item-head">
            <strong>{txnWords(t.txn_type)}</strong>
            <span className="num"><Amounts>{money(t.amount_minor, t.currency ?? loan.currency)}</Amounts></span>
          </p>
          <p className="ln-muted">
            {showDate(t.value_date)}
            {t.receipt_no && `, ${t.receipt_no}`}
            {t.payment_method_key && `, ${methodWords(t.payment_method_key)}`}
            {t.external_reference && `, ref ${t.external_reference}`}
          </p>
          {t.historic && <p className="ln-muted">From the paper register, before go-live: not in the app's cash book.</p>}
          {t.reversed_by_txn_id && <p><span className="badge badge-danger">Reversed</span></p>}
          {t.reason && <p className="ln-muted">Reason: {t.reason}</p>}
          {canReverse(me, loan.status, t) &&
            (reversing === t.id ? (
              <ReverseForm loanId={loan.id ?? ''} txn={t} />
            ) : (
              <button type="button" onClick={() => setReversing(t.id ?? null)} aria-label={`Reverse ${t.receipt_no ?? 'this payment'}`}>
                Reverse
              </button>
            ))}
        </li>
      ))}
    </ul>
  );
}

/**
 * The loan page body, given the loan. An application (nothing paid out) shows where it stands and its next step (issue #280);
 * a loan that was paid out shows its balances, schedule and transactions. Two components, so a loan that moves from one to the
 * other keeps the rules of hooks.
 */
export function LoanView({ loan, memberName, phone }: { loan: Loan; memberName?: string; phone?: string }) {
  if (APPLICATION_STATUSES.includes(loan.status ?? '')) {
    return (
      <>
        <LoanHeader loan={loan} memberName={memberName} phone={phone} />
        <ApplicationPanel loan={loan} />
      </>
    );
  }
  return <ServicingView loan={loan} memberName={memberName} phone={phone} />;
}

/**
 * What can be done with the loan. The first is the one main action, Record repayment on a running loan. On a phone the rarer ones are
 * under one More button (issue #1432); a laptop has room for them all in the row. A single other one needs no menu.
 */
function LoanActions({ actions, open, onChoose, toForm }: { actions: LoanAction[]; open: LoanAction | null; onChoose: (a: LoanAction) => void; /** Moves the focus to the form that opened. */ toForm: () => void }) {
  const phone = useIsPhone();
  const [more, setMore] = useState(false);
  const chosen = useRef(false);
  // The sheet gives the focus back to More once it has closed; the form it opened is further down, so the focus goes on to its
  // heading, which a screen reader says.
  const goOn = useCallback(() => {
    if (!chosen.current) return;
    chosen.current = false;
    toForm();
  }, [toForm]);
  // An iPhone gives a tapped button no focus, so there is none to give back.
  useEffect(() => {
    if (more) return;
    const late = setTimeout(goOn, 500);
    return () => clearTimeout(late);
  }, [more, goOn]);
  const [main, ...others] = actions;
  if (!main) return null;
  const button = (a: LoanAction, className?: string, then?: () => void): ReactNode => (
    <button key={a} type="button" className={className} aria-pressed={open === a} onClick={() => { then?.(); onChoose(a); }} data-tour={`loan-${a}`}>
      {ACTION_LABELS[a]}
    </button>
  );
  const menu = phone && others.length > 1;
  // Issue #1506: the main one stands in the bar at the bottom until its form is open, whose own button takes the bar.
  const bar = !open && <ActionBar tour={others.length === 0 ? 'loan-actions' : undefined}>{button(main, 'rt-primary', () => requestAnimationFrame(toForm))}</ActionBar>;
  return (
    <div role="group" aria-label="Actions">
      {(open || others.length > 0) && (
        <div className={menu ? 'ln-actions ln-actions-more' : 'ln-actions'} data-tour="loan-actions">
          {open && button(main)}
          {menu ? (
            <>
              <button type="button" aria-haspopup="dialog" onFocus={goOn} onClick={() => setMore(true)}>More</button>
              <Sheet open={more} onClose={() => setMore(false)} title="More for this loan">
                <div className="stack">{others.map((a) => button(a, 'btn-block', () => { chosen.current = true; setMore(false); }))}</div>
              </Sheet>
            </>
          ) : others.map((a) => button(a))}
        </div>
      )}
      {bar}
    </div>
  );
}

/** A loan approved or paid out: its actions, balances, schedule and transactions. */
function ServicingView({ loan, memberName, phone: number }: { loan: Loan; memberName?: string; phone?: string }) {
  const { me } = useStaff();
  const loanId = loan.id ?? '';
  const phone = useIsPhone();
  const heading = useRef<HTMLHeadingElement>(null);
  const toForm = useCallback(() => heading.current?.focus(), []);
  const [open, setOpen] = useState<LoanAction | null>(null);
  const [receipt, setReceipt] = useState<RepaymentResult | null>(null);
  const card = useRef<HTMLElement>(null);
  useFromTheTop(open === 'repay' ? receipt : null, card);
  const [round, setRound] = useState(0);
  const [waiving, setWaiving] = useState<LoanScheduleRow | null>(null);
  const schedule = useQuery({ queryKey: ['lending', 'loan', loanId, 'schedule'], queryFn: () => lending.getSchedule(loanId), enabled: loan.status !== 'approved' });
  const txns = useQuery({ queryKey: ['lending', 'loan', loanId, 'transactions'], queryFn: () => lending.listTransactions(loanId) });
  const actions = actionsFor(me, loan.status);

  function choose(a: LoanAction) {
    setOpen(open === a ? null : a);
    setReceipt(null);
  }

  return (
    <>
      <LoanHeader loan={loan} memberName={memberName} phone={number} schedule={schedule.data} />
      <LoanActions actions={actions} open={open} onChoose={choose} toForm={toForm} />
      {open && (
        <section ref={card} aria-label={ACTION_LABELS[open]} className="rt-card kept-part">
          <h2 ref={heading} tabIndex={-1}>{ACTION_LABELS[open]}</h2>
          {open === 'repay' &&
            (receipt ? (
              <RepaymentReceipt result={receipt} currency={loan.currency} onNew={() => { setReceipt(null); setRound((n) => n + 1); }} />
            ) : (
              <RepaymentForm key={round} loan={loan} onDone={setReceipt} />
            ))}
          {open === 'collect' && <CollectPanel loan={loan} schedule={schedule.data} />}
          {open === 'disburse' && <DisburseForm loan={loan} />}
          {open === 'payoff' && <PayoffQuotePanel loan={loan} />}
          {open === 'write_off' && <WriteOffForm loan={loan} />}
          {open === 'renew' && <RenewPanel loan={loan} memberName={memberName} held={heldFee(loan)} onClose={() => setOpen(null)} />}
          {/* On a phone the button that opened it may be under More, so the way to put it away is here. */}
          {phone && open !== actions[0] && <button type="button" className="btn-ghost btn-block" onClick={() => setOpen(null)}>Close</button>}
        </section>
      )}
      {!open && receipt && <RepaymentReceipt result={receipt} currency={loan.currency} />}
      {handBackDue(loan) && mayDo(me, 'repay') && <HeldFeePanel loan={loan} held={heldFee(loan)} />}
      {loan.status === 'approved' && <ApplicationPanel loan={loan} />}
      <BalancesCard loan={loan} />
      <h2 id="ln-schedule" data-tour="loan-schedule">Schedule</h2>
      {loan.status === 'approved' ? (
        // The application panel above shows the payments it would mean, once; this says where the real schedule comes from.
        <p className="empty-state">The schedule is set when the loan is disbursed. Until then, see Payments it would mean above.</p>
      ) : (
        <>
          {schedule.isPending && <p className="loading">Loading the schedule</p>}
          <Problem error={schedule.error} />
          {schedule.data && (
            <ScheduleTable schedule={schedule.data} currency={loan.currency} onWaive={mayWaiveItem(me, loan) ? setWaiving : undefined} />
          )}
          {waiving && <WaiveItemSheet loan={loan} row={waiving} memberName={memberName} onClose={() => setWaiving(null)} />}
        </>
      )}
      <h2 data-tour="loan-transactions">Transactions</h2>
      {txns.isPending && <p className="loading">Loading transactions</p>}
      <Problem error={txns.error} />
      {txns.data && <TransactionList loan={loan} items={txns.data} />}
    </>
  );
}

const route = getRouteApi('/staff/lending/loans/$loanId');

function LoanPage() {
  const { loanId } = route.useParams();
  const { me } = useStaff();
  const loan = useQuery({ queryKey: ['lending', 'loan', loanId], queryFn: () => lending.getLoan(loanId) });
  const memberId = loan.data?.member_id;
  const member = useQuery({
    queryKey: ['lending', 'borrower', memberId],
    queryFn: () => lending.getBorrower(memberId ?? ''),
    enabled: !!memberId && (me.permissions ?? []).includes(MEMBERS_READ),
  });
  useCrumbLabel(loan.data?.loan_no);
  return (
    <LendingGate title={borrowerOf(loan.data, 'Loan')}>
      {loan.isPending && <p className="loading">Loading the loan</p>}
      <Problem error={loan.error} />
      {loan.data && <LoanView loan={loan.data} memberName={loan.data.member_name ?? member.data?.name} phone={member.data?.phone} />}
      <p><Link to="/staff/lending" className="btn btn-ghost">Back to loans</Link></p>
    </LendingGate>
  );
}

export const Route = createLazyRoute('/staff/lending/loans/$loanId')({ component: LoanPage });
