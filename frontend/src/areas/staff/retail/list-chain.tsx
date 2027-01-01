import { hashKey, onlineManager, useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { ListRow } from '../../../app/ui/ListRow';
import { Segmented } from '../../../app/ui/Segmented';
import { ReportTool, showRange } from '../../../app/ui/PeriodPicker';
import { ExportButton } from '../../../app/ui/ExportButton';
import { Sheet } from '../../../app/ui/Sheet';
import { useIsPhone } from '../../../components/side-menu';
import { GroupPick } from './group-pick';
import { icons } from '../../../components/icons';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { periodOf, shutGroup, toggleGroup, trailOf, type OpenGroups, type Picked } from './sales-chain-state';
import { dayTitle, fitPath, levelsFor, spanOf } from './few-days';
import { useVisitOrder, useVisitView } from './reports-open';
import { periodTitle } from './sales-grouped-state';
import {
  ALL_KEY, DayShortcuts, DrillTrail, LevelHead, LevelSearch, notEveryones, clearDrillPath, filterByTitle, fittedView, openChildKey, pathFollowsChain, pathUsesLevels, readDrillPath, useDrillOpen, useMissingChoice, writeDrillPath, type Fit,
} from './drill-ui';
import {
  addTo, dropFrom, isTime, moveIn, pathOf, readChainOf, readView, selectIn, writeChainOf, writeView,
  type ListName, type ListSelection, type ListView,
} from './list-chain-state';
import { Covers } from '../covers';
import type { FiguresCover } from '../covers-words';
import { SearchResults } from '../../../app/ui/SearchBox';
import { ReadWaiting } from '../../../offline/saved-report';
import { Problem } from './ui';

// The Group by control, the drill-down and the tree of groups shared by the stock list, the restocks list, Savings,
// Expenses and the rest of the cash book (issue #350, and the one-level-at-a-time drill-down of issue #1019). Each level
// is one request that carries what was opened above it as filters; only the chosen path's level is drawn (an All row
// first, then the groups, each a full screen away from its children; issue #1060: a bare list, the name with the count in
// small grey text and one amount, and All goes on down the chain instead of ending it), with a breadcrumb, a back arrow, a search box and,
// at a day level, Today and Yesterday. What is open lives in the address, one history step per level (issue #1075), and is remembered per user and list (issue
// #1019), so coming back from a restock opened for correction, or reopening the page, finds the same place (a list that
// already restores its own place, the cash book's "open the newest", keeps that instead). Issue #1062: every row is
// the catalogue's ListRow, the name in full on its own line, so all the dated lists look alike.

const whole: Fit = (open) => open;

/** The view the person chose and the chain, remembered per user and list; changing either closes everything. */
export function useListView<L extends string>(
  user: string, list: ListName, order: readonly L[], known: readonly L[] = order, start?: (chain: L[]) => OpenGroups,
  /** For a list whose groups are in hand: whether a path in the address still names groups it shows (the cash book). */
  holds?: (open: OpenGroups) => boolean,
  /**
   * The levels the screen draws, when they are not the whole chain (issue #1142: one shop chosen at the top leaves the shop level
   * out). A remembered or addressed path follows what is drawn, so it is checked against these; the chain stays Group by's.
   */
  drawn?: readonly L[],
  /** Issues #1861, #1868 and #1873: the list stands on its steps, as the person tapped: one level a screen. */
  steps = false,
) {
  const [keptView, setViewState] = useState<ListView>(() => readView(user, list));
  const [kept, setChainState] = useState<L[]>(() => readChainOf(user, list, order, known));
  // On the steps each visit starts at the first one; what a phone kept is neither read nor written, and a view or an order taken now is for
  // this visit, in the address. My stock is no dated report; a cash list whose records are in hand (Still owing) opens as before.
  const plain = steps;
  const [visitView, setVisitView] = useVisitView();
  const [visitOrder, setVisitOrder] = useVisitOrder(known, order);
  const view = plain ? visitView : keptView;
  const chain = plain ? visitOrder : kept;
  // Issue #816: a list whose groups are already in hand (the cash book) can start with its newest records open; that
  // already answers "where the app restores place" (issue #1019), so the remembered path is read only where there is no
  // such start, and a changed Group by order discards an old remembered path that no longer matches it. Issue #1075: a
  // path already in the address (a reload, Back from a record) wins over both.
  const drill = useDrillOpen(
    () => {
      if (start) return start(chain);
      if (plain) return new Map<string, string>();
      // A remembered place the list's rows no longer hold (a report whose period changed, issue #1139) is the top.
      const kept = readDrillPath(user, list, drawn ?? chain);
      return holds && !holds(kept) ? new Map<string, string>() : kept;
    },
    // Few days draw the day, also in an order that stops at the month (issue #1837).
    (open) => pathUsesLevels(open, [...new Set<string>([...(drawn ?? known), 'day'])]) && (holds?.(open) ?? true),
  );
  const { open } = drill;
  const persists = start === undefined && !plain;
  useEffect(() => { if (persists) writeDrillPath(user, list, open); }, [persists, user, list, open]);
  return {
    view,
    /** Each row is its name and one amount (issue #1861). */
    plain,
    setView: (next: ListView) => {
      if (plain) return setVisitView(next);
      setViewState(next);
      writeView(user, list, next);
    },
    chain,
    setChain: (next: L[]) => {
      if (plain) setVisitOrder(next);
      else {
        setChainState(next);
        writeChainOf(user, list, next);
      }
      drill.reset();
      if (persists) clearDrillPath(user, list);
    },
    open,
    toggle: (key: string, label: string, fit: Fit = whole) => drill.go((o) => toggleGroup(fit(o), key, label)),
    shut: (key: string, fit: Fit = whole) => drill.go((o) => shutGroup(fit(o), key)),
    shutAll: () => drill.go(() => new Map()),
    /** Cuts the open path back above `key` in place: a choice the list no longer has (useMissingChoice). */
    trim: (key: string, fit: Fit = whole) => drill.swap((o) => shutGroup(fit(o), key)),
    /** Keeps the address and Back to what the days chosen leave open (issues #1814, #1816). */
    within: drill.within,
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

/**
 * Group by: the levels in use, each moved up or down or removed, the ones not used to add back, and the usual order. `usual` is
 * that order where it is shorter than every level offered (`order`): the expense lists offer the item but do not start with it
 * (issue #1142). `hidden`: levels kept in the chain but not shown or offered here (issue #1142, review of #1143: with one shop
 * chosen at the top the shop level is not drawn, so Group by does not list it either). A change keeps each hidden level where
 * it was. Issue #1159 (ADR-169 decision 6): one small icon button beside the days (ReportTool)
 * opens the choices in the kit's Sheet, never an inline card above the list. `before`: the list's other view choices, drawn at
 * the top of the same sheet (Past purchases: Flat list or Grouped, and which purchases); `levels` false leaves the levels out
 * (the flat list has none). `label` names the button and the sheet for what they hold (review of #1162: Past purchases' holds
 * the view and which purchases too, so it is Show and group).
 */
export function ListGroupBy<L extends string>({ chain: whole, order, usual: usualOrder = order, names, onChange: change, hidden = [], before, levels = true, label = 'Group by', first, words = false }: {
  chain: L[]; order: readonly L[]; usual?: readonly L[]; names: Record<L, string>; onChange: (next: L[]) => void; hidden?: readonly L[];
  before?: ReactNode; levels?: boolean; label?: string;
  /** The button says its label instead of showing the icon (issue #1873: the dated reports). */
  words?: boolean;
  /** The list's own way of listing, the first choice (Day by day, issue #1513): one tap chooses, on a laptop too. */
  first?: { label: string; on: boolean; onPick: () => void };
}) {
  const [open, setOpen] = useState(false);
  const phone = useIsPhone();
  // With words and nothing else in the sheet (the cash lists' steps, issue #1873), one tap chooses too; other choices keep Done.
  const oneTap = phone || first !== undefined || (words && before === undefined);
  const chain = whole.filter((l) => !hidden.includes(l));
  const onChange = (next: L[]) => {
    const merged = [...next];
    whole.forEach((l, i) => { if (hidden.includes(l)) merged.splice(Math.min(i, merged.length), 0, l); });
    change(merged);
  };
  const out = order.filter((l) => !whole.includes(l) && !hidden.includes(l));
  const usual = whole.length === usualOrder.length && whole.every((l, i) => l === usualOrder[i]);
  const now = chain.map((l) => names[l]).join(', ');
  const full = (
    <>
      <p className="rt-groupby-now">{now}</p>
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
            <button key={level} type="button" aria-label={`Add ${names[level]}`} onClick={() => onChange(addTo(chain, level, order.filter((l) => !hidden.includes(l))))}>{names[level]}</button>
          ))}
        </p>
      )}
      {!usual && <button type="button" onClick={() => change([...usualOrder])}>Use the usual order</button>}
    </>
  );
  return (
    <>
      <ReportTool>
        {words ? (
          // Issue #1873: on a dated report the button says what it holds; no icon alone.
          <button type="button" className="btn-ghost pick-menu" data-tour="list-group-by" aria-haspopup="dialog" onClick={() => setOpen(true)}>
            <span>{label}</span>
            {icons.chevron}
          </button>
        ) : (
          <button
            type="button" className="btn-ghost report-tool" data-tour="list-group-by" aria-haspopup="dialog"
            aria-label={first?.on ? `${label}: ${first.label}` : levels ? `${label}: ${now}` : label} title={label} onClick={() => setOpen(true)}
          >
            {icons.groupBy}
          </button>
        )}
      </ReportTool>
      <Sheet open={open} onClose={() => setOpen(false)} title={label} actions={oneTap ? undefined : <button type="button" className="btn-primary" onClick={() => setOpen(false)}>Done</button>}>
        {before}
        {levels && oneTap && (
          <GroupPick chain={chain} levels={order.filter((l) => !hidden.includes(l))} usual={usualOrder.filter((l) => !hidden.includes(l))} names={names} onPick={(next) => { setOpen(false); onChange(next); }} first={first && { ...first, onPick: () => { setOpen(false); first.onPick(); } }}>{full}</GroupPick>
        )}
        {levels && !oneTap && (
          <div className="rt-groupby">{full}</div>
        )}
      </Sheet>
    </>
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
  /** The shops the groups were counted over, as the server says them (issue #1401); a list summed on the phone has none. */
  covers?: FiguresCover;
  items?: G[];
  has_more?: boolean;
  next_to?: string;
  next_offset?: number;
  /** Every group of the level together, and the closed shops and inactive items left out of it, where the server says so (stock, issue #1397). */
  total?: G;
  closed_branches?: number;
  inactive_items?: number;
}

