import { useEffect, useRef } from 'react';
import { businessToday, daysBefore } from '../../../api/retail';
import { matchesSearch } from '../../../app/ui/useLiveSearch';
import { periodTitle } from './sales-grouped-state';

// The one drill-down shared by Sales, Savings, Expenses and Purchases (issue #1019): the owner's complaint was that the
// grouped lists put every year and month on the page at once, open or not. AppSheet's own flow shows one level at a time,
// an All row first, a breadcrumb that can be tapped back to, and remembers where a person left off. ListChain
// (list-chain.tsx, Savings, Expenses, Purchases, Stock, Usage) and SalesChain (sales-chain.tsx, Sales) each still fetch and
// draw their own kind of group (their figures and rows differ too much to share one component for that), but both are
// built from these same pieces: the breadcrumb with its back arrow and Start again, the browser and phone Back wiring, the
// All row's key, the per-level search and the Today and Yesterday shortcuts. This is "one shared component for the
// drill-down" in the sense the issue asks for: the one screen behaviour, not a second copy of it.

/** The open groups, a path from the root down, each key built by pathOf/pathKey as `${parent}/${level}:${key}`. */
export type DrillOpen = ReadonlyMap<string, string>;

/** The key of the All row at a level: never a real group's id, so it can never collide with one. */
export const ALL_KEY = '\u0000all';

/** The key of the one group open under `parent` at `level`, if any; there is at most one, since once a level has an open
 * child its own row list stops being drawn (nothing else there can be tapped to open a second one). */
export function openChildKey(open: DrillOpen, parent: string, level: string): string | undefined {
  const prefix = `${parent}/${level}:`;
  for (const key of open.keys()) if (key.startsWith(prefix)) return key.slice(prefix.length);
  return undefined;
}

/** The deepest group open: the last one inserted, since a path is always built one level under the one before it. */
export function deepestKey(open: DrillOpen): string | undefined {
  return [...open.keys()].at(-1);
}

/** How many levels deep the open path reaches: 0 at the top (the first screen), one more for every level chosen. */
export const depthOf = (open: DrillOpen): number => open.size;

const levelOf = (key: string) => key.split(':')[0] ?? '';

/** The levels an open path names, from the root down (not what was chosen at each, just which level it was). */
function pathLevels(open: DrillOpen): string[] {
  const last = deepestKey(open);
  return last ? last.split('/').slice(1).map(levelOf) : [];
}

/** True when a remembered path's levels are exactly a prefix of the chain in use now; a changed Group by order, or a
 * level taken out of it, discards an old remembered path rather than show it somewhere that no longer matches. */
export function pathFollowsChain<L extends string>(open: DrillOpen, chain: readonly L[]): boolean {
  const levels = pathLevels(open);
  return levels.length > 0 && levels.length <= chain.length && levels.every((level, i) => level === chain[i]);
}

const drillStoreKey = (user: string, list: string) => `bms.drillPath.${list}.${user}`;

/**
 * The drilled-down place this person left a list at (issue #1019): a refresh or reopening returns to it, so long as it
 * still matches the chain in use (CashList's own "open the newest on arrival" start wins instead where the list offers
 * one, since that already answers "where the app restores place"); otherwise the person starts at the top, the years.
 */
export function readDrillPath<L extends string>(user: string, list: string, chain: readonly L[]): Map<string, string> {
  try {
    const raw = localStorage.getItem(drillStoreKey(user, list));
    if (!raw) return new Map();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Map();
    const open = new Map<string, string>();
    for (const entry of parsed) {
      if (Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && typeof entry[1] === 'string') open.set(entry[0], entry[1]);
    }
    return pathFollowsChain(open, chain) ? open : new Map();
  } catch {
    return new Map();
  }
}

export function writeDrillPath(user: string, list: string, open: DrillOpen): void {
  try {
    if (open.size === 0) {
      localStorage.removeItem(drillStoreKey(user, list));
      return;
    }
    localStorage.setItem(drillStoreKey(user, list), JSON.stringify([...open.entries()]));
  } catch {
    // A private window or blocked storage: the place lasts until the page is left.
  }
}

export function clearDrillPath(user: string, list: string): void {
  try {
    localStorage.removeItem(drillStoreKey(user, list));
  } catch {
    // Ditto.
  }
}

/** Popstate replies caused by our own history.back() calls below, so the real Back press is never confused with them (the
 * same counting pattern as the item picker's full height screen, ItemCombobox.tsx). */
let drillBacksPending = 0;
let drillOwnBack = false;
let drillBacksExpire: ReturnType<typeof setTimeout> | undefined;
/** True for the one depth change a real Back (the phone's or the browser's) is making right now: history already took
 * that step itself, so the effect below must not also take a catch-up step for it. */
let drillRealPop = false;
if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => {
    drillOwnBack = drillBacksPending > 0;
    if (drillOwnBack) drillBacksPending--;
  });
}

/**
 * Keeps the phone and browser history in step with how deep the drill-down is (issue #1019): going one level deeper
 * pushes one history step, so the phone's own Back and the screen's own back arrow both go up exactly one level. A step
 * taken in place instead (a breadcrumb jumped back several levels at once, or Start again) takes the same number of
 * steps off the browser history too, so it never falls out of step; a real Back already took its own step by itself,
 * so it is never read as needing a second one on top of it.
 */
