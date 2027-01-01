import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DRILL_EVENT, currentDrill, drillToParam, drillUnder, hasDrillParam, overlayOpen, stepBack, stepKey, takeOwnStepOff, writeDrill } from '../../../app/back';
import { businessToday, daysBefore } from '../../../api/retail';
import { matchesSearch, type LiveSearch } from '../../../app/ui/useLiveSearch';
import { SearchBox } from '../../../app/ui/SearchBox';
import { ReportTool } from '../../../app/ui/PeriodPicker';
import type { FiguresCover } from '../covers-words';
import type { DrillOpen } from './drill-path';
import { dayTitle, pathInOrder } from './few-days';
import { icons } from '../../../components/icons';

// The one drill-down shared by Sales, Savings, Expenses and Purchases (issue #1019): the owner's complaint was that the
// grouped lists put every year and month on the page at once, open or not. AppSheet's own flow shows one level at a time,
// an All row first, a breadcrumb that can be tapped back to, and remembers where a person left off. ListChain
// (list-chain.tsx, Savings, Expenses, Purchases, Stock, Usage) and SalesChain (sales-chain.tsx, Sales) each still fetch and
// draw their own kind of group (their figures and rows differ too much to share one component for that), but both are
// built from these same pieces: the breadcrumb with its back arrow (issue #1159: one line, All its first crumb), the browser and phone Back wiring, the
// All row's key, the per-level search and the Today and Yesterday shortcuts. This is "one shared component for the
// drill-down" in the sense the issue asks for: the one screen behaviour, not a second copy of it.

export { ALL_KEY, pathFollowsChain, pathUsesLevels, type DrillOpen } from './drill-path';

/** The key of the one group open under `parent` at `level`, if any; there is at most one, since once a level has an open
 * child its own row list stops being drawn (nothing else there can be tapped to open a second one). */
export function openChildKey(open: DrillOpen, parent: string, level: string): string | undefined {
  const prefix = `${parent}/${level}:`;
  // A direct child only: a key further down under it also starts with the prefix.
  for (const key of open.keys()) if (key.startsWith(prefix) && !key.slice(prefix.length).includes('/')) return key.slice(prefix.length);
  return undefined;
}

/** How many levels deep the open path reaches: 0 at the top (the first screen), one more for every level chosen. */
export const depthOf = (open: DrillOpen): number => open.size;

const drillStoreKey = (user: string, list: string) => `bms.drillPath.${list}.${user}`;

/** What is actually written: the path, stamped with the business day it was left on (issue #1019 review, FR-RET-99 and
 * ADR-140 decision 4: the next business day clears the remembered place), so a read past that day does not need its
 * own guess at why the path no longer fits; a bare array is the shape an earlier round wrote with no day at all, read
 * back as today's own rather than discarded as malformed. */
interface StoredDrillPath {
  day: string;
  path: [string, string][];
}

/**
 * The drilled-down place this person left a list at (issue #1019): a refresh or reopening returns to it on the same
 * business day, so long as it still matches the chain in use (CashList's own "open the newest on arrival" start wins
 * instead where the list offers one, since that already answers "where the app restores place"); otherwise, or once
 * the business day has moved on, the person starts at the top, the years.
 */
