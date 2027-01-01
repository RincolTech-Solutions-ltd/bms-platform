import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { retail, type SalesSummaryGroup, type SalesSummaryQuery } from '../../../api/retail';
import { ListRow } from '../../../app/ui/ListRow';
import { ExportButton } from '../../../app/ui/ExportButton';
import { SearchResults } from '../../../app/ui/SearchBox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import {
  ALL_LEVELS, DEFAULT_CHAIN, LEVEL_PLURALS, emptyChainWords, isTimeLevel, overLines, pathKey, periodOf, readChain, selectGroup, shutGroup, toggleGroup, trailOf, wholeSalesNote, writeChain,
  type ChainLevel, type ChainList, type OpenGroups, type Selection,
} from './sales-chain-state';
import {
  ALL_KEY, DayShortcuts, DrillTrail, LevelHead, LevelSearch, notEveryones, clearDrillPath, filterByTitle, fittedView, pathUsesLevels, readDrillPath, useDrillOpen, useMissingChoice, writeDrillPath, type Fit,
} from './drill-ui';
import { fitPath, levelsFor, spanOf } from './few-days';
import { useVisitOrder } from './reports-open';
import { searchTitle, timeTitle } from './list-chain';
import { heldWhile } from './held-answer';
import { salesWord, shareOf } from './sales-grouped-state';
import { Problem, money } from './ui';
import { TAG_WORDS, marginPercent, marginTags, marginWords, sortByMargin, type MarginFigures, type MarginSort } from './sales-margin-state';
import { NothingSaved, nothingSaved, shownError, useReportOffline } from '../../../offline/saved-report';
import { Covers } from '../covers';
import { showRange } from '../../../app/ui/PeriodPicker';

// The All sales and Credit sales lists, one level at a time (issue #1019, and issue #341 for the chain itself): shop,
// year, month, salesperson, day, paid by (issue #970), product category, item, an All row first at every level (issue
// #341's "Show the sales here" promoted to it). Issue #1060: each level is a bare list like the owner's AppSheet (the
// name, the count in small grey text, one amount), All goes on down the chain with the same choice instead of ending it
// on a flat list of sales, and the chain ends on the sale lines of the item chosen. Every figure is one the server summed
// for that group, and each level is one request that carries what was opened above it as filters. What is open lives in
// the address, one history step per level (issue #1075, useDrillOpen in drill-ui.tsx), and is remembered per user and
// list, so coming back from an opened sale, a refresh or reopening the page finds the same place. Issue #1062: every row is the catalogue's ListRow, so an item's
// name stands in full on its own line.

/** The list's own filters, passed on to every level. */
export type ChainFilter = Omit<SalesSummaryQuery, 'level' | 'chain' | 'from' | 'to' | 'sellerId' | 'categoryId' | 'itemId' | 'offset' | 'signal'>;

const whole: Fit = (open) => open;

