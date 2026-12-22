import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { Loan, LoanListItem, LoanSchedule } from '../../../api/lending';
import { useApplicationsApi } from '../../../api/lending-context';
import type { LoanAppraisal } from '../../../api/loan-applications';
import { businessToday } from '../../../api/retail';
import { showDate } from '../../../app/ui/DateField';
import { icons } from '../../../components/icons';
import { useStaff } from '../context';
import { contactHrefs } from '../retail/contact-links';
import { flagWords, purposeWords, recommendationWords, termWords } from './application-state';
import { currencyOf, money } from './loan-state';
import { showPhone } from './member-state';
import { LOANS_READ } from './permissions';

// The top of the four loan pages (issue #1405): whose loan it is, how much and for how long, before anything else. The name is
// the loan's own `member_name`, which the server gives to whoever reads the loan, as the loan list already does; the phone number
// is the member record's, so only a person who may read that member gets a call button.

/** The page's heading: the borrower's name, or the member number where the server sent no name. */
export const borrowerOf = (l: Pick<Loan, 'member_name' | 'member_no'> | undefined, otherwise: string): string =>
  l?.member_name || (l?.member_no ? `Member ${l.member_no}` : otherwise);

/** A button that opens the phone's own dialler; nothing for a number it cannot read. */
export function CallButton({ phone, name, compact = false }: { phone: string | null | undefined; name: string; compact?: boolean }) {
  const hrefs = contactHrefs(phone);
  if (!hrefs) return null;
  return (
    <a className="btn btn-icon ln-call" href={hrefs.call} aria-label={`Call ${name}`}>
      {icons.phone}
      {compact ? 'Call' : `Call ${showPhone(phone ?? undefined)}`}
    </a>
  );
}

/** What was asked for, in two lines: the amount and the time, then what it is for. The rest is under the form. */
export function AskedFor({ loan: l, page, children, tour }: { loan: Loan; page: string; children?: ReactNode; tour?: string }) {
  return (
    <section className="rt-card ln-asked" aria-label="The application" data-tour={tour}>
      <p className="ln-asked-amount"><strong className="num">{money(l.requested_principal_minor, l.currency)}</strong> over {termWords(l.requested_term_count, l.term_unit)}</p>
      <p className="ln-muted ln-asked-for">{purposeWords(l.purpose_category)}{l.purpose_text ? `: ${l.purpose_text}` : ''}</p>
      {children}
      <p className="ln-muted">{page} loan {l.loan_no}</p>
    </section>
  );
}

/** What the person's other loans add up to, one sum per currency; pure, so its words can be tested. */
export function owedOf(items: LoanListItem[], exceptId: string | undefined) {
  const others = items.filter((l) => l.id !== exceptId);
  const running = others.filter((l) => l.status === 'active');
  const waiting = others.filter((l) => l.status === 'approved');
  const sum = (list: LoanListItem[], of: (l: LoanListItem) => number) => {
    const by = new Map<string, number>();
    for (const l of list) by.set(currencyOf(l.currency), (by.get(currencyOf(l.currency)) ?? 0) + of(l));
    return [...by].map(([c, minor]) => money(minor, c)).join(' and ');
  };
  const late = running.filter((l) => (l.days_past_due ?? 0) > 0);
  return {
    loans: running.length,
    owed: sum(running, (l) => l.total_outstanding_minor ?? 0),
    lateLoans: late.length,
    lateDays: Math.max(0, ...late.map((l) => l.days_past_due ?? 0)),
    waiting: waiting.length,
    toPayOut: sum(waiting, (l) => l.approved_principal_minor ?? l.requested_principal_minor ?? 0),
    writtenOff: others.filter((l) => l.status === 'written_off').length,
  };
}

const loansWords = (n: number) => (n === 1 ? '1 loan' : `${n} loans`);
export const daysLate = (n: number): string => (n === 1 ? '1 day late' : `${n} days late`);

/**
 * What the borrower already owes on their other loans and what is late, before a decision. Read live from the loan list, so it is
 * today's position, not the one the appraisal kept; it covers the branches this person may read, and says so when that is not
 * every branch. A failed read says it could not check: silence would read as "owes nothing".
 */
