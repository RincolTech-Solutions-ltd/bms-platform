import type { ReactNode } from 'react';
import { retail, type StockChainLevel, type StockLevel, type StockSummaryGroup } from '../../../api/retail';
import { WORDS } from '../../../app/glossary';
import { RowChevron } from '../../../app/ui/ListRow';
import { icons } from '../../../components/icons';
import { useStaff } from '../context';
import { ListChain, type LevelDrawn, type ListExport, type ListViewState, type TreeKind } from './list-chain';
import { STOCK_PLURALS, itemsWord, type ListSelection } from './list-chain-state';
import { ordinaryCase } from './naming-rules';
import { WorthLines, type WorthHeads } from './stock-worth';
import { money, useBranchName } from './ui';
import { useUnderTheBars } from './under-the-bars';

// The stock list grouped by category and shop (issue #350): how many items each group holds, what the owner paid for them and what
// they can be sold for (issue #1397), summed by the server (GET /retail/stock/summary) with the search, category, negative and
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

/** Which amounts there are: those the server sent (ADR-055, ADR-247: what was paid with the buying prices, what it sells for with the profit, each in every shop covered). */
interface Columns { paid: boolean; sell: boolean }

const count = (c: Columns) => Number(c.paid) + Number(c.sell);

/** What makes an amount too low or needs a look: items in stock with a price missing, items below zero (never taken off a total). */
export function warningsOf(g: StockSummaryGroup): string[] {
  const said: string[] = [];
  const have = (n: number) => `${itemsWord(n)} ${n === 1 ? 'has' : 'have'}`;
  const unpaid = g.no_buying_price_count ?? 0;
  const unpriced = g.no_selling_price_count ?? 0;
  const below = g.negative_count ?? 0;
  if (unpaid > 0) said.push(`${have(unpaid)} no buying price, so you paid more than this`);
  if (unpriced > 0) said.push(`${have(unpriced)} no selling price, so you can sell it for more than this`);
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
          <span className="ps-title"><span>{name} </span>{group.items_count !== undefined && <span className="ps-note">{itemsWord(group.items_count)} </span>}</span>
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

/** What a level's figures cover: the shop or shops, and the category once one is opened. */
interface Covers { shop: string; category?: string }

/**
 * The heading that stays in view (issue #1397): the shop or shops the totals cover, then the names of the amounts. On a narrow
 * line the shop's name is cut before the category's.
 */
function Heading({ covers: { shop, category }, about, columns }: { covers: Covers; about: string; columns: Columns }) {
  useUnderTheBars();
  return (
    <div className="sw-head">
      <h2 className="sw-title"><span className="sw-covers">{category ? <><span className="sw-shop">{shop},</span> <span className="sw-category">{category}:</span></> : <span className="sw-shop">{shop}:</span>}</span> <span>{about}</span></h2>
      {count(columns) > 0 && (
        <div className="ps-headings" data-columns={count(columns)} aria-hidden="true">
          {columns.paid && <span>{WORDS.youPaid}</span>}
          {columns.sell && <span>{WORDS.youCanSellItFor}</span>}
        </div>
      )}
    </div>
  );
}

const NOTHING = 'No stock here.';

const NO_COLUMNS: Columns = { paid: false, sell: false };

/** "1 closed shop and 2 inactive items with stock": what the totals leave out; null when nothing. */
function leftOut(closed: number, inactive: number): string | null {
  const said = [closed > 0 && (closed === 1 ? '1 closed shop' : `${closed} closed shops`), inactive > 0 && (inactive === 1 ? '1 inactive item' : `${inactive} inactive items`)].filter(Boolean);
  return said.length > 0 ? `Not counted: ${said.join(' and ')} with stock.` : null;
}

/** One level: the heading, the total of everything in it, then a block for each category or shop. */
function Worth({ at, covers, shops, narrowed }: { at: LevelDrawn<StockChainLevel, StockSummaryGroup>; covers: Covers; shops: string; narrowed: boolean }) {
  const { level, groups, total, closed, inactive, onAll, onOpen } = at;
  const some = total ?? groups[0];
  const columns: Columns = { paid: some?.cost_minor !== undefined, sell: some?.value_minor !== undefined };
  const about = count(columns) === 0 ? 'your stock' : !columns.sell ? (narrowed ? 'what you paid for the items shown' : 'what you paid for your stock') : narrowed ? 'what the items shown are worth' : 'what your stock is worth';
  const missing = leftOut(closed, inactive);
  // A shop whose items are all inactive lists nothing, but it is not without stock.
  if (groups.length === 0) return <><p className="empty-state">{NOTHING}</p>{missing && <p className="hint sw-hint">{missing}</p>}</>;
  const everything = level === 'category' ? 'All categories' : shops;
  return (
    <>
      <Heading covers={covers} about={about} columns={columns} />
      {count(columns) > 0 && <p className="hint sw-hint">Totals for {narrowed ? 'the items shown' : 'the stock on the shelf'}, not the price of one item.</p>}
      {missing && <p className="hint sw-hint">{missing}</p>}
      <ul className="ps-list" data-columns={count(columns)} aria-label={level === 'category' ? 'Categories' : 'Shops'}>
        {/* A copy saved on the phone before the server sent a total has none: the row then opens everything and says no figure. */}
        {onAll && <Row name={everything} group={total ?? {}} columns={total ? columns : NO_COLUMNS} onOpen={() => onAll(everything)} />}
        {groups.map((g) => <Row key={g.key} name={titleOf(level, g)} group={g} columns={columns} onOpen={() => onOpen(g)} />)}
      </ul>
    </>
  );
}

const titleOf = (level: StockChainLevel, g: StockSummaryGroup) => (level === 'category' ? ordinaryCase(g.label ?? g.key ?? '') : (g.label ?? g.key ?? ''));

const kindFor = (f: StockFilter, phone: boolean, draw: (at: LevelDrawn<StockChainLevel, StockSummaryGroup>) => ReactNode): TreeKind<StockChainLevel, StockSummaryGroup> => ({
  name: 'stock',
  plurals: STOCK_PLURALS,
  fetch: (level, chain, sel, page, signal) =>
    retail.stockSummary({
      level, chain, signal, branchId: sel.branchId, categoryId: sel.categoryId ?? (f.categoryId || undefined), query: f.query, negativeOnly: f.negativeOnly,
      stockLevel: f.level || undefined, includeClosed: f.includeClosed, includeInactive: f.includeInactive, offset: page.offset,
    }),
  title: titleOf,
  noSearch: phone,
  // The rows are drawn below, with two amounts each.
  figures: () => ({}),
  draw,
  // An item is in one category, so All shops under a category is exactly that category's items.
  oneEach: true,
  nothing: NOTHING,
});

/** The shop, or the shops, a selection covers, and the category opened; and the words for every shop this person reads. */
function useCovers(view: ListViewState<StockChainLevel>): { shops: string; coversOf: (sel: ListSelection) => Covers } {
  const { me } = useStaff();
  const nameOf = useBranchName();
  // An opened group's own label; the session may not list a closed shop.
  const opened = (level: StockChainLevel, id: string) => [...view.open].find(([key]) => key.endsWith(`/${level}:${id}`))?.[1];
  const shops = me.permission_scopes?.['retail.stock.read']?.all_branches === false ? 'Your shops' : 'All shops';
  return {
    shops,
    coversOf: (sel) => ({
      shop: sel.branchId ? (opened('branch', sel.branchId) ?? nameOf(sel.branchId)) : shops,
      category: sel.categoryId ? ordinaryCase(opened('category', sel.categoryId) ?? 'One category') : undefined,
    }),
  };
}

export function GroupedStock({ view, filter, chain, range, enabled, renderRows, onHeads, about }: {
  view: ListViewState<StockChainLevel>;
  filter: StockFilter;
  chain: StockChainLevel[];
  range: ListSelection;
  enabled: boolean;
  renderRows: (sel: ListSelection) => ReactNode;
  /** On a phone, where the page's own header holds the headings (ListHeader): the widths of the amounts, none when there are none. */
  onHeads?: (heads: WorthHeads | null) => void;
  /** The filters that are on, in words, for the Export sheet. */
  about: string[];
}) {
  const { shops, coversOf } = useCovers(view);
  const narrowed = filter.query !== '' || filter.categoryId !== '' || filter.negativeOnly || filter.level !== '';
  const phone = onHeads !== undefined;
  const kind = kindFor(filter, phone, (at) => (onHeads && at.groups.length > 0
    ? <WorthLines label={at.level === 'category' ? 'Categories' : 'Shops'} groups={at.groups} total={at.total} nameOf={(g) => titleOf(at.level, g)} warningsOf={warningsOf} missing={leftOut(at.closed, at.inactive)} onAll={at.onAll} onOpen={at.onOpen} onHeads={onHeads} />
    : <Worth at={at} covers={coversOf(at.sel)} shops={shops} narrowed={narrowed} />));
  const inFile = (level: StockChainLevel | undefined, sel: ListSelection) => {
    const { shop, category } = coversOf(sel);
    const words = [...about, ...(category ? [category] : []), level === 'category' ? 'by category' : level === 'branch' ? 'by shop' : 'item by item', shop].join(', ');
    return words.charAt(0).toUpperCase() + words.slice(1);
  };
  return (
    // A new shop starts the list again, so its heading never stands over the last shop's totals.
    <ListChain<StockChainLevel, StockSummaryGroup>
      key={range.branchId ?? 'all'}
      exporting={{ ...stockExport(filter), about: inFile }} kind={kind} filterKey={filter} chain={chain} enabled={enabled} view={view} rootLabel="Stock" range={range}
      renderRows={(sel) => <>{!phone && <Heading covers={coversOf(sel)} about="items" columns={NO_COLUMNS} />}{renderRows(sel)}</>}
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