export function useDrillHistory(depth: number, onBack: () => void): void {
  // Starts at 0, never at the depth handed in on the first render: a view already opened several levels deep on
  // arrival (the cash book's own startOpen, or a remembered path) pushed none of those levels yet, so the very first
  // effect run below pushes all of them at once, the same as if each had been clicked open in turn. Without this, a
  // real phone Back press on such a screen had nothing of this screen's own to go back through and left it entirely
  // (issue #1019 review); with it, the same press goes up exactly one level, as everywhere else.
  const last = useRef(0);
  // How many steps this screen has pushed of its own since it mounted, so collapsing back past where it started
  // (several breadcrumb levels at once, Start again) never calls back() more times than that, or it leaves the page
  // entirely once there is nothing further of this screen's own left to return through (issue #1019 review, the All
  // records crumb once took the whole phone out of the app this way).
  const pushed = useRef(0);
  useEffect(() => {
    const delta = depth - last.current;
    if (delta > 0) {
      for (let i = 0; i < delta; i++) window.history.pushState({ drill: true }, '');
      pushed.current += delta;
    } else if (delta < 0) {
      if (drillRealPop) {
        pushed.current = Math.max(0, pushed.current - 1);
      } else {
        const backs = Math.min(-delta, pushed.current);
        pushed.current -= backs;
        if (backs > 0) {
          drillBacksPending += backs;
          clearTimeout(drillBacksExpire);
          drillBacksExpire = setTimeout(() => { drillBacksPending = 0; }, 250);
          for (let i = 0; i < backs; i++) window.history.back();
        }
      }
    }
    drillRealPop = false;
    last.current = depth;
  }, [depth]);
  // Every render, as useHashSection.ts does for the same reason: onBack must always be the latest closure.
  useEffect(() => {
    const onPop = () => {
      if (drillOwnBack) return;
      drillRealPop = true;
      onBack();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  });
}

export interface Crumb { key: string; label: string }

/**
 * Where a person is (for example "2026 > June > 12"), each part tappable to jump back to it, with the screen's own back
 * arrow going up exactly one level and Start again (once a remembered path put the person somewhere other than the top)
 * dropping back to the years. Reuses the exact markup and class of the breadcrumb the sales and grouped lists already
 * drew (rt-group-trail), so no new styling is needed and the existing tests of it still find the same crumbs.
 */
export function DrillTrail({ crumbs, rootLabel, onRoot, onJump, onBack, startAgain, onStartAgain }: {
  crumbs: Crumb[];
  rootLabel: string;
  onRoot: () => void;
  onJump: (key: string) => void;
  onBack: () => void;
  startAgain?: boolean;
  onStartAgain?: () => void;
}) {
  if (crumbs.length === 0) return null;
  return (
    <>
      <button type="button" onClick={onBack}>Back</button>
      <nav aria-label="Where you are" className="rt-group-trail">
        <ol>
          <li><button type="button" className="btn-link" onClick={onRoot}>{rootLabel}</button></li>
          {crumbs.map((c, i) => {
            const next = crumbs[i + 1];
            return (
              <li key={c.key}>
                {next ? <button type="button" className="btn-link" onClick={() => onJump(next.key)}>{c.label}</button> : <span aria-current="page">{c.label}</span>}
              </li>
            );
          })}
        </ol>
        {startAgain && onStartAgain && <button type="button" className="btn-link" onClick={onStartAgain}>Start again</button>}
      </nav>
    </>
  );
}

/** Today and Yesterday at the top of the day level (issue #1019): the two shortcuts AppSheet does not have, each opening
 * straight onto that day as if its own row had been tapped. The breadcrumb (and the remembered place, read back on a
 * different day) is given the day's own date, never the word "Today" or "Yesterday": a path remembered from
 * yesterday's Today must still read as yesterday's date once today has moved on, not as today's. Offered only where
 * the day actually falls inside what was chosen above (a year or a month): outside it, the two would narrow to a
 * range that ends before it starts, under a crumb naming a day the list was never really showing. */
export function DayShortcuts({ from, to, onPick }: { from?: string; to?: string; onPick: (day: string, label: string) => void }) {
  const today = businessToday();
  const yesterday = daysBefore(today, 1);
  const inRange = (day: string) => (!from || day >= from) && (!to || day <= to);
  if (!inRange(today) && !inRange(yesterday)) return null;
  return (
    <div className="rt-amounts-controls">
      {inRange(today) && <button type="button" onClick={() => onPick(today, periodTitle('day', today))}>Today</button>}
      {inRange(yesterday) && <button type="button" onClick={() => onPick(yesterday, periodTitle('day', yesterday))}>Yesterday</button>}
    </div>
  );
}

/** The rows of a level that match a search box's term, by the words the row's own title draws (no second query: the
 * groups a level already asked for, just filtered in the browser). */
export function filterByTitle<G>(items: readonly G[], title: (g: G) => string, term: string): G[] {
  return term === '' ? [...items] : items.filter((g) => matchesSearch(title(g), term));
}
