import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Sale } from '../../../api/retail';
import { Hint } from '../../../app/ui/Hint';
import { salesWord } from './sales-grouped-state';
import type { ReportView } from './shop-rail';
import { Money, money } from './ui';

// Group by amount on All sales (issue #983), in the shape of the owner's old app: the sales under an opened group of the chain are
// grouped by the value of one figure per sale, the sale amount in the cash view and the profit in the profit view (issue #975).
// Every distinct value is a header with its count and total, smallest first, and the sales under it are the list's own cards.
// It works only on the sales the list already loaded, with the figures the server sent on each sale: nothing is asked for and
// nothing is calculated but a count and a sum. The headers have the look of the chain's groups (.rt-group in retail.css).

/** Up to this many distinct amounts every group starts open; above it every group starts closed, so a long list stays quick. */
export const AMOUNTS_OPEN_UP_TO = 12;

/** The key of the group of sales with no profit figure (the profit view only). */
export const NO_FIGURE = 'none';

export interface AmountGroup {
  key: string;
  /** The amount every sale of the group has; undefined for the sales with no profit figure. */
  minor: number | undefined;
  sales: Sale[];
  /** The sales that count: a deleted (voided) sale is listed in its group but not counted. */
  count: number;
  totalMinor: number;
  deleted: number;
}

/** The figure a sale is grouped by: what it was sold for (cash) or the profit the server sent on it (profit), if any. */
export const amountOf = (sale: Sale, view: ReportView): number | undefined => (view === 'cash' ? (sale.total_minor ?? 0) : sale.profit_minor);

/** The sales in groups by amount, smallest first, the sales with no profit figure last; each group keeps the order the sales came in. */
export function amountGroups(sales: Sale[], view: ReportView): AmountGroup[] {
  const found = new Map<string, AmountGroup>();
  for (const sale of sales) {
    const minor = amountOf(sale, view);
    const key = minor === undefined ? NO_FIGURE : String(minor);
    const group = found.get(key) ?? { key, minor, sales: [], count: 0, totalMinor: 0, deleted: 0 };
    group.sales.push(sale);
    if (sale.status === 'voided') group.deleted += 1;
    else {
      group.count += 1;
      group.totalMinor += minor ?? 0;
    }
    found.set(key, group);
  }
  return [...found.values()].sort((a, b) => (a.minor === undefined ? 1 : b.minor === undefined ? -1 : a.minor - b.minor));
}

/** A group's title: the amount as "UGX 10,000", a loss in words ("Loss UGX 500", never a minus sign), or no profit figure. */
export const amountTitle = (g: Pick<AmountGroup, 'minor'>) => (g.minor === undefined ? 'No profit figure' : g.minor < 0 ? `Loss ${money(-g.minor)}` : money(g.minor));

/** The words before a group's total: a loss is said, not signed (review of #985). */
const totalWords = (minor: number) => (minor < 0 ? 'Total loss' : 'Total');

/** What a group's header says under its title: how many sales count, and the deleted ones that do not. */
export const amountMeta = (g: Pick<AmountGroup, 'count' | 'deleted'>) => `${salesWord(g.count)}${g.deleted > 0 ? `, ${g.deleted} deleted, not counted` : ''}`;

/** Whether the groups start open: only while there are few enough distinct amounts. */
export const amountsStartOpen = (groups: number) => groups <= AMOUNTS_OPEN_UP_TO;

/**
 * The loaded sales grouped by amount. Whether the groups start open is decided once, when the sales first come, and held while
 * Show more adds sales, so no group opens or closes under the person's thumb; Expand all and Collapse all change every group.
 * A closed group draws no rows, so many distinct amounts cost one header each.
 */
export function AmountGroups({ items, view, more = false, pending = false, renderSales }: {
  items: Sale[];
  view: ReportView;
  /** The sales shown are still the previous answer (a kept placeholder): whether groups start open is not decided from them. */
  pending?: boolean;
  /** More sales can be loaded: the groups hold only the sales loaded so far. */
  more?: boolean;
  renderSales: (sales: Sale[]) => ReactNode;
}) {
  const base = useId();
  const groups = useMemo(() => amountGroups(items, view), [items, view]);
  const start = useRef<boolean | null>(null);
  if (start.current === null && groups.length > 0 && !pending) start.current = amountsStartOpen(groups.length);
  const [all, setAll] = useState<boolean | null>(null);
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const isOpen = (key: string) => opened[key] ?? all ?? start.current ?? amountsStartOpen(groups.length);
  const openCount = groups.filter((g) => isOpen(g.key)).length;
  const choose = (open: boolean) => {
    setAll(open);
    setOpened({});
  };
  return (
    <div className="rt-amounts">
      {groups.length > 1 && (
        <div className="rt-amounts-controls">
          <button type="button" disabled={openCount === groups.length} onClick={() => choose(true)}>Expand all</button>
          <button type="button" disabled={openCount === 0} onClick={() => choose(false)}>Collapse all</button>
        </div>
      )}
      {more && <Hint>Grouped within the sales loaded so far. Show more loads the rest.</Hint>}
      <ul className="rt-group-list">
        {groups.map((g) => {
          const open = isOpen(g.key);
          // From the amount, not the place: a smaller amount loaded by Show more does not move the others' ids.
          const id = `${base}-${g.key}`;
          return (
            <li key={g.key} className="rt-group rt-amount-group">
              {/* No aria-label: the visible words are the name, so the total and the count are read too. */}
              <button type="button" className="rt-group-head" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpened({ ...opened, [g.key]: !open })}>
                <span className="rt-group-title">{amountTitle(g)}</span>{' '}
                {/* The sales with no profit figure have no total to show, never UGX 0 read as a figure. */}
                {g.minor !== undefined && <><span className="rt-group-total">{totalWords(g.totalMinor)} <Money minor={Math.abs(g.totalMinor)} /></span>{' '}</>}
                <span className="rt-group-meta">{amountMeta(g)}</span>
              </button>
              {open && <div className="rt-group-body" id={id}>{renderSales(g.sales)}</div>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The Group by amount choice on All sales: a 48px choice row (forms.css), one hint line when it is on. */
export function AmountSwitch({ on, view, onChange }: { on: boolean; view: ReportView; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="rt-amount-switch">
        <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
        Group by amount
      </label>
      {on && <Hint>The sales under each group are grouped by {view === 'profit' ? 'their profit' : 'their sale amount'}, smallest first.</Hint>}
    </>
  );
}
