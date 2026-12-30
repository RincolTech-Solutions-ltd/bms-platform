import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, type ReactNode } from 'react';
import type { Loan, LoanListItem, LoanSchedule } from '../../../api/lending';
import { useApplicationsApi } from '../../../api/lending-context';
import type { LoanAppraisal } from '../../../api/loan-applications';
import { businessToday } from '../../../api/retail';
import { showDate } from '../../../app/ui/DateField';
import { icons } from '../../../components/icons';
import { coversWords, type FiguresCover } from '../covers-words';
import { contactHrefs } from '../retail/contact-links';
import { flagWords, purposeWords, recommendationWords, termWords } from './application-state';
import { currencyOf, money } from './loan-state';
import { showPhone } from './member-state';
import { Amounts } from '../../../components/Amounts';
import { Reach } from '../../../offline/not-the-internet';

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
export function AskedFor({ loan: l, page, children, tour }: { loan: Loan; /** What the page does with it ("Appraise"), where nothing under it says so. */ page?: string; children?: ReactNode; tour?: string }) {
  return (
    <section className="rt-card ln-asked" aria-label="The application" data-tour={tour}>
      <p className="ln-asked-amount"><strong className="num"><Amounts>{money(l.requested_principal_minor, l.currency)}</Amounts></strong> over {termWords(l.requested_term_count, l.term_unit)}</p>
      <p className="ln-muted ln-asked-for">{purposeWords(l.purpose_category)}{l.purpose_text ? `: ${l.purpose_text}` : ''}</p>
      {children}
      {page && <p className="ln-muted">{page} loan {l.loan_no}</p>}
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
  // Worked out by the server as it answers; the stored figure only from a server before it.
  const days = (l: LoanListItem) => l.days_late_now ?? l.days_past_due ?? 0;
  const late = running.filter((l) => days(l) > 0);
  return {
    loans: running.length,
    owed: sum(running, (l) => l.total_outstanding_minor ?? 0),
    lateLoans: late.length,
    lateDays: Math.max(0, ...late.map(days)),
    waiting: waiting.length,
    toPayOut: sum(waiting, (l) => l.approved_principal_minor ?? l.requested_principal_minor ?? 0),
    writtenOff: others.filter((l) => l.status === 'written_off').length,
  };
}

const loansWords = (n: number) => (n === 1 ? '1 loan' : `${n} loans`);
export const daysLate = (n: number): string => (n === 1 ? '1 day late' : `${n} days late`);

/** What is known of the borrower's other loans: nothing yet, why it cannot be known, or the loans. */
export type Owing =
  | { state: 'checking' }
  | { state: 'offline' | 'failed'; again: () => void }
  | { state: 'known'; loans: LoanListItem[]; covers?: FiguresCover };

/**
 * Reads the borrower's other loans for a decision, afresh each time the page opens: an answer kept from before is not today's. A
 * phone with no connection leaves the read waiting, which is said, never left as checking.
 */
export function useOwing(memberId: string | undefined): Owing {
  const api = useApplicationsApi();
  const read = useQuery({ queryKey: ['lending', 'loans', 'owed', memberId], queryFn: () => api.owing(memberId ?? ''), enabled: !!memberId, staleTime: 0 });
  const again = () => void read.refetch();
  if (read.fetchStatus === 'paused') return { state: 'offline', again };
  if (read.isError) return { state: 'failed', again };
  return read.data && read.isFetchedAfterMount ? { state: 'known', loans: read.data.items, covers: read.data.covers } : { state: 'checking' };
}

/** Why Approve waits, or nothing once what the borrower owes is known. Declining never waits. */
export const holdsApproval = (o: Owing): string | undefined =>
  o.state === 'known' ? undefined
    : o.state === 'checking' ? 'Checking what they already owe. You can approve once it is known.'
      : 'You can approve once it is known what they already owe.';

/**
 * What the borrower already owes on their other loans and what is late, before a decision, as the server works it out now and not
 * as the appraisal kept it. It says which branches the answer covers when that is not every branch. What could not
 * be read is said: silence would read as "owes nothing".
 */
export function AlreadyOwes({ loan, owing }: { loan: Loan; owing: Owing }) {
  if (owing.state === 'checking') return <p className="ln-muted" role="status">Checking what they already owe</p>;
  if (owing.state !== 'known') {
    return (
      <div className="alert alert-warning" role="alert">
        <p>{owing.state === 'offline' ? <Reach>There is no connection, so what they already owe cannot be known now.</Reach> : 'Could not check what they already owe. Look at their other loans before you decide.'}</p>
        <button type="button" onClick={owing.again}>Check again</button>
      </div>
    );
  }
  const o = owedOf(owing.loans, loan.id);
  // As the answer says it (ui-rules rule 54); every branch needs no words.
  const c = owing.covers;
  // An answer that does not say (an older server) is limited all the same, so it never reads as every branch.
  const where = !c ? ' in the branches you may read' : c.every && !c.open_only ? '' : ` in ${coversWords(c, 'branches').replace(/^(All|No) /, (w) => w.toLowerCase())}`;
  return (
    <div className="ln-owes" data-testid="already-owes">
      <p>{o.loans > 0 ? <>Owes <strong className="num">{o.owed}</strong> on {o.loans === 1 ? '1 other loan' : `${o.loans} other loans`}{where}.</> : `No other loan running${where}.`}</p>
      {o.lateLoans > 0
        ? <p className="rt-flag">Late now on {loansWords(o.lateLoans)}{o.lateLoans === 1 ? ' by' : ', up to'} {o.lateDays === 1 ? '1 day' : `${o.lateDays} days`}.</p>
        : o.loans > 0 && <p>No payment is late.</p>}
      {o.waiting > 0 && <p><strong className="num">{o.toPayOut}</strong> more is approved, not paid out.</p>}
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

/** The appraisal in one line above the decision; its warnings are written out where Approve is chosen, all of it further down. */
export function AppraisalInShort({ appraisal: a }: { appraisal: LoanAppraisal | undefined }) {
  if (!a) return <NoAppraisalFound />;
  const flags = (a.flags ?? []).length;
  return <p>The score suggests: <strong>{recommendationWords(a.recommendation)}</strong>.{flags > 0 && ` ${flags === 1 ? '1 warning' : `${flags} warnings`}.`}</p>;
}

/**
 * The appraisal's warnings in full, first under Approve (review of #1417): choosing Approve brings them on the screen, clear of
 * the bars at its top and bottom, so nobody approves without having had them in front of them.
 */
export function ApprovalWarnings({ appraisal: a }: { appraisal: LoanAppraisal | undefined }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.scrollIntoView?.({ block: 'start' }), []);
  const flags = a?.flags ?? [];
  if (a && flags.length === 0) return null;
  return (
    <div ref={box} className="alert alert-warning ln-approve-warnings" role="note" aria-label="Before you approve">
      {a ? <ul>{flags.map((f) => <li key={f}>{flagWords(f)}</li>)}</ul> : <p>The app has no appraisal to show for this application, so there is no score or visit note behind this approval.</p>}
    </div>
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
      <strong className="key-figure-value num"><Amounts>{money(b.total_outstanding_minor, c)}</Amounts></strong>
      <dl className="key-figure-rows">
        <div className="key-figure-row">
          <dt>Late</dt>
          <dd>{late > 0 ? <span className="rt-flag"><Amounts>{money(b.arrears_minor, c)}</Amounts>, {daysLate(late)}</span> : 'Nothing is late'}</dd>
        </div>
        {next && (
          <div className="key-figure-row">
            <dt>Next payment</dt>
            <dd><Amounts>{money(next.minor, c)}</Amounts> on {showDate(next.on)}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}
