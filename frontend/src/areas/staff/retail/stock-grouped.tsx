import { useEffect, useRef, type ReactNode } from 'react';
import { retail, type StockChainLevel, type StockLevel, type StockSummaryGroup } from '../../../api/retail';
import { WORDS } from '../../../app/glossary';
import { RowChevron } from '../../../app/ui/ListRow';
import { icons } from '../../../components/icons';
import { useStaff } from '../context';
import { ListChain, type LevelDrawn, type ListExport, type ListViewState, type TreeKind } from './list-chain';
import { STOCK_PLURALS, itemsWord, type ListSelection } from './list-chain-state';
import { money, useBranchName } from './ui';

// The stock list grouped by category and shop (issue #350): how many items each group holds, what the owner paid for them and what
// they can be sold for (issue #1394), summed by the server (GET /retail/stock/summary) with the search, category, negative and
// stock-level filters of the list. A heading that stays in view names the shop the totals cover and the two amounts. The items of
// an opened group are the screen's own stock table (stock.tsx), so Correct on a stock row works inside the grouped view.

/** The stock list's own filters, passed to every level. */
export interface StockFilter {
  query: string;
  categoryId: string;
  negativeOnly: boolean;
  level: StockLevel | '';
  includeClosed: boolean;
  includeInactive: boolean;
}

/** Which amounts there are: those the server sent (ADR-055: neither without retail.profit.read in every shop covered). */
interface Columns { paid: boolean; sell: boolean }

const count = (c: Columns) => Number(c.paid) + Number(c.sell);

/** "2 items have no buying price": what was paid for them is missing, so the amount shown is too low. */
export function warningsOf(g: StockSummaryGroup): string[] {
  const said: string[] = [];
  const unpriced = g.no_buying_price_count ?? 0;
  const below = g.negative_count ?? 0;
  if (unpriced > 0) said.push(`${itemsWord(unpriced)} ${unpriced === 1 ? 'has' : 'have'} no buying price, so you paid more than this`);
  if (below > 0) said.push(`${itemsWord(below)} below zero`);
  return said;
}

/** One total; its heading is over the list, so the name is for a screen reader, and shows when large text stacks the amounts. */
function Total({ name, minor }: { name: string; minor: number | undefined }) {
  const [code, amount] = money(minor ?? 0).split(' ');
  return <span className="ps-figure"><span className="ps-figure-name">{name} </span><span className="sw-amount"><small>{code} </small>{amount}</span></span>;
}

function Row({ name, group, columns, onOpen }: { name: string; group: StockSummaryGroup; columns: Columns; onOpen: () => void }) {
  const said = warningsOf(group);
  return (
    <li>
      <button type="button" className="ps-line sw-line" onClick={onOpen}>
        <span className="ps-name">
          <span className="ps-title"><span>{name} </span><span className="ps-note">{itemsWord(group.items_count ?? 0)} </span></span>
          <RowChevron />
        </span>
        {count(columns) > 0 && (
          <span className="ps-figures">
            {columns.paid && <Total name={WORDS.youPaid} minor={group.cost_minor} />}
            {columns.sell && <Total name={WORDS.youCanSellItFor} minor={group.value_minor} />}
          </span>
        )}
        {said.length > 0 && <span className="ps-warning"><span aria-hidden="true">{icons.warning}</span>{said.join('. ')}</span>}
      </button>
    </li>
  );
}

/**
 * The heading that stays in view (issue #1394): the shop or shops the totals cover, then the names of the amounts. It sticks under
 * whatever already sticks above it, the top bar and on a phone the search, measured because both grow with the text.
 */
function Heading({ covers, about, columns }: { covers: string; about: string; columns: Columns }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    const over = ['.staff-bar', '.find-bar'].flatMap((s) => document.querySelector<HTMLElement>(s) ?? []);
    if (!el) return;
    const measure = () => {
      const height = over.filter((o) => getComputedStyle(o).position === 'sticky').reduce((sum, o) => sum + o.getBoundingClientRect().height, 0);
      // One pixel under, so no row shows through between the two.
      el.style.setProperty('--sw-top', `${Math.max(0, Math.floor(height) - 1)}px`);
    };
    measure();
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    over.forEach((o) => observer?.observe(o));
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, []);
  return (
    <div className="sw-head" ref={ref}>
      <h2 className="sw-title"><span className="sw-covers">{covers}:</span> <span>{about}</span></h2>
      {count(columns) > 0 && (
        <div className="ps-headings" data-columns={count(columns)} aria-hidden="true">
          {columns.paid && <span>{WORDS.youPaid}</span>}
          {columns.sell && <span>{WORDS.youCanSellItFor}</span>}
        </div>
      )}
    </div>
  );
}

const NO_COLUMNS: Columns = { paid: false, sell: false };

