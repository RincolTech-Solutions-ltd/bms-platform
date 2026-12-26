import type { ReactElement, ReactNode } from 'react';
import { Amounts } from '../../components/Amounts';

// The key amount of a screen (issue #526, docs/ui-rules.md rule 8): its label small and muted above, the amount at the display
// size (40px on a phone to 56px) in tabular figures, and at most a few plain rows under it (the cash, mobile money and bank
// behind a total). Pass the value already formatted with money() or formatMinor, so the one formatter draws it. A screen has
// one. The look is .key-figure in src/app/ui/kit.css.
//
// `covers` is asked of every one (issue #1401): what the amount covers, `<Covers of={answer.covers} days={asOf(answer.as_of)} />` (areas/staff/covers.tsx), or
// 'one record' for the amount of the one loan, sale or form on screen, which the page already names.

export function KeyFigure({ label, covers, value, long = typeof value === 'string' && value.length > 15, note, tour, children }: { label: ReactNode; covers: ReactElement | 'one record'; value: ReactNode; /** The smaller size of a long amount; said by a figure that is a link, whose text is not seen here. */ long?: boolean; /** Issue #1502: the one grey line under the amount ("20 sales, 21 to 24 Dec"). */ note?: ReactNode; tour?: string; children?: ReactNode }) {
  return (
    <div className={long ? 'key-figure key-figure-long' : 'key-figure'} data-tour={tour}>
      <span className="key-figure-label">{label}</span>
      {covers !== 'one record' && covers}
      <strong className="key-figure-value">{value}</strong>
      {note && <span className="key-figure-note"><Amounts>{note}</Amounts></span>}
      {children && <dl className="key-figure-rows">{children}</dl>}
    </div>
  );
}

/** One row under the key figure: the label left, the amount right in tabular figures. */
export function KeyFigureRow({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <div className="key-figure-row">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
