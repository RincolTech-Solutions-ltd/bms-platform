import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { retailLeakage } from '../../../api/retail-leakage';
import { Loading } from '../../../components/states';
import { useOptionalStaff } from '../context';
import { LEAKAGE_READ, Row } from './leakage-card';
import { holds } from './permissions';
import { Problem } from './ui';

// Explain this (issue #1152, ADR-195): under the period's profit on Business evaluation. One tap asks the server, which sets
// the period's profit against the period of the same length just before it, in at most five plain sentences with the screen
// behind each. The server writes every sentence and no AI is asked (ADR-212). The screen works out no figure itself, and asks
// nothing until the button is tapped.
// A new period or shop puts the button back. For the owner and the holders of retail.profit.read only.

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
  return (
    <div data-tour="evaluation-explain">
      <h3>Why profit moved</h3>
      {explained.isPending && <Loading />}
      <Problem error={explained.error} />
      {data && (
        <ul className="why-causes" aria-label="Why profit moved">
          {(data.lines ?? []).map((l, i) => <Row key={`${l.kind}-${i}`} text={l.text} link={l.link} label="See the records" />)}
        </ul>
      )}
    </div>
  );
}