/** The chain this user chose and the groups that are open; changing the chain closes everything. */
export function useChainView(user: string, list: ChainList, initialOpen?: OpenGroups, steps = false) {
  // Issues #1861 and #1873: on the steps each visit starts at the first one, in the usual order; what a phone kept of the order or the place
  // is neither read nor written, and an order taken now is for this visit, in the address.
  const plain = steps;
  const [kept, setChainState] = useState<ChainLevel[]>(() => readChain(user, list));
  const [visit, setVisit] = useVisitOrder(ALL_LEVELS, DEFAULT_CHAIN);
  const chain = plain ? visit : kept;
  // Issue #933: the sale page can hand back exactly what All sales had open (initialOpen) for this same business day (or
  // nothing, once that handback is stale), which wins over the address and a remembered path; otherwise (a fresh visit) the remembered path is read, so long as it still matches the
  // chain in use (a changed Group by order discards it). Issue #1075: a path already in the address (a reload, Back from a
  // sale) wins over both.
  const drill = useDrillOpen(
    () => initialOpen ?? (plain ? new Map<string, string>() : readDrillPath(user, list, chain)),
    (open) => pathUsesLevels(open, ALL_LEVELS),
    initialOpen !== undefined,
  );
  const { open } = drill;
  // A handback (issue #933) starts unremembered, since it is the sale page's own place, not this screen's; the very
  // next choice made here is this screen's own again, so from then on it is remembered exactly as a fresh visit's
  // would be (a refresh after drilling somewhere else must land there, not back on the handback's own day).
  const persists = useRef(initialOpen === undefined);
  useEffect(() => { if (persists.current && !plain) writeDrillPath(user, list, open); }, [user, list, open, plain]);
  return {
    chain,
    /** Each row is its name and one amount (issue #1861). */
    plain,
    /**
     * `push: false`: the tap already took its step (Day by day back to the levels). `steps`: the same tap leaves the days for the steps, so the
     * order is the visit's, in the address, and what this phone saved is left as it was (review of #1880).
     */
    setChain: (next: ChainLevel[], options?: { push?: boolean; steps?: boolean }) => {
      if (plain || options?.steps) setVisit(next, options);
      else {
        setChainState(next);
        writeChain(user, list, next);
      }
      drill.reset();
      if (persists.current) clearDrillPath(user, list);
      persists.current = true;
    },
    open,
    toggle: (key: string, label: string, fit: Fit = whole) => {
      persists.current = true;
      drill.go((o) => toggleGroup(fit(o), key, label));
    },
    shut: (key: string, fit: Fit = whole) => {
      persists.current = true;
      drill.go((o) => shutGroup(fit(o), key));
    },
    shutAll: () => {
      persists.current = true;
      drill.go(() => new Map());
    },
    /** Cuts the open path back above `key` in place: a choice the list no longer has (useMissingChoice). */
    trim: (key: string, fit: Fit = whole) => drill.swap((o) => shutGroup(fit(o), key)),
    /** Keeps the address and Back to what the days chosen draw (issues #1816, #1837). */
    within: drill.within,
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
  /** Issue #975: the profit view of All sales, where each row's one amount is its profit (issue #1060). */
  profitView?: boolean;
  /** Issue #1252: in the profit view, the rows of every level by their profit or by their margin. */
  marginSort?: MarginSort;
  /**
   * Issue #1060: the end of a chain that ends on the items, as the sale lines instead of the sale cards: what tapping
   * an item (or All at the item level) opens onto. `products` is the set of product ids the lines are narrowed to under a
   * category or an item (every line otherwise); `group` is the figure the row above showed, when it is in hand.
   */
  renderLines?: (sel: Selection, group: SalesSummaryGroup | undefined, products: ReadonlySet<string> | undefined) => ReactNode;
  /** Issue #1243: where the drill-down stands now, the level shown (none at the sales) and what was opened above it. */
  onHere?: (level: ChainLevel | undefined, sel: Selection) => void;
}

/** Issue #1243 (ADR-196): the chain's Export, fed the level and selection on screen. */
export interface SalesExportSpec {
  key: string;
  what: string;
  params: (level: ChainLevel | undefined, sel: Selection) => Record<string, unknown>;
  /** Offer For staff in the sheet (issue #1881). */
  staff?: boolean;
}

/** Tells the chain where it stands, once per place (issue #1243). */
function Here({ onHere, level, sel }: { onHere?: Shared['onHere']; level: ChainLevel | undefined; sel: Selection }) {
  const place = JSON.stringify([level ?? null, sel]);
  useEffect(() => { onHere?.(level, sel); }, [place]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

/** The groups of one level under a selection. Callers with the same arguments share one request. */
function useLevel(level: ChainLevel, chain: ChainLevel[], filter: ChainFilter, sel: Selection, enabled: boolean) {
  const time = isTimeLevel(level);
  const chosen = Object.fromEntries(Object.entries(sel).filter(([, v]) => v !== undefined)) as Selection;
  const queryKey = ['retail', 'sales', 'summary', level, filter, chosen];
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) =>
      retail.salesSummary({
        ...filter, ...chosen, level, chain, signal,
        ...(time ? { to: typeof pageParam === 'string' ? pageParam : chosen.to } : { offset: typeof pageParam === 'number' ? pageParam : 0 }),
      }),
    initialPageParam: undefined as string | number | undefined,
    getNextPageParam: (last) => (last.has_more ? (time ? last.next_to : last.next_offset) : undefined),
    enabled,
    // Only a search keeps the last groups, dimmed, while the next ones load: never other days, another shop or another filter (issue #1749).
    placeholderData: heldWhile(['buyer'], queryKey),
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

export function SalesChain({ range, rootLabel, empty, exporting, ...shared }: Shared & { range: Selection; rootLabel: string; empty?: ReactNode; exporting?: SalesExportSpec }) {
  // As ListChain: an opened period with none of the days is closed at once (issue #1758), few days draw no year and no month (issue #1837),
  // and the address and Back follow. `chain` is the whole order; `drawn` is what these days show of it.
  const drawn = levelsFor(shared.chain, spanOf(range));
  const order = shared.chain.join();
  const view = fittedView(shared.view, (open) => fitPath(open, shared.chain, { from: range.from, to: range.to }));
  const { within } = shared.view;
  useEffect(() => within((open) => fitPath(open, order.split(','), { from: range.from, to: range.to })), [within, order, range.from, range.to]);
  const crumbs = trailOf(view.open);
  const [here, setHere] = useState<{ level?: ChainLevel; sel: Selection }>({ level: drawn[0], sel: range });
  return (
    <div data-tour="sales-groups" className="rt-groups">
      {exporting && <ExportButton exportKey={exporting.key} what={exporting.what} staff={exporting.staff} params={exporting.params(here.level, here.sel)} />}
      <DrillTrail
        crumbs={crumbs} rootLabel={rootLabel} onRoot={view.shutAll} onJump={view.shut} backButton={false}
      />
      {drawn.length === 0
        ? <><Here onHere={(level, sel) => setHere({ level, sel })} level={undefined} sel={range} />{shared.renderSales(range)}</>
        : <LevelList index={0} sel={range} parent="" root empty={empty} onHere={exporting ? (level, sel) => setHere({ level, sel }) : undefined} {...shared} chain={drawn} view={view} />}
    </div>
  );
}

/** The words under a row's name (issue #1060): the count of sales in small grey text, nothing else but what a level
 * cannot do without (a Paid by group's share and the credit payments it took in, what Credit still owes). No second amount. */
export function rowMeta(group: SalesSummaryGroup, lines: boolean, levelTotal?: number): string {
  let words = `${lines ? 'in ' : ''}${salesWord(group.sales_count ?? 0)}`;
  if (levelTotal !== undefined) words += `, ${shareOf(group.total_minor ?? 0, levelTotal)} of the total`;
  if (group.unpaid_minor !== undefined && group.unpaid_minor > 0) words += `, ${money(group.unpaid_minor)} still unpaid`;
  // Issue #970: a way of paying also counts the credit payments it took in, which its sales alone do not show.
  const received = group.credit_payments_received;
  if (received && (received.count ?? 0) > 0) words += `, credit payments received ${received.count}, ${money(received.total_minor ?? 0)}`;
  return words;
}

/** The one amount a row shows (issue #1060): the money taken, or the profit when the Profit switch is on (issue #975);
 * a profit the server did not send (or a sum some group lacks it for) is withheld, never the cash shown in its place. */
const rowAmount = (group: SalesSummaryGroup, profitView: boolean): number | undefined =>
  profitView ? group.profit_minor : (group.total_minor ?? 0);

/** A row's sales and profit, as the margin helper reads them: total_minor is the row's sales. */
const marginOf = (group: SalesSummaryGroup): MarginFigures => ({ salesMinor: group.total_minor, profitMinor: group.profit_minor });

/**
 * The margin under a row's profit (issue #1252): "28% of sales" beside the count, the best or lowest tag in words, and a thin
 * neutral meter filled to the margin. The percent is text; the meter only repeats it, with its own label. No sales is a hyphen
 * and no meter.
 */
function MarginLine({ group, tag, alone = false }: { group: SalesSummaryGroup; tag?: 'best' | 'lowest'; /** Nothing stands before it. */ alone?: boolean }) {
  const percent = marginPercent(marginOf(group));
  const filled = percent === null ? 0 : Math.min(100, Math.max(0, percent));
  return (
    <>
      {!alone && ', '}<span className="rt-margin">{marginWords(marginOf(group))}</span>
      {percent === null && <span className="visually-hidden"> no sales, so no margin</span>}
      {tag && <>{', '}<span className="rt-margin-tag">{TAG_WORDS[tag]}</span></>}
      {percent !== null && (
        <span className="rt-margin-meter" role="meter" aria-label={`Margin ${percent}% of sales`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={filled}>
          <svg viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true" focusable="false">
            <rect className="rt-margin-track" x="0" y="0" width="100" height="4" rx="2" />
            <rect className="rt-margin-fill" x="0" y="0" width={filled} height="4" rx="2" />
          </svg>
        </span>
      )}
    </>
  );
}

/** One row of a level, drawn as the catalogue draws an item (issue #1062, ListRow): the name in full on its own line,
 * wrapping when long, the count in small grey text under it, one amount on the right and a chevron, at least 56px. In the
 * profit view a row whose profit the server sent also says its margin (issue #1252). */
function Row({ title, group, lines, levelTotal, profitView = false, tag, plain = false, onClick }: {
  title: string;
  /** Absent: the figure is not whole yet (a later page, a parent still loading), so the row shows the name alone. */
  group?: SalesSummaryGroup;
  lines: boolean;
  levelTotal?: number;
  profitView?: boolean;
  /** The best or lowest margin of the level's rows. */
  tag?: 'best' | 'lowest';
  /** The name and the amount alone (issue #1861): no count; the margin stays in the profit view, and how a way of paying did. */
  plain?: boolean;
  onClick?: () => void;
}) {
  const amount = group && rowAmount(group, profitView);
  const bare = plain && amount !== undefined && levelTotal === undefined;
  const meta = group && (profitView && group.profit_minor !== undefined
    ? <>{!bare && rowMeta(group, lines, levelTotal)}<MarginLine group={group} tag={tag} alone={bare} /></>
    : bare ? undefined : rowMeta(group, lines, levelTotal));
  return <ListRow title={title} meta={meta} amount={amount !== undefined ? money(amount) : undefined} onClick={onClick} />;
}

const titleOf = (level: ChainLevel, group: SalesSummaryGroup, sel: Selection) =>
  timeTitle(level, group.key ?? '', sel) ?? group.label ?? group.key ?? '';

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

/**
 * The end of the chain on All sales (issue #1060): the sale lines under what was chosen, never whole sales. Under a
 * category or an item the lines are only that share, so the products it covers are read first from the summary's own
 * finest level (a product id per group; an item with sizes and colours is all of its variants, issue #384) and only
 * those lines are listed; their sum is then the very figure the row above showed.
 */
function LinesUnder({ sel, group, filter, enabled, renderLines }: {
  sel: Selection;
  group?: SalesSummaryGroup;
  filter: ChainFilter;
  enabled: boolean;
  renderLines: NonNullable<Shared['renderLines']>;
}) {
  const narrowed = !!sel.categoryId || !!sel.itemId;
  const { query, items } = useLevel('variant', ['variant'], filter, sel, enabled && narrowed);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;
  useEffect(() => {
    if (narrowed && hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [narrowed, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  const offline = useReportOffline();
  if (!narrowed) return <>{renderLines(sel, group, undefined)}</>;
  if (nothingSaved({ ...query, data: query.isPlaceholderData ? undefined : query.data }, offline, enabled)) return <NothingSaved />;
  const error = shownError(query);
  if (error || isFetchNextPageError) {
    return <Problem error={error ?? query.error} retry={() => void (isFetchNextPageError ? fetchNextPage() : query.refetch())} />;
  }
  if (!query.data || query.isPlaceholderData || hasNextPage) return <p className="loading">Loading</p>;
  return <>{renderLines(sel, group, new Set(items.map((g) => g.key ?? '')))}</>;
}

/** The level just chosen above this one: its own server-summed figures are what the All row of this level shows. */
interface Above { level: ChainLevel; group: SalesSummaryGroup; sel: Selection; /** Of the last search still, while the next one loads. */ held?: boolean }

/** The real group open under `parent` at `level`, never the All row. */
function openRealChildKey(open: OpenGroups, parent: string, level: ChainLevel): string | undefined {
  const prefix = `${parent}/${level}:`;
  for (const key of open.keys()) {
    if (!key.startsWith(prefix)) continue;
    const suffix = key.slice(prefix.length);
    // A direct child only: a key further down (under this level's All) also starts with the prefix.
    if (suffix !== ALL_KEY && !suffix.includes('/')) return suffix;
  }
  return undefined;
}

/** Where the open path ends, read from its keys alone: the level listed there (none at the end of the chain) and what was chosen on the way. */
function openPlace(open: OpenGroups, chain: ChainLevel[], index: number, sel: Selection, parent: string): { level: ChainLevel | undefined; sel: Selection } {
  const level = chain[index];
  if (level === undefined) return { level, sel };
  const all = pathKey(parent, level, ALL_KEY);
  if (open.has(all)) return openPlace(open, chain, index + 1, sel, all);
  const key = openRealChildKey(open, parent, level);
  if (key === undefined) return { level, sel };
  return openPlace(open, chain, index + 1, selectGroup(sel, level, isTimeLevel(level) ? periodOf(key) : { key }), pathKey(parent, level, key));
}

/** The groups of a first screen summed into the All row's own figures, once every page is in hand; a figure some group
 * lacks (profit, still unpaid) is left out rather than summed from a part. */
function summed(items: SalesSummaryGroup[]): SalesSummaryGroup {
  const sum = (pick: (g: SalesSummaryGroup) => number | undefined) =>
    items.every((g) => pick(g) !== undefined) ? items.reduce((n, g) => n + (pick(g) ?? 0), 0) : undefined;
  return {
    key: ALL_KEY, label: 'All',
    total_minor: sum((g) => g.total_minor ?? 0), sales_count: sum((g) => g.sales_count ?? 0),
    profit_minor: sum((g) => g.profit_minor), unpaid_minor: sum((g) => g.unpaid_minor),
  };
}

function LevelList({ index, sel, parent, root, empty, above, ...shared }: Shared & { index: number; sel: Selection; parent: string; root?: boolean; empty?: ReactNode; above?: Above }) {
  const { filter, chain, credit, enabled, view, renderSales, profitView, marginSort, renderLines } = shared;
  const level = chain[index] ?? 'year';
  const { query, items } = useLevel(level, chain, filter, sel, enabled);
  const offline = useReportOffline();
  // A choice the rows do not hold (a stale, paged or hand-typed key in the address) is cut back once every page is in (#1075).
  const picked = openRealChildKey(view.open, parent, level);
  const missing = picked !== undefined && !isTimeLevel(level) && !items.some((g) => (g.key ?? '') === picked);
  const settled = query.data !== undefined && !query.isPlaceholderData && !query.isFetching;
  useMissingChoice(missing, { settled, hasNextPage: query.hasNextPage, isFetchingNextPage: query.isFetchingNextPage, fetchNextPage: query.fetchNextPage }, () => view.trim(pathKey(parent, level, picked ?? '')));
  // Offline with no copy of this level on the phone (issue #976): say so instead of loading for ever.
  if (nothingSaved({ ...query, data: query.isPlaceholderData ? undefined : query.data }, offline, enabled)) return <NothingSaved />;
  const last = index === chain.length - 1;
  const filtered = !!sel.categoryId || !!sel.itemId;
  // The end of the chain: on a chain that ends on the items, the sale lines (All sales, issue #1060); otherwise the
  // sale cards, whole sales (Credit sales with Record payment, All sales grouped by amount (issue #983), or a Group by
  // order that ends on another level).
  const endsOnLines = renderLines !== undefined && (level === 'item' || level === 'variant');
  const end = (here: Selection, group?: SalesSummaryGroup) => (
    <>
      <Here onHere={shared.onHere} level={undefined} sel={here} />
      {endsOnLines && renderLines
        ? <LinesUnder sel={here} group={group} filter={filter} enabled={enabled} renderLines={renderLines} />
        : <SalesUnder sel={here} renderSales={renderSales} />}
    </>
  );
  // Issue #970: a Paid by group says its share of the sales of the groups beside it, which add up to the group above.
  const levelTotal = level === 'method' ? items.reduce((sum, g) => sum + (g.total_minor ?? 0), 0) : undefined;
  // The All row's figures (ADR-140 decision 2): the group chosen just above, the server's own sum of everything under
  // it; on the first screen the sum of its groups once every page is in hand; otherwise (a parent not in hand yet) none.
  const complete = query.data !== undefined && !query.isPlaceholderData && !query.hasNextPage;
  const allGroup = above ? (above.held ? undefined : above.group) : index === 0 && complete ? summed(items) : undefined;
  // Rule 28: whole sales under a category or an item add up to more than that share, so a chain that ends on whole
  // sales offers no All at its last level below such a choice; the sale lines (endsOnLines) are only that share.
  const offersAll = !(last && filtered && !endsOnLines);
  // The groups of the last search while this one loads: a level or a list opened from one takes no figure from it.
  const held = query.isPlaceholderData;
  const allKey = pathKey(parent, level, ALL_KEY);

  // Issue #1060: All skips this level and goes on down the chain with the same choice, as AppSheet's All does (All
  // days, then the categories of every day); only at the end of the chain does it open onto the lines or the sales.
  if (offersAll && view.open.has(allKey)) {
    if (last) return end(sel, allGroup);
    return <LevelList index={index + 1} sel={sel} parent={allKey} empty={empty} above={allGroup ? { level, group: allGroup, sel } : undefined} {...shared} />;
  }

  const chosenKey = openRealChildKey(view.open, parent, level);
  if (chosenKey !== undefined) {
    const group = items.find((g) => (g.key ?? '') === chosenKey);
    const path = pathKey(parent, level, chosenKey);
    // A time level's key is the date itself (Today and Yesterday need no page to have loaded to know it); any other
    // level only ever becomes "chosen" from a row already on screen, so its group is already in hand.
    if (!group && !isTimeLevel(level)) {
      // The levels below wait too, so the place is said from here, down to the last group opened: an export never takes the last days.
      const place = <Here onHere={shared.onHere} {...openPlace(view.open, chain, index, sel, parent)} />;
      // The level's read failed with nothing in hand: say so with Try again, never Loading for ever (review of 3b52dde).
      const failed = query.data === undefined ? shownError(query) : null;
      if (failed) {
        return (
          <>
            {place}
            <Problem error={failed} retry={() => void query.refetch()} />
          </>
        );
      }
      return <>{place}<p className="loading">Loading</p></>;
    }
    const here = selectGroup(sel, level, group ?? periodOf(chosenKey));
    // Issue #970: a way of paying that sold nothing here and only took in credit payments opens onto no sales.
    if (group && level === 'method' && (group.sales_count ?? 0) === 0) {
      return <p className="empty-state">No sales were paid this way here. This line only counts the credit payments received.</p>;
    }
    if (last) return end(here, held ? undefined : group);
    return <LevelList index={index + 1} sel={here} parent={path} empty={empty} above={group ? { level, group, sel, held } : undefined} {...shared} />;
  }

  const error = shownError(query);
  // Said while the groups load too, so an export of the list never takes the last days or shop.
  const place = <Here onHere={shared.onHere} level={level} sel={sel} />;
  if (query.isPending && query.fetchStatus !== 'idle') return <>{place}<p className="loading">Loading</p></>;
  if (error) {
    return (
      <>
        {place}
        <Problem error={error} retry={() => void query.refetch()} />
      </>
    );
  }
  if (query.data && items.length === 0) {
    return <>{place}{empty ?? <p className="empty-state">{root ? (credit ? 'No credit sales found. A sale paid by Credit shows here.' : 'No sales found. A sale shows here once it is recorded with Sell.') : emptyChainWords(credit)}</p>}</>;
  }
  return (
    <>
      {place}
      <LevelHead name={view.plain ? LEVEL_PLURALS[level] : undefined}>{(!view.plain || notEveryones(query.data?.pages[0]?.covers)) && <Covers of={query.data?.pages[0]?.covers} days={view.plain ? undefined : showRange(sel.from ?? '', sel.to ?? '')} />}</LevelHead>
      <LevelPicker
        level={level} items={items} sel={sel} parent={parent} query={query} view={view}
        levelTotal={levelTotal} profitView={profitView} marginSort={marginSort} above={above} allGroup={allGroup} offersAll={offersAll} few={!chain.includes('year') && !chain.includes('month')}
      />
    </>
  );
}

/** The picker of one level: a search box on a long level, All first (issue #1019), then the rows of this level only,
 * each tapped to go one level down, and Today and Yesterday under a day level's rows. */
function LevelPicker({ level, items, sel, parent, query, view, levelTotal, profitView, marginSort = 'profit', above, allGroup, offersAll, few }: {
  level: ChainLevel;
  items: SalesSummaryGroup[];
  sel: Selection;
  parent: string;
  query: { isPlaceholderData?: boolean; hasNextPage?: boolean; isFetchingNextPage?: boolean; fetchNextPage: () => unknown };
  view: ChainView;
  levelTotal?: number;
  profitView?: boolean;
  marginSort?: MarginSort;
  above?: Above;
  /** All's own figures; absent while they are not whole (a parent not in hand, a first screen with pages to come). */
  allGroup?: SalesSummaryGroup;
  offersAll: boolean;
  /** No year and no month is drawn: the days are the first level of time. */
  few: boolean;
}) {
  const search = useLiveSearch();
  const title = (g: SalesSummaryGroup) => titleOf(level, g, sel);
  const found = filterByTitle(items, (g) => searchTitle(level, g.key, title(g)), search.term);
  // Issue #1252: in the profit view the rows go by their profit or their margin, the best and lowest margin tagged among them
  // (All, the sum of them all, stays first and untagged). The periods (newest first, earlier ones loaded after them) and Paid
  // by (its fixed order) keep their own order under the default Sort by profit; only Sort by margin, asked for, reorders them.
  const keepsOrder = isTimeLevel(level) || level === 'method';
  const shown = profitView && !(keepsOrder && marginSort === 'profit') ? sortByMargin(found, marginSort, marginOf) : found;
  const tags = profitView ? marginTags(shown, (g) => g.key ?? '', marginOf) : new Map<string, 'best' | 'lowest'>();
  const lines = overLines(level, sel);
  return (
    <>
      <LevelSearch id={`sales-search-${level}`} label={`Search the ${LEVEL_PLURALS[level]}`} search={search} rows={items.length} count={search.term === '' ? undefined : shown.length} />
      <SearchResults fetching={query.isPlaceholderData ?? false}>
      {search.term !== '' && shown.length === 0 ? (
        <p className="empty-state">No {LEVEL_PLURALS[level]} match &quot;{search.term}&quot;.</p>
      ) : (
        <ul className="row-list rt-drill-list">
          {/* Issue #1410: the only year there is says the same as All, so it is said once; so does the only day of a few (issue #1837). */}
          {offersAll && !((level === 'year' || (level === 'day' && few)) && items.length === 1 && !query.hasNextPage) && (
            <Row
              title="All" group={allGroup} profitView={profitView} plain={view.plain}
              lines={above ? overLines(above.level, above.sel) : false}
              onClick={() => view.toggle(pathKey(parent, level, ALL_KEY), `All ${LEVEL_PLURALS[level]}`)}
            />
          )}
          {shown.map((g) => (
            <Row key={g.key} title={title(g)} group={g} lines={lines} levelTotal={level === 'method' ? levelTotal : undefined} profitView={profitView} plain={view.plain} tag={tags.get(g.key ?? '')} onClick={() => view.toggle(pathKey(parent, level, g.key ?? ''), title(g))} />
          ))}
        </ul>
      )}
      </SearchResults>
      {/* Today and Yesterday right under the rows (above Show earlier days), so All is the first row on the day screen too (issue #1060). */}
      {level === 'day' && !view.plain && <DayShortcuts from={sel.from} to={sel.to} onPick={(day, label) => view.toggle(pathKey(parent, level, day), label)} />}
      {query.hasNextPage && (
        <button type="button" disabled={query.isFetchingNextPage || query.isPlaceholderData} onClick={() => void query.fetchNextPage()}>
          {query.isFetchingNextPage ? 'Loading' : `Show ${isTimeLevel(level) ? 'earlier' : 'more'} ${LEVEL_PLURALS[level]}`}
        </button>
      )}
    </>
  );
}
