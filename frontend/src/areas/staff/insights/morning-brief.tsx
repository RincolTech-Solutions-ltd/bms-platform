import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { advisor, type BriefLink, type BriefPoint, type MorningBrief } from '../../../api/advisor';
import type { InsightsFilter } from '../../../api/insights';
import { businessZone } from '../../../api/retail';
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

/** The brief as it is drawn; apart from the query so it can be rendered with a fixed brief. */
export function MorningBriefView({ brief, onRows }: { brief: MorningBrief; onRows?: (rows: BriefRows) => void }) {
  const time = at(brief.as_of);
  return (
    <section className="card brief" aria-labelledby="morning-brief" data-tour="lending-morning-brief">
      <h2 id="morning-brief" className="card-title">{brief.label}</h2>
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
      {brief.note && <p className="hint">{time && `As of ${time}. `}{brief.note}</p>}
    </section>
  );
}

/**
 * The card: loads the brief each time it opens. Nothing is drawn when the assistant is off for the business (the server answers
 * 204); a failed load is one quiet line and never breaks the page.
 */
export function MorningBriefCard({ onRows }: { onRows?: (rows: BriefRows) => void }) {
  const query = useQuery({ queryKey: morningBriefKey, queryFn: advisor.brief, staleTime: 60_000 });
  if (query.data) return <MorningBriefView brief={query.data} onRows={onRows} />;
  if (query.isPending || query.isError) {
    return (
      <section className="card brief" aria-busy={query.isPending} aria-label="Your morning brief" data-tour="lending-morning-brief">
        <p className="hint">{query.isPending ? 'Loading your morning brief' : 'Your morning brief could not be loaded. Open the page again in a moment.'}</p>
      </section>
    );
  }
  return null;
}
