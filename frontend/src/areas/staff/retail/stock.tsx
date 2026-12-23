import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { SearchBox, SearchResults } from '../../../app/ui/SearchBox';
import { ListChips, ListFilter, ListHeader, type ListChip } from '../../../app/ui/ListHeader';
import { PickMenu } from '../../../app/ui/PickMenu';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { Segmented } from '../../../app/ui/Segmented';
import { retail, type AllBranchesStock, type StockChainLevel, type StockLevel, type StockRow } from '../../../api/retail';
import { branchLabel } from '../../../auth/branch';
import { useCrumbTail } from '../../../components/breadcrumbs';
import { GroupControls, GroupedBodies, sameUnitQty, useCategoryGroups } from './category-groups';
import { OpenItem, PhoneHeadings, PhoneLines, ShopLines, columnsOf, linesOf, useOpenLines, type Columns, type PriceLine } from './item-lines';
import { lineTotalMinor, milliOf } from './maths';
import { packsAndPiecesParts, type PackSize } from './units-state';
import { EmptyState, SkeletonList } from '../../../components/states';
import { BranchRequired, CategoryLabel, Gate, ItemPageLink, NoStockHere, Problem, money, useBranchView, useIsPhone, useProfitAccess } from './ui';
import { CorrectItem, mayCorrect } from './stock-correct';
import { useStaff } from '../context';
import { ListPending, ShopNow, toTop, useTopOnSearch } from './phone-list';
import { allOf, placesWord } from '../covers-words';
import { PRICES_AND_STOCK, needsOf } from './permissions';
import { ALL_KEY } from './drill-ui';
import { ordinaryCase } from './naming-rules';
import { WorthHeadings, type WorthHeads } from './stock-worth';
import { ListGroupBy, ViewSwitch, useListView } from './list-chain';
import { STOCK_NAMES, STOCK_ORDER, listUser, withoutShop, type ListSelection } from './list-chain-state';
import { GroupedStock, type StockFilter } from './stock-grouped';
import { keptWords } from './orders-state';
import { CategoryChips, FindBar, NoItem, onlyMatch, useChosenChip, useFindTerm } from './phone-find';
import { ScreenLink, useAddress, useBranchFromAddress } from './screen-link';
import { Hint } from '../../../app/ui/Hint';
import { HelpTip } from '../../../app/ui/HelpTip';
import { WORDS } from '../../../app/glossary';
import { ElsewhereNote, allBranchesKey, elsewhereWords, noneHere, shopsOf, useStockElsewhere, type Elsewhere } from './stock-elsewhere';
import { UnfinishedCounts } from './unfinished-counts';
import { WaitingCounts } from './stocktake-waiting';
import { NotSellingList, SuggestedMinimums } from './not-selling';
import { Amounts } from '../../../components/Amounts';

// Stock per branch (FR-RET-03): balances with a negative flag and a search box. The cost column
// exists only for a session holding retail.profit.read: showCost is the screen's choice and the server
// sends no cost field to anyone else.

/** Search and filters of a stock list, so its groups start again when they change (category-groups.tsx). */
type Narrowing = { searching?: boolean; filterKey?: string; pending?: boolean; /** Under a group of the grouped view the items are one plain list (issue #350). */ flat?: boolean };

/** Set by the stock page for one branch when the session may correct something there: each row then offers Correct (issue #351). */
type Correctable = { branchId: string };

/** A category group's subtotal: its quantity when the items share a unit, and what it holds at the selling price. */
function stockSubtotal(rows: { qty?: string; unit?: string; sell_minor?: number }[]): string {
  // ADR-055: no price came back (a storekeeper), so no value is shown either.
  if (rows.every((r) => r.sell_minor === undefined)) return sameUnitQty(rows) ?? '';
  const value = rows.reduce((sum, r) => sum + lineTotalMinor(r.sell_minor ?? 0, milliOf(r.qty ?? '0')), 0);
  return [sameUnitQty(rows), `worth ${money(value)} at selling price`].filter(Boolean).join(', ');
}

/** Issue #707: what the two prices mean. A phone's columns have no room for the tips, so they stand in the Filter sheet (issue #1395). */
function PriceTips({ cost }: { cost: boolean }) {
  return (
    <p className="hint">
      {cost && <>Average buying price <HelpTip tip="averageBuyingPrice" /> </>}
      {WORDS.sellingPrice} <HelpTip tip="sellingPrice" />
    </p>
  );
}

/** What the lines on a phone tell the header over them: the price columns there are, and whether the quantity is every shop's. */
export type Heads = Columns & { all: boolean };

/** Where an item with none here is: the answer of the all-branches list, or the other shops its own row carries (issue #807). */
function whereElse(r: StockRow, elsewhere: ReadonlyMap<string, Elsewhere> | undefined): Elsewhere | undefined {
  if (!noneHere(r.qty)) return undefined;
  const shops = shopsOf(r);
  if (!shops) return elsewhere?.get(r.product_id ?? '');
  const best = shops.filter((s) => !s.here && milliOf(s.qty ?? '0') > 0).sort((x, y) => milliOf(y.qty ?? '0') - milliOf(x.qty ?? '0'))[0];
  return best && { branchId: best.branch_id ?? '', name: best.name ?? '', qty: best.qty ?? '0' };
}

