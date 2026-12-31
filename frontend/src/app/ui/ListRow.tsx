import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { Amounts } from '../../components/Amounts';
import { icons } from '../../components/icons';

// One row style for every list of items, sales and people (#520, docs/ui-rules.md): the title, one muted line under it and
// the amount on the right in tabular figures, with a chevron when the row opens something. The whole row is the target: a
// link with `to`, a button with `onClick`, plain text otherwise. Rows sit in a RowList, and a list sits in a Card, the one
// surface: a white panel with a hairline edge, no stripe and no glow. The look is .ui-card, .row-list and .list-row in
// src/app/ui/kit.css.

export function Card({ title, action, children }: { title?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="ui-card">
      {(title || action) && (
        <header className="ui-card-head">
          {title && <h2 className="ui-card-title">{title}</h2>}
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

export function RowList({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <ul className="row-list" aria-label={label}>
      {children}
    </ul>
  );
}

export function ListRow({ title, meta, figures, amount, tag, tone, to, search, hash, onClick, chevron = to !== undefined || onClick !== undefined, tour }: {
  title: ReactNode;
  /** The one muted line: a date and a buyer, a stock count, a role. */
  meta?: ReactNode;
  /** Issue #1795: what the amount is made of, one on each line under the row, its name at the left and its amount at the right. */
  figures?: [name: string, amount: ReactNode][];
  /** Already formatted with money(), so the one formatter draws it. */
  amount?: ReactNode;
  /** Issue #1502: the small line under the amount (Cash, 12 days late). */
  tag?: ReactNode;
  /** `warning` draws the tag as a badge, where the person must act; `danger` draws the title in red, a row that takes something away. */
  tone?: 'warning' | 'danger';
  to?: string;
  /** Issue #1080: the search of the page `to` opens (Items with packs=yes). */
  search?: Record<string, string>;
  /** Issue #1241: the section of the page `to` opens (Business set-up's #your-data). */
  hash?: string;
  onClick?: () => void;
  /** Shown by default when the row opens something. */
  chevron?: boolean;
  /** The spotlight tour anchor of a row that is itself a step's target (a hub page's list, as a tile's own `tour`). */
  tour?: string;
}) {
  // The spaces between the parts are for the row's name as a screen reader says it ("Gayaza 3 sales UGX 9,000", not run
  // together, issue #1062); a flex row draws no gap for them.
  const body = (
    <>
      <span className="list-row-text">
        <span className={tone === 'danger' ? 'list-row-title list-row-danger' : 'list-row-title'}><Amounts>{title}</Amounts></span>
        {meta && <>{' '}<span className="list-row-meta"><Amounts>{meta}</Amounts></span></>}
      </span>
      {tag !== undefined ? (
        <>{' '}<span className="list-row-end">
          {amount !== undefined && <span className="list-row-amount">{amount}</span>}{' '}
          <span className={tone === 'warning' ? 'badge badge-warning' : 'list-row-tag'}>{tag}</span>
        </span></>
      ) : amount !== undefined && <>{' '}<span className="list-row-amount">{amount}</span></>}
      {figures && (
        <span className="list-row-figures">
          {figures.map(([name, value]) => <span key={name}>{' '}<span>{name}</span>{' '}<span className="num"><Amounts>{value}</Amounts></span></span>)}
        </span>
      )}
      {chevron && <span className="list-row-chevron">{icons.chevron}</span>}
    </>
  );
  return (
    <li>
      {to !== undefined ? (
        <Link className="list-row" to={to as never} search={search as never} hash={hash} data-tour={tour}>
          {body}
        </Link>
      ) : onClick ? (
        <button type="button" className="list-row" onClick={onClick} data-tour={tour}>
          {body}
        </button>
      ) : (
        <div className="list-row" data-tour={tour}>{body}</div>
      )}
    </li>
  );
}

/**
 * The chevron of a link to another screen drawn as a row (issue #526): a related screen is a row or a tile with this chevron,
 * never an underlined word. Put it last inside a Link with the class link-row; the look is .link-row in src/app/ui/kit.css.
 */
export function RowChevron() {
  return <span className="list-row-chevron" aria-hidden="true">{icons.chevron}</span>;
}
