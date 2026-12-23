import { Folded } from '../../../app/ui/Folded';
import { PickRows } from '../../../app/ui/PickMenu';

// Group by on a phone: one tap chooses what a report is grouped by first, and what is under it follows in the usual order. "Then by"
// is offered only where the report has a second level. A laptop keeps the full Group by, and an order made there stays until a tap here.

const TIME = ['year', 'month', 'day'];

/** True for a year under a month, or a month under a day: a longer time never stands under a shorter one. */
const coarser = (level: string, than: string) => TIME.includes(level) && TIME.includes(than) && TIME.indexOf(level) < TIME.indexOf(than);

/** The order a tap makes: the level chosen, the one after it when that was chosen too, then the others as usual. */
export function orderFrom<L extends string>(usual: readonly L[], ...chosen: L[]): L[] {
  return [...chosen, ...usual.filter((l) => !chosen.includes(l) && !chosen.some((c) => coarser(l, c)))];
}

export function GroupPick<L extends string>({ chain, levels, usual, names, onPick }: {
  chain: readonly L[];
  /** The levels offered, and those the usual order has. */
  levels: readonly L[];
  usual: readonly L[];
  names: Record<string, string>;
  onPick: (next: L[]) => void;
}) {
  const word = (l: L) => (names[l] ?? l).toLowerCase();
  const picks = (of: readonly L[], by: string) => of.map((l) => ({ value: l, label: `${by} ${word(l)}` }));
  const [first, second] = chain;
  const under = levels.filter((l) => first !== undefined && l !== first && !coarser(l, first));
  return (
    <>
      <PickRows picks={picks(levels, 'By')} value={first} onPick={(l) => onPick(orderFrom(usual, l))} />
      {first !== undefined && second !== undefined && under.length > 1 && (
        <Folded on label={`Then by ${word(second)}`}>
          <PickRows picks={picks(under, 'Then by')} value={second} onPick={(l) => onPick(orderFrom(usual, first, l))} />
        </Folded>
      )}
    </>
  );
}