/** "worth UGX 2,100, cost UGX 1,400" of quantities valued each on its own (ValueLine), or nothing. */
const worthOf = (qtys: (string | undefined)[], r: { sell_minor?: number; cost_minor?: number }) => worthWords(qtys, r.sell_minor, r.cost_minor) ?? undefined;

/**
 * My stock on a phone (issue #1395, ADR-216): the lines of Prices and stock, name, then quantity, buying price and selling price
 * under the header's columns. A line opens what a card used to hold: the category, each shop's quantity, the item and Correct.
 */
export function StockLines({ data, showCost, showValue = false, correctable, elsewhere, first, onHeads }: {
  data: StockRow[] | AllBranchesStock;
  showCost: boolean;
  showValue?: boolean;
  correctable?: Correctable;
  elsewhere?: ReadonlyMap<string, Elsewhere>;
  /** An item that starts open: the one a link came for. */
  first?: string;
  onHeads?: (heads: Heads | null) => void;
}) {
  const lines = useMemo(() => {
    // ADR-055: the buying price is the server's to send and the screen's to ask for; what the stock is worth is for its readers only.
    const shown = linesOf(data).map((l) => (showCost ? l : { ...l, cost: undefined }));
    if (Array.isArray(data)) {
      return shown.map((l, i) => {
        const r = data[i] as StockRow;
        const at = whereElse(r, elsewhere);
        const below = (shopsOf(r) ?? []).filter((s) => !s.here && s.negative).map((s) => `Below zero at ${s.name}`);
        return { ...l, notes: [...(at ? [elsewhereWords(at)] : []), ...below] };
      });
    }
    if (!showValue || !showCost) return shown;
    return shown.map((l, i) => {
      const r = data.items[i] as AllBranchesStock['items'][number];
      const worth = worthOf(r.balances?.length ? r.balances.map((c) => c.qty) : [r.total_qty], r);
      return { ...l, notes: worth ? [worth] : [], shops: l.shops?.map((s) => ({ ...s, worth: worthOf([s.qty], r) })) };
    });
  }, [data, showCost, showValue, elsewhere]);
  const all = !Array.isArray(data);
  const { cost, sell } = columnsOf(lines);
  const columns = useMemo(() => ({ cost, sell }), [cost, sell]);
  const some = lines.length > 0;
  useLayoutEffect(() => {
    onHeads?.(some ? { cost, sell, all } : null);
    return () => onHeads?.(null);
  }, [onHeads, some, cost, sell, all]);
  const [open, toggle] = useOpenLines(first);
  const branchId = correctable?.branchId;
  const detail = useCallback((line: PriceLine) => {
    const row = Array.isArray(data) ? data.find((r) => r.product_id === line.id) : undefined;
    return (
      <>
        <CategoryLabel category={line.category} />
        {row && shopsOf(row) && <ShopQuantities row={row} />}
        {line.shops && <ShopLines line={line} />}
        <OpenItem line={line} />
        {row && branchId !== undefined && <CorrectHere row={row} branchId={branchId} />}
      </>
    );
  }, [data, branchId]);
  if (!some) return <EmptyState title="No items found.">Try another name or code, or buy stock to add items.</EmptyState>;
  return <div className="ps"><PhoneLines lines={lines} columns={columns} open={open} onToggle={toggle} detail={detail} /></div>;
}

/** Correct in an opened line (issue #351): the button, and under it what may be put right. */
function CorrectHere({ row, branchId }: { row: StockRow; branchId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn-sm" aria-expanded={open} aria-label={`Correct ${row.description}`} onClick={() => setOpen(!open)}>Correct</button>
      {open && <CorrectItem row={row} branchId={branchId} onClose={() => setOpen(false)} />}
    </>
  );
}