export function readDrillPath<L extends string>(user: string, list: string, chain: readonly L[]): Map<string, string> {
  try {
    const raw = localStorage.getItem(drillStoreKey(user, list));
    if (!raw) return new Map();
    const parsed: unknown = JSON.parse(raw);
    const { day, path } = Array.isArray(parsed)
      ? { day: businessToday(), path: parsed }
      : parsed && typeof parsed === 'object' && 'day' in parsed && 'path' in parsed
        ? (parsed as StoredDrillPath)
        : { day: '', path: [] };
    if (day !== businessToday() || !Array.isArray(path)) return new Map();
    const open = new Map<string, string>();
    for (const entry of path) {
      if (Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && typeof entry[1] === 'string') open.set(entry[0], entry[1]);
    }
    return pathInOrder(open, chain) ? open : new Map();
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
    const stored: StoredDrillPath = { day: businessToday(), path: [...open.entries()] };
    localStorage.setItem(drillStoreKey(user, list), JSON.stringify(stored));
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

/** What the days chosen leave of a path (few-days.ts, fitPath). */
export type Fit = (open: DrillOpen) => DrillOpen;

/** A list's view as its days show it: the path fitted, and every step taken from there. */
export function fittedView<V extends { open: DrillOpen; toggle: (key: string, label: string, fit?: Fit) => void; shut: (key: string, fit?: Fit) => void; trim: (key: string, fit?: Fit) => void }>(view: V, fit: Fit): V {
  return { ...view, open: fit(view.open), toggle: (key, label) => view.toggle(key, label, fit), shut: (key) => view.shut(key, fit), trim: (key) => view.trim(key, fit) };
}

const sameDrill = (a: DrillOpen, b: DrillOpen) => drillToParam(a) === drillToParam(b);

/**
 * What is open, kept in the address (issue #1075, ADR-159, replacing the history steps of issue #1019 that held no address):
 * every level opened is one history step with the path in the `drill` parameter, so the header's back arrow, the phone's own
 * Back and a reload all land on the same level, and the sale page's Back finds the list where it was. On arrival with no
 * path in the address, `start` (a remembered place, the cash book's newest records, a handback) is opened one history step
 * per level over the top, exactly as if each level had been tapped in turn, so Back still goes up one level at a time.
 * A path in the address that names a level the list does not have is the top, and so is any path when `startWins` (the
 * sale page's handback of issue #933, which already knows the place, or knows it must start fresh). `go` pushes one step; `reset`
 * replaces the current one (a changed Group by is not a place to come back to).
 */
export function useDrillOpen(start: () => DrillOpen, fits: (open: DrillOpen) => boolean, startWins = false) {
  const fitsNow = useRef(fits);
  fitsNow.current = fits;
  const fromUrl = (): DrillOpen => {
    const open = currentDrill();
    return open.size > 0 && fitsNow.current(open) ? open : new Map<string, string>();
  };
  const [first] = useState(() => {
    // The address decides whenever it names a place that still fits, the top (`[]`) included: a remount at the top never
    // opens deep again (review of b292d9a). Only a first arrival (no `drill` at all), a path that no longer fits (the cash
    // book's rows changed) or the sale page's handback opens `start`.
    const url = currentDrill();
    const urlDecides = !startWins && hasDrillParam() && (url.size === 0 || fitsNow.current(url));
    return urlDecides ? { open: url as DrillOpen, seed: false } : { open: start(), seed: true };
  });
  const [open, setOpen] = useState<DrillOpen>(first.open);
  const latest = useRef(open);
  latest.current = open;
  /** What the days chosen leave of a path, on a list that closes the periods they have none of (issue #1814). */
  const shut = useRef<((open: DrillOpen) => DrillOpen) | null>(null);
  // Issue #1166: the arrival's levels, not yet written because a sheet was open when the list arrived.
  const pendingSeed = useRef(false);
  useEffect(() => {
    // Seeded once (StrictMode runs this twice; the second finds the path already in the address): the step under it is the
    // top, then one pushed step per level, as if each had been tapped in turn.
    // Issue #1832: every write is heard by `read` below, which then showed the level above the last one, so a list whose rows came
    // while a sheet was open stood one level above its address. The list already shows the whole path: nothing is read meanwhile.
    let seeding = false;
    const seed = () => {
      // Issue #1837: the steps are of the levels the chosen days draw, so each Back is the level the breadcrumb names.
      const fitted = shut.current?.(latest.current) ?? latest.current;
      if (!sameDrill(fitted, latest.current)) {
        latest.current = fitted;
        setOpen(fitted);
      }
      const path = [...fitted];
      seeding = true;
      writeDrill(new Map(), false);
      for (let i = 1; i <= path.length; i++) writeDrill(new Map(path.slice(0, i)), true);
      seeding = false;
    };
    const already = hasDrillParam() && (sameDrill(currentDrill(), first.open) || sameDrill(currentDrill(), latest.current));
    // Issue #1166: a list whose rows arrive while a sheet is open (Custom tapped on Cash summary before its days had loaded)
    // must not push its levels over the sheet's own step: a pushed step takes an overlay's place and closes it, so the sheet
    // shut by itself under the person's finger. The seed waits until the sheet's step is off the history, then runs as it
    // would have on arrival; until then the address does not yet hold this list's path, so it is not read.
    pendingSeed.current = first.seed && !already && (first.open.size > 0 || hasDrillParam());
    if (pendingSeed.current && !overlayOpen()) {
      pendingSeed.current = false;
      seed();
    }
    const read = () => {
      if (seeding) return;
      if (pendingSeed.current) {
        if (overlayOpen()) return;
        pendingSeed.current = false;
        seed();
      }
      const next = fromUrl();
      if (!sameDrill(next, latest.current)) setOpen(next);
    };
    window.addEventListener('popstate', read);
    window.addEventListener(DRILL_EVENT, read);
    return () => {
      window.removeEventListener('popstate', read);
      window.removeEventListener(DRILL_EVENT, read);
    };
    // Once per mount: the address is read again on every step after that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const write = (next: DrillOpen, push: boolean) => {
    if (sameDrill(next, latest.current)) return;
    latest.current = next;
    // A place chosen now is written whole, so a seed still waiting for a sheet to close no longer applies.
    pendingSeed.current = false;
    setOpen(next);
    writeDrill(next, push);
  };
  /** The step being taken off, until the history has moved. */
  const leaving = useRef<string | undefined>(undefined);
  /**
   * The history follows what the list closed (issues #1814, #1816): a step that shows the same screen as the step under it is taken off,
   * one after the other, so the next Back is always another screen, whether the levels were tapped, remembered, reached by a crumb or by
   * Forward. A closed step with another screen under it (a link) is corrected in place.
   */
  const settle = () => {
    const step = stepKey(window.history.state);
    if (!shut.current || pendingSeed.current || overlayOpen() || (step !== undefined && leaving.current === step)) return;
    const at = currentDrill();
    const next = shut.current(at);
    // A path of other levels (an older Group by) is not this list's to correct here.
    if (next.size > 0 && !fitsNow.current(next)) return;
    const under = drillUnder();
    const closed = !sameDrill(next, at);
    if (under && sameDrill(shut.current(under), next) && (closed || !sameDrill(under, next))) {
      leaving.current = step;
      takeOwnStepOff(() => {
        const ours = !overlayOpen() && stepKey(window.history.state) === step;
        if (!ours) leaving.current = undefined;
        return ours;
      });
    } else if (closed) write(next, false);
  };
  const settleNow = useRef(settle);
  settleNow.current = settle;
  /** Keeps the history to what `fit` leaves of every path, until the returned stop is called. */
  const [within] = useState(() => (fit: (open: DrillOpen) => DrillOpen) => {
    shut.current = fit;
    const page = window.location.pathname;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A moment later: the arrival's own steps are written by then, and the list has read the days of the step it landed on.
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { if (window.location.pathname === page) settleNow.current(); }, 0);
    };
    const popped = () => {
      leaving.current = undefined;
      soon();
    };
    soon();
    window.addEventListener('popstate', popped);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('popstate', popped);
      if (shut.current === fit) shut.current = null;
    };
  });
  return {
    open,
    go: (update: (open: DrillOpen) => DrillOpen) => write(update(latest.current), true),
    /** The current step corrected in place (a choice the list no longer has), never a step of its own. */
    swap: (update: (open: DrillOpen) => DrillOpen) => write(update(latest.current), false),
    within,
    reset: () => write(new Map(), false),
  };
}

