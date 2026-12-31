import type { ReactNode } from 'react';
import { Amounts } from '../../components/Amounts';

// The lines of one saved record (issue #1795, docs/ui-rules.md rule 53): a sale, a receipt, a purchase order, a supplier's invoice. From 720px
// and on paper a table with one column for each figure; on a phone the same rows, each in the shape a line has on Sell: the item on
// the first line with its total at the right, "2 x UGX 1,000" under it, then whatever else the record says of the line, each on a line of its
// own behind its name. Nothing is cut or pushed sideways. The look is `.line-table` in src/app/ui/tables.css.

export interface LineColumn<T> {
  head: string;
  /** What the cell is on a phone: the item, how many, the price of one, the total of the line, or more to say of it. */
  // A total has no name on a phone: it is what the quantity and the price under the item come to. A figure without those two is `more`.
  is: 'item' | 'qty' | 'price' | 'total' | 'more';
  cell: (line: T) => ReactNode;
  /** A figure, at the right of its column. A quantity, a price and a total always are. */
  num?: boolean;
  /** Said without the name of the column before it on a phone, where the words are clear alone. */
  bare?: boolean;
  /** This column's figure in the row that closes the table. */
  sum?: ReactNode;
}

export function LineTable<T>({ rows, keyOf, columns, foot, testId }: {
  rows: readonly T[];
  keyOf: (line: T, index: number) => string | number;
  columns: (LineColumn<T> | false)[];
  /** The words of the last row, before the first `sum`. */
  foot?: ReactNode;
  testId?: string;
}) {
  const shown = columns.filter((c) => c !== false);
  const num = (c: LineColumn<T>) => (c.num || ['qty', 'price', 'total'].includes(c.is) ? ' num' : '');
  const label = (c: LineColumn<T>) => (c.is === 'more' && !c.bare ? c.head : undefined);
  const first = shown.findIndex((c) => c.sum !== undefined);
  // The roles say what a phone's layout takes from a table in some browsers.
  return (
    <table className="line-table" role="table" data-testid={testId}>
      <thead role="rowgroup">
        <tr role="row">{shown.map((c) => <th key={c.head} role="columnheader" className={num(c).trim() || undefined}>{c.head}</th>)}</tr>
      </thead>
      <tbody role="rowgroup">
        {rows.map((r, i) => (
          <tr key={keyOf(r, i)} role="row">
            {shown.map((c) => <td key={c.head} role="cell" className={`lt-${c.is}${num(c)}`} data-label={label(c)}>{c.is === 'item' ? c.cell(r) : <Amounts>{c.cell(r)}</Amounts>}</td>)}
          </tr>
        ))}
      </tbody>
      {foot !== undefined && (
        <tfoot role="rowgroup">
          <tr className="row-total" role="row">
            <td className="lt-item" role="cell" colSpan={first < 0 ? shown.length : first}><strong>{foot}</strong></td>
            {first >= 0 && shown.slice(first).map((c) => <td key={c.head} role="cell" className={`lt-${c.is}${num(c)}`} data-label={label(c)}>{c.sum !== undefined && <strong><Amounts>{c.sum}</Amounts></strong>}</td>)}
          </tr>
        </tfoot>
      )}
    </table>
  );
}
