import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { Segmented } from '../../../app/ui/Segmented';
import { SearchBox } from '../../../app/ui/SearchBox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { shutGroup, toggleGroup, trailOf, type OpenGroups } from './sales-chain-state';
import {
  ALL_KEY, DayShortcuts, DrillTrail, clearDrillPath, deepestKey, filterByTitle, openChildKey, readDrillPath, useDrillHistory, writeDrillPath,
} from './drill-ui';
import {
  addTo, dropFrom, isTime, moveIn, pathOf, readChainOf, readView, selectIn, writeChainOf, writeView,
  type ListName, type ListSelection, type ListView,
} from './list-chain-state';
import { Problem } from './ui';

// The Group by control, the drill-down and the tree of groups shared by the stock list, the restocks list, Savings,
// Expenses and the rest of the cash book (issue #350, and the one-level-at-a-time drill-down of issue #1019). Each level
// is one request that carries what was opened above it as filters; only the chosen path's level is drawn (an All row
// first, then the groups, each a full screen away from its children), with a breadcrumb, a back arrow, a search box and,
// at a day level, Today and Yesterday. What is open lives in the screen and is remembered per user and list (issue
// #1019), so coming back from a restock opened for correction, or reopening the page, finds the same place (a list that
// already restores its own place, the cash book's "open the newest", keeps that instead).

/** The view the person chose and the chain, remembered per user and list; changing either closes everything. */
export function useListView<L extends string>(user: string, list: ListName, order: readonly L[], known: readonly L[] = order, start?: (chain: L[]) => OpenGroups) {
  const [view, setViewState] = useState<ListView>(() => readView(user, list));
  const [chain, setChainState] = useState<L[]>(() => readChainOf(user, list, order, known));
  // Issue #816: a list whose groups are already in hand (the cash book) can start with its newest records open; that
  // already answers "where the app restores place" (issue #1019), so the remembered path is read only where there is no
  // such start, and a changed Group by order discards an old remembered path that no longer matches it.
  const [initial] = useState(() => {
    if (start) return { open: start(chain), remembered: false };
    const remembered = readDrillPath(user, list, chain);
    return remembered.size > 0 ? { open: remembered, remembered: true } : { open: new Map<string, string>(), remembered: false };
  });
  const [open, setOpen] = useState<OpenGroups>(initial.open);
  const persists = start === undefined;
  useEffect(() => { if (persists) writeDrillPath(user, list, open); }, [persists, user, list, open]);
  return {
    view,
    setView: (next: ListView) => { setViewState(next); writeView(user, list, next); },
    chain,
    setChain: (next: L[]) => {
      setChainState(next);
      writeChainOf(user, list, next);
      setOpen(new Map());
      if (persists) clearDrillPath(user, list);
    },
    open,
    toggle: (key: string, label: string) => setOpen((o) => toggleGroup(o, key, label)),
    shut: (key: string) => setOpen((o) => shutGroup(o, key)),
    shutAll: () => setOpen(new Map()),
    remembered: initial.remembered,
  };
}
export type ListViewState<L extends string> = ReturnType<typeof useListView<L>>;

const VIEWS: { value: ListView; label: string }[] = [{ value: 'flat', label: 'Flat list' }, { value: 'grouped', label: 'Grouped' }];

/** "Show: Flat list or Grouped", so the list people know stays the way it is until they choose to group it. */
export function ViewSwitch({ view, onChange }: { view: ListView; onChange: (view: ListView) => void }) {
  return (
    <Segmented label="View" tour="list-view" options={VIEWS} value={view} onChange={onChange} />
  );
}

