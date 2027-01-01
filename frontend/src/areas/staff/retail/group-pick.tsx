import { useState, type ReactNode } from 'react';
import { PickRows } from '../../../app/ui/PickMenu';

// Group by on a phone: one tap chooses what a report is grouped by first, and what is under it follows in the usual order. The last,
// quiet line opens the full grouping of a laptop (the order, a level taken out or put back), so nothing is lost on a phone.

/** "By year", "By how it was paid". */
export const byWords = (name: string): string => `By ${name === 'Paid by' ? 'how it was paid' : name.toLowerCase()}`;

/** The value of the page's own way of listing, never a level's name. */
const FIRST = 'first';
/** The value of the page's second way of listing (All sales' All items, issue #1616). */
const ALSO = 'also';

const TIME = ['year', 'month', 'day'];

/** True for a year under a month, or a month under a day: a longer time never stands under a shorter one. */
const coarser = (level: string, than: string) => TIME.includes(level) && TIME.includes(than) && TIME.indexOf(level) < TIME.indexOf(than);

/** The order a tap makes: the level chosen, then the others as usual. */
export function orderFrom<L extends string>(usual: readonly L[], first: L): L[] {
  return [first, ...usual.filter((l) => l !== first && !coarser(l, first))];
}

export function GroupPick<L extends string>({ chain, levels, usual, names, onPick, first, also, taken, children }: {
  chain: readonly L[];
  /** The levels offered, and those the usual order has. */
  levels: readonly L[];
  usual: readonly L[];
  names: Record<string, string>;
  onPick: (next: L[]) => void;
  /** The page's own way of listing, above the levels (All sales' Day by day, issue #1509); `on` while it is the one shown. */
  first?: { label: string; on: boolean; onPick: () => void };
  /** A second way of listing of the page's own, right under the first (All sales' All items, issue #1616). */
  also?: { label: string; on: boolean; onPick: () => void };
  /** Words already offered higher in the same sheet (issue #1873: the view's By shop or By day): the level of those words is not offered
      again as a pick, only under More choices, so no choice is shown twice. */
  taken?: string;
  /** The full grouping, behind More choices. */
  children: ReactNode;
}) {
  const [full, setFull] = useState(false);
  const word = (l: L) => (names[l] ?? l).toLowerCase();
  if (full) return <div className="rt-groupby">{children}</div>;
  return (
    <>
      <PickRows<string>
        picks={[...(first ? [{ value: FIRST, label: first.label }] : []), ...(also ? [{ value: ALSO, label: also.label }] : []), ...levels.map((l) => ({ value: l, label: byWords(names[l] ?? l) })).filter((p) => p.label !== taken)]}
        value={first?.on ? FIRST : also?.on ? ALSO : chain[0]}
        onPick={(l) => {
          if (l === FIRST) return first?.onPick();
          if (l === ALSO) return also?.onPick();
          // The order this person made is kept while its first level is the one taken again.
          onPick((first?.on || also?.on) && l === chain[0] ? [...chain] : orderFrom(usual, l as L));
        }}
      />
      <button type="button" className="pick-row pick-more" onClick={() => setFull(true)}>
        <span>
          <span>More choices</span> <span className="hint">Now by {chain.map(word).join(', then ')}</span>
        </span>
      </button>
    </>
  );
}
