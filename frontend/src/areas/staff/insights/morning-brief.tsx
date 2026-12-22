import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useState, type ReactNode } from 'react';
import { advisor, type BriefLink, type BriefPoint, type MorningBrief } from '../../../api/advisor';
import type { InsightsFilter } from '../../../api/insights';
import { businessToday, businessZone } from '../../../api/retail';
import { RowChevron } from '../../../app/ui/ListRow';
import type { DrillTarget } from './ui';

// A lender's morning brief (issue #1377, ADR-215), on Home and on the Insights page: at most three points, the most important
// first, each with what is happening, why it matters today and one thing to do, which is the link to the screen where it is
// done. A day that needs nothing is one line. The server writes every word from the loan records; no AI is asked. The advisory
// line is small, under the points.

export const morningBriefKey = ['advisor', 'brief'];

/** Rows to open behind a point, with the days the brief read them for (every branch the person may see). */
export interface BriefRows {
  target: DrillTarget;
  filter: InsightsFilter;
}

export function rowsOf(link: BriefLink): BriefRows | null {
  if (link.screen !== 'rows' || !link.table) return null;
  return {
    target: { table: link.table, params: { ...(link.params ?? {}) }, title: link.title ?? '' },
    filter: { from: link.from ?? undefined, to: link.to ?? undefined },
  };
}

function Action({ point, onRows }: { point: BriefPoint; onRows?: (rows: BriefRows) => void }) {
  const link = point.link;
  const label: ReactNode = <>{point.action}<RowChevron /></>;
  if (link?.screen === 'loan' && link.loan_id) {
    return <Link className="link-row" to="/staff/lending/loans/$loanId" params={{ loanId: link.loan_id }}>{label}</Link>;
  }
  if (link?.screen === 'investments') {
    return <Link className="link-row" to="/staff/lending/investments/maturities">{label}</Link>;
  }
  const rows = link ? rowsOf(link) : null;
  if (rows && onRows) {
    // Already on the Insights page: the rows open in place.
    return <button type="button" className="link-row" onClick={() => onRows(rows)}>{label}</button>;
  }
  if (rows) {
    return <Link className="link-row" to="/staff/insights" search={{ rows: JSON.stringify(rows) } as never}>{label}</Link>;
  }
  // No screen the person may open: the thing to do is said, not linked.
  return <p className="brief-do">{point.action}</p>;
}

function at(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: businessZone() });
}

/** "Tuesday 22 December" of a business date. */
function dayWords(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).replace(',', '');
}

function dayBefore(date: string): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

/** The business's today, looked at again every half minute, so a page left open knows when the day has changed. */
function useBusinessDay(): string {
  const [day, setDay] = useState(() => businessToday());
  useEffect(() => {
    const timer = window.setInterval(() => setDay(businessToday()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return day;
}

/**
 * The brief as it is drawn; apart from the query so it can be rendered with a fixed brief. A brief of another day (a phone left
 * open overnight, or with no network) says whose day it is and shows none of its points: its "today" is not today.
 */
export function MorningBriefView({ brief, today, onRows, onRenew }: { brief: MorningBrief; today: string; onRows?: (rows: BriefRows) => void; onRenew?: () => void }) {
  const time = at(brief.as_of);
  const day = brief.facts_as_of;
  if (day && day !== today) {
    return (
      <section className="card brief" aria-labelledby="morning-brief" data-tour="lending-morning-brief">
        <h2 id="morning-brief" className="card-title">{day === dayBefore(today) ? "Yesterday's brief" : `Brief of ${dayWords(day)}`}</h2>
        <p className="brief-quiet">This brief was for {dayWords(day)}, so it is not shown. The new one could not be loaded yet.</p>
        {onRenew && <button type="button" onClick={onRenew}>Load today&apos;s brief</button>}
      </section>
    );
  }
  return (
    <section className="card brief" aria-labelledby="morning-brief" data-tour="lending-morning-brief">
      <h2 id="morning-brief" className="card-title">{brief.label}</h2>
      {day && <p className="hint brief-day">{dayWords(day)}{time && `, ${time}`}</p>}
      {brief.summary && <p className="brief-quiet">{brief.summary}</p>}
      {brief.points.length > 0 && (
        <ol className="brief-points">
          {brief.points.map((p) => (
            <li key={p.code}>
              <p className="brief-what">{p.happening}</p>
              <p>{p.why}</p>
              <Action point={p} onRows={onRows} />
            </li>
          ))}
        </ol>
      )}
      {brief.note && <p className="hint">{brief.note}</p>}
    </section>
  );
}

/**
 * The card: loads the brief each time it opens, and again when the business's day changes. Nothing is drawn when the assistant is
 * off for the business (the server answers 204); a failed load is one quiet line and never breaks the page.
 */
export function MorningBriefCard({ onRows }: { onRows?: (rows: BriefRows) => void }) {
  const today = useBusinessDay();
  const query = useQuery({
    queryKey: morningBriefKey,
    queryFn: advisor.brief,
    staleTime: 60_000,
    // Yesterday's answer in hand: ask again until today's is here.
    refetchInterval: (q) => (q.state.data?.facts_as_of && q.state.data.facts_as_of !== businessToday() ? 60_000 : false),
  });
  const { refetch } = query;
  const old = !!query.data?.facts_as_of && query.data.facts_as_of !== today;
  useEffect(() => {
    if (old) void refetch();
  }, [old, today, refetch]);
  if (query.data) return <MorningBriefView brief={query.data} today={today} onRows={onRows} onRenew={() => void refetch()} />;
  if (query.isPending || query.isError) {
    return (
      <section className="card brief" aria-busy={query.isPending} aria-label="Your morning brief" data-tour="lending-morning-brief">
        <p className="hint">{query.isPending ? 'Loading your morning brief' : 'Your morning brief could not be loaded. Open the page again in a moment.'}</p>
      </section>
    );
  }
  return null;
}