export function ListGroupBy<L extends string>({ chain, order, names, onChange }: { chain: L[]; order: readonly L[]; names: Record<L, string>; onChange: (next: L[]) => void }) {
  const out = order.filter((l) => !chain.includes(l));
  const usual = chain.length === order.length && chain.every((l, i) => l === order[i]);
  return (
    <details className="rt-groupby" data-tour="list-group-by">
      <summary>
        <strong>Group by</strong>{' '}
        <span className="rt-groupby-now">{chain.map((l) => names[l]).join(', ')}</span>
      </summary>
      <ol className="rt-groupby-list">
        {chain.map((level, i) => (
          <li key={level}>
            <span className="rt-groupby-name">{names[level]}</span>
            <button type="button" aria-label={`Move ${names[level]} up`} disabled={i === 0} onClick={() => onChange(moveIn(chain, level, -1))}>Up</button>
            <button type="button" aria-label={`Move ${names[level]} down`} disabled={i === chain.length - 1} onClick={() => onChange(moveIn(chain, level, 1))}>Down</button>
            <button type="button" aria-label={`Remove ${names[level]}`} disabled={chain.length === 1} onClick={() => onChange(dropFrom(chain, level))}>Remove</button>
          </li>
        ))}
      </ol>
      {out.length > 0 && (
        <p className="rt-groupby-add">
          Not used:{' '}
          {out.map((level) => (
            <button key={level} type="button" aria-label={`Add ${names[level]}`} onClick={() => onChange(addTo(chain, level, order))}>{names[level]}</button>
          ))}
        </p>
      )}
      {!usual && <button type="button" onClick={() => onChange([...order])}>Use the usual order</button>}
    </details>
  );
}

/** A group as the tree needs it. */
export interface TreeGroup {
  key?: string;
  label?: string;
  from?: string;
  to?: string;
}

interface Page<G> {
  items?: G[];
  has_more?: boolean;
  next_to?: string;
  next_offset?: number;
}

/** What differs between the lists: the request, the words and the figures of a header. */
export interface TreeKind<L extends string, G extends TreeGroup> {
  /** The first part of the query key, so each list caches its own groups. */
  name: string;
  plurals: Record<L, string>;
  fetch: (level: L, chain: L[], sel: ListSelection, page: { to?: string; offset?: number }, signal?: AbortSignal) => Promise<Page<G>>;
  /**
   * Issue #816: the groups of a level summed from rows the screen already holds in full (the cash book lists are not paged),
   * in place of a request; `fetch` is then never called.
   */
  local?: (level: L, sel: ListSelection) => G[];
  title: (level: L, group: G) => string;
  figures: (level: L, group: G, sel: ListSelection) => ReactNode;
  /** The words for a level with nothing in it. */
  nothing: string;
  /**
   * The All row's own figures (issue #1019; ADR-140 decision 2): the level just chosen above this one (`above`),
   * the server's own total for everything under it, when there is one (the first screen has none); a group counted
   * at more than one of this level's own rows (a restock of two categories, for instance) would otherwise be summed
   * once per row it appears under instead of once. `items`/`hasMore` are only there for a kind with no such parent
   * to fall back on summing this level's own page (complete once `hasMore` is false); a kind that gives neither just
   * shows the word All with no total, rather than a second query only for it. `aboveMissing` is true when a level was
   * chosen immediately above this one but its group has not loaded yet (a page not yet fetched, or a query still
   * pending after a refresh, issue #1019 review): summing this level's own rows then would over or double count
   * what the parent's own figure already counts once, so a kind should withhold the total, the same as an
   * incomplete first screen, rather than show it wrong while it waits.
   */
  allFigures?: (items: readonly G[], sel: ListSelection, hasMore: boolean, above?: G, aboveMissing?: boolean) => ReactNode;
}

interface Shared<L extends string, G extends TreeGroup> {
  kind: TreeKind<L, G>;
  /** The list's own filters: part of the query key, passed to every level by the kind's fetch. */
  filterKey: unknown;
  chain: L[];
  enabled: boolean;
  view: ListViewState<L>;
  /** The rows of a group (the stock items, the restocks), drawn with the screen's own components. */
  renderRows: (sel: ListSelection) => ReactNode;
  /** Whether a level offers the All row that skips it and shows its rows directly; every level does unless told otherwise. */
  offersRows?: (index: number) => boolean;
  rowsWord?: string;
}

