import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { useContext, useState, type ReactNode } from 'react';
import { retail, type SalesSummaryGroup, type SalesSummaryQuery } from '../../../api/retail';
import {
  LEVEL_PLURALS, emptyChainWords, isTimeLevel, offersSales, overLines, pathKey, readChain, selectGroup, shutGroup, toggleGroup, trailOf, wholeSalesNote, writeChain,
  type ChainLevel, type ChainList, type OpenGroups, type Selection,
} from './sales-chain-state';
import { StaffContext } from '../context';
import { capabilityOn } from './permissions';
import { methodLines, periodTitle, salesWord, shareOf } from './sales-grouped-state';
import { Problem, money } from './ui';
import { NothingSaved, nothingSaved, shownError, useReportOffline } from '../../../offline/saved-report';

// The All sales and Credit sales lists grouped by a chain of levels the user chose (issue #341): shop, year, month,
// salesperson, day, paid by (issue #970), product category, item, with a summary at every level. Every header is a figure the server summed
// for that group, and each level is one request that carries what was opened above it as filters. What is open lives
// in the screen (useChainView), so coming back from an opened sale finds the same groups open.

/** The list's own filters, passed on to every level. */
export type ChainFilter = Omit<SalesSummaryQuery, 'level' | 'chain' | 'from' | 'to' | 'sellerId' | 'categoryId' | 'itemId' | 'offset' | 'signal'>;