/** One level as a list that draws its own rows needs it (`TreeKind.draw`). */
export interface LevelDrawn<L extends string, G> {
  level: L;
  sel: ListSelection;
  groups: G[];
  total?: G;
  closed: number;
  inactive: number;
  /** Opens every group of the level together, under the name given; absent where the level offers no All. */
  onAll?: (name: string) => void;
  onOpen: (group: G) => void;
}

/** A row's figures as ListRow draws them (issue #1062): the one muted line under the name and the one amount at the right. */
export interface RowFigures {
  meta?: ReactNode;
  amount?: ReactNode;
}

/** What differs between the lists: the request, the words and the figures of a header. */
export interface TreeKind<L extends string, G extends TreeGroup> {
  /** The first part of the query key, so each list caches its own groups. */
  name: string;
  plurals: Record<L, string>;
  /** What the amounts are where the page's title does not say it, after the level's name on plain rows: "cash in the shop". */
  amountWords?: string;
  fetch: (level: L, chain: L[], sel: ListSelection, page: { to?: string; offset?: number }, signal?: AbortSignal) => Promise<Page<G>>;
  /**
   * Issue #816: the groups of a level summed from rows the screen already holds in full (the cash book lists are not paged),
   * in place of a request; `fetch` is then never called.
   */
  local?: (level: L, sel: ListSelection) => G[];
  /** `sel` is what was opened above the level, for a name that need not repeat it. */
  title: (level: L, group: G, sel: ListSelection) => string;
  figures: (level: L, group: G, sel: ListSelection) => RowFigures;
  /** Issue #1397: draws a level's rows in place of the shared ones (stock has two amounts a row, under headings), and an empty level. */
  draw?: (level: LevelDrawn<L, G>) => ReactNode;
  /** The words for a level with nothing in it. */
  nothing: string;
  /** No search of its own on a long level: the page's search is right above and narrows it (My stock on a phone). */
  noSearch?: boolean;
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
  allFigures?: (items: readonly G[], sel: ListSelection, hasMore: boolean, above?: G, aboveMissing?: boolean) => RowFigures | null;
  /**
   * Each row at the end of the chain is in exactly one category and one item (a cash book record, issue #1142), so the last
   * level keeps its All row below a category or item choice: All then holds exactly that share, not whole restocks.
   */
  oneEach?: boolean;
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
  rowsWord?: string;
  /** Issue #1243: where the drill-down stands now, the level shown (none at the rows) and what was opened above it. */
  onHere?: (level: L | undefined, sel: ListSelection) => void;
}