/** One shop's stock on a laptop: a table. A phone draws StockLines. */
export function StockTable({ rows, showCost, searching = false, filterKey = '', pending = false, flat = false, correctable, elsewhere }: {
  rows: StockRow[];
  showCost: boolean;
  correctable?: Correctable;
  /** Issue #728: the other shop holding each item, said under an item with none here. */
  elsewhere?: ReadonlyMap<string, Elsewhere>;
} & Narrowing) {
  const away = (r: StockRow) => {
    const at = noneHere(r.qty) && !shopsOf(r) ? elsewhere?.get(r.product_id ?? '') : undefined;
    return at && <ElsewhereNote at={at} id={r.product_id ?? ''} />;
  };
  const [corrected, setCorrected] = useState<string | null>(null);
  const g = useCategoryGroups({ screen: 'stock', items: rows, categoryOf: (r) => r.category, subtotalOf: stockSubtotal, resetKey: filterKey, searching, pending });
  const grouping = g.active && !flat;
  if (rows.length === 0) return <EmptyState title="No items found.">Try another name or code, or buy stock to add items.</EmptyState>;
  const correct = (r: StockRow) => (
    <button type="button" className="btn-sm" aria-expanded={corrected === r.product_id} aria-label={`Correct ${r.description}`} onClick={() => setCorrected(corrected === r.product_id ? null : (r.product_id ?? null))}>Correct</button>
  );
  const columns = 3 + (!grouping ? 1 : 0) + (showCost ? 1 : 0);
  const row = (r: StockRow) => (
    <Fragment key={r.product_id}>
      <tr>
        <td>
          {r.description}
          <div><ItemPageLink productId={r.product_id} name={r.description} /></div>
          {correctable && <div>{correct(r)}</div>}
        </td>
        {!grouping && <td>{r.category}</td>}
        <td className={r.standard_pack ? 'num qty-packs' : 'num'}>
          {shopsOf(r) ? <ShopQuantities row={r} /> : <InPacks qty={r.qty ?? '0'} unit={r.unit} pack={r.standard_pack} />}
          {r.negative && !shopsOf(r) && <div className="rt-flag">Negative</div>}
          {away(r)}
          {keptWords(r.qty, r.reserved_qty) && <div className="hint">{keptWords(r.qty, r.reserved_qty)}</div>}
        </td>
        {showCost && <td className="num">{r.cost_minor !== undefined ? money(r.cost_minor) : ''}</td>}
        <td className="num">{r.sell_minor !== undefined ? money(r.sell_minor) : ''}</td>
      </tr>
      {correctable && corrected === r.product_id && (
        <tr className="row-detail"><td colSpan={columns}><CorrectItem row={r} branchId={correctable.branchId} onClose={() => setCorrected(null)} /></td></tr>
      )}
    </Fragment>
  );
  return (
    <>
    {!flat && <GroupControls state={g} />}
    <div className="table-wrap" tabIndex={0}><table>
      <thead>
        <tr>
          <th>Item</th>
          {!grouping && <th>Category</th>}
          <th className="num">In stock</th>
          {/* The header's own name is its words: the tip's button is not read with every cell of the column. */}
          {showCost && <th className="num" aria-label="Average buying price">Average buying price <HelpTip tip="averageBuyingPrice" /></th>}
          <th className="num" aria-label={WORDS.sellingPrice}>{WORDS.sellingPrice} <HelpTip tip="sellingPrice" /></th>
        </tr>
      </thead>
      {grouping ? <GroupedBodies state={g} colSpan={3 + (showCost ? 1 : 0)} renderRow={row} /> : <tbody>{rows.map(row)}</tbody>}
    </table></div>
    </>
  );
}

/**
 * Issue #650: a quantity in the item's standard pack and pieces, the total in pieces on a line of its own so a narrow cell
 * wraps between the two, never inside a number. The words are packsAndPieces' own.
 */
function InPacks({ qty, unit, pack }: { qty: string; unit?: string; pack?: PackSize }) {
  const { inPacks, total } = packsAndPiecesParts(qty, unit, pack);
  return total ? <><span className="qty-in-packs">{inPacks}</span> <span className="qty-total">({total})</span></> : <>{inPacks}</>;
}

/**
 * Issue #807 (ADR-119): the item's quantity in every shop of the business, this shop first as "In stock here", a shop with
 * none at 0 and one below zero said in words as well as by its minus sign. Quantities only; nothing moves the person.
 */
function ShopQuantities({ row }: { row: StockRow }) {
  return (
    <ul className="shop-qtys" data-testid={`shops-${row.product_id}`} aria-label={`${row.description} in each shop`}>
      {(row.shops ?? []).map((s) => (
        <li key={s.branch_id} className={s.here ? 'shop-qty-here' : undefined}>
          {s.here ? 'In stock here' : s.name}:{' '}
          <span className={row.standard_pack ? 'num qty-packs' : 'num'}><InPacks qty={s.qty ?? '0'} unit={row.unit} pack={row.standard_pack} /></span>
          {s.negative && <span className="rt-flag"> Below zero</span>}
        </li>
      ))}
    </ul>
  );
}

/** One quantity with its unit, in the item's standard pack and pieces when it has one (issue #650), and the negative flag in words. */
function Qty({ qty, unit, negative, pack }: { qty: string; unit?: string; negative?: boolean; pack?: PackSize }) {
  return (
    <>
      <InPacks qty={qty} unit={unit} pack={pack} />
      {negative && <div className="rt-flag">Negative</div>}
    </>
  );
}

/** The subtotal of a group of all-branches rows: the total quantity and what it holds at the selling price. */
const totalsSubtotal = (rows: AllBranchesStock['items']) => stockSubtotal(rows.map((r) => ({ qty: r.total_qty, unit: r.unit, sell_minor: r.sell_minor })));

const branchName = (b: { code?: string; name?: string; closed?: boolean }) => `${branchLabel(b)}${b.closed ? ' (closed)' : ''}`;

/**
 * Issue #1275: Show value. What the quantities are worth at the selling price and at the average buying price, each shop's
 * valued on its own and none or less than none counting nothing (ADR-197), so the Total adds up the shops' cells; nothing
 * without a price. ADR-055: the worth of the stock at the selling price is the owner's figure, so it is drawn only for a reader
 * of costs (`showCost`), never for a seller who receives prices to sell.
 */
function ValueLine({ qtys, sell, cost }: { qtys: (string | undefined)[]; sell?: number; cost?: number }) {
  const words = worthWords(qtys, sell, cost);
  return words === null ? null : <div className="hint"><Amounts>{words}</Amounts></div>;
}

