import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { lending, type LoanWatchFinding } from '../../../api/lending';
import { showDate } from '../../../app/ui/PeriodPicker';
import { money } from './loan-state';

// Loans to watch (issue #1154, ADR-193): the owner's weekly early warning over the loan book. The server runs the checks
// (borrowers starting to slip, missed-payment trends, officer facts, cash discipline, risky patterns) for the caller's branches,
// ranks them by the money at risk and writes each as one plain sentence; this card lists the first five, each linking to the
// screen behind it, with the money at risk on the right and the priority in words (never colour alone). When the week's note
// exists and the AI assistant wrote it, its lines come first under an advisory label; without it the sentences are the card.
// It mounts on the lending performance page when that page exists, else on Home; it is the owner's and the lending report
// readers' only (lending.reports.portfolio).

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
          {finding.sentence}
        </Target>{' '}
        <span className="hint">{PRIORITY[finding.severity ?? ''] ?? PRIORITY.low}</span>
      </span>
      <span className="num">
        {money(finding.at_risk_minor ?? 0, currency)}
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
  const lines = data?.note?.lines ?? [];
  return (
    <article className="card home-card" aria-labelledby="home-loan-watch" data-tour="lending-loan-watch">
      <h2 id="home-loan-watch" className="card-title">
        <span>Loans to watch</span>
      </h2>
      {watch.isPending && <p className="hint">Checking the loans...</p>}
      {watch.isError && <p role="alert">Could not check the loans. Try again in a moment.</p>}
      {data && findings.length === 0 && <p>No loans to worry about this week.</p>}
      {lines.length > 0 && (
        <section aria-labelledby="loan-watch-note">
          <h3 id="loan-watch-note" className="hint">
            This week in plain words, by the AI assistant (advisory)
            {data?.note?.week_of ? `, week of ${showDate(data.note.week_of)}` : ''}
          </h3>
          <ul className="home-list">
            {lines.map((l, i) => (
              <li key={i}>
                <span>
                  <Target kind={l.link_kind} id={l.link_id}>
                    {l.text}
                  </Target>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {shown.length > 0 && (
        <ol className="home-list" aria-label="Findings, most money at risk first">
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
