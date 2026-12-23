import type { ReactNode } from 'react';
import { Amounts } from '../../components/Amounts';

/** One figure and its label; a row of null is not drawn. */
export interface FigurePair {
  label: string;
  value: ReactNode;
  strong?: boolean;
}

/**
 * Figures as label and amount pairs, never a sentence (issue #1409, docs/ui-rules.md rule 56). A list has the label left and the
 * amount right, and an amount that does not fit goes under its label, whole. `columns` sets the pairs side by side, the label above
 * its amount, for the figures under a row's name. The look is .rt-figures and .figure-columns.
 */
export function Figures({ rows, columns = false, label }: { rows: (FigurePair | null | false | undefined)[]; columns?: boolean; label?: string }) {
  return (
    <dl className={columns ? 'figure-columns' : 'rt-figures'} aria-label={label}>
      {rows.map((r) => r && (
        <div key={r.label}>
          <dt>{r.label}</dt>
          <dd>{r.strong ? <strong><Amounts>{r.value}</Amounts></strong> : <Amounts>{r.value}</Amounts>}</dd>
        </div>
      ))}
    </dl>
  );
}
