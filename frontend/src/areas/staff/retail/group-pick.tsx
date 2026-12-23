import { useState, type ReactNode } from 'react';
import { PickRows } from '../../../app/ui/PickMenu';

// Group by on a phone: one tap chooses what a report is grouped by first, and what is under it follows in the usual order. The last,
// quiet line opens the full grouping of a laptop (the order, a level taken out or put back), so nothing is lost on a phone.

const TIME = ['year', 'month', 'day'];

/** True for a year under a month, or a month under a day: a longer time never stands under a shorter one. */
const coarser = (level: string, than: string) => TIME.includes(level) && TIME.includes(than) && TIME.indexOf(level) < TIME.indexOf(than);

/** The order a tap makes: the level chosen, then the others as usual. */
export function orderFrom<L extends string>(usual: readonly L[], first: L): L[] {
  return [first, ...usual.filter((l) => l !== first && !coarser(l, first))];
}

export function GroupPick<L extends string>({ chain, levels, usual, names, onPick, children }: {
  chain: readonly L[];
  /** The levels offered, and those the usual order has. */
  levels: readonly L[];
  usual: readonly L[];
  names: Record<string, string>;
  onPick: (next: L[]) => void;
  /** The full grouping, behind More choices. */
  children: ReactNode;
}) {
  const [full, setFull] = useState(false);
  const word = (l: L) => (names[l] ?? l).toLowerCase();
  if (full) return <div className="rt-groupby">{children}</div>;
  return (
    <>
      <PickRows picks={levels.map((l) => ({ value: l, label: `By ${word(l)}` }))} value={chain[0]} onPick={(l) => onPick(orderFrom(usual, l))} />
      <button type="button" className="pick-row pick-more" onClick={() => setFull(true)}>
        <span>
          <span>More choices</span> <span className="hint">Now by {chain.map(word).join(', then ')}</span>
        </span>
      </button>
    </>
  );
}