function worthWords(qtys: (string | undefined)[], sell?: number, cost?: number): string | null {
  const millis = qtys.map((q) => milliOf(q ?? '0')).filter((m) => m > 0);
  if (millis.length === 0 || sell === undefined) return null;
  const worth = (each: number) => millis.reduce((sum, m) => sum + lineTotalMinor(each, m), 0);
  return `worth ${money(worth(sell))}${cost !== undefined ? `, cost ${money(worth(cost))}` : ''}`;
}

/** All branches on a wide screen: a column per branch and a total, the negative flag on each cell; with showValue each cell's worth. */
export function AllBranchesTable({ data, showCost: mayCost, showValue: askedValue = false, searching = false, filterKey = '', pending = false, flat = false }: { data: AllBranchesStock; showCost: boolean; showValue?: boolean } & Narrowing) {
  const showCost = mayCost && data.items.some((r) => r.cost_minor !== undefined);
  // Only a reader of costs sees what the stock is worth (ADR-055).
  const showValue = askedValue && mayCost;
  const g = useCategoryGroups({ screen: 'stock', items: data.items, categoryOf: (r) => r.category, subtotalOf: totalsSubtotal, resetKey: filterKey, searching, pending });
  const grouping = g.active && !flat;
  if (data.items.length === 0) return <EmptyState title="No items found.">Try another name or code, or buy stock to add items.</EmptyState>;
  const row = (r: AllBranchesStock['items'][number]) => (
    <tr key={r.product_id}>
      <td>{r.description}{!grouping && <><br /><CategoryLabel category={r.category} /></>}<div><ItemPageLink productId={r.product_id} name={r.description} /></div></td>
      <td className={r.standard_pack ? 'num qty-packs' : 'num'}><strong><Qty qty={r.total_qty ?? '0'} unit={r.unit} negative={r.negative} pack={r.standard_pack} /></strong>{showValue && <ValueLine qtys={r.balances?.length ? r.balances.map((c) => c.qty) : [r.total_qty]} sell={r.sell_minor} cost={showCost ? r.cost_minor : undefined} />}</td>
      {(r.balances ?? []).map((c) => (
        <td key={c.branch_id} className={r.standard_pack ? 'num qty-packs' : 'num'}><Qty qty={c.qty ?? '0'} unit={r.standard_pack ? r.unit : undefined} negative={c.negative} pack={r.standard_pack} />{showValue && <ValueLine qtys={[c.qty]} sell={r.sell_minor} cost={showCost ? r.cost_minor : undefined} />}</td>
      ))}
      {showCost && <td className="num">{r.cost_minor !== undefined ? money(r.cost_minor) : ''}</td>}
      <td className="num">{r.sell_minor !== undefined ? money(r.sell_minor) : ''}</td>
    </tr>
  );
  return (
    <>
    {!flat && <GroupControls state={g} />}
    <div className="table-wrap" tabIndex={0}><table className="stock-matrix">
      <thead>
        <tr>
          <th>Item</th>
          <th className="num">Total</th>
          {data.branches.map((b) => <th key={b.id} className="num">{branchName(b)}</th>)}
          {showCost && <th className="num" aria-label="Average buying price">Average buying price <HelpTip tip="averageBuyingPrice" /></th>}
          <th className="num" aria-label={WORDS.sellingPrice}>{WORDS.sellingPrice} <HelpTip tip="sellingPrice" /></th>
        </tr>
      </thead>
      {grouping ? <GroupedBodies state={g} colSpan={3 + data.branches.length + (showCost ? 1 : 0)} renderRow={row} /> : <tbody>{data.items.map(row)}</tbody>}
    </table></div>
    </>
  );
}

/** What My stock shows: a level of the stock list, or the items not selling lately (issue #1289), a list of its own. */
export type StockShow = StockLevel | '' | 'quiet';

const LEVELS: { value: StockShow; label: string; ariaLabel?: string }[] = [
  { value: '', label: 'All items' },
  { value: 'out', label: 'Out of stock' },
  { value: 'low', label: 'Low stock' },
  { value: 'quiet', label: 'Not selling', ariaLabel: 'Not selling lately' },
];

/**
 * Tabs for the stock lists: everything, out of stock (zero or less) or low stock (at or below the item's minimum, else the business's
 * low stock level of Retail settings, 10 unless the owner chose, issue #1125, and sold there lately, issue #1289); out and low keep
 * only items the shop has stocked (issue #490). Not selling is the list of items with no sale lately (issue #1289).
 */
export function StockLevelFilter({ level, onChange }: { level: StockShow; onChange: (level: StockShow) => void }) {
  return (
    <>
      <Segmented label="Show" options={LEVELS} value={level} onChange={onChange} />
      {level === 'out' && <p className="hint">Items you have stocked with none left, or less than none.</p>}
      {level === 'low' && <Hint>Items that sold here lately and are at or below their own level, or your business&apos;s low stock level when they have none.</Hint>}
    </>
  );
}