/** Issue #1243 (ADR-196): the list's Export, fed the level and selection on screen. */
export interface ListExport<L extends string> {
  key: string;
  /** What is exported, for the sheet: "the expenses on screen". */
  what: string;
  /** What is in the file, for the sheet, where the screen can say it better than from `what`: "Low stock, by category, Shop One". */
  about?: (level: L | undefined, sel: ListSelection) => string;
  params: (level: L | undefined, sel: ListSelection) => Record<string, unknown>;
}

/** Tells the chain where it stands, once per place (issue #1243). */
function Here<L extends string>({ onHere, level, sel }: { onHere?: (level: L | undefined, sel: ListSelection) => void; level: L | undefined; sel: ListSelection }) {
  const place = JSON.stringify([level ?? null, sel]);
  useEffect(() => { onHere?.(level, sel); }, [place]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

/** A level's key without the list's own filters. */
const unfiltered = (key: readonly unknown[]) => key.filter((_, i) => i !== 5);

/** The groups of one level under a selection. Callers with the same arguments share one request. */
function useLevel<L extends string, G extends TreeGroup>({ kind, filterKey, chain, enabled }: Shared<L, G>, level: L, sel: ListSelection) {
  const time = isTime(level);
  const chosen = Object.fromEntries(Object.entries(sel).filter(([, v]) => v !== undefined)) as ListSelection;
  const queryKey = ['retail', kind.name, 'summary', level, chain, filterKey, chosen];
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) => kind.fetch(level, chain, chosen, time ? { to: typeof pageParam === 'string' ? pageParam : chosen.to } : { offset: typeof pageParam === 'number' ? pageParam : 0 }, signal),
    initialPageParam: undefined as string | number | undefined,
    getNextPageParam: (last) => (last.has_more ? (time ? last.next_to : last.next_offset) : undefined),
    enabled: enabled && !kind.local,
    // Only a change of the list's own filters (a search, Show) keeps the last answer, dimmed, while the next one loads. Another period,
    // shop, choice above or order of levels never shows it as its own, and neither does a phone with no internet (issue #1731).
    placeholderData: (previous, asked) => (asked && onlineManager.isOnline() && hashKey(unfiltered(asked.queryKey)) === hashKey(unfiltered(queryKey)) ? previous : undefined),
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

/** `chain` is the whole order of the levels; what is drawn of it follows the days of `range` (few-days.ts, issue #1837). */
export function ListChain<L extends string, G extends TreeGroup>({ range, rootLabel, empty, exporting, ...given }: Shared<L, G> & { range: ListSelection; rootLabel: string; empty?: ReactNode; exporting?: ListExport<L> }) {
  const chain = levelsFor(given.chain, spanOf(range));
  // Other days were chosen: an opened year, month or day with none of them is closed at once (issues #1758, #1814), and few days have no year
  // and no month, so nothing is asked for a place these days do not draw. The address follows, once the sheet of the days is off the history.
  const order = given.chain.join();
  const fit: Fit = (open) => fitPath(open, given.chain, { from: range.from, to: range.to });
  const view = fittedView(given.view, fit);
  const shared = { ...given, chain, view };
  const { within } = given.view;
  useEffect(() => within((open) => fitPath(open, order.split(','), { from: range.from, to: range.to })), [within, order, range.from, range.to]);
  const [here, setHere] = useState<{ level?: L; sel: ListSelection }>({ level: chain[0], sel: range });
  // Review of #1162: a path that does not follow the levels drawn now, in their order (Back onto a step written under an older
  // Group by order: the year first, the supplier now), opens nowhere; it is cut back to the top in place, so the screen never
  // shows a crumb over the rows of another level.
  const first = view.open.keys().next().value;
  const stale = first !== undefined && !pathFollowsChain(view.open, chain);
  useEffect(() => {
    if (stale && first !== undefined) view.trim(first);
  }, [stale, first, view]);
  const crumbs = stale ? [] : trailOf(view.open);
  return (
    <div data-tour="list-groups" className="rt-groups">
      {exporting && <ExportButton exportKey={exporting.key} what={exporting.what} about={exporting.about?.(here.level, here.sel)} params={exporting.params(here.level, here.sel)} />}
      <DrillTrail crumbs={crumbs} rootLabel={rootLabel} onRoot={view.shutAll} onJump={view.shut} />
      {chain.length === 0
        // One day of an order of time alone: its records are all there is to open.
        ? <><Here<L> onHere={(level, sel) => setHere({ level, sel })} level={undefined} sel={range} />{shared.renderRows(range)}</>
        : <LevelList<L, G> index={0} sel={range} parent="" empty={empty} onHere={exporting ? (level, sel) => setHere({ level, sel }) : undefined} {...shared} />}
    </div>
  );
}

/** The level just chosen above this one: its own server-summed figures are what the All row of this level shows. All
 * chosen on the first screen has no group of its own: its All figure is the first screen's own groups (`rootItems`),
 * summed by the kind once every page of them is in hand (review of #1060), carried down through every All under it. */
interface Above<G extends TreeGroup> { group?: G; rootItems?: readonly G[]; rootHasMore?: boolean }

function LevelList<L extends string, G extends TreeGroup>({ index, sel, parent, empty, above, ...shared }: Shared<L, G> & { index: number; sel: ListSelection; parent: string; empty?: ReactNode; above?: Above<G> }) {
  const { kind, chain, view, renderRows } = shared;
  const level = chain[index] as L;
  const { query, items, local } = useLevel(shared, level, sel);
  // Figures of the filter before are never the total of a level opened under this one (issue #1731).
  const whole = local || (query.data !== undefined && !query.isPlaceholderData);
  const last = index === chain.length - 1;
  // A level was chosen immediately above this one whenever this is not the chain's first screen (known from the
  // chain's own static shape, not from whether its group has loaded); `above` itself still only carries that group
  // once the figures are actually in hand (issue #1019 review).
  const aboveMissing = index > 0 && above?.group === undefined && above?.rootItems === undefined;
  // ADR-139/rule 28: once a category or an item was chosen anywhere above, every figure below is only that share,
  // while the rows at the end of the chain are whole restocks (or whole records) that include it; so the last level
  // offers no All below such a choice. Every other level does (issue #1060): its All goes on down the chain.
  const filtered = sel.categoryId !== undefined || sel.itemId !== undefined;
  const offersAll = !(last && filtered) || kind.oneEach === true;
  const openKey = openChildKey(view.open, parent, level);
  // An All remembered open where none is offered (an old stored path) is read as nothing chosen here.
  const chosenKey = !offersAll && openKey === ALL_KEY ? undefined : openKey;
  // A choice the rows do not hold (a stale, paged or hand-typed key in the address) is cut back once every page is in (#1075).
  const missing = chosenKey !== undefined && chosenKey !== ALL_KEY && !isTime(level) && !items.some((g) => (g.key ?? '') === chosenKey);
  const settled = local || (query.data !== undefined && !query.isPlaceholderData && !query.isFetching);
  useMissingChoice(missing, { settled, hasNextPage: local ? false : query.hasNextPage, isFetchingNextPage: query.isFetchingNextPage, fetchNextPage: query.fetchNextPage }, () => view.trim(pathOf(parent, level, chosenKey ?? '')));

  // Issue #1060: All skips this level and goes on down the chain with the same choice, as the owner's AppSheet does;
  // only at the end of the chain does it open onto the rows themselves.
  if (chosenKey === ALL_KEY) {
    if (last) return <><Here<L> onHere={shared.onHere} level={undefined} sel={sel} />{renderRows(sel)}</>;
    const allAbove: Above<G> | undefined = index === 0 ? { rootItems: whole ? items : undefined, rootHasMore: local ? false : (query.hasNextPage ?? false) } : above;
    return <LevelList<L, G> index={index + 1} sel={sel} parent={pathOf(parent, level, ALL_KEY)} empty={empty} above={allAbove} {...shared} />;
  }

  if (chosenKey !== undefined) {
    const group = items.find((g) => (g.key ?? '') === chosenKey);
    const path = pathOf(parent, level, chosenKey);
    // A time level's key is the date itself (Today and Yesterday need no page to have loaded to know it); any other level
    // only ever becomes "chosen" from a row that was already on screen, so its group is already in hand.
    if (!group && !isTime(level)) {
      // A level that failed with nothing in hand says so with Try again, never Loading for ever (review of 3b52dde).
      if (!local && query.error) return <Problem error={query.error} retry={() => void query.refetch()} />;
      return !local && query.isPending && query.fetchStatus === 'paused' ? <ReadWaiting read={query} what="list" /> : <p className="loading">Loading</p>;
    }
    const here = selectIn(sel, level, group ?? periodOf(chosenKey));
    if (last) return <><Here<L> onHere={shared.onHere} level={undefined} sel={here} />{renderRows(here)}</>;
    return <LevelList<L, G> index={index + 1} sel={here} parent={path} empty={empty} above={group && whole ? { group } : undefined} {...shared} />;
  }

  if (!local && query.isPending && query.fetchStatus !== 'idle') return <ReadWaiting read={query} what="list" />;
  if (!local && query.error) {
    return <Problem error={query.error} retry={() => void query.refetch()} />;
  }
  if ((local || query.data) && items.length === 0 && kind.draw) {
    const first = query.data?.pages[0];
    return <>{kind.draw({ level, sel, groups: [], closed: first?.closed_branches ?? 0, inactive: first?.inactive_items ?? 0, onOpen: () => undefined })}</>;
  }
  if ((local || query.data) && items.length === 0) return <>{empty ?? <p className="empty-state">{kind.nothing}</p>}</>;
  return (
    <>
      <LevelHead name={view.plain ? [kind.plurals[level], kind.amountWords].filter(Boolean).join(', ') : undefined}>
        {(!view.plain || notEveryones(query.data?.pages[0]?.covers)) && <Covers of={query.data?.pages[0]?.covers} days={view.plain ? undefined : query.data?.pages[0]?.covers && showRange(sel.from ?? '', sel.to ?? '')} />}
      </LevelHead>
      <Here<L> onHere={shared.onHere} level={level} sel={sel} />
      <LevelPicker<L, G>
        level={level} items={items} sel={sel} parent={parent} query={query} held={query.isPlaceholderData} first={query.data?.pages[0]} kind={kind} view={view} hideAll={!offersAll} few={!chain.some((l) => (l as string) === 'year' || (l as string) === 'month')}
        allFigures={query.isPlaceholderData ? null : above?.rootItems
          ? kind.allFigures?.(above.rootItems, sel, above.rootHasMore ?? false)
          : kind.allFigures?.(items, sel, query.hasNextPage ?? false, above?.group, aboveMissing)}
      />
    </>
  );
}

/** A level row's name among the days of `sel`: a day short enough for one line on a phone (issue #1837). */
export const timeTitle = (level: string, key: string, sel: Picked): string | null => (level === 'day' ? dayTitle(key, sel) : level === 'year' || level === 'month' ? periodTitle(level, key) : null);

/** What a level's search looks in: a day also by its whole name, "december 2026". */
export const searchTitle = (level: string, key: string | undefined, title: string): string => (level === 'day' && key ? `${title} ${periodTitle('day', key)}` : title);

/** The picker of one level: an All row first (issue #1019), Today and Yesterday on a day level, a search box, then the
 * groups, each tapped to drill into its own full screen. */
function LevelPicker<L extends string, G extends TreeGroup>({ level, items, sel, parent, query, held, first, kind, view, allFigures, hideAll, few }: {
  level: L;
  /** The All row's figures, as the kind draws them (ADR-140 decision 2): the group chosen above, the first screen's own
   * groups under an All chosen there, or this level's own first screen; nothing where a parent is not in hand yet. */
  allFigures?: RowFigures | null;
  items: G[];
  sel: ListSelection;
  parent: string;
  query: { hasNextPage?: boolean; isFetchingNextPage?: boolean; fetchNextPage: () => unknown };
  /** The groups are the last filter's, until the new ones are in: dimmed, with no total. */
  held: boolean;
  /** The level's first answer, which carries its total. */
  first?: Page<G>;
  kind: TreeKind<L, G>;
  view: ListViewState<L>;
  /** The last level below a category or an item filter: every figure here is only that share, while All would open
   * onto whole restocks or records that include it, so none is offered (ADR-139/rule 28). */
  hideAll?: boolean;
  /** No year and no month is drawn: the days are the first level of time. */
  few: boolean;
}) {
  const search = useLiveSearch();
  const title = (g: G) => kind.title(level, g, sel);
  const shown = filterByTitle(items, (g) => searchTitle(level, g.key, title(g)), search.term);
  // Issue #1410: the only year there is says the same as All, so it is said once. Every level under either is the same. So is the only day
  // of a few (issue #1837).
  const all = !hideAll && !((level === 'year' || (level === 'day' && few)) && items.length === 1 && !query.hasNextPage);
  // The name and the amount alone (issue #1861): a count stays only where there is no amount to show.
  const drawnAs = (f: RowFigures): RowFigures => (view.plain && f.amount !== undefined ? { amount: f.amount } : f);
  const openAll = (name: string) => view.toggle(pathOf(parent, level, ALL_KEY), name);
  const openGroup = (g: G) => view.toggle(pathOf(parent, level, g.key ?? ''), title(g));
  return (
    <>
      {!kind.noSearch && <LevelSearch id={`list-search-${level}`} label={`Search the ${kind.plurals[level]}`} search={search} rows={items.length} count={search.term === '' ? undefined : shown.length} />}
      <SearchResults fetching={held}>
      {search.term !== '' && shown.length === 0 ? (
        <p className="empty-state">No {kind.plurals[level]} match &quot;{search.term}&quot;.</p>
      ) : kind.draw ? (
        kind.draw({ level, sel, groups: shown, total: held ? undefined : first?.total, closed: first?.closed_branches ?? 0, inactive: first?.inactive_items ?? 0, onAll: all ? openAll : undefined, onOpen: openGroup })
      ) : (
        <ul className="row-list rt-drill-list">
          {all && (
            <ListRow title="All" {...drawnAs(allFigures ?? {})} onClick={() => openAll(`All ${kind.plurals[level]}`)} />
          )}
          {shown.map((g) => (
            <ListRow key={g.key} title={title(g)} {...drawnAs(kind.figures(level, g, sel))} onClick={() => openGroup(g)} />
          ))}
        </ul>
      )}
      </SearchResults>
      {/* Today and Yesterday right under the rows (above Show earlier days), so All is the first row on the day screen too (issue #1060). */}
      {level === 'day' && !view.plain && <DayShortcuts from={sel.from} to={sel.to} onPick={(day, label) => view.toggle(pathOf(parent, level, day), label)} />}
      {query.hasNextPage && (
        <button type="button" disabled={query.isFetchingNextPage || held} onClick={() => void query.fetchNextPage()}>
          {query.isFetchingNextPage ? 'Loading' : `Show ${isTime(level) ? 'earlier' : 'more'} ${kind.plurals[level]}`}
        </button>
      )}
    </>
  );
}
