import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { lending, type LoanWatchFinding } from '../../../api/lending';
import { showDate } from '../../../app/ui/PeriodPicker';
import { Covers } from '../covers';
import { asOf } from '../covers-words';
import { money } from './loan-state';
import { Amounts } from '../../../components/Amounts';

// Loans to watch (issue #1154, ADR-193): the owner's weekly early warning over the loan book. The server runs the checks
// (borrowers starting to slip, missed-payment trends, officer facts, cash discipline, risky patterns) for the caller's branches,
// ranks them by the money at risk and writes each as one plain sentence; this card lists the first five, each linking to the
// screen behind it, with the money at risk on the right and the priority in words (never colour alone), the first few with what to
// do next. The server writes every word; no AI is asked (ADR-212).
// It is shown on Home (home-cards.tsx), to the owner and the lending report readers only (lending.reports.portfolio).

export const loanWatchKey = (branchIds: string[] | undefined) => ['lending', 'loan-watch', branchIds ?? 'all'];

/** Shown on the card; the rest are counted. */
const SHOWN = 5;

const PRIORITY: Record<string, string> = {
  high: 'Look at this first',
  medium: 'Look at this soon',
  low: 'Keep an eye on it',
};

function Target({ kind, id, children }: { kind?: string; id?: string; children: ReactNode }) {
  if (kind === 'loan' && id) {
    return (
      <Link to="/staff/lending/loans/$loanId" params={{ loanId: id }}>
        {children}
      </Link>
    );
  }
  if (kind === 'member' && id) {
    return (
      <Link to="/staff/lending/members/$memberId" params={{ memberId: id }}>
        {children}
      </Link>
    );
  }
  return <Link to="/staff/insights">{children}</Link>;
}

function Finding({ finding, currency }: { finding: LoanWatchFinding; currency?: string }) {
  return (
    <li>
      <span>
        <Target kind={finding.link_kind} id={finding.link_id}>
          <Amounts>{finding.sentence}</Amounts>
        </Target>{' '}
        {finding.next_step && <>{finding.next_step} </>}
        <span className="hint">{PRIORITY[finding.severity ?? ''] ?? PRIORITY.low}</span>
      </span>
      <span className="num">
        <Amounts>{money(finding.at_risk_minor ?? 0, currency)}</Amounts>
        <span className="visually-hidden"> at risk</span>
      </span>
    </li>
  );
}

export function LoanWatchCard({ branchIds }: { branchIds?: string[] }) {
  const watch = useQuery({ queryKey: loanWatchKey(branchIds), queryFn: () => lending.loanWatch(branchIds), staleTime: 60_000 });
  const data = watch.data;
  const findings = data?.findings ?? [];
  const shown = findings.slice(0, SHOWN);
  const more = findings.length - shown.length + (data?.more ?? 0);
  return (
    <article className="card home-card" aria-labelledby="home-loan-watch" data-tour="lending-loan-watch">
      <h2 id="home-loan-watch" className="card-title">
        <span>Loans to watch</span>
      </h2>
      <Covers of={data?.covers} days={asOf(data?.as_of)} />
      {watch.isPending && <p className="hint">Checking the loans...</p>}
      {watch.isError && <p role="alert">Could not check the loans. Try again in a moment.</p>}
      {data && findings.length === 0 && <p>No loans to worry about this week.</p>}
      {shown.length > 0 && (
        <ol className="home-list home-list-sentences" aria-label="Findings, most money at risk first">
          {shown.map((f, i) => (
            <Finding key={`${f.kind}-${f.link_id ?? i}-${i}`} finding={f} currency={data?.currency} />
          ))}
        </ol>
      )}
      {more > 0 && <p className="hint">{more === 1 ? '1 more finding.' : `${more} more findings.`} The ones with the most money at risk are shown.</p>}
      {data && findings.length > 0 && (
        <p className="hint">
          Checked on {showDate(data.as_of ?? '')} against your own loan book. Facts only: they say where to look, not who is at fault.
        </p>
      )}
    </article>
  );
}