/** One level: the heading, the total of everything in it, then a block for each category or shop. */
function Worth({ at, covers, narrowed }: { at: LevelDrawn<StockChainLevel, StockSummaryGroup>; covers: string; narrowed: boolean }) {
  const { level, groups, total, closed, onAll, onOpen } = at;
  const some = total ?? groups[0];
  const columns: Columns = { paid: some?.cost_minor !== undefined, sell: some?.value_minor !== undefined };
  const about = count(columns) === 0 ? 'your stock' : narrowed ? 'what the items shown are worth' : 'what your stock is worth';
  return (
    <>
      <Heading covers={covers} about={about} columns={columns} />
      {count(columns) > 0 && <p className="hint sw-hint">Totals for all the stock on the shelf, not the price of one item.</p>}
      {closed > 0 && <p className="hint sw-hint">Not counted: {closed === 1 ? '1 closed shop' : `${closed} closed shops`} with stock.</p>}
      <ul className="ps-list" data-columns={count(columns)} aria-label={level === 'category' ? 'Categories' : 'Shops'}>
        {onAll && <Row name={level === 'category' ? 'All categories' : 'All shops'} group={total ?? {}} columns={total ? columns : NO_COLUMNS} onOpen={onAll} />}
        {groups.map((g) => <Row key={g.key} name={g.label ?? g.key ?? ''} group={g} columns={columns} onOpen={() => onOpen(g)} />)}
      </ul>
    </>
  );
}

const kindFor = (f: StockFilter, draw: (at: LevelDrawn<StockChainLevel, StockSummaryGroup>) => ReactNode): TreeKind<StockChainLevel, StockSummaryGroup> => ({
  name: 'stock',
  plurals: STOCK_PLURALS,
  fetch: (level, chain, sel, page, signal) =>
    retail.stockSummary({
      level, chain, signal, branchId: sel.branchId, categoryId: sel.categoryId ?? (f.categoryId || undefined), query: f.query, negativeOnly: f.negativeOnly,
      stockLevel: f.level || undefined, includeClosed: f.includeClosed, includeInactive: f.includeInactive, offset: page.offset,
    }),
  title: (_level, g) => g.label ?? g.key ?? '',
  // The rows are drawn below, with two amounts each.
  figures: () => ({}),
  draw,
  // An item is in one category, so All shops under a category is exactly that category's items.
  oneEach: true,
  nothing: 'No stock here.',
});

/** The shop, or the shops, a selection covers, and the category opened: "All shops", "Test Shop One, Batteries". */
function useCovers(view: ListViewState<StockChainLevel>): (sel: ListSelection) => string {
  const { me } = useStaff();
  const nameOf = useBranchName();
  // An opened group's own label; the session may not list a closed shop.
  const opened = (level: StockChainLevel, id: string) => [...view.open].find(([key]) => key.endsWith(`/${level}:${id}`))?.[1];
  const shops = me.permission_scopes?.['retail.stock.read']?.all_branches === false ? 'Your shops' : 'All shops';
  return (sel) => {
    const shop = sel.branchId ? (opened('branch', sel.branchId) ?? nameOf(sel.branchId)) : shops;
    return sel.categoryId ? `${shop}, ${opened('category', sel.categoryId) ?? 'one category'}` : shop;
  };
}

export function GroupedStock({ view, filter, chain, range, enabled, renderRows }: {
  view: ListViewState<StockChainLevel>;
  filter: StockFilter;
  chain: StockChainLevel[];
  range: ListSelection;
  enabled: boolean;
  renderRows: (sel: ListSelection) => ReactNode;
}) {
  const covers = useCovers(view);
  const narrowed = filter.query !== '' || filter.categoryId !== '' || filter.negativeOnly || filter.level !== '';
  const kind = kindFor(filter, (at) => <Worth at={at} covers={covers(at.sel)} narrowed={narrowed} />);
  return (
    // A new shop starts the list again, so its heading never stands over the last shop's totals.
    <ListChain<StockChainLevel, StockSummaryGroup>
      key={range.branchId ?? 'all'}
      exporting={stockExport(filter)} kind={kind} filterKey={filter} chain={chain} enabled={enabled} view={view} rootLabel="Stock" range={range}
      renderRows={(sel) => <><Heading covers={covers(sel)} about="items in stock" columns={NO_COLUMNS} />{renderRows(sel)}</>}
    />
  );
}

/** Issue #1243 (ADR-196): Export takes the shop and category on screen and the list's own filters. */
export function stockExport(f: StockFilter): ListExport<StockChainLevel> {
  return {
    key: 'retail.export.stock',
    what: 'the stock on screen',
    params: (level, sel) => ({
      level,
      branch_id: sel.branchId ? [sel.branchId] : undefined,
      category_id: sel.categoryId ?? (f.categoryId || undefined),
      query: f.query || undefined,
      negative_only: f.negativeOnly ? 'yes' : undefined,
      stock_level: f.level || undefined,
      include_inactive: f.includeInactive ? 'yes' : undefined,
    }),
  };
}