/** The groups of one level under a selection. Callers with the same arguments share one request. */
function useLevel<L extends string, G extends TreeGroup>({ kind, filterKey, chain, enabled }: Shared<L, G>, level: L, sel: ListSelection) {
  const time = isTime(level);
  const chosen = Object.fromEntries(Object.entries(sel).filter(([, v]) => v !== undefined)) as ListSelection;
  const query = useInfiniteQuery({
    queryKey: ['retail', kind.name, 'summary', level, chain, filterKey, chosen],
    queryFn: ({ pageParam, signal }) => kind.fetch(level, chain, chosen, time ? { to: typeof pageParam === 'string' ? pageParam : chosen.to } : { offset: typeof pageParam === 'number' ? pageParam : 0 }, signal),
    initialPageParam: undefined as string | number | undefined,
    getNextPageParam: (last) => (last.has_more ? (time ? last.next_to : last.next_offset) : undefined),
    enabled: enabled && !kind.local,
    placeholderData: keepPreviousData,
  });
  const local = enabled ? kind.local?.(level, chosen) : undefined;
  // A group can come twice when pages are cut by an order that moves between requests: the first one stands.
  const seen = new Set<string>();
  const items = (local ?? (query.data?.pages ?? []).flatMap((p) => p.items ?? [])).filter((g) => {
    const key = g.key ?? '';
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { query, items, local: local !== undefined };
}

export function ListChain<L extends string, G extends TreeGroup>({ range, rootLabel, empty, ...shared }: Shared<L, G> & { range: ListSelection; rootLabel: string; empty?: ReactNode }) {
  const { view } = shared;
  const crumbs = trailOf(view.open);
  const onBack = () => {
    const key = deepestKey(view.open);
    if (key) view.shut(key);
  };
  useDrillHistory(view.open.size, onBack);
  return (
    <div data-tour="list-groups" className="rt-groups">
      <DrillTrail
        crumbs={crumbs} rootLabel={rootLabel} onRoot={view.shutAll} onJump={view.shut} onBack={onBack}
        startAgain={view.remembered} onStartAgain={view.shutAll}
      />
      <LevelList<L, G> index={0} sel={range} parent="" empty={empty} {...shared} />
    </div>
  );
}

/** The level just chosen above this one, carried down exactly one level so its one-line summary (issue #1019: "the
 * current choice summarised in one line with the total") is drawn once, right above whatever it opens onto, not once
 * per ancestor stacked down the screen. */
interface Above<L extends string, G extends TreeGroup> { level: L; group: G; sel: ListSelection }

function LevelList<L extends string, G extends TreeGroup>({ index, sel, parent, empty, above, ...shared }: Shared<L, G> & { index: number; sel: ListSelection; parent: string; empty?: ReactNode; above?: Above<L, G> }) {
  const { kind, chain, view, renderRows, offersRows } = shared;
  const level = chain[index] as L;
  const { query, items, local } = useLevel(shared, level, sel);
  const last = index === chain.length - 1;
  // A level was chosen immediately above this one whenever this is not the chain's first screen (known from the
  // chain's own static shape, not from whether its group has loaded); `above` itself still only carries that group
  // once the figures are actually in hand, which a page not yet fetched, or a query still pending after a refresh,
  // can leave undefined for a group that really was chosen there (issue #1019 review).
  const aboveMissing = index > 0 && above === undefined;
  // ADR-139/rule 28 (issue #1019 review): once a category or an item was chosen anywhere above, every figure below
  // is only that category's or item's share, while the rows All opens onto are whole restocks (or whole records)
  // that include it, so no All here could honestly match its rows, and none is offered at all, at any level below
  // that choice. Read off this level's own sel (choosing any later level never clears categoryId or itemId), not
  // above.sel, which a group not loaded yet can leave unreadable.
  const filtered = sel.categoryId !== undefined || sel.itemId !== undefined;
  // An All remembered open from before this rule (an old stored path) is read as nothing chosen here.
  const openKey = openChildKey(view.open, parent, level);
  const chosenKey = filtered && openKey === ALL_KEY ? undefined : openKey;
  const summary = above && (
    <div className="rt-group-head">
      <span className="rt-group-title">{kind.title(above.level, above.group)}</span>{' '}
      {kind.figures(above.level, above.group, above.sel)}
    </div>
  );

  if (chosenKey === ALL_KEY) return <>{summary}{renderRows(sel)}</>;

  if (chosenKey !== undefined) {
    const group = items.find((g) => (g.key ?? '') === chosenKey);
    const path = pathOf(parent, level, chosenKey);
    // A time level's key is the date itself (Today and Yesterday need no page to have loaded to know it); any other level
    // only ever becomes "chosen" from a row that was already on screen, so its group is already in hand.
    if (!group && !isTime(level)) return <>{summary}<p className="loading">Loading</p></>;
    const here = selectIn(sel, level, group ?? { key: chosenKey, from: chosenKey, to: chosenKey });
    if (last) return <>{summary}{renderRows(here)}</>;
    return <LevelList<L, G> index={index + 1} sel={here} parent={path} empty={empty} above={group ? { level, group, sel } : undefined} {...shared} />;
  }

  if (!local && query.isPending && query.fetchStatus !== 'idle') return <>{summary}<p className="loading">Loading</p></>;
  if (!local && query.error) {
    return (
      <>
        {summary}
        <Problem error={query.error} />
        <button type="button" onClick={() => void query.refetch()}>Try again</button>
      </>
    );
  }
  if ((local || query.data) && items.length === 0) return <>{summary}{empty ?? <p className="empty-state">{kind.nothing}</p>}</>;
  return (
    <>
      {summary}
      <LevelPicker<L, G> index={index} level={level} items={items} sel={sel} parent={parent} query={query} offersRows={offersRows} kind={kind} view={view} above={above?.group} aboveMissing={aboveMissing} hideAll={filtered} />
    </>
  );
}

/** The picker of one level: an All row first (issue #1019), Today and Yesterday on a day level, a search box, then the
 * groups, each tapped to drill into its own full screen. */
function LevelPicker<L extends string, G extends TreeGroup>({ index, level, items, sel, parent, query, offersRows, kind, view, above, aboveMissing, hideAll }: {
  index: number;
  level: L;
  above?: G;
  /** A level was chosen immediately above this one, but its group has not loaded yet (issue #1019 review): passed
   * on to `kind.allFigures` so it can withhold the total rather than sum this level's own rows and over or double
   * count what the parent's own figure already counts once. */
  aboveMissing?: boolean;
  items: G[];
  sel: ListSelection;
  parent: string;
  query: { hasNextPage?: boolean; isFetchingNextPage?: boolean; fetchNextPage: () => unknown };
  offersRows?: (index: number) => boolean;
  kind: TreeKind<L, G>;
  view: ListViewState<L>;
  /** Below a level reached under a category or an item filter: every figure here is only that share, while All
   * would open onto whole restocks or records that include it, so none is offered (ADR-139/rule 28, issue #1019
   * review). */
  hideAll?: boolean;
}) {
  const search = useLiveSearch();
  const title = (g: G) => kind.title(level, g);
  const shown = filterByTitle(items, title, search.term);
  const all = !hideAll && (offersRows?.(index) ?? true);
  return (
    <>
      {level === 'day' && <DayShortcuts from={sel.from} to={sel.to} onPick={(day, label) => view.toggle(pathOf(parent, level, day), label)} />}
      {items.length > 1 && (
        <SearchBox id={`list-search-${level}`} label={`Search the ${kind.plurals[level]}`} search={search} fetching={false} count={search.term === '' ? undefined : shown.length} />
      )}
      {search.term !== '' && shown.length === 0 ? (
        <p className="empty-state">No {kind.plurals[level]} match &quot;{search.term}&quot;.</p>
      ) : (
        <ul className="rt-group-list">
          {all && (
            <li className="rt-group">
              <button type="button" className="rt-group-head" onClick={() => view.toggle(pathOf(parent, level, ALL_KEY), 'All')}>
                <span className="rt-group-title">All</span>{' '}
                {kind.allFigures?.(items, sel, query.hasNextPage ?? false, above, aboveMissing)}
              </button>
            </li>
          )}
          {shown.map((g) => (
            <li key={g.key} className="rt-group">
              <button type="button" className="rt-group-head" onClick={() => view.toggle(pathOf(parent, level, g.key ?? ''), title(g))}>
                <span className="rt-group-title">{title(g)}</span>{' '}
                {kind.figures(level, g, sel)}
              </button>
            </li>
          ))}
        </ul>
      )}
      {query.hasNextPage && (
        <button type="button" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          {query.isFetchingNextPage ? 'Loading' : `Show ${isTime(level) ? 'earlier' : 'more'} ${kind.plurals[level]}`}
        </button>
      )}
    </>
  );
}
