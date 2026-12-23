import { useState } from 'react';
import { Sheet } from '../../../app/ui/Sheet';
import { icons } from '../../../components/icons';
import { useIsPhone } from '../../../components/side-menu';
import { GroupPick } from './group-pick';
import { LEVEL_NAMES, addLevel, dropLevel, droppedLevels, moveLevel, type ChainLevel } from './sales-chain-state';

// The "Group by" control of All sales and Credit sales (issue #341): the levels the list is grouped by, in order. A
// person moves a level up or down, takes it out, or puts it back; the choice is kept for them by the screen. Buttons
// rather than dragging, so it works with a thumb on a phone and with a keyboard.

export function GroupBy<L extends string = ChainLevel>({ chain, levels, usual: usualOrder = levels, onChange, names = LEVEL_NAMES as Record<string, string>, tour = 'sales-group-by', small = false }: {
  chain: L[];
  /** The levels this person may use, in the usual order. */
  levels: readonly L[];
  /** The usual order, when some levels are only added by choice (Paid by, issue #970); every level otherwise. */
  usual?: readonly L[];
  onChange: (next: L[]) => void;
  /** The words for each level; the sales levels unless the screen has its own (the Controls page). */
  names?: Record<string, string>;
  tour?: string;
  /** On a phone the icon alone, where the row holds more than this (All sales, issue #1410). */
  small?: boolean;
}) {
  const phone = useIsPhone();
  const [open, setOpen] = useState(false);
  const out = droppedLevels(chain, levels);
  const usual = chain.length === usualOrder.length && chain.every((l, i) => l === usualOrder[i]);
  const full = (
    <>
      <ol className="rt-groupby-list">
        {chain.map((level, i) => (
          <li key={level}>
            <span className="rt-groupby-name">{names[level]}</span>
            <button type="button" aria-label={`Move ${names[level]} up`} disabled={i === 0} onClick={() => onChange(moveLevel(chain, level, -1))}>Up</button>
            <button type="button" aria-label={`Move ${names[level]} down`} disabled={i === chain.length - 1} onClick={() => onChange(moveLevel(chain, level, 1))}>Down</button>
            <button type="button" aria-label={`Remove ${names[level]}`} disabled={chain.length === 1} onClick={() => onChange(dropLevel(chain, level))}>Remove</button>
          </li>
        ))}
      </ol>
      {out.length > 0 && (
        <p className="rt-groupby-add">
          Not used:{' '}
          {out.map((level) => (
            <button key={level} type="button" aria-label={`Add ${names[level]}`} onClick={() => onChange(addLevel(chain, level, levels))}>{names[level]}</button>
          ))}
        </p>
      )}
      {!usual && <button type="button" onClick={() => onChange([...usualOrder])}>Use the usual order</button>}
    </>
  );
  // On a phone one tap chooses, and the full order is behind More choices (issue #1444).
  if (phone) {
    const now = `Group by ${chain.map((l) => (names[l] ?? l).toLowerCase()).slice(0, 2).join(', then ')}`;
    return (
      <>
        {small ? (
          <button type="button" className="btn-ghost report-tool" aria-haspopup="dialog" aria-label={now} title="Group by" data-tour={tour} onClick={() => setOpen(true)}>
            {icons.groupBy}
          </button>
        ) : <button type="button" className="btn-ghost pick-menu" aria-haspopup="dialog" data-tour={tour} onClick={() => setOpen(true)}>
          <span>{now}</span>
          {icons.chevron}
        </button>}
        <Sheet open={open} onClose={() => setOpen(false)} title="Group by">
          <GroupPick chain={chain} levels={levels} usual={usualOrder} names={names} onPick={(next) => { setOpen(false); onChange(next); }}>{full}</GroupPick>
        </Sheet>
      </>
    );
  }
  return (
    <details className="rt-groupby" data-tour={tour}>
      <summary>
        <strong>Group by</strong>{' '}
        <span className="rt-groupby-now">{chain.map((l) => names[l]).join(', ')}</span>
      </summary>
      {full}
    </details>
  );
}