/** The items of an opened group of the grouped view (issue #350): the same tables as the flat list, filtered by what was opened, so Correct works here. */
function StockRows({ sel, filter, all, branchId, onHeads }: { sel: ListSelection; filter: StockFilter; all: boolean; branchId: string | null; onHeads: (heads: Heads | null) => void }) {
  const { me } = useStaff();
  const canProfit = useProfitAccess();
  const phone = useIsPhone();
  const branch = sel.branchId ?? (all ? null : branchId);
  const categoryId = sel.categoryId ?? filter.categoryId;
  const level = filter.level || undefined;
  const one = useQuery({
    queryKey: ['retail', 'stock', branch, filter.query, categoryId, filter.negativeOnly, level ?? '', filter.includeInactive],
    queryFn: ({ signal }) => retail.listStock({ branchId: branch ?? '', query: filter.query, categoryId, negativeOnly: filter.negativeOnly, level, includeInactive: filter.includeInactive, signal }),
    enabled: branch !== null,
  });
  const many = useQuery({
    queryKey: allBranchesKey({ query: filter.query, categoryId, negativeOnly: filter.negativeOnly, level: level ?? '', includeClosed: filter.includeClosed, includeInactive: filter.includeInactive }),
    queryFn: ({ signal }) => retail.listStockAllBranches({ query: filter.query, categoryId, negativeOnly: filter.negativeOnly, level, includeClosed: filter.includeClosed, includeInactive: filter.includeInactive, signal }),
    enabled: branch === null,
  });
  const result = branch === null ? many : one;
  // Review of #729: the grouped view says where an item at 0 here is, as the flat list does.
  const elsewhere = useStockElsewhere(branch, one.data, { query: filter.query, categoryId, includeInactive: filter.includeInactive });
  const key = [branch ?? 'all', filter.query, categoryId, filter.negativeOnly, level ?? ''].join('|');
  return (
    <>
      {result.isPending && <SkeletonList label="Loading stock" />}
      <Problem error={result.error} />
      {branch !== null && one.data && (phone
        ? <StockLines data={one.data} showCost={canProfit} correctable={mayCorrect(me, branch) ? { branchId: branch } : undefined} elsewhere={elsewhere} onHeads={onHeads} />
        : <StockTable rows={one.data} showCost={canProfit} flat filterKey={key} correctable={mayCorrect(me, branch) ? { branchId: branch } : undefined} elsewhere={elsewhere} />)}
      {branch === null && many.data && (phone ? <StockLines data={many.data} showCost={canProfit} onHeads={onHeads} /> : <AllBranchesTable data={many.data} showCost={canProfit} flat filterKey={key} />)}
    </>
  );
}

/**
 * Issue #336: `?branch=<id>` opens that branch's stock by switching to it, once, when this person works there; then the address
 * keeps only `item`. Returns the branch asked for that this person cannot switch to, so the page can say so.
 */
function useStockBranchFromAddress(branch: string | undefined, item: string | undefined, go: ReturnType<typeof useAddress>['go']): string | null {
  return useBranchFromAddress(branch, go, '/staff/retail/stock', item ? { item } : {});
}

/** Issue #336: the note over Stock opened for one item from a link, with the way back to every item (a 48px button on a neutral note). */
export function OneItemNote({ name, onEvery }: { name?: string; onEvery: () => void }) {
  return (
    <div role="status" className="alert alert-info" data-testid="one-item">
      <p>{name ? `Showing one item: ${name}.` : 'Showing one item.'}</p>
      <button type="button" className="btn-sm" onClick={onEvery}>Show every item</button>
    </div>
  );
}

const textOf = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined);

/** Issue #336: `?item=<id>` shows that one item's stock, found by its code, with a way back to every item. */
function useItemFromAddress(item: string | undefined) {
  const product = useQuery({ queryKey: ['retail', 'product', item], queryFn: () => retail.getProduct(item ?? ''), enabled: item !== undefined });
  return { item, product };
}

/** The shop or the category a grouped list was opened into, read off its open path; the header then names it, not All branches. */
export function openedAt(open: ReadonlyMap<string, string>, level: 'branch' | 'category'): string | undefined {
  return [...open].find(([key]) => key.split('/').at(-1)?.startsWith(`${level}:`) && !key.endsWith(`:${ALL_KEY}`))?.[1];
}

