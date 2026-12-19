import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { retailLeakage } from '../../../api/retail-leakage';
import { useOptionalStaff } from '../context';
import { LEAKAGE_READ, Row } from './leakage-card';
import { holds } from './permissions';
import { Problem } from './ui';

// Explain this (issue #1152, ADR-195): under the period's profit on Business evaluation. One tap asks the server, which sets
// the period's profit against the period of the same length just before it, in at most five plain sentences with the screen
// behind each. With the AI assistant on they are its checked words, else the fixed sentences our code wrote. The screen works
// out no figure itself, and asks nothing until the button is tapped, so no AI call is spent on a page that is only opened.
// A new period or shop puts the button back. For the owner and the holders of retail.profit.read only.

/** Why the fixed sentences show while the assistant is on: one line, never an error. */
const STATUS: Record<string, string> = {
  daily_cap: 'The AI assistant has used its allowance for today, so these are the plain figures.',
  refused: 'The AI assistant could not take this one, so these are the plain figures.',
  unavailable: 'The AI assistant did not answer in time, so these are the plain figures.',
};

export function ExplainProfit({ from, to, branchId }: { from: string; to: string; branchId?: string }) {
  const me = useOptionalStaff()?.me;
  const allowed = !!me && holds(me, LEAKAGE_READ);
  const asking = `${branchId ?? 'all'}|${from}|${to}`;
  const [askedFor, setAskedFor] = useState<string | null>(null);
  const asked = askedFor === asking;
  const explained = useQuery({
    queryKey: ['retail', 'profit-explain', branchId ?? 'all', from, to],
    queryFn: () => retailLeakage.explainProfit({ from, to, branchId }),
    enabled: allowed && asked,
    retry: false,
    staleTime: 5 * 60_000,
  });
  if (!allowed) return null;
  if (!asked) {
    return (
      <div className="rt-row" data-tour="evaluation-explain">
        <button type="button" className="btn" onClick={() => setAskedFor(asking)}>Explain this</button>
      </div>
    );
  }
  const data = explained.data;
  const note = data?.source === 'ai'
    ? 'Written by the AI assistant from your own figures; check them before acting.'
    : (STATUS[data?.status ?? ''] ?? null);
  return (
    <div data-tour="evaluation-explain">
      <h3>Why profit moved</h3>
      {explained.isPending && <p className="loading">Loading</p>}
      <Problem error={explained.error} />
      {data && (
        <>
          <ul className="why-causes" aria-label="Why profit moved">
            {(data.lines ?? []).map((l, i) => <Row key={`${l.kind}-${i}`} text={l.text} link={l.link} label="See the records" />)}
          </ul>
          {note && <p className="hint">{note}</p>}
        </>
      )}
    </div>
  );
}
