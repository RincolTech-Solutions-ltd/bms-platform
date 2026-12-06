import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { retail, type SalesSummaryGroup, type SalesSummaryQuery } from '../../../api/retail';
import { SearchBox } from '../../../app/ui/SearchBox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import {
  LEVEL_PLURALS, emptyChainWords, isTimeLevel, overLines, pathKey, readChain, selectGroup, shutGroup, toggleGroup, trailOf, wholeSalesNote, writeChain,
  type ChainLevel, type ChainList, type OpenGroups, type Selection,
} from './sales-chain-state';
import {
  ALL_KEY, DayShortcuts, DrillTrail, clearDrillPath, deepestKey, filterByTitle, readDrillPath, useDrillHistory, writeDrillPath,
} from './drill-ui';
import { StaffContext } from '../context';
import { capabilityOn } from './permissions';
import { methodLines, periodTitle, salesWord, shareOf } from './sales-grouped-state';
import { Problem, money } from './ui';
import { NothingSaved, nothingSaved, shownError, useReportOffline } from '../../../offline/saved-report';

// The All sales and Credit sales lists, one level at a time (issue #1019, and issue #341 for the chain itself): shop,
// year, month, salesperson, day, paid by (issue #970), product category, item, an All row first at every level (issue
// #341's "Show the sales here" promoted to it) and a summary at every level. Every header is a figure the server summed
// for that group, and each level is one request that carries what was opened above it as filters. What is open lives in
// the screen and is remembered per user and list (useChainView, drill-ui.tsx), so coming back from an opened sale, a
// refresh or reopening the page finds the same place.

/** The list's own filters, passed on to every level. */
export type ChainFilter = Omit<SalesSummaryQuery, 'level' | 'chain' | 'from' | 'to' | 'sellerId' | 'categoryId' | 'itemId' | 'offset' | 'signal'>;

/** The chain this user chose and the groups that are open; changing the chain closes everything. */
export function useChainView(user: string, list: ChainList, initialOpen?: OpenGroups) {
  const [chain, setChainState] = useState<ChainLevel[]>(() => readChain(user, list));
  // Issue #933: the sale page can hand back exactly what All sales had open (initialOpen) for this same business day, which
  // wins over a remembered path; otherwise (a fresh visit, a refresh) the remembered path is read, so long as it still
  // matches the chain in use (a changed Group by order discards it).
  const [initial] = useState(() => {
    if (initialOpen) return { open: initialOpen, remembered: false };
    const remembered = readDrillPath(user, list, chain);
    return remembered.size > 0 ? { open: remembered, remembered: true } : { open: new Map<string, string>(), remembered: false };
  });
  const [open, setOpen] = useState<OpenGroups>(initial.open);
  // A handback (issue #933) starts unremembered, since it is the sale page's own place, not this screen's; the very
  // next choice made here is this screen's own again, so from then on it is remembered exactly as a fresh visit's
  // would be (a refresh after drilling somewhere else must land there, not back on the handback's own day).
  const persists = useRef(initialOpen === undefined);
  useEffect(() => { if (persists.current) writeDrillPath(user, list, open); }, [user, list, open]);
  return {
    chain,
    setChain: (next: ChainLevel[]) => {
      setChainState(next);
      writeChain(user, list, next);
      setOpen(new Map());
      if (persists.current) clearDrillPath(user, list);
      persists.current = true;
    },
    open,
    toggle: (key: string, label: string) => {
      persists.current = true;
      setOpen((o) => toggleGroup(o, key, label));
    },
    shut: (key: string) => {
      persists.current = true;
      setOpen((o) => shutGroup(o, key));
    },
    shutAll: () => {
      persists.current = true;
      setOpen(new Map());
    },
    remembered: initial.remembered,
  };
}
export type ChainView = ReturnType<typeof useChainView>;