/**
 * A choice in the address that the level's rows do not hold (issue #1075 review: a stale, paged or hand-typed key): the next
 * page is asked for while there is one, and once the level has every page and still lacks it, the path is cut back to the
 * deepest part that holds (`trim`, which replaces the step), never left on Loading for ever.
 */
export function useMissingChoice(missing: boolean, level: { settled: boolean; hasNextPage?: boolean; isFetchingNextPage?: boolean; fetchNextPage: () => unknown }, trim: () => void): void {
  const { settled, hasNextPage, isFetchingNextPage, fetchNextPage } = level;
  const trimNow = useRef(trim);
  trimNow.current = trim;
  useEffect(() => {
    if (!missing || !settled || isFetchingNextPage) return;
    if (hasNextPage) void fetchNextPage();
    else trimNow.current();
  }, [missing, settled, hasNextPage, isFetchingNextPage, fetchNextPage]);
}

export interface Crumb { key: string; label: string }

/**
 * Where a person is, on one line (issue #1159, ADR-169 decision 6): the back arrow (one level up, the header arrow's own step,
 * so the phone's Back does the same), then the breadcrumb "All > 2026 > December > Shop expenses", each part tappable to jump
 * back to it. The first crumb, All, goes back to the top, so no separate restart link is drawn. A long trail scrolls sideways inside its
 * line and keeps its last crumb in view; it never wraps onto a second line. Drawn with the markup and class the lists already
 * used (rt-group-trail), so the tests of it still find the same crumbs.
 */
