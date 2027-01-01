import type { ReactNode } from 'react';
import { Amounts } from '../../components/Amounts';
import { useIsPhone } from '../../components/side-menu';

// The rows a wide table becomes on a phone (issue #1405, docs/ui-rules.md rule 53): one line per row, what it is on the left and
// its amount on the right, so nothing has to be pushed sideways. A row with more to say (what a payment is made of, an action on
// it) opens in place: a native details, so it works by keyboard and is announced as open or closed. Put it beside the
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
  /** What a person must see or answer without opening the row: a tick, a warning, a button (issue #1810). */
  below?: ReactNode;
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
          {r.below && <div className="phone-row-below">{r.below}</div>}
        </li>
      ))}
      {total && <li className="phone-rows-total"><Line row={total} /></li>}
    </ul>
  );
}

/**
 * A wide table that is rows on a phone (issue #1810): the table as it is, and on a phone its rows straight before it, so what is looked up by
 * its words (a help video, a search in the page) finds the rows in sight first and not the table kept for paper. Give every figure of
 * the table to the rows, in the line or among the parts; wide-reports.dom.test.tsx holds each report to that. `heads` says what
 * the name at the left and the amount at the right are, where the title over the table does not.
 */
export function WideTable({ label, heads, rows, total, drawn, named = false, children }: {
  label: string;
  heads?: [left: string, right: string];
  rows: PhoneRow[];
  total?: PhoneRow;
  /** The rows already in their groups, for a list under headings that open; in place of `rows`. */
  drawn?: ReactNode;
  /** The table's box is a region with this label. */
  named?: boolean;
  /** The table itself. */
  children: ReactNode;
}) {
  const phone = useIsPhone();
  return (
    <>
      {phone && (
        <div className="phone-rows-box">
          {drawn ?? (
            <>
              {heads && <p className="phone-rows-heads"><span>{heads[0]}</span> <span>{heads[1]}</span></p>}
              <PhoneRows label={label} rows={rows} total={total} />
            </>
          )}
        </div>
      )}
      <div className="table-wrap has-phone-rows" tabIndex={0} role={named ? 'region' : undefined} aria-label={named ? label : undefined}>{children}</div>
    </>
  );
}