interface Shared {
  filter: ChainFilter;
  /** The levels in use, in order (the shop level is already left out when one shop is chosen at the top of the page). */
  chain: ChainLevel[];
  credit: boolean;
  enabled: boolean;
  view: ChainView;
  /** The sales of a group, listed with the screen's own cards and actions (Record payment). */
  renderSales: (sel: Selection) => ReactNode;
  /** Issue #975: the profit view of All sales, where a group's profit is its main figure and its sales come after it. */
  profitView?: boolean;
  /** Issue #1018: every line sold on a day, item by item; the All row above a day's categories opens onto this instead
   * of the plain sale cards (issue #1019 generalises the All row to every level; a day's stays this richer view). */
  renderDayLines?: (sel: Selection, group: SalesSummaryGroup) => ReactNode;
}

/** The groups of one level under a selection. Callers with the same arguments share one request. */
function useLevel(level: ChainLevel, chain: ChainLevel[], filter: ChainFilter, sel: Selection, enabled: boolean) {
  const time = isTimeLevel(level);
  const chosen = Object.fromEntries(Object.entries(sel).filter(([, v]) => v !== undefined)) as Selection;
  const query = useInfiniteQuery({
    queryKey: ['retail', 'sales', 'summary', level, filter, chosen],
    queryFn: ({ pageParam, signal }) =>
      retail.salesSummary({
        ...filter, ...chosen, level, chain, signal,
        ...(time ? { to: typeof pageParam === 'string' ? pageParam : chosen.to } : { offset: typeof pageParam === 'number' ? pageParam : 0 }),
      }),
    initialPageParam: undefined as string | number | undefined,
    getNextPageParam: (last) => (last.has_more ? (time ? last.next_to : last.next_offset) : undefined),
    enabled,
    placeholderData: keepPreviousData,
  });
  // A group can come twice when pages are cut by an order that moves between requests (the others are ordered by their
  // total): the first one stands, so a row is never drawn twice.
  const seen = new Set<string>();
  const items = (query.data?.pages ?? []).flatMap((p) => p.items ?? []).filter((g) => {
    const key = g.key ?? '';
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { query, items };
}

/** The way back up from the open group: "All sales > Head Office > 2026", each crumb shutting what is below it. Shared
 * with the Controls page, which keeps its own older, nested-groups behaviour (out of scope for issue #1019) and so keeps
 * its own open-groups state and this unchanged trail, not the drill-down of SalesChain below. */
export function GroupTrail({ view, rootLabel }: { view: Pick<ChainView, 'open' | 'shut' | 'shutAll'>; rootLabel: string }) {
  const crumbs = trailOf(view.open);
  if (crumbs.length === 0) return null;
  return (
    <nav aria-label="Where you are" className="rt-group-trail">
      <ol>
        <li><button type="button" className="btn-link" onClick={view.shutAll}>{rootLabel}</button></li>
        {crumbs.map((c, i) => {
          const next = crumbs[i + 1];
          return (
            <li key={c.key}>
              {next ? <button type="button" className="btn-link" onClick={() => view.shut(next.key)}>{c.label}</button> : <span aria-current="page">{c.label}</span>}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

export function SalesChain({ range, rootLabel, empty, ...shared }: Shared & { range: Selection; rootLabel: string; empty?: ReactNode }) {
  const { view } = shared;
  const crumbs = trailOf(view.open);
  const onBack = () => {
    const key = deepestKey(view.open);
    if (key) view.shut(key);
  };
  useDrillHistory(view.open.size, onBack);
  return (
    <div data-tour="sales-groups" className="rt-groups">
      <DrillTrail
        crumbs={crumbs} rootLabel={rootLabel} onRoot={view.shutAll} onJump={view.shut} onBack={onBack}
        startAgain={view.remembered} onStartAgain={view.shutAll}
      />
      <LevelList index={0} sel={range} parent="" root empty={empty} {...shared} />
    </div>
  );
}

/**
 * `lines`: the figures are summed over sale lines, so the number of sales is "in N sales" (those that hold the category or the item).
 * `levelTotal`: a Paid by group (issue #970), which shows its share of it, what Credit still owes, and the credit payments a way of
 * paying took in, instead of the ways of paying under it.
 */
function Figures({ group, credit, lines: overLines_, levelTotal, profitView = false }: { group: SalesSummaryGroup; credit: boolean; lines: boolean; levelTotal?: number; profitView?: boolean }) {
  const paidBy = levelTotal !== undefined;
  const lines = credit || paidBy ? [] : methodLines(group.by_method);
  const received = group.credit_payments_received;
  // With credit sales counted when the buyer pays (ADR-043) this profit is the profit of what was sold, not of the money received.
  const staff = useContext(StaffContext);
  const profitWord = staff && capabilityOn(staff.me, 'retail', 'credit_on_payment') ? 'profit of sales made' : 'profit';
  // The profit view (issue #975) swaps which figure leads; both are the ones the server sent, and only when it sent the profit.
  const profitFirst = profitView && group.profit_minor !== undefined;
  return (
    <>
      <span className="rt-group-total">{money(profitFirst ? (group.profit_minor ?? 0) : (group.total_minor ?? 0))}</span>{' '}
      <span className="rt-group-meta">
        {profitFirst && <>{profitWord}, sales {money(group.total_minor ?? 0)}, </>}
        {group.quantity !== undefined && <>{group.quantity} sold, </>}
        {overLines_ ? 'in ' : ''}{salesWord(group.sales_count ?? 0)}
        {paidBy && <>, {shareOf(group.total_minor ?? 0, levelTotal)} of the total</>}
        {group.unpaid_minor !== undefined && <>, {money(group.unpaid_minor)} still unpaid</>}
        {!profitFirst && group.profit_minor !== undefined && <>, {profitWord} {money(group.profit_minor)}</>}
        {!credit && (group.voided_count ?? 0) > 0 && <>, {group.voided_count} voided (not counted)</>}
      </span>{' '}
      {lines.length > 0 && <span className="rt-group-methods">{lines.map((m) => `${m.label} ${m.count}, ${money(m.totalMinor)}`).join('. ')}</span>}
      {received && (received.count ?? 0) > 0 && <span className="rt-group-methods">Credit payments received {received.count}, {money(received.total_minor ?? 0)}</span>}
    </>
  );
}

const titleOf = (level: ChainLevel, group: SalesSummaryGroup) =>
  level === 'year' || level === 'month' || level === 'day' ? periodTitle(level, group.key ?? '') : (group.label ?? group.key ?? '');

/** The sales of a group, with a word when they are whole sales that include a category or an item (their totals can be more than the line). */
function SalesUnder({ sel, renderSales }: { sel: Selection; renderSales: (sel: Selection) => ReactNode }) {
  const note = wholeSalesNote(sel);
  return (
    <>
      {note && <p className="rt-group-note">{note}</p>}
      {renderSales(sel)}
    </>
  );
}

/** The level just chosen above this one, carried down exactly one level so its one-line summary (issue #1019: "the
 * current choice summarised in one line with the total") is drawn once, right above whatever it opens onto, not once
 * per ancestor stacked down the screen; `levelTotal` is a Paid by group's share of the level it was chosen from. */
interface Above { level: ChainLevel; group: SalesSummaryGroup; sel: Selection; levelTotal?: number; key: string }

/** The real group open under `parent` at `level`, never the All row (ADR-139 decision 5): All lives in the same shared
 * open state as every other row here, so a sibling's toggle is never what decides whether All is still open, and
 * opening All is never what hides a sibling still open beside it. */
function openRealChildKey(open: OpenGroups, parent: string, level: ChainLevel): string | undefined {
  const prefix = `${parent}/${level}:`;
  for (const key of open.keys()) {
    if (!key.startsWith(prefix)) continue;
    const suffix = key.slice(prefix.length);
    if (suffix !== ALL_KEY) return suffix;
  }
  return undefined;
}

function LevelList({ index, sel, parent, root, empty, above, ...shared }: Shared & { index: number; sel: Selection; parent: string; root?: boolean; empty?: ReactNode; above?: Above }) {
  const { filter, chain, credit, enabled, view, renderSales, profitView, renderDayLines } = shared;
  const level = chain[index] ?? 'year';
  const { query, items } = useLevel(level, chain, filter, sel, enabled);
  const offline = useReportOffline();
  // Offline with no copy of this level on the phone (issue #976): say so instead of loading for ever.
  if (nothingSaved({ ...query, data: query.isPlaceholderData ? undefined : query.data }, offline, enabled)) return <NothingSaved />;
  const last = index === chain.length - 1;
  const chosenKey = openRealChildKey(view.open, parent, level);
  // A level was chosen immediately above this one whenever this is not the chain's first screen (known from the
  // chain's own static shape, not from whether its group has loaded); `above` itself still only carries that group
  // once the figures are actually in hand, which a page of the day level not yet fetched, or a query still pending
  // after a refresh, can leave undefined for a day that really was chosen there (issue #1019 review: an All offered
  // one level further down must never be left to a stale default just because of this).
  const aboveLevel = index > 0 ? chain[index - 1] : undefined;
  const aboveMissing = aboveLevel !== undefined && above === undefined;
  // ADR-139 decision 5: right above a day, the day's own total is only a category's or an item's share once one of
  // them was chosen before the day was, so no All here could honestly sum to it, and none is offered at all; a day
  // reached with neither chosen yet keeps its All, independent of whichever category or item is open beside it (both
  // share this same open state, so toggling one never closes or loses the other). Only the last level of the chain,
  // where there is nowhere further to drill into, offers this: a day followed by more than one level still drills
  // through a chosen category or item exactly as every other level does, one screen at a time. Read off the chain's
  // own shape and this level's own sel, not above.sel (which the same missing-group gap above leaves unreadable):
  // sel.categoryId/itemId already carries forward unchanged from whatever the day itself was reached under, since
  // choosing a day (selectGroup's default case) never sets either (issue #1019 review).
  const dayAbove = aboveLevel === 'day';
  const dayScoped = dayAbove && overLines('day', sel);
  const dayGroup = above?.level === 'day' ? above.group : undefined;
  const coexistAll = dayGroup !== undefined && !dayScoped && last;
  const allOpen = !dayScoped && view.open.has(pathKey(parent, level, ALL_KEY));
  // Issue #970: a Paid by group says its share of the sales of the groups beside it, which add up to the group above.
  const levelTotal = level === 'method' ? items.reduce((sum, g) => sum + (g.total_minor ?? 0), 0) : undefined;
  const summaryInner = above && (
    <>
      <span className="rt-group-title">{titleOf(above.level, above.group)}</span>{' '}
      <Figures group={above.group} credit={credit} lines={overLines(above.level, above.sel)} levelTotal={above.levelTotal} profitView={profitView} />
    </>
  );
  // Everywhere else this is a plain header: the level above is gone from the screen entirely (replaced by this one),
  // so there is no row left for it to say is open. Only a day that keeps its own All beside a chosen category or item
  // (coexistAll) leaves that day's own row (and picker) on screen too, so its row says so with aria-expanded, the
  // same as every other row still there; tapping it goes back up past it, exactly like its own breadcrumb crumb.
  const summary = above && (
    coexistAll
      ? <button type="button" className="rt-group-head" aria-expanded="true" onClick={() => view.shut(above.key)}>{summaryInner}</button>
      : <div className="rt-group-head">{summaryInner}</div>
  );
  // A day's All row opens onto every line sold that day (issue #1018); anywhere else (or a day already scoped to a
  // category or an item) All skips this level's grouping and shows the sales directly (the chain's own "Show the
  // sales here", issue #341, now always offered).
  const allContent = allOpen && (dayGroup && renderDayLines ? renderDayLines(sel, dayGroup) : <SalesUnder sel={sel} renderSales={renderSales} />);

  if (!coexistAll && allOpen) return <>{summary}{allContent}</>;

  // Away from a day that keeps its own All (coexistAll), opening a real group here still replaces the whole screen
  // with it, exactly as it always has: single screen per level, one choice at a time (issue #1019).
  if (!coexistAll && chosenKey !== undefined) {
    const group = items.find((g) => (g.key ?? '') === chosenKey);
    const path = pathKey(parent, level, chosenKey);
    // A time level's key is the date itself (Today and Yesterday need no page to have loaded to know it); any other
    // level only ever becomes "chosen" from a row already on screen, so its group is already in hand.
    if (!group && !isTimeLevel(level)) return <>{summary}<p className="loading">Loading</p></>;
    const here = selectGroup(sel, level, group ?? { key: chosenKey, from: chosenKey, to: chosenKey });
    // Issue #970: a way of paying that sold nothing here and only took in credit payments opens onto no sales.
    if (group && level === 'method' && (group.sales_count ?? 0) === 0) {
      return (
        <>
          {summary}
          <div className="rt-group-head">
            <span className="rt-group-title">{titleOf(level, group)}</span>{' '}
            <Figures group={group} credit={credit} lines={overLines(level, sel)} levelTotal={levelTotal} profitView={profitView} />
          </div>
          <p className="empty-state">No sales were paid this way here. This line only counts the credit payments received.</p>
        </>
      );
    }
    if (last) return <>{summary}<SalesUnder sel={here} renderSales={renderSales} /></>;
    return <LevelList index={index + 1} sel={here} parent={path} empty={empty} above={group ? { level, group, sel, levelTotal, key: path } : undefined} {...shared} />;
  }

  const error = shownError(query);
  const pickerOrFallback =
    query.isPending && query.fetchStatus !== 'idle' ? <p className="loading">Loading</p> :
    error ? (
      <>
        <Problem error={error} />
        <button type="button" onClick={() => void query.refetch()}>Try again</button>
      </>
    ) :
    query.data && items.length === 0 ? (
      empty ?? <p className="empty-state">{root ? (credit ? 'No credit sales found. A sale paid by Credit shows here.' : 'No sales found. A sale shows here once it is recorded with Record a sale.') : emptyChainWords(credit)}</p>
    ) : (
      <LevelPicker
        level={level} items={items} sel={sel} parent={parent} query={query} credit={credit} view={view}
        levelTotal={levelTotal} profitView={profitView} above={above} allOpen={allOpen} hideAll={dayScoped}
        aboveMissing={aboveMissing}
      />
    );

  // A real child chosen beside a day's own All (coexistAll, which only ever applies at the chain's last level, so
  // there is nowhere further to recurse into): the picker that opened it stays on screen too, so the very row just
  // tapped is still there to tap again and close (ADR-139 decision 5's "keeps All open through whatever the category
  // beside it does" the same way round, a sibling's own toggle never losing that row).
  if (chosenKey === undefined) return <>{summary}{pickerOrFallback}{allContent}</>;
  const group = items.find((g) => (g.key ?? '') === chosenKey);
  if (!group && !isTimeLevel(level)) return <>{summary}{pickerOrFallback}<p className="loading">Loading</p></>;
  const here = selectGroup(sel, level, group ?? { key: chosenKey, from: chosenKey, to: chosenKey });
  if (group && level === 'method' && (group.sales_count ?? 0) === 0) {
    return (
      <>
        {summary}
        {pickerOrFallback}
        <div className="rt-group-head">
          <span className="rt-group-title">{titleOf(level, group)}</span>{' '}
          <Figures group={group} credit={credit} lines={overLines(level, sel)} levelTotal={levelTotal} profitView={profitView} />
        </div>
        <p className="empty-state">No sales were paid this way here. This line only counts the credit payments received.</p>
      </>
    );
  }
  return <>{summary}{pickerOrFallback}<SalesUnder sel={here} renderSales={renderSales} /></>;
}

/** The picker of one level: an All row first (issue #1019), Today and Yesterday on a day level, a search box, then the
 * groups, each tapped to drill into its own full screen. */
function LevelPicker({ level, items, sel, parent, query, credit, view, levelTotal, profitView, above, allOpen, hideAll, aboveMissing }: {
  level: ChainLevel;
  items: SalesSummaryGroup[];
  sel: Selection;
  parent: string;
  query: { hasNextPage?: boolean; isFetchingNextPage?: boolean; fetchNextPage: () => unknown };
  credit: boolean;
  view: ChainView;
  levelTotal?: number;
  profitView?: boolean;
  /** The level just chosen above this one (issue #1019): All's own figures, when there is one, are its own
   * server-summed group, drawn through the same Figures every other header here uses, not a bare total and count of
   * its own (ADR-139 review: Credit's still-unpaid and the profit view's own lead were lost without it). */
  above?: Above;
  /** Whether All is open right now (ADR-139 decision 5): a sibling group can be open at the same time, both sharing
   * this level's one open state, so All's own row says so on its own button rather than by replacing this list. */
  allOpen: boolean;
  /** Right above a day already scoped to a category or an item: its own total is only that share, which no All here
   * could honestly sum to, so none is offered. */
  hideAll?: boolean;
  /** A level was chosen immediately above this one, but its group has not loaded yet (a page of it not yet fetched,
   * or a query still pending after a refresh, issue #1019 review): summing this level's own rows instead would over
   * or double count whatever the parent's own figure already counts once, so All's total is withheld, the same as a
   * first screen's own incomplete pages, rather than shown wrong while it waits. */
  aboveMissing?: boolean;
}) {
  const search = useLiveSearch();
  const title = (g: SalesSummaryGroup) => titleOf(level, g);
  const shown = filterByTitle(items, title, search.term);
  const allComplete = above !== undefined || (!aboveMissing && !query.hasNextPage);
  const allTotal = above ? (above.group.total_minor ?? 0) : items.reduce((sum, g) => sum + (g.total_minor ?? 0), 0);
  const allCount = above ? (above.group.sales_count ?? 0) : items.reduce((sum, g) => sum + (g.sales_count ?? 0), 0);
  return (
    <>
      {level === 'day' && <DayShortcuts from={sel.from} to={sel.to} onPick={(day, label) => view.toggle(pathKey(parent, level, day), label)} />}
      {items.length > 1 && (
        <SearchBox id={`sales-search-${level}`} label={`Search the ${LEVEL_PLURALS[level]}`} search={search} fetching={false} count={search.term === '' ? undefined : shown.length} />
      )}
      {search.term !== '' && shown.length === 0 ? (
        <p className="empty-state">No {LEVEL_PLURALS[level]} match &quot;{search.term}&quot;.</p>
      ) : (
        <ul className="rt-group-list">
          {!hideAll && (
            <li className="rt-group">
              <button type="button" className="rt-group-head" aria-expanded={allOpen} onClick={() => view.toggle(pathKey(parent, level, ALL_KEY), 'All')}>
                <span className="rt-group-title">All</span>{' '}
                {/* The total is the group just chosen above (the day's own header figure, for instance), the one the
                    server already summed for everything under it, drawn through Figures exactly as that group's own
                    summary line is (so Credit's still-unpaid and the profit view's own lead are never lost just
                    because this is All, not a real choice); with none above (the first screen), it is only shown
                    once every page of this level is in hand, so it is never a part read as the whole (the same rule
                    the shop rail and the Paid by share already follow). */}
                {allComplete && (
                  above
                    ? <Figures group={above.group} credit={credit} lines={overLines(above.level, above.sel)} levelTotal={above.levelTotal} profitView={profitView} />
                    : (
                      <>
                        <span className="rt-group-total">{money(allTotal)}</span>{' '}
                        <span className="rt-group-meta">{salesWord(allCount)}</span>
                      </>
                    )
                )}
              </button>
            </li>
          )}
          {shown.map((g) => (
            <li key={g.key} className="rt-group">
              <button type="button" className="rt-group-head" onClick={() => view.toggle(pathKey(parent, level, g.key ?? ''), title(g))}>
                <span className="rt-group-title">{title(g)}</span>{' '}
                <Figures group={g} credit={credit} lines={overLines(level, sel)} levelTotal={level === 'method' ? levelTotal : undefined} profitView={profitView} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {query.hasNextPage && (
        <button type="button" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          {query.isFetchingNextPage ? 'Loading' : `Show ${isTimeLevel(level) ? 'earlier' : 'more'} ${LEVEL_PLURALS[level]}`}
        </button>
      )}
    </>
  );
}
