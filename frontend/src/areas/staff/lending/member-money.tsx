import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { investments, type Investment } from '../../../api/investments';
import { lending, type Loan, type LoanListItem, type RepaymentResult } from '../../../api/lending';
import { businessToday, daysBefore } from '../../../api/retail';
import { savings } from '../../../api/savings';
import { useFromTheTop } from '../../../app/ui/kept-place';
import { showDate } from '../../../app/ui/DateField';
import { KeyFigure, KeyFigureRow } from '../../../app/ui/KeyFigure';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { Sheet } from '../../../app/ui/Sheet';
import { Amounts, BigAmount } from '../../../components/Amounts';
import { Link } from '@tanstack/react-router';
import { useStaff } from '../context';
import { Problem } from '../retail/ui';
import { RepaymentForm, RepaymentReceipt } from './actions';
import { daysLate, nextPayment } from './loan-top';
import { currencyOf, draftsFirst, loanStatusWords, money, words } from './loan-state';
import { LOANS_READ } from './permissions';
import { Reach } from '../../../offline/not-the-internet';

// The money of one member, first on their page (issue #1514): what they still owe and the next payment, a payment taken where they
// are, then their loans, savings and investments as rows. Every figure is the server's own: what is owed is the sum it made for this
// member (GET /lending/loans/positions), a loan's late amount and its payments are the ones its own page shows. Nothing is added up here.

/** The member's loans and what they add up to, both the server's. `unread` says the answer could not be had, never that nothing is owed. */
export function useMemberLoans(memberId: string, may: boolean) {
  const owed = useQuery({ queryKey: ['lending', 'loans', 'positions', [memberId]], queryFn: () => lending.memberPositions([memberId]), enabled: may });
  const list = useQuery({ queryKey: ['lending', 'loans', 'member', memberId], queryFn: () => lending.listLoans({ memberId, collect: true }), enabled: may });
  const missing = [owed, list].filter((q) => q.data === undefined);
  const failed = (q: { isError: boolean; fetchStatus: string }) => may && (q.isError || q.fetchStatus === 'paused');
  const items = list.data?.items ?? [];
  return {
    owed: owed.data,
    items,
    running: items.filter((l) => l.status === 'active'),
    writtenOff: items.filter((l) => l.status === 'written_off'),
    more: !!list.data?.next_cursor,
    known: missing.length === 0,
    unread: missing.some(failed),
    /** The list on its own: the loans and a payment on one of them do not wait for the sum, nor go with it. */
    list: list.data !== undefined ? 'known' as const : failed(list) ? 'unread' as const : 'reading' as const,
    offline: missing.some((q) => q.fetchStatus === 'paused'),
    again: () => missing.forEach((q) => void q.refetch()),
  };
}
export type MemberLoansRead = ReturnType<typeof useMemberLoans>;

/** Worked out by the server as it answers; the stored figure only from a server before it. */
const lateDays = (l: LoanListItem): number => l.days_late_now ?? l.days_past_due ?? 0;

/**
 * The day a late amount was worked out. The server keeps the amount with the days late of that moment (the nightly run, or the last
 * payment) and works the days out afresh for the list; both count from the same oldest unpaid day, so what is between them is its age.
 */
export function workedOutOn(storedDays: number, daysNow: number, today: string): string {
  return daysBefore(today, Math.max(0, daysNow - storedDays));
}

/** The late amount of one loan, and the day it was worked out when that is not today. An amount that is not known is said to be. */
function LateAmount({ loan: l, days, read, today }: { loan: LoanListItem; days: number; read: { data: Loan | undefined; isError: boolean; fetchStatus: string }; today: string }) {
  const b = read.data?.balances;
  if (!read.data) return read.isError || read.fetchStatus === 'paused' ? <>Amount not known now, </> : null;
  if (!b?.arrears_minor || !b.days_past_due) return <>Amount not worked out yet, </>;
  const on = workedOutOn(b.days_past_due, days, today);
  return <><Amounts>{money(b.arrears_minor, l.currency)}</Amounts>{on !== today && <> <span className="nowrap">as of {showDate(on)}</span></>}, </>;
}

