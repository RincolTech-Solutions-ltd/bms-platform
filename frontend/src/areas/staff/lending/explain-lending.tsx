import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { lendingPerformance, performanceKeys, type LendingExplanation } from '../../../api/lending-performance';
import { BusyButton } from '../../../app/ui/BusyButton';
import { holdsReports } from '../reports/permissions';
import { showInsights } from '../insights/permissions';
import { useStaff } from '../context';
import { shortRange } from './performance-state';

// Explain this (issue #1256, ADR-199, FR-AIA-13): the lending counterpart of the shop's ExplainProfit (#1152). A tap asks the
// server for three to five plain sentences about the period against the one before it. The server works out every figure, the
// AI assistant only puts them in words (through the ADR-037 gate, figures only, never a borrower), and our code checks every
// number; when the assistant is off, has used its day, or wrote something that did not pass, the fixed wording of the same
// figures comes back instead, and the screen says which it is. The links under the words are ours, never the model's. Nothing
// is asked until the person taps: an answer may cost a call.

const REASON: Record<string, string> = {
  off: 'The AI assistant is off for your business, so these are the app\'s own words.',
  daily_cap: 'The AI assistant has used its allowance for today, so these are the app\'s own words.',
  refused: 'These are the app\'s own words.',
  unavailable: 'The AI assistant could not answer now, so these are the app\'s own words.',
};

/** Where an explanation came from, in one plain line. */
export function sourceWords(e: Pick<LendingExplanation, 'source' | 'reason'>): string {
  if (e.source === 'ai') return 'Written by the AI assistant from your own figures. Check anything important in the statement above.';
  return REASON[e.reason ?? ''] ?? 'These are the app\'s own words.';
}

export function ExplainLending({ from, to, branchIds }: { from: string; to: string; branchIds?: string[] }) {
  const { me } = useStaff();
  const [asked, setAsked] = useState(false);
  const explanation = useQuery({
    queryKey: performanceKeys.explain(from, to, branchIds),
    queryFn: () => lendingPerformance.explain(from, to, branchIds),
    enabled: asked,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const e = explanation.data;
  return (
    <section className="lp-explain" aria-labelledby="lp-explain-title" data-tour="lending-perf-explain">
      <h3 id="lp-explain-title" className="visually-hidden">Explain this period</h3>
      {!e && (
        <BusyButton type="button" className="btn-ghost" busy={asked && explanation.isFetching} onClick={() => setAsked(true)}>
          Explain this
        </BusyButton>
      )}
      {explanation.isError && <p role="alert" className="alert alert-danger">{(explanation.error as Error).message}</p>}
      {e && (
        <div className="lp-explain-body" role="status">
          <p className="hint">Compared with {shortRange(e.compared_from, e.compared_to)}</p>
          <ul className="lp-explain-lines">
            {e.sentences.map((s, i) => <li key={i}>{s}</li>)}
          </ul>
          <p className="hint">{sourceWords(e)}</p>
          <p className="lp-explain-links">
            {showInsights(me) && <Link to="/staff/insights">See collections and arrears</Link>}
            {holdsReports(me) && <Link to="/staff/reports">Run the lending reports</Link>}
          </p>
        </div>
      )}
    </section>
  );
}