/** The chain this user chose and the groups that are open; changing the chain closes everything. */
export function useChainView(user: string, list: ChainList, initialOpen?: OpenGroups) {
  const [chain, setChainState] = useState<ChainLevel[]>(() => readChain(user, list));
  const [open, setOpen] = useState<OpenGroups>(() => initialOpen ?? new Map());
  return {
    chain,
    setChain: (next: ChainLevel[]) => {
      setChainState(next);
      writeChain(user, list, next);
      setOpen(new Map());
    },
    open,
    toggle: (key: string, label: string) => setOpen((o) => toggleGroup(o, key, label)),
    shut: (key: string) => setOpen((o) => shutGroup(o, key)),
    shutAll: () => setOpen(new Map()),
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
  /** Issue #1018: every line sold on a day, item by item; the All row above the day's categories opens onto this. */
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

/** The way back up from the open group: "All sales > Head Office > 2026", each crumb shutting what is below it. Shared with the Controls page. */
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
  return (
    <div data-tour="sales-groups" className="rt-groups">
      <GroupTrail view={shared.view} rootLabel={rootLabel} />
      <LevelList index={0} sel={range} parent="" root empty={empty} {...shared} />
    </div>
  );
}

function LevelList({ index, sel, parent, root, empty, ...shared }: Shared & { index: number; sel: Selection; parent: string; root?: boolean; empty?: ReactNode }) {
  const { filter, chain, credit, enabled } = shared;
  const level = chain[index] ?? 'year';
  const { query, items } = useLevel(level, chain, filter, sel, enabled);
  const offline = useReportOffline();
  // Offline with no copy of this level on the phone (issue #976): say so instead of loading for ever.
  if (nothingSaved({ ...query, data: query.isPlaceholderData ? undefined : query.data }, offline, enabled)) return <NothingSaved />;
  if (query.isPending && query.fetchStatus !== 'idle') return <p className="loading">Loading</p>;
  const error = shownError(query);
  if (error) {
    return (
      <>
        <Problem error={error} />
        <button type="button" onClick={() => void query.refetch()}>Try again</button>
      </>
    );
  }
  // Issue #970: a Paid by group says its share of the sales of the groups beside it, which add up to the group above.
  const levelTotal = level === 'method' ? items.reduce((sum, g) => sum + (g.total_minor ?? 0), 0) : undefined;
  if (query.data && items.length === 0) {
    return empty ?? <p className="empty-state">{root ? (credit ? 'No credit sales found. A sale paid by Credit shows here.' : 'No sales found. A sale shows here once it is recorded with Record a sale.') : emptyChainWords(credit)}</p>;
  }
  return (
    <>
      <ul className="rt-group-list">
        {items.map((g) => (
          <GroupRow key={g.key} index={index} level={level} group={g} sel={sel} parent={parent} levelTotal={levelTotal} {...shared} />
        ))}
      </ul>
      {query.hasNextPage && (
        <button type="button" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          {query.isFetchingNextPage ? 'Loading' : `Show ${isTimeLevel(level) ? 'earlier' : 'more'} ${LEVEL_PLURALS[level]}`}
        </button>
      )}
    </>
  );
}

/**
 * `lines`: the figures are summed over sale lines, so the number of sales is "in N sales" (those that hold the category or the item).
 * `levelTotal`: a Paid by group (issue #970), which shows its share of it, what Credit still owes, and the credit payments a way of
 * paying took in, instead of the ways of paying under it.
 */
function Figures({ group, credit, lines: overLines, levelTotal, profitView = false }: { group: SalesSummaryGroup; credit: boolean; lines: boolean; levelTotal?: number; profitView?: boolean }) {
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
        {overLines ? 'in ' : ''}{salesWord(group.sales_count ?? 0)}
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

// JUSTIFICATION-A3: AllDayRow is the one small component the All row above a day's categories needs (issue #1018), the
// day's own header button and body reused so it keeps the 48px touch target the categories have; a day with no
// renderDayLines (a chain the screen does not wire it for) draws exactly as before.
// It opens and closes through the chain's shared OpenGroups under a reserved path key, not a state of its own, so it
// survives exactly what a category row survives: a sibling row's own toggle, and the breadcrumb shutting what is
// inside the day (both proved in sales-chain.dom.test.tsx). Neither it nor a category row pushes a browser history
// entry of its own (that is the whole chain's own limit, not something this row changes), so there is no literal
// phone Back to test beyond what the breadcrumb test already covers. It draws Figures itself (ADR-139, rule 28 of
// docs/ui-rules.md), so a Credit sales All row says what is still owed and a profit-view All row leads with profit,
// exactly as the day's own header does beside it, never a total or a count of its own.
export function AllDayRow({ group, sel, path, view, credit, profitView, renderLines }: {
  group: SalesSummaryGroup; sel: Selection; path: string; view: ChainView; credit: boolean; profitView?: boolean;
  renderLines: (sel: Selection, group: SalesSummaryGroup) => ReactNode;
}) {
  const allPath = pathKey(path, 'all', '');
  const isOpen = view.open.has(allPath);
  const bodyId = `group-${allPath.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  return (
    <div className="rt-group">
      <button type="button" className="rt-group-head" aria-expanded={isOpen} aria-controls={isOpen ? bodyId : undefined} onClick={() => view.toggle(allPath, 'All')}>
        <span className="rt-group-title">All</span>{' '}
        <Figures group={group} credit={credit} lines={false} profitView={profitView} />
      </button>
      {isOpen && <div className="rt-group-body" id={bodyId}>{renderLines(sel, group)}</div>}
    </div>
  );
}

function GroupRow({ index, level, group, sel, parent, levelTotal, ...shared }: Shared & { index: number; level: ChainLevel; group: SalesSummaryGroup; sel: Selection; parent: string; levelTotal?: number }) {
  const { credit, chain, view, renderSales, profitView, renderDayLines } = shared;
  const key = group.key ?? '';
  const path = pathKey(parent, level, key);
  const title = titleOf(level, group);
  const last = index === chain.length - 1;
  const bodyId = `group-${path.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  const isOpen = view.open.has(path);
  const here = selectGroup(sel, level, { key, from: group.from, to: group.to });
  return (
    <li className="rt-group">
      {/* No aria-label: the visible words are the name, so the profit, the voided note and the methods are read too. */}
      <button type="button" className="rt-group-head" aria-expanded={isOpen} aria-controls={isOpen ? bodyId : undefined} onClick={() => view.toggle(path, title)}>
        <span className="rt-group-title">{title}</span>{' '}
        <Figures group={group} credit={credit} lines={overLines(level, sel)} levelTotal={levelTotal} profitView={profitView} />
      </button>
      {isOpen && (
        <div className="rt-group-body" id={bodyId}>
          {/* Issue #970: a way of paying that sold nothing here and only took in credit payments opens onto no sales. */}
          {level === 'method' && (group.sales_count ?? 0) === 0 ? (
            <p className="empty-state">No sales were paid this way here. This line only counts the credit payments received.</p>
          ) : last ? (
            <SalesUnder sel={here} renderSales={renderSales} />
          ) : (
            <>
              {/* Review of #1020: never above a day reached under a category or an item (Category or Item above Day in the
                  chosen chain). There `overLines` is true and the day's own total is that category's or item's share, summed
                  over matching lines, not whole sales; GET /retail/sales still returns a matching sale's every line, so the
                  two would disagree. The issue's own ask is the plain day-first chain, where this never applies. */}
              {level === 'day' && renderDayLines && !here.categoryId && !here.itemId && (
                <AllDayRow group={group} sel={here} path={path} view={view} credit={credit} profitView={profitView} renderLines={renderDayLines} />
              )}
              <LevelList index={index + 1} sel={here} parent={path} {...shared} />
              {offersSales(chain, index) && <SalesButton day={level === 'day'} sel={here} renderSales={renderSales} />}
            </>
          )}
        </div>
      )}
    </li>
  );
}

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

/** A group that opens onto more groups can still show its sales: on request, so the groups stay the first thing seen. */
function SalesButton({ day, sel, renderSales }: { day: boolean; sel: Selection; renderSales: (sel: Selection) => ReactNode }) {
  const [shown, setShown] = useState(false);
  const what = day ? 'the sales of this day' : 'the sales here';
  return (
    <div className="rt-day-sales">
      <button type="button" aria-expanded={shown} onClick={() => setShown(!shown)}>{shown ? `Hide ${what}` : `Show ${what}`}</button>
      {shown && <SalesUnder sel={sel} renderSales={renderSales} />}
    </div>
  );
}
