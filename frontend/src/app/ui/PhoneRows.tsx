import type { ReactNode } from 'react';
import { Amounts } from '../../components/Amounts';

// The rows a wide table becomes on a phone (issue #1405, docs/ui-rules.md rule 53): one line per row, what it is on the left and
// its amount on the right, so nothing has to be pushed sideways. A row with more to say (what a payment is made of, an action on
// it) opens in place: a native details, so it works by keyboard and is announced as open or closed. Put it straight after the
// table's own .table-wrap with the class has-phone-rows: tables.css shows the rows under 720px on a screen, and the full table on
// a wider screen and on paper, printed from a phone too.

export interface PhoneRow {
  key: string | number;
  /** What the row is: a day, a movement, an item. */
  title: ReactNode;
  /** One muted line under the title. */
  note?: ReactNode;
  /** Already formatted with money(). */
  amount?: ReactNode;
  /** The line under the amount: Paid, Late, the balance after. */
  state?: ReactNode;
  /** The rest of the table's columns, label and figure, shown when the row is opened. */
  parts?: [label: string, value: ReactNode][];
  /** A button that belongs to the row, shown with its parts. */
  action?: ReactNode;
}

function Line({ row }: { row: PhoneRow }) {
  // The spaces are for the row's name as a screen reader says it; a grid draws no gap for them.
  return (
    <span className="phone-row-line">
      <span className="phone-row-title"><Amounts>{row.title}</Amounts></span>{' '}
      <span className="phone-row-amount"><Amounts>{row.amount}</Amounts></span>{' '}
      {row.note !== undefined && <span className="phone-row-note"><Amounts>{row.note}</Amounts></span>}{' '}
      {row.state !== undefined && <span className="phone-row-state"><Amounts>{row.state}</Amounts></span>}
    </span>
  );
}

export function PhoneRows({ label, rows, total }: { label: string; rows: PhoneRow[]; total?: PhoneRow }) {
  return (
    <ul className="phone-rows" aria-label={label}>
      {rows.map((r) => (
        <li key={r.key}>
          {r.parts || r.action ? (
            <details>
              <summary><Line row={r} /></summary>
              <dl className="phone-row-parts">
                {(r.parts ?? []).map(([name, value]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd><Amounts>{value}</Amounts></dd>
                  </div>
                ))}
              </dl>
              {r.action}
            </details>
          ) : (
            <Line row={r} />
          )}
        </li>
      ))}
      {total && <li className="phone-rows-total"><Line row={total} /></li>}
    </ul>
  );
}