/** What is late on one running loan and its next payment. With other loans running each line names its loan. */
function LoanDue({ loan: l, only }: { loan: LoanListItem; only: boolean }) {
  const id = l.id ?? '';
  const today = businessToday();
  const days = lateDays(l);
  // The same reads as the loan's own page, so it opens at once from here.
  const schedule = useQuery({ queryKey: ['lending', 'loan', id, 'schedule'], queryFn: () => lending.getSchedule(id) });
  const next = nextPayment(schedule.data, today);
  // Every payment is made and something is still owed: a penalty, which the days late and the payments leave out.
  const past = days === 0 && schedule.data !== undefined && !next && (l.total_outstanding_minor ?? 0) > 0;
  // The loan itself is read only for what the list does not say: the late amount, or that penalty.
  const loan = useQuery({ queryKey: ['lending', 'loan', id], queryFn: () => lending.getLoan(id), enabled: days > 0 || past });
  const penalty = loan.data?.balances?.penalties_outstanding_minor ?? 0;
  const unread = loan.data === undefined && (loan.isError || loan.fetchStatus === 'paused');
  const of = only ? '' : `, ${l.loan_no ?? ''}`;
  return (
    <>
      {days > 0
        ? <KeyFigureRow label={`Late${of}`} value={<span className="rt-flag"><LateAmount loan={l} days={days} read={loan} today={today} /><span className="nowrap">{daysLate(days)}</span></span>} />
        : past
          ? penalty > 0
            ? <KeyFigureRow label={`Penalty${of}`} value={<span className="rt-flag"><Amounts>{money(penalty, l.currency)}</Amounts> <span className="nowrap">not paid</span></span>} />
            : (loan.data || unread) && <KeyFigureRow label={`Payments${of}`} value="The last one is past" />
          : only && schedule.data && <KeyFigureRow label="Late" value="Nothing is late" />}
      {next
        ? <KeyFigureRow label={`Next payment${of}`} value={<><Amounts>{money(next.minor, l.currency)}</Amounts> <span className="nowrap">on {showDate(next.on)}</span></>} />
        : schedule.data === undefined && (schedule.isError || schedule.fetchStatus === 'paused') && (
          <KeyFigureRow label={`Next payment${of}`} value={l.next_due_date && l.next_due_date >= today ? <span className="nowrap">{showDate(l.next_due_date)}</span> : 'Not known now'} />
        )}
    </>
  );
}

/** The big answer of the page: what the member still owes, what is late and the next payment. */
export function MemberOwes(props: { loans: MemberLoansRead; currency: string | undefined }) {
  // The tour finds its place while the figure is still being read.
  return <div data-tour="member-owes"><OwesFigure {...props} /></div>;
}

function OwesFigure({ loans, currency }: { loans: MemberLoansRead; currency: string | undefined }) {
  const { me } = useStaff();
  if (!loans.known) {
    if (!loans.unread) return <p className="loading">Checking what this member owes</p>;
    return (
      <div className="alert alert-warning" role="status">
        <p>{loans.offline ? <Reach>What this member owes is not on this phone. It shows when you are online.</Reach> : 'What this member owes could not be read.'}</p>
        <button type="button" onClick={loans.again}>Try again</button>
      </div>
    );
  }
  const scope = me.permission_scopes?.[LOANS_READ];
  const limited = me.permission_scopes !== undefined && !scope?.all_branches;
  const where = limited ? ', in the branches you may read' : '';
  const owed = loans.owed ?? [];
  const off = loans.writtenOff;
  return (
    <div className="mb-owes" data-testid="member-owes">
      {owed.length === 0 && (off.length > 0
        // What was written off was never paid, so it does not read as nothing owed.
        ? <KeyFigure label={off.length === 1 ? `Loan ${off[0]?.loan_no ?? ''}` : `${off.length} loans`} covers="one record" value="Written off" note={`No loan is running${where}`} />
        : <KeyFigure label="Still to pay" covers="one record" value={<BigAmount>{money(0, currency)}</BigAmount>} note={`No loan is running${where}`} />
      )}
      {owed.map((p) => {
        const mine = loans.running.filter((l) => currencyOf(l.currency) === currencyOf(p.currency));
        const text = money(p.owed_minor, p.currency);
        return (
          <KeyFigure key={p.currency} label="Still to pay" covers="one record" value={<BigAmount>{text}</BigAmount>} long={text.length > 15}
            note={`${p.loans === 1 ? 'On 1 loan' : `On ${p.loans ?? 0} loans`}${where}`}>
            {mine.map((l) => <LoanDue key={l.id} loan={l} only={loans.running.length === 1} />)}
          </KeyFigure>
        );
      })}
      {owed.length > 0 && off.length > 0 && <p className="rt-flag">{off.length === 1 ? 'An earlier loan was' : `${off.length} earlier loans were`} written off.</p>}
    </div>
  );
}