export function DrillTrail({ crumbs, onRoot, onJump, onBack, backButton = true }: {
  crumbs: Crumb[];
  /** Not drawn: the first crumb reads All on every list (issue #1159); optional, kept only so the lists' callers need no change. */
  rootLabel?: string;
  onRoot: () => void;
  onJump: (key: string) => void;
  /** One step back; the header arrow's own step (stepBack) unless a screen needs its own. */
  onBack?: () => void;
  /** False where the header's back arrow is the only Back (Sales, issue #1075 review): the same step, drawn once. */
  backButton?: boolean;
}) {
  const line = useRef<HTMLOListElement>(null);
  const last = crumbs.at(-1)?.key;
  // The newest crumb in view after every step down or up.
  useEffect(() => {
    const el = line.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [last]);
  if (crumbs.length === 0) return null;
  return (
    <div className="rt-trail-line">
      {backButton && (
        <button type="button" className="btn-ghost report-tool rt-trail-back" aria-label="Back" onClick={onBack ?? (() => stepBack())}>
          {icons.back}
        </button>
      )}
      <nav aria-label="Where you are" className="rt-group-trail">
        <ol ref={line}>
          <li><button type="button" className="btn-link" onClick={onRoot}>All</button></li>
          {crumbs.map((c, i) => {
            const next = crumbs[i + 1];
            return (
              <li key={c.key}>
                {next ? <button type="button" className="btn-link" onClick={() => onJump(next.key)}>{c.label}</button> : <span aria-current="page">{c.label}</span>}
              </li>
            );
          })}
        </ol>
      </nav>
    </div>
  );
}

/**
 * What the level on screen is, where its rows are a name and an amount alone (issue #1861): "Years". The path over it says the shop and the
 * days, so nothing stands beside it but whose sales they are, when they are not everyone's. Without a name, only what the rows cover.
 */
export function LevelHead({ name, children }: { name: string | undefined; children?: ReactNode }) {
  if (name === undefined) return <>{children}</>;
  return <div className="rt-level-head"><h2>{name.charAt(0).toUpperCase() + name.slice(1)}</h2>{children}</div>;
}

/** Whether an answer leaves somebody's records out: a seller's own sales are never read as the whole shop's. */
export const notEveryones = (of: FiguresCover | undefined): boolean => of?.people !== undefined && of.people !== 'everyone';

/** A level gets a search only once it holds more than about a phone screen of rows (issue #1060; issue #1159: more than twelve). */
export const SEARCH_FROM = 12;

/**
 * A long level's search (issue #1159): a small magnifier among the report's icons (ReportTool, the days line) and the box itself
 * only once it is tapped or holds words, so a long level still starts with its first row. The box takes the focus when opened.
 */
export function LevelSearch({ id, label, search, count, rows }: { id: string; label: string; search: LiveSearch; count: number | undefined; rows: number }) {
  const [asked, setAsked] = useState(false);
  const shown = asked || search.text !== '';
  useEffect(() => {
    if (asked) document.getElementById(id)?.focus();
  }, [asked, id]);
  // A short level has no search, unless words are still in it (review of #1162: a new period left twelve rows or fewer while
  // the filter held), so a filter that hides rows always has its box in sight to clear it.
  if (rows <= SEARCH_FROM && search.text === '') return null;
  return (
    <>
      <ReportTool>
        <button type="button" className="btn-ghost report-tool" aria-label={label} title={label} aria-expanded={shown} aria-controls={shown ? id : undefined} onClick={() => { if (shown) search.clear(); setAsked(!shown); }}>
          {icons.search}
        </button>
      </ReportTool>
      {shown && <SearchBox id={id} label={label} search={search} fetching={false} count={count} />}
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
      {inRange(today) && <button type="button" onClick={() => onPick(today, dayTitle(today, { from, to }))}>Today</button>}
      {inRange(yesterday) && <button type="button" onClick={() => onPick(yesterday, dayTitle(yesterday, { from, to }))}>Yesterday</button>}
    </div>
  );
}

/** The rows of a level that match a search box's term, by the words the row's own title draws (no second query: the
 * groups a level already asked for, just filtered in the browser). */
export function filterByTitle<G>(items: readonly G[], title: (g: G) => string, term: string): G[] {
  return term === '' ? [...items] : items.filter((g) => matchesSearch(title(g), term));
}