export function StockPage() {
  const { me } = useStaff();
  const address = useAddress();
  const unknownBranch = useStockBranchFromAddress(textOf(address.search.branch), textOf(address.search.item), address.go);
  const fromAddress = useItemFromAddress(textOf(address.search.item));
  const oneItem = fromAddress.item !== undefined;
  const { all, branchId, branchName } = useBranchView();
  const canProfit = useProfitAccess();
  const phone = useIsPhone();
  // The columns of the lines on screen, for the phone header over them.
  const [heads, setHeads] = useState<Heads | null>(null);
  const [worth, setWorth] = useState<WorthHeads | null>(null);
  const list = useListView(listUser(me), 'stock', STOCK_ORDER);
  const search = useLiveSearch();
  // One item from the address is a plain list of that item, never grouped.
  const grouped = list.view === 'grouped' && !oneItem;
  // Issue #690: digits that are a known barcode search by that item's code.
  const find = useFindTerm(search.term);
  const query = oneItem ? (fromAddress.product.data?.code ?? '') : find.query;
  const match = fromAddress.item ?? find.match;
  const looking = find.looking || (oneItem && fromAddress.product.isPending);
  const [negativeOnly, setNegativeOnly] = useState(false);
  const [showing, setLevel] = useState<StockShow>('');
  // Issue #1289: Not selling lately is a list of its own, so the stock list behind it asks for every item.
  const quiet = showing === 'quiet';
  const level: StockLevel | '' = quiet ? '' : showing;
  // Closed branches that still hold stock are left out of the whole-business list unless asked for (#329).
  const [showClosed, setShowClosed] = useState(false);
  // Issue #1275: All branches can say what each shop's stock is worth, as the old master sheet's stock value columns did.
  const [showValue, setShowValue] = useState(false);
  // An inactive item (issue #342) leaves the list unless asked for; its history and the reports keep it. One item from the address shows even when inactive.
  const [inactiveChosen, setShowInactive] = useState(false);
  const showInactive = inactiveChosen || oneItem;
  const categories = useQuery({ queryKey: ['retail', 'categories'], queryFn: () => retail.listCategories() });
  const [chipCategory, setCategoryId, chipLoaded] = useChosenChip('stock', categories.data, categories.isError || categories.fetchStatus === 'paused');
  // One item from the address ignores the remembered category chip, and the list waits until its code is known.
  const categoryId = oneItem ? '' : chipCategory;
  const chipReady = chipLoaded && (!oneItem || fromAddress.product.data !== undefined);
  const everyItem = () => address.go('/staff/retail/stock', {});
  // Typing a search leaves the one item from the link, so the box always does what it says (review of #797).
  const typed = search.term !== '';
  const { go } = address;
  useTopOnSearch(search.term, phone);
  useEffect(() => {
    if (typed && oneItem) go('/staff/retail/stock', {}, true);
  }, [typed, oneItem, go]);
  const one = useQuery({
    queryKey: ['retail', 'stock', branchId, query, categoryId, negativeOnly, level, showInactive],
    queryFn: ({ signal }) => retail.listStock({ branchId: branchId ?? '', query, categoryId, negativeOnly, level: level || undefined, includeInactive: showInactive, signal }),
    enabled: !all && branchId !== null && !grouped && !quiet && chipReady,
    // Another filter keeps the last answer until its own comes; another shop never does, or its name would stand over the last shop's lines.
    placeholderData: (last, asked) => (asked?.queryKey[2] === branchId ? last : undefined),
  });
  const many = useQuery({
    queryKey: allBranchesKey({ query, categoryId, negativeOnly, level, includeClosed: showClosed, includeInactive: showInactive }),
    queryFn: ({ signal }) => retail.listStockAllBranches({ query, categoryId, negativeOnly, level: level || undefined, includeClosed: showClosed, includeInactive: showInactive, signal }),
    enabled: all && !grouped && !quiet && chipReady,
    placeholderData: keepPreviousData,
  });
  // Issue #728: with an item at 0 here, the other shops this person may read are asked what they hold.
  const elsewhere = useStockElsewhere(all ? null : branchId, one.data, { query, categoryId, includeInactive: showInactive }, !grouped && chipReady);
  const result = all ? many : one;
  const finding = result.isPlaceholderData || (result.isFetching && result.fetchStatus !== 'idle');
  // A known barcode shows its own item alone, not the items whose code only begins the same.
  const oneRows = useMemo(() => onlyMatch(one.data, match, (r) => r.product_id), [one.data, match]);
  const manyData = useMemo(() => many.data && { ...many.data, items: onlyMatch(many.data.items, match, (r) => r.product_id) ?? [] }, [many.data, match]);
  const shown = all ? manyData?.items.length : oneRows?.length;
  // The whole-business view is the stock "by location": a last crumb says so (components/breadcrumbs.tsx).
  useCrumbTail(all ? 'By location' : undefined);
  const stockFilter: StockFilter = { query, categoryId, negativeOnly, level, includeClosed: showClosed, includeInactive: showInactive };
  const shopChosen = !all && branchId !== null;
  const correctable = mayCorrect(me, branchId) && branchId !== null ? { branchId } : undefined;
  const narrowing = { pending: result.isPlaceholderData, searching: query !== '', filterKey: [all ? 'all' : branchId, query, categoryId, negativeOnly, level, showInactive].join('|') };
  const closedHidden = !quiet && all && !grouped && !showClosed ? (many.data?.closed_branches ?? 0) : 0;
  // The same controls on a laptop's page and in a phone's Filter sheet (issue #1395).
  const checks = (
    <>
      {/* Review of #1300: Not selling has filters of its own; the stock list's ones are left out there. */}
      {!quiet && (
        <>
          <label style={{ fontWeight: 400 }}>
            <input type="checkbox" style={{ width: 'auto', minHeight: 24, marginRight: 8 }} checked={negativeOnly} onChange={(e) => setNegativeOnly(e.target.checked)} />
            Show only negative stock
          </label>
          <label style={{ fontWeight: 400 }}>
            <input type="checkbox" style={{ width: 'auto', minHeight: 24, marginRight: 8 }} checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
            Show inactive items
          </label>
        </>
      )}
      {!quiet && all && !grouped && canProfit && (
        <label style={{ fontWeight: 400 }}>
          <input type="checkbox" style={{ width: 'auto', minHeight: 24, marginRight: 8 }} checked={showValue} onChange={(e) => setShowValue(e.target.checked)} />
          Show value
        </label>
      )}
      {!quiet && all && grouped && (
        <label style={{ fontWeight: 400 }}>
          <input type="checkbox" style={{ width: 'auto', minHeight: 24, marginRight: 8 }} checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} />
          Include closed shops that still hold stock
        </label>
      )}
      {!quiet && all && !grouped && (showClosed || (many.data?.closed_branches ?? 0) > 0) && (
        <label style={{ fontWeight: 400 }}>
          <input type="checkbox" style={{ width: 'auto', minHeight: 24, marginRight: 8 }} checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} />
          {showClosed ? 'Showing closed branches' : `${many.data?.closed_branches ?? 0} closed ${many.data?.closed_branches === 1 ? 'shop' : 'shops'} with stock hidden. Show them`}
        </label>
      )}
    </>
  );
  const notices = (
    <>
      {oneItem && (
        <OneItemNote name={fromAddress.product.data?.description} onEvery={everyItem} />
      )}
      <Problem error={fromAddress.product.error} />
      {unknownBranch !== null && <p className="hint" data-testid="branch-not-yours">That branch cannot be opened here (it is closed, or not one you work at), so this is the stock of the branch you are using.</p>}
      {!all && branchId !== null && <NoStockHere branchId={branchId} />}
      {!all && branchId !== null && <UnfinishedCounts branchId={branchId} folded={phone} />}
      {/* Review of #1071 (ADR-158): the counts waiting for the owner, at every branch, reachable without opening Count stock. */}
      <WaitingCounts folded={phone} />
    </>
  );
  const category = (categories.data ?? []).find((c) => c.id === categoryId);
  const levelChip = (value: 'low' | 'out', label: string): ListChip => ({ key: value, label, on: showing === value, onTap: () => setLevel(showing === value ? '' : value) });
  const counted = grouped || quiet || finding ? undefined : shown;
  const items = (n: number) => `${n.toLocaleString('en')} ${n === 1 ? 'item' : 'items'}`;
  // Every filter that is on is a chip that takes it off, so the number on Filter is the number of dark chips. Grouped and Show
  // value change how the list is seen, not what is in it, so they are neither chips nor counted, and Clear all leaves them.
  const chips: ListChip[] = ([
    ...(category ? [{ key: 'category', label: category.name ?? '', count: counted, on: true, onTap: () => setCategoryId('') }] : []),
    ...(quiet ? [{ key: 'quiet', label: 'Not selling', on: true, onTap: () => setLevel('') }] : []),
    ...(!quiet && negativeOnly ? [{ key: 'negative', label: 'Negative only', on: true, onTap: () => setNegativeOnly(false) }] : []),
    ...(!quiet && inactiveChosen ? [{ key: 'inactive', label: 'With inactive', on: true, onTap: () => setShowInactive(false) }] : []),
    ...(!quiet && all && showClosed ? [{ key: 'closed', label: 'With closed shops', on: true, onTap: () => setShowClosed(false) }] : []),
    levelChip('low', 'Low stock'),
    levelChip('out', 'Out of stock'),
    // Stock the list leaves out is said where it is seen, and one tap brings it in.
    ...(closedHidden > 0 ? [{ key: 'closed-hidden', label: `${closedHidden} closed ${closedHidden === 1 ? 'shop' : 'shops'} hidden`, on: false, onTap: () => setShowClosed(true) }] : []),
  ] as ListChip[]).map((c) => ({ ...c, onTap: () => { c.onTap(); toTop(); } }));
  const shopNow = (grouped ? openedAt(list.open, 'branch') : undefined) ?? (all ? allOf(placesWord(me)) : branchName);
  const where = [shopNow, grouped && ordinaryCase(openedAt(list.open, 'category') ?? '')].filter(Boolean).join(', ');
  // On a phone one tap says how the stock is shown (issue #1444); an order made on a laptop, or remembered, is shown by its first level.
  const drawn = withoutShop(list.chain, shopChosen);
  const shownAs = grouped ? (drawn[0] ?? 'category') : 'flat';
  const showAs = (next: 'flat' | StockChainLevel) => {
    if (next === 'flat') list.setView('flat');
    else {
      if (drawn[0] !== next) list.setChain([next, ...STOCK_ORDER.filter((l) => l !== next)]);
      else if (list.open.size > 0) list.shutAll();
      list.setView('grouped');
    }
    toTop();
  };
  const ways = [
    { value: 'flat' as const, label: 'Item by item', hint: 'Each item with its prices' },
    { value: 'category' as const, label: 'By category', hint: canProfit ? 'What each category is worth' : 'What each category holds' },
    ...(all || shownAs === 'branch' ? [{ value: 'branch' as const, label: 'By shop', hint: canProfit ? 'What each shop\'s stock is worth' : 'What each shop holds' }] : []),
  ];
  const clearAll = () => {
    setCategoryId('');
    setLevel('');
    setNegativeOnly(false);
    setShowInactive(false);
    setShowClosed(false);
    toTop();
  };
  return (
    <Gate screen="stock" title="Stock" quietTitle={phone}>
      {phone ? (
        <>
          {notices}
          <ListHeader
            tour="stock-search"
            search={
              <SearchBox
                id="stock-search" label="Search by name, code, barcode or category" search={search} fetching={finding} count={shown}
                placeholder={counted ? `Search ${items(counted)}` : 'Search items'}
                trailing={
                  <ListFilter on={chips.filter((c) => c.on).length} said={counted === undefined || search.term !== '' ? undefined : items(counted)} done={counted === undefined ? 'Show the list' : `Show ${items(counted)}`} onClear={clearAll}>
                    <div>
                      <h3>Category</h3>
                      <CategoryChips categories={categories.data ?? []} value={categoryId} onChange={(id) => { setCategoryId(id); toTop(); }} />
                    </div>
                    <div>
                      <h3>Stock level</h3>
                      <StockLevelFilter level={showing} onChange={(next) => { setLevel(next); toTop(); }} />
                    </div>
                    <div onChange={toTop}>{checks}</div>
                    <PriceTips cost={canProfit} />
                  </ListFilter>
                }
              />
            }
            chips={<ListChips chips={chips} found={search.term !== '' && counted !== undefined ? `${counted} found` : undefined} />}
            tools={!quiet && !oneItem && <PickMenu title="Show stock" picks={ways} value={shownAs} onPick={showAs} tour="list-view" holds="list-group-by" />}
            where={<ShopNow name={where} />}
            heads={!quiet && (heads ? <PhoneHeadings columns={heads} all={heads.all} tip={false} /> : worth && <WorthHeadings {...worth} />)}
          />
        </>
      ) : (
        <>
          {/* Issue #1384: the quick look at quantity and prices first; issue #690: then Items and Categories, one tap from My stock.
              On a phone they are in the menu, under Stock (issue #1395). */}
          <nav className="find-entries" aria-label="Prices, items and categories">
            <ScreenLink screen="pricesAndStock" to="/staff/retail/prices-and-stock">{PRICES_AND_STOCK}</ScreenLink>
            <ScreenLink screen="products" to="/staff/retail/catalogue/products">Items</ScreenLink>
            <ScreenLink screen="categories" to="/staff/retail/catalogue/categories">Categories</ScreenLink>
          </nav>
          <FindBar tour="stock-search">
            <SearchBox id="stock-search" label="Search by name, code, barcode or category" search={search} fetching={finding} count={shown} />
            <CategoryChips categories={categories.data ?? []} value={categoryId} onChange={setCategoryId} />
          </FindBar>
          {notices}
          {!quiet && <ViewSwitch view={list.view} onChange={list.setView} />}
          <StockLevelFilter level={showing} onChange={setLevel} />
          {checks}
        </>
      )}
      {!all && branchId === null && <BranchRequired permissions={needsOf('stock')} />}
      {/* Issue #1289: the quiet items and the suggested minimums are a shop's own; All branches asks for one. */}
      {(quiet || level === 'low') && all && <p className="hint" data-testid="choose-a-shop">Choose a shop to see {quiet ? 'what is not selling there' : 'suggested minimums'}.</p>}
      {quiet && !all && branchId !== null && <NotSellingList branchId={branchId} />}
      {!quiet && grouped && (all || branchId !== null) && (
        <>
          {!phone && <ListGroupBy chain={list.chain} order={STOCK_ORDER} names={STOCK_NAMES} onChange={list.setChain} />}
          <div data-tour="stock-list">
            <GroupedStock
              onHeads={phone ? setWorth : undefined}
              about={[...chips.filter((c) => c.on && c.key !== 'closed').map((c) => ordinaryCase(c.label)), /* The file never holds a closed shop. */ ...(all && showClosed ? ['without closed shops'] : []), ...(search.term ? [`"${search.term}"`] : [])]}
              view={list} filter={stockFilter} chain={withoutShop(list.chain, shopChosen)} enabled range={shopChosen ? { branchId } : {}}
              renderRows={(sel) => <StockRows sel={sel} filter={stockFilter} all={all} branchId={branchId} onHeads={setHeads} />}
            />
          </div>
        </>
      )}
      {!quiet && !grouped && result.isPending && (all || branchId !== null) && <ListPending paused={result.fetchStatus === 'paused'}><SkeletonList label="Loading stock" /></ListPending>}
      {!quiet && !grouped && <Problem error={result.error} />}
      {!quiet && !grouped && shown === 0 && search.term && !looking && (
        <NoItem
          term={search.term}
          onClear={search.clear}
          category={(categories.data ?? []).find((c) => c.id === categoryId)?.name}
          onSearchAll={() => { setCategoryId(''); setLevel(''); setNegativeOnly(false); setShowInactive(true); }}
          filtered={level !== '' || negativeOnly}
        />
      )}
      {!quiet && !grouped && (
      <div data-tour="stock-list">
      <SearchResults fetching={finding}>
        {!all && oneRows && (phone
          ? <StockLines key={match} first={fromAddress.item} data={oneRows} showCost={canProfit} correctable={correctable} elsewhere={elsewhere} onHeads={setHeads} />
          : <StockTable rows={oneRows} showCost={canProfit} correctable={correctable} elsewhere={elsewhere} {...narrowing} />)}
        {all && manyData && (phone ? <StockLines key={match} first={fromAddress.item} data={manyData} showCost={canProfit} showValue={showValue && canProfit} onHeads={setHeads} /> : <AllBranchesTable data={manyData} showCost={canProfit} showValue={showValue && canProfit} {...narrowing} />)}
      </SearchResults>
      </div>
      )}
      {level === 'low' && !all && branchId !== null && !oneItem && <SuggestedMinimums branchId={branchId} />}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/stock')({ component: StockPage });