/** Which of several loans a payment is for: the running ones, or the written off ones when none is running. */
export function ChooseLoan({ open, loans, onClose, onChoose }: { open: boolean; loans: LoanListItem[]; onClose: () => void; onChoose: (l: LoanListItem) => void }) {
  return (
    <Sheet open={open} onClose={onClose} title="Which loan is being paid?">
      <RowList label="Loans to choose from">
        {loans.map((l) => <LoanRow key={l.id} loan={l} onClick={() => onChoose(l)} />)}
      </RowList>
    </Sheet>
  );
}

/**
 * A payment on one loan, taken on the member's page: the loan page's own form and receipt, with the same draft and the same key, so what
 * was typed here is there too and one payment is never saved twice.
 */
export function TakePayment({ loan, onClose }: { loan: LoanListItem; onClose: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [receipt, setReceipt] = useState<RepaymentResult | null>(null);
  const card = useRef<HTMLElement>(null);
  useFromTheTop(receipt, card);
  const [round, setRound] = useState(0);
  useEffect(() => {
    heading.current?.focus();
    heading.current?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  return (
    <section ref={card} className="rt-card kept-part" aria-labelledby="pay-title" data-testid="take-payment">
      <h2 id="pay-title" ref={heading} tabIndex={-1}>Payment on loan {loan.loan_no}</h2>
      {receipt
        ? <RepaymentReceipt result={receipt} currency={loan.currency} onNew={receipt.loan_status === 'active' ? () => { setReceipt(null); setRound((n) => n + 1); } : undefined} />
        : <RepaymentForm key={round} loan={loan} onDone={setReceipt} />}
      <button type="button" className="btn-ghost btn-block" onClick={onClose}>{receipt ? 'Done' : 'Close'}</button>
    </section>
  );
}

/** Out of the way behind one tap. A written off loan is not: a payment can still come in on it. */
const ENDED = ['closed', 'rejected', 'cancelled', 'restructured'];

/** One loan of the member: what is still owed on a running one, and the amount of any other with where it stands. */
function LoanRow({ loan: l, onClick }: { loan: LoanListItem; onClick?: () => void }) {
  const opens = onClick ? { onClick } : { to: `/staff/lending/loans/${l.id ?? ''}` };
  const title = `Loan ${l.loan_no ?? ''}`;
  if (l.status !== 'active') {
    return <ListRow {...opens} title={title} meta={loanStatusWords(l.status)} amount={money(l.approved_principal_minor ?? l.requested_principal_minor, l.currency)} tag={l.approved_principal_minor == null ? 'Asked for' : 'Loan amount'} />;
  }
  const days = lateDays(l);
  return (
    <ListRow {...opens} title={title} meta={l.next_due_date ? <span className="nowrap">Due {showDate(l.next_due_date)}</span> : 'Running'} amount={money(l.total_outstanding_minor ?? 0, l.currency)}
      tag={days > 0 ? daysLate(days) : 'Still to pay'} tone={days > 0 ? 'warning' : undefined} />
  );
}

/** The member's loans: those not finished, drafts on top (issue #704), and the ended ones one tap away while there are others. */
export function MemberLoans({ loans, applyTo }: { loans: MemberLoansRead; /** The member to start an application for, where it is not the page's main button. */ applyTo?: string }) {
  const [all, setAll] = useState(false);
  if (loans.list === 'unread') return null;
  const live = draftsFirst(loans.items.filter((l) => !ENDED.includes(l.status ?? '')));
  const ended = loans.items.filter((l) => ENDED.includes(l.status ?? ''));
  const folded = !all && live.length > 0 && ended.length > 0;
  return (
    <div data-tour="member-loans">
      <Card title="Loans">
        {loans.list === 'reading' && <p className="loading">Loading loans</p>}
        {loans.list === 'known' && loans.items.length === 0 && <p className="empty-state">No loans yet.</p>}
        {loans.items.length > 0 && (
          <RowList label="Loans">
            {[...live, ...(folded ? [] : ended)].map((l) => <LoanRow key={l.id} loan={l} />)}
            {folded && <ListRow title="Show ended loans" onClick={() => setAll(true)} />}
          </RowList>
        )}
        {loans.more && <p className="ln-muted">These are the first {loans.items.length}. Search the member's number on Loans for the rest.</p>}
        {/* In a box of its own: the card puts a margin on what it holds, and a full width button would run past the edge by it (issue #1569). */}
        {applyTo && <div><Link to="/staff/lending/applications/new" search={{ memberId: applyTo }} className="btn btn-block" data-tour="member-apply">Start a loan application</Link></div>}
      </Card>
    </div>
  );
}

/** What a list on the page says while it has no answer: loading, or that it is not on this phone. */
function Waiting({ read, what }: { read: { isPending: boolean; fetchStatus: string; error: unknown }; what: string }) {
  if (read.error) return <Problem error={read.error} />;
  if (!read.isPending) return null;
  return read.fetchStatus === 'paused' ? <p className="empty-state" role="status"><Reach>Not on this phone. It shows when you are online.</Reach></p> : <p className="loading">Loading {what}</p>;
}

/** The member's savings accounts, each with its balance; opening one is on the page of all their savings. */
export function MemberSavingsCard({ memberId }: { memberId: string }) {
  const read = useQuery({ queryKey: ['savings', 'accounts', 'member', memberId], queryFn: () => savings.listAccounts({ memberId }) });
  const items = read.data?.items ?? [];
  return (
    <div data-tour="member-savings">
      <Card title="Savings" action={<Link to="/staff/lending/members/$memberId/savings" params={{ memberId }} className="btn btn-ghost">All savings</Link>}>
        <Waiting read={read} what="savings" />
        {read.data && items.length === 0 && <p className="empty-state">No savings account yet.</p>}
        {items.length > 0 && (
          <RowList label="Savings accounts">
            {items.map((a) => (
              <ListRow key={a.id} to={`/staff/lending/savings/accounts/${a.id ?? ''}`} title={a.product_name ?? 'Savings'} amount={money(a.balance_minor ?? 0, a.currency)}
                meta={[a.account_no, a.status !== 'active' && words(a.status).toLowerCase()].filter(Boolean).join(', ')} />
            ))}
          </RowList>
        )}
        {read.data?.next_cursor && <p className="ln-muted">Only the first {items.length} accounts are shown.</p>}
      </Card>
    </div>
  );
}

const endsOn = (i: Investment) => (i.maturity_date ? <span className="nowrap">ends {showDate(i.maturity_date)}</span> : 'not started');

/** The member's investments, each with its amount and the day it ends. */
export function MemberInvestmentsCard({ memberId }: { memberId: string }) {
  const read = useQuery({ queryKey: ['lending', 'investments', 'member', memberId], queryFn: () => investments.list({ memberId }) });
  const items = read.data?.items ?? [];
  return (
    <div data-tour="member-investments">
      <Card title="Investments" action={<Link to="/staff/lending/investments/member/$memberId" params={{ memberId }} className="btn btn-ghost">All investments</Link>}>
        <Waiting read={read} what="investments" />
        {read.data && items.length === 0 && <p className="empty-state">No investments yet.</p>}
        {items.length > 0 && (
          <RowList label="Investments">
            {items.map((i) => (
              <ListRow key={i.id} to={`/staff/lending/investments/${i.id ?? ''}`} title={i.product_name ?? 'Investment'} meta={<>{i.account_no ?? ''}, {endsOn(i)}</>}
                amount={money(i.principal_minor, i.currency)} tag={(i.return_available_minor ?? 0) > 0 ? 'Return due' : i.status === 'active' ? 'Running' : words(i.status)}
                tone={(i.return_available_minor ?? 0) > 0 ? 'warning' : undefined} />
            ))}
          </RowList>
        )}
        {read.data?.next_cursor && <p className="ln-muted">These are the first {items.length}. All investments has the rest.</p>}
      </Card>
    </div>
  );
}
