import { useState } from 'react';
import { Sheet } from '../../../app/ui/Sheet';
import { icons } from '../../../components/icons';
import { useIsPhone } from '../../../components/side-menu';
import { GroupPick, byWords } from './group-pick';
import { LEVEL_NAMES, addLevel, dropLevel, droppedLevels, moveLevel, type ChainLevel } from './sales-chain-state';

// The "Group by" control of All sales and Credit sales (issue #341): the levels the list is grouped by, in order. A
// person moves a level up or down, takes it out, or puts it back; the choice is kept for them by the screen. Buttons
// rather than dragging, so it works with a thumb on a phone and with a keyboard.

export function GroupBy<L extends string = ChainLevel>({ chain, levels, usual: usualOrder = levels, onChange, names = LEVEL_NAMES as Record<string, string>, tour = 'sales-group-by', first, also, icon = false }: {
  chain: L[];
  /** The levels this person may use, in the usual order. */
  levels: readonly L[];
  /** The usual order, when some levels are only added by choice (Paid by, issue #970); every level otherwise. */
  usual?: readonly L[];
  onChange: (next: L[]) => void;
  /** The words for each level; the sales levels unless the screen has its own (the Controls page). */
  names?: Record<string, string>;
  tour?: string;
  /** The page's own way of listing, the first choice of the sheet (All sales' Day by day, issue #1509): one button on every width. */
  first?: { label: string; on: boolean; onPick: () => void };
  /** Issue #1861: one small icon button, where the page shows nothing but the level. */
  icon?: boolean;
  /** A second way of listing of the page's own, under the first (All sales' All items, issue #1616). */
  also?: { label: string; on: boolean; onPick: () => void };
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
  // One tap chooses, and the full order is behind More choices (issue #1444): on a phone, and everywhere on a page with a way of its own.
  if (phone || first || also || icon) {
    const by = chain.map((l) => (names[l] ?? l).toLowerCase());
    const order = by.slice(0, 2).join(', then ');
    const now = first ? (first.on ? first.label : also?.on ? also.label : byWords(names[chain[0] ?? ''] ?? '')) : also?.on ? also.label : `Group by ${order}`;
    // Issue #1873: behind Filter the button names what it holds, as the one with a way of the page's own did.
    const said = `Group by: ${first || also?.on ? now : order}`;
    return (
      <>
        {icon ? (
          <button type="button" className="btn-ghost report-tool" aria-haspopup="dialog" aria-label={first ? `Group by: ${now}` : now} title="Group by" data-tour={tour} onClick={() => setOpen(true)}>
            {icons.groupBy}
          </button>
        ) : (
          <button type="button" className="btn-ghost pick-menu" aria-haspopup="dialog" aria-label={said} data-tour={tour} onClick={() => setOpen(true)}>
            <span>{now}</span>
            {icons.chevron}
          </button>
        )}
        <Sheet open={open} onClose={() => setOpen(false)} title="Group by">
          <GroupPick
            chain={chain} levels={levels} usual={usualOrder} names={names} onPick={(next) => { setOpen(false); onChange(next); }}
            first={first && { ...first, onPick: () => { setOpen(false); first.onPick(); } }}
            also={also && { ...also, onPick: () => { setOpen(false); also.onPick(); } }}
          >{full}</GroupPick>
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