export function AlreadyOwes({ loan }: { loan: Loan }) {
  const { me } = useStaff();
  const api = useApplicationsApi();
  const read = useQuery({ queryKey: ['lending', 'loans', 'owed', loan.member_id], queryFn: () => api.owing(loan.member_id ?? ''), enabled: !!loan.member_id });
  if (read.isPending) return <p className="ln-muted" role="status">Checking what they already owe</p>;
  if (read.isError || !read.data) {
    return (
      <div className="alert alert-warning" role="alert">
        <p>Could not check what they already owe. Look at their other loans before you decide.</p>
        <button type="button" onClick={() => void read.refetch()}>Check again</button>
      </div>
    );
  }
  const o = owedOf(read.data, loan.id);
  const scope = me.permission_scopes?.[LOANS_READ];
  const where = scope && !scope.all_branches ? ' in your branches' : '';
  return (
    <div className="ln-owes" data-testid="already-owes">
      <p>{o.loans > 0 ? <>Already owes <strong className="num">{o.owed}</strong> on {loansWords(o.loans)}{where}.</> : `No other loan running${where}.`}</p>
      {o.lateLoans > 0
        ? <p className="rt-flag">Late now on {loansWords(o.lateLoans)}{o.lateLoans === 1 ? '' : ', the longest'} by {o.lateDays === 1 ? '1 day' : `${o.lateDays} days`}.</p>
        : o.loans > 0 && <p>No payment is late.</p>}
      {o.waiting > 0 && <p>Another <strong className="num">{o.toPayOut}</strong> is approved and not paid out yet.</p>}
      {o.writtenOff > 0 && <p className="rt-flag">{o.writtenOff === 1 ? 'An earlier loan was' : `${o.writtenOff} earlier loans were`} written off.</p>}
    </div>
  );
}

/** Said wherever an application is marked appraised and no appraisal can be read: what is missing and what to do, nothing assumed. */
export function NoAppraisalFound() {
  return (
    <p className="alert alert-warning" role="note">
      This application is marked as appraised, but the app has no appraisal to show for it, so there is no score or visit note to read. Ask for it to be appraised again before you decide.
    </p>
  );
}

/** The appraisal in one line and its warnings, above the decision; the whole of it is further down the page. */
export function AppraisalInShort({ appraisal: a }: { appraisal: LoanAppraisal | undefined }) {
  if (!a) return <NoAppraisalFound />;
  const flags = a.flags ?? [];
  return (
    <>
      <p>Score {a.score} of 100, which suggests: <strong>{recommendationWords(a.recommendation)}</strong>.{flags.length > 0 && ` ${flagWords(flags[0] ?? '')}`}</p>
      {flags.length > 1 && <p className="ln-muted">{flags.length === 2 ? 'One more warning is' : `${flags.length - 1} more warnings are`} in the appraisal below.</p>}
    </>
  );
}

/** The next payment that is not late yet: what is left on the first unpaid one due today or later. */
export function nextPayment(schedule: LoanSchedule | undefined, today: string): { on: string; minor: number } | undefined {
  const next = (schedule?.items ?? [])
    .filter((r) => (r.outstanding_minor ?? 0) > 0 && (r.due_date ?? '') >= today)
    .sort((a, b) => (a.due_date ?? '').localeCompare(b.due_date ?? ''))[0];
  return next ? { on: next.due_date ?? '', minor: next.outstanding_minor ?? 0 } : undefined;
}

/** A running loan in three figures: what is still owed, what is late and since when, and the next payment. Every one is the server's. */
export function StillOwed({ loan, schedule }: { loan: Loan; schedule: LoanSchedule | undefined }) {
  const b = loan.balances;
  if (loan.status !== 'active' || !b) return null;
  const c = loan.currency;
  const late = b.days_past_due ?? 0;
  const next = nextPayment(schedule, businessToday());
  return (
    <div className="key-figure ln-still" data-tour="loan-still-owed">
      <span className="key-figure-label">Still to pay</span>
      <strong className="key-figure-value num">{money(b.total_outstanding_minor, c)}</strong>
      <dl className="key-figure-rows">
        <div className="key-figure-row">
          <dt>Late</dt>
          <dd>{late > 0 ? <span className="rt-flag">{money(b.arrears_minor, c)}, {daysLate(late)}</span> : 'Nothing is late'}</dd>
        </div>
        {next && (
          <div className="key-figure-row">
            <dt>Next payment</dt>
            <dd>{money(next.minor, c)} on {showDate(next.on)}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}
