import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { createLazyRoute } from '@tanstack/react-router';
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { ListSwitches, SettingRow } from '../../../app/ui/SettingRow';
import { SearchBox, SearchResults } from '../../../app/ui/SearchBox';
import { ListChips, ListFilter, ListHeader, type ListChip } from '../../../app/ui/ListHeader';
import { PickMenu } from '../../../app/ui/PickMenu';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { CountChips } from '../../../app/ui/CountChips';
import { retail, type AllBranchesStock, type StockChainLevel, type StockLevel, type StockRow } from '../../../api/retail';
import { branchLabel } from '../../../auth/branch';
import { useCrumbTail } from '../../../components/breadcrumbs';
import { GroupControls, GroupedBodies, sameUnitQty, useCategoryGroups } from './category-groups';
import { OpenItem, ShopLines, linesOf, useOpenLines, type PriceLine } from './item-lines';
import { ReadingRest, StockRows, StockTag, isLow, isOut, stockWord, useStockLevels, type Levels, type OnScreen } from './stock-rows';
import { lineTotalMinor, milliOf } from './maths';
import { packsAndPiecesParts, type PackSize } from './units-state';
import { EmptyState, SkeletonList } from '../../../components/states';
import { BranchRequired, CategoryLabel, Gate, ItemPageLink, NoStockHere, Problem, money, useBranchView, useCostAccess, useIsPhone, useProfitAccess } from './ui';
import { ChangeItem, mayChange } from './change-item';
import { useStaff } from '../context';
import { ListPending, STOCK_TOO_LONG, ShopNow, toTop, useTopOnSearch } from './phone-list';
import { allOf, placesWord } from '../covers-words';
import { PRICES_AND_STOCK, needsOf } from './permissions';
import { ALL_KEY } from './drill-ui';
import { ordinaryCase } from './naming-rules';
import { OpenPriceHints, OpenPriceList, useOpenPrices, withOpenPrices } from './staff-prices';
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
import { stockScope, type Scope } from '../../../offline/item-figures';
import { UnfinishedCounts } from './unfinished-counts';
import { LowStockLine } from './stock-minimum';
import { WaitingCounts } from './stocktake-waiting';
import { AveragesOfAllShops, LevelFrom, NO_TOTALS, NotInTheCopy, noLevelWords, useNoTotals } from './stock-offline';
import { Reach } from '../../../offline/not-the-internet';
import { useOffline } from '../../../offline/offline-context';
import { useHeldItem, useMadeHere } from '../../../offline/stock-on-phone';
import { NotSellingList, SuggestedMinimums } from './not-selling';
import { Amounts } from '../../../components/Amounts';

// Stock per branch (FR-RET-03): balances with a negative flag and a search box. The cost column
// exists only for a session that may see buying prices (canSeeCost, ADR-247): showCost is the screen's choice and
// the server sends no cost field to anyone else. What the stock is worth at the selling price stays the owner's (ADR-055).

/** Search and filters of a stock list, so its groups start again when they change (category-groups.tsx). */
type Narrowing = { searching?: boolean; filterKey?: string; pending?: boolean; /** Under a group of the grouped view the items are one plain list (issue #350). */ flat?: boolean };

/** Set by the stock page for one branch when the session may correct something there: each row then offers Change (issues #351 and #1472); no shop while every one is chosen. */
type Correctable = { branchId: string | null };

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

/** Where an item with none here is: the answer of the all-branches list, or the other shops its own row carries (issue #807). */
function whereElse(r: StockRow, elsewhere: ReadonlyMap<string, Elsewhere> | undefined): Elsewhere | undefined {
  if (!noneHere(r.qty)) return undefined;
  const shops = shopsOf(r);
  if (!shops) return elsewhere?.get(r.product_id ?? '');
  const best = shops.filter((s) => !s.here && milliOf(s.qty ?? '0') > 0).sort((x, y) => milliOf(y.qty ?? '0') - milliOf(x.qty ?? '0'))[0];
  return best && { branchId: best.branch_id ?? '', name: best.name ?? '', qty: best.qty ?? '0' };
}

/** "worth UGX 2,100, cost UGX 1,400" of quantities valued each on its own (ValueLine), or nothing. */
const worthOf = (qtys: (string | undefined)[], r: { sell_minor?: number; cost_minor?: number }, sells: boolean) => worthWords(qtys, r.sell_minor, r.cost_minor, sells) ?? undefined;

const NO_LEVELS: Levels = {};

type AnyRow = { product_id?: string; qty?: string; total_qty?: string; balances?: { qty?: string }[] };
const qtyOf = (r: AnyRow) => r.qty ?? r.total_qty ?? '0';

/** A list as the levels are checked against it: over every shop, what each one holds counts too, for an item can be low in one. */
function onScreen(data: StockRow[] | AllBranchesStock | undefined, at: number, scope: Scope): OnScreen {
  const rows: AnyRow[] | undefined = Array.isArray(data) ? data : data?.items;
  return { at, scope, rows: rows?.map((r) => ({ id: r.product_id ?? '', qty: [qtyOf(r), ...(r.balances ?? []).map((b) => b.qty ?? '0')].join(' ') })) };
}

/**
 * My stock on a phone (issue #1395, ADR-216; the row of issue #1512, ADR-235): the name, the prices under it, how many at the right and a
 * word in colour when it is low or finished. A row opens in place: Change, the category, each shop's quantity and the item's own page.
 */
export function StockLines({ data, showCost, showValue = false, showSellValue = showCost, correctable, elsewhere, first, levels = NO_LEVELS }: {
  data: StockRow[] | AllBranchesStock;
  showCost: boolean;
  showValue?: boolean;
  /** With showValue, also at the selling price: for a reader of profit only. */
  showSellValue?: boolean;
  correctable?: Correctable;
  elsewhere?: ReadonlyMap<string, Elsewhere>;
  /** An item that starts open: the one a link came for. */
  first?: string;
  /** Which items are low and out, as the server has it. */
  levels?: Levels;
}) {
  const openPrices = useOpenPrices();
  const lines = useMemo(() => {
    // ADR-055: the buying price is the server's to send and the screen's to ask for; what the stock is worth is for its readers only.
    const shown = withOpenPrices(linesOf(data), openPrices).map((l) => (showCost ? l : { ...l, cost: undefined }));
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
      const worth = worthOf(r.balances?.length ? r.balances.map((c) => c.qty) : [r.total_qty], r, showSellValue);
      return { ...l, notes: worth ? [worth] : [], shops: l.shops?.map((s) => ({ ...s, worth: worthOf([s.qty], r, showSellValue) })) };
    });
  }, [data, showCost, showValue, showSellValue, elsewhere, openPrices]);
  const some = lines.length > 0;
  const [open, toggle] = useOpenLines(first);
  const branchId = correctable?.branchId;
  const detail = useCallback((line: PriceLine) => {
    const row = Array.isArray(data) ? data.find((r) => r.product_id === line.id) : undefined;
    return (
      <>
        {branchId !== undefined && <ChangeItem main productId={line.id} name={line.name} branchId={branchId} />}
        <OpenPriceList name={line.name} prices={line.open} sell={line.sell} />
        <CategoryLabel category={line.category} />
        {row && shopsOf(row) && <ShopQuantities row={row} />}
        {line.shops && <ShopLines line={line} />}
        <OpenItem line={line} />
      </>
    );
  }, [data, branchId]);
  if (!some) return <EmptyState title="No items found.">Try another name or code, or buy stock to add items.</EmptyState>;
  return <div className="ps"><StockRows lines={lines} levels={levels} open={open} onToggle={toggle} detail={detail} /></div>;
}

/** One shop's stock on a laptop: a table. A phone draws StockLines. */
export function StockTable({ rows, showCost, searching = false, filterKey = '', pending = false, flat = false, correctable, elsewhere, levels = NO_LEVELS }: {
  rows: StockRow[];
  showCost: boolean;
  correctable?: Correctable;
  /** Issue #728: the other shop holding each item, said under an item with none here. */
  elsewhere?: ReadonlyMap<string, Elsewhere>;
  levels?: Levels;
} & Narrowing) {
  const away = (r: StockRow) => {
    const at = noneHere(r.qty) && !shopsOf(r) ? elsewhere?.get(r.product_id ?? '') : undefined;
    return at && <ElsewhereNote at={at} id={r.product_id ?? ''} />;
  };
  const openPrices = useOpenPrices();
  const g = useCategoryGroups({ screen: 'stock', items: rows, categoryOf: (r) => r.category, subtotalOf: stockSubtotal, resetKey: filterKey, searching, pending });
  const grouping = g.active && !flat;
  if (rows.length === 0) return <EmptyState title="No items found.">Try another name or code, or buy stock to add items.</EmptyState>;
  const row = (r: StockRow) => (
    <Fragment key={r.product_id}>
      <tr>
        <td>
          {r.description}
          <div><ItemPageLink productId={r.product_id} name={r.description} /></div>
          {correctable && <div><ChangeItem productId={r.product_id ?? ''} name={r.description ?? ''} branchId={correctable.branchId} /></div>}
        </td>
        {!grouping && <td>{r.category}</td>}
        <td className={r.standard_pack ? 'num qty-packs' : 'num'}>
          {shopsOf(r) ? <ShopQuantities row={r} /> : <InPacks qty={r.qty ?? '0'} unit={r.unit} pack={r.standard_pack} />}
          {r.negative && !shopsOf(r) && <div className="rt-flag">Negative</div>}
          <LevelTag line={{ id: r.product_id ?? '', qty: r.qty ?? '0' }} levels={levels} />
          {away(r)}
          {keptWords(r.qty, r.reserved_qty) && <div className="hint">{keptWords(r.qty, r.reserved_qty)}</div>}
        </td>
        {showCost && <td className="num">{r.cost_minor !== undefined ? money(r.cost_minor) : ''}</td>}
        <td className="num">{r.sell_minor !== undefined ? money(r.sell_minor) : ''}<OpenPriceHints prices={openPrices.of(r.product_id ?? '')} /></td>
      </tr>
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

/** Low or Out of stock under a quantity of a table; below zero has its own words there. */
function LevelTag({ line, levels }: { line: Pick<PriceLine, 'id' | 'qty' | 'shops'>; levels: Levels }) {
  const again = levels.again?.has(line.id) === true;
  const word = milliOf(line.qty) < 0 && !again ? null : stockWord(line, levels);
  return word?.tone || again ? <div><StockTag word={word} /></div> : null;
}

/** Some over every shop, or none, while one shop is below zero: LevelTag says that in full, so the flag is not said twice. */
const belowInAShop = (r: AllBranchesStock['items'][number]) => milliOf(r.total_qty ?? '0') >= 0 && (r.balances ?? []).some((b) => milliOf(b.qty ?? '0') < 0);

/** The subtotal of a group of all-branches rows: the total quantity and what it holds at the selling price. */
const totalsSubtotal = (rows: AllBranchesStock['items']) => stockSubtotal(rows.map((r) => ({ qty: r.total_qty, unit: r.unit, sell_minor: r.sell_minor })));

const branchName = (b: { code?: string; name?: string; closed?: boolean }) => `${branchLabel(b)}${b.closed ? ' (closed)' : ''}`;

/**
 * Issue #1275: Show value. What the quantities are worth at the selling price and at the average buying price, each shop's
 * valued on its own and none or less than none counting nothing (ADR-197), so the Total adds up the shops' cells; nothing
 * without a price. ADR-055: the worth of the stock at the selling price is the owner's figure, so it is drawn only for a reader
 * of profit (`sells`), never for a seller who receives prices to sell; a reader of buying prices sees the cost alone (ADR-247).
 */
function ValueLine({ qtys, sell, cost, sells }: { qtys: (string | undefined)[]; sell?: number; cost?: number; sells: boolean }) {
  const words = worthWords(qtys, sell, cost, sells);
  return words === null ? null : <div className="hint"><Amounts>{words}</Amounts></div>;
}

function worthWords(qtys: (string | undefined)[], sell: number | undefined, cost: number | undefined, sells: boolean): string | null {
  const millis = qtys.map((q) => milliOf(q ?? '0')).filter((m) => m > 0);
  const worth = (each: number) => millis.reduce((sum, m) => sum + lineTotalMinor(each, m), 0);
  if (!sells) return millis.length === 0 || cost === undefined ? null : `cost ${money(worth(cost))}`;
  if (millis.length === 0 || sell === undefined) return null;
  return `worth ${money(worth(sell))}${cost !== undefined ? `, cost ${money(worth(cost))}` : ''}`;
}

/** All branches on a wide screen: a column per branch and a total, the negative flag on each cell; with showValue each cell's worth. */
export function AllBranchesTable({ data, showCost: mayCost, showValue: askedValue = false, showSellValue = mayCost, searching = false, filterKey = '', pending = false, flat = false, correctable, levels = NO_LEVELS }: { data: AllBranchesStock; showCost: boolean; showValue?: boolean; showSellValue?: boolean; correctable?: Correctable; levels?: Levels } & Narrowing) {
  const showCost = mayCost && data.items.some((r) => r.cost_minor !== undefined);
  // Only a reader of buying prices sees what the stock cost, and only a reader of profit what it sells for (ADR-055, ADR-247).
  const showValue = askedValue && mayCost;
  const openPrices = useOpenPrices();
  const g = useCategoryGroups({ screen: 'stock', items: data.items, categoryOf: (r) => r.category, subtotalOf: totalsSubtotal, resetKey: filterKey, searching, pending });
  const grouping = g.active && !flat;
  if (data.items.length === 0) return <EmptyState title="No items found.">Try another name or code, or buy stock to add items.</EmptyState>;
  const row = (r: AllBranchesStock['items'][number]) => (
    <tr key={r.product_id}>
      <td>{r.description}{!grouping && <><br /><CategoryLabel category={r.category} /></>}<div><ItemPageLink productId={r.product_id} name={r.description} /></div>{correctable && <div><ChangeItem productId={r.product_id ?? ''} name={r.description ?? ''} branchId={correctable.branchId} /></div>}</td>
      <td className={r.standard_pack ? 'num qty-packs' : 'num'}><strong><Qty qty={r.total_qty ?? '0'} unit={r.unit} negative={r.negative && !belowInAShop(r)} pack={r.standard_pack} /></strong><LevelTag line={{ id: r.product_id ?? '', qty: r.total_qty ?? '0', shops: (r.balances ?? []).map((c) => ({ id: c.branch_id ?? '', name: '', qty: c.qty ?? '0', kept: null })) }} levels={levels} />{showValue && <ValueLine qtys={r.balances?.length ? r.balances.map((c) => c.qty) : [r.total_qty]} sell={r.sell_minor} cost={showCost ? r.cost_minor : undefined} sells={showSellValue} />}</td>
      {(r.balances ?? []).map((c) => (
        <td key={c.branch_id} className={r.standard_pack ? 'num qty-packs' : 'num'}><Qty qty={c.qty ?? '0'} unit={r.standard_pack ? r.unit : undefined} negative={c.negative} pack={r.standard_pack} />{showValue && <ValueLine qtys={[c.qty]} sell={r.sell_minor} cost={showCost ? r.cost_minor : undefined} sells={showSellValue} />}</td>
      ))}
      {showCost && <td className="num">{r.cost_minor !== undefined ? money(r.cost_minor) : ''}</td>}
      <td className="num">{r.sell_minor !== undefined ? money(r.sell_minor) : ''}<OpenPriceHints prices={openPrices.of(r.product_id ?? '')} /></td>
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

const LEVELS: { value: StockShow; label: string }[] = [
  { value: '', label: 'All items' },
  { value: 'low', label: 'Low stock' },
  { value: 'out', label: 'Out of stock' },
  { value: 'quiet', label: 'Not selling' },
];

/** How many items each chip holds; none while that is not known. */
export type LevelCounts = Partial<Record<StockShow, number>>;

/**
 * One choice for the stock lists: everything, low stock (at or below the item's minimum, else the business's low stock level of Retail
 * settings, 10 unless the owner chose, issue #1125, and sold there lately, issue #1289) or out of stock (zero or less); low and out keep
 * only items the shop has stocked (issue #490). Not selling is the list of items with no sale lately (issue #1289). Each chip says how
 * many it holds (issue #1512).
 */
export function StockLevelFilter({ level, counts = {}, onChange }: { level: StockShow; counts?: LevelCounts; onChange: (level: StockShow) => void }) {
  return (
    <>
      <CountChips label="Show" chips={LEVELS.map((l) => ({ ...l, count: counts[l.value] }))} value={level} onChange={onChange} />
      {level === 'out' && <p className="hint">Items you have stocked with none left, or less than none.</p>}
      {level === 'low' && <Hint>Items that sold here lately and are at or below their own level, or your business&apos;s low stock level when they have none.</Hint>}
    </>
  );
}

/** The items of an opened group of the grouped view (issue #350): the same tables as the flat list, filtered by what was opened, so Change works here. */
function OpenedStock({ sel, filter, all, branchId }: { sel: ListSelection; filter: StockFilter; all: boolean; branchId: string | null }) {
  const { me } = useStaff();
  const canCost = useCostAccess();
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
  const screen = useMemo(() => onScreen(result.data, result.dataUpdatedAt, stockScope(branch, filter.includeClosed)), [result.data, result.dataUpdatedAt, branch, filter.includeClosed]);
  const { levels } = useStockLevels({ branchId: branch, includeInactive: filter.includeInactive, includeClosed: filter.includeClosed }, screen, result.data !== undefined);
  const key = [branch ?? 'all', filter.query, categoryId, filter.negativeOnly, level ?? ''].join('|');
  return (
    <>
      {result.isPending && <SkeletonList label="Loading stock" />}
      <Problem error={result.error} />
      {branch !== null && one.data && (phone
        ? <StockLines data={one.data} showCost={canCost} correctable={mayChange(me, branch) ? { branchId: branch } : undefined} elsewhere={elsewhere} levels={levels} />
        : <StockTable rows={one.data} showCost={canCost} flat filterKey={key} correctable={mayChange(me, branch) ? { branchId: branch } : undefined} elsewhere={elsewhere} levels={levels} />)}
      {branch === null && many.data && (phone ? <StockLines data={many.data} showCost={canCost} correctable={mayChange(me, null) ? { branchId: null } : undefined} levels={levels} /> : <AllBranchesTable data={many.data} showCost={canCost} correctable={mayChange(me, null) ? { branchId: null } : undefined} levels={levels} flat filterKey={key} />)}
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
  const held = useHeldItem(useStaff().me);
  const product = useQuery({ queryKey: ['retail', 'product', item], queryFn: () => retail.getProduct(item ?? ''), enabled: item !== undefined, placeholderData: () => held(item) });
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
  const canCost = useCostAccess();
  const phone = useIsPhone();
  // The amounts of a grouped list, for the phone header over them.
  const [worth, setWorth] = useState<WorthHeads | null>(null);
  const list = useListView(listUser(me), 'stock', STOCK_ORDER);
  const search = useLiveSearch();
  // One item from the address is a plain list of that item, never grouped.
  const wantsGroups = list.view === 'grouped' && !oneItem;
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
  const shopChosen = !all && branchId !== null;
  const stockFilter: StockFilter = { query, categoryId, negativeOnly, level, includeClosed: showClosed, includeInactive: showInactive };
  // Issue #1391: with no internet and no totals on the phone, every item is shown in their place.
  const noTotals = useNoTotals(stockFilter, withoutShop(list.chain, shopChosen), shopChosen ? { branchId } : {}) && wantsGroups;
  const grouped = wantsGroups && !noTotals;
  const tooLong = useOffline()?.stockTooLong;
  // Issue #1512 (ADR-235): the list is read whole, every level, and Low and Out narrow it by the two lists the server answers for them, so a
  // chip answers at once, also with no internet, and its count is of the very rows it shows.
  const oneKey = ['retail', 'stock', branchId, query, categoryId, negativeOnly, '', showInactive];
  const one = useQuery({
    queryKey: oneKey,
    queryFn: ({ signal }) => retail.listStock({ branchId: branchId ?? '', query, categoryId, negativeOnly, includeInactive: showInactive, signal }),
    enabled: !all && branchId !== null && !grouped && !quiet && chipReady,
    // Another filter keeps the last answer until its own comes; another shop never does, or its name would stand over the last shop's lines.
    placeholderData: (last, asked) => (asked?.queryKey[2] === branchId ? last : undefined),
  });
  const manyKey = allBranchesKey({ query, categoryId, negativeOnly, level: '', includeClosed: showClosed, includeInactive: showInactive });
  const many = useQuery({
    queryKey: manyKey,
    queryFn: ({ signal }) => retail.listStockAllBranches({ query, categoryId, negativeOnly, includeClosed: showClosed, includeInactive: showInactive, signal }),
    enabled: all && !grouped && !quiet && chipReady,
    placeholderData: keepPreviousData,
  });
  // Issue #728: with an item at 0 here, the other shops this person may read are asked what they hold.
  const elsewhere = useStockElsewhere(all ? null : branchId, one.data, { query, categoryId, includeInactive: showInactive }, !grouped && chipReady);
  const result = all ? many : one;
  // After the list itself, so the first rows never wait for them.
  const screen = useMemo(() => onScreen(result.data, result.dataUpdatedAt, stockScope(all ? null : branchId, showClosed)), [result.data, result.dataUpdatedAt, all, branchId, showClosed]);
  const { levels, reads } = useStockLevels({ branchId: all ? null : branchId, includeInactive: showInactive, includeClosed: showClosed }, screen, !grouped && !quiet && (all || branchId !== null) && result.data !== undefined);
  const madeHere = useMadeHere(all ? manyKey : oneKey);
  const levelRead = level === '' ? undefined : reads[level];
  const finding = result.isPlaceholderData || (result.isFetching && result.fetchStatus !== 'idle');
  // A known barcode shows its own item alone, not the items whose code only begins the same.
  const oneEvery = useMemo(() => onlyMatch(one.data, match, (r) => r.product_id), [one.data, match]);
  const manyEvery = useMemo(() => many.data && (onlyMatch(many.data.items, match, (r) => r.product_id) ?? []), [many.data, match]);
  const every: AnyRow[] | undefined = all ? manyEvery : oneEvery;
  const keep = level === '' ? undefined : levels[level];
  const levelFailed = levelRead?.isError === true;
  // While the lists are read again after a change, a row stays where it is, with no word of its own; it leaves only when it cannot be checked.
  const atLevel = useCallback(<T extends AnyRow>(rows: T[] | undefined) => (level === '' ? rows : keep && rows?.filter((r) => {
    const id = r.product_id ?? '';
    return keep.ids.has(id) && (level !== 'out' || milliOf(qtyOf(r)) <= 0) && !(levelFailed && keep.unsure.has(id));
  })), [level, keep, levelFailed]);
  const oneRows = useMemo(() => atLevel(oneEvery), [atLevel, oneEvery]);
  const manyData = useMemo(() => {
    const items = atLevel(manyEvery);
    return many.data && items && { ...many.data, items };
  }, [atLevel, many.data, manyEvery]);
  const shown = all ? manyData?.items.length : oneRows?.length;
  // Counted only when the server's list speaks for every row there is; a read of the same rows behind them leaves the counts standing.
  const holding = (of: Levels['low'], inIt: (r: AnyRow) => boolean) => (of && !every?.some((r) => of.unsure.has(r.product_id ?? '')) ? every?.filter(inIt).length : undefined);
  const counts: LevelCounts = grouped || quiet || result.isPlaceholderData || oneItem ? {} : {
    '': every?.length,
    low: holding(levels.low, (r) => isLow(r.product_id ?? '', levels)),
    out: holding(levels.out, (r) => isOut(r.product_id ?? '', qtyOf(r), levels)),
  };
  const uncheckedLevels = result.data !== undefined && !result.error && (reads.low.isError || reads.out.isError);
  // The whole-business view is the stock "by location": a last crumb says so (components/breadcrumbs.tsx).
  useCrumbTail(all ? 'By location' : undefined);
  const correctable = mayChange(me, branchId) && (all || branchId !== null) ? { branchId } : undefined;
  const narrowing = { pending: result.isPlaceholderData, searching: query !== '', filterKey: [all ? 'all' : branchId, query, categoryId, negativeOnly, level, showInactive].join('|') };
  const closedHidden = !quiet && all && !grouped && !showClosed ? (many.data?.closed_branches ?? 0) : 0;
  // The same controls on a laptop's page and in a phone's Filter sheet (issue #1395).
  const closedShops = many.data?.closed_branches ?? 0;
  // Review of #1300: Not selling has filters of its own; the stock list's ones are left out there.
  const checks = !quiet && (
    <ListSwitches>
      <SettingRow type="switch" title="Show only negative stock" checked={negativeOnly} onChange={(e) => setNegativeOnly(e.target.checked)} />
      <SettingRow type="switch" title="Show inactive items" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
      {all && !grouped && canCost && <SettingRow type="switch" title="Show value" checked={showValue} onChange={(e) => setShowValue(e.target.checked)} />}
      {all && grouped && <SettingRow type="switch" title="Include closed shops that still hold stock" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} />}
      {all && !grouped && (showClosed || closedShops > 0) && (
        <SettingRow type="switch" title="Show closed shops" hint={showClosed ? undefined : `${closedShops} closed ${closedShops === 1 ? 'shop' : 'shops'} with stock left out`} checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} />
      )}
    </ListSwitches>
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
  const counted = grouped || quiet || result.isPlaceholderData ? undefined : shown;
  const items = (n: number) => `${n.toLocaleString('en')} ${n === 1 ? 'item' : 'items'}`;
  // One choice among All, Low and Out, each with its count (issue #1512); Not selling joins them while it is chosen, from the Filter sheet.
  const levelChips = [
    { value: '' as StockShow, label: 'All', count: counts[''] },
    { value: 'low' as StockShow, label: 'Low', count: counts.low },
    { value: 'out' as StockShow, label: 'Out', count: counts.out },
    ...(quiet ? [{ value: 'quiet' as StockShow, label: 'Not selling' }] : []),
  ];
  // Every other filter that is on is a chip that takes it off. Grouped and Show
  // value change how the list is seen, not what is in it, so they are neither chips nor counted, and Clear all leaves them.
  const chips: ListChip[] = ([
    ...(category ? [{ key: 'category', label: category.name ?? '', on: true, onTap: () => setCategoryId('') }] : []),
    ...(!quiet && negativeOnly ? [{ key: 'negative', label: 'Negative only', on: true, onTap: () => setNegativeOnly(false) }] : []),
    ...(!quiet && inactiveChosen ? [{ key: 'inactive', label: 'With inactive', on: true, onTap: () => setShowInactive(false) }] : []),
    ...(!quiet && all && showClosed ? [{ key: 'closed', label: 'With closed shops', on: true, onTap: () => setShowClosed(false) }] : []),
    // Stock the list leaves out is said where it is seen, and one tap brings it in.
    ...(closedHidden > 0 ? [{ key: 'closed-hidden', label: `${closedHidden} closed ${closedHidden === 1 ? 'shop' : 'shops'} hidden`, on: false, onTap: () => setShowClosed(true) }] : []),
  ] as ListChip[]).map((c) => ({ ...c, onTap: () => { c.onTap(); toTop(); } }));
  const filtersOn = chips.filter((c) => c.on).length + Number(showing !== '');
  const levelWords = LEVELS.find((l) => l.value === showing && l.value !== '')?.label;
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
    { value: 'category' as const, label: 'By category', hint: canProfit ? 'What each category is worth' : canCost ? 'What each category cost you' : 'What each category holds' },
    ...(all || shownAs === 'branch' ? [{ value: 'branch' as const, label: 'By shop', hint: canProfit ? 'What each shop\'s stock is worth' : canCost ? 'What each shop\'s stock cost you' : 'What each shop holds' }] : []),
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
    <Gate screen="stock" title="My stock" head={phone && !quiet && !oneItem && <PickMenu title="Show stock" picks={ways} value={shownAs} onPick={showAs} tour="list-view" holds="list-group-by" />}>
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
                  <ListFilter on={filtersOn} said={counted === undefined || search.term !== '' ? undefined : items(counted)} done={counted === undefined ? 'Show the list' : `Show ${items(counted)}`} onClear={clearAll}>
                    <div>
                      <h3>Category</h3>
                      <CategoryChips categories={categories.data ?? []} value={categoryId} onChange={(id) => { setCategoryId(id); toTop(); }} />
                    </div>
                    <div>
                      <h3>Stock level</h3>
                      <StockLevelFilter level={showing} onChange={(next) => { setLevel(next); toTop(); }} />
                    </div>
                    <div onChange={toTop}>{checks}</div>
                    <PriceTips cost={canCost} />
                  </ListFilter>
                }
              />
            }
            chips={(!oneItem || chips.length > 0) && (
              <div className="lh-chip-row">
                {!oneItem && <CountChips label="How much is left" chips={levelChips} value={showing} onChange={(next) => { setLevel(next); toTop(); }} />}
                {chips.length > 0 && <ListChips chips={chips} />}
              </div>
            )}
            where={<ShopNow name={where} />}
            heads={!quiet && worth && <WorthHeadings {...worth} />}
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
          <StockLevelFilter level={showing} counts={counts} onChange={setLevel} />
          {checks}
        </>
      )}
      {!all && branchId === null && <BranchRequired permissions={needsOf('stock')} />}
      {/* Issue #1289: the quiet items and the suggested minimums are a shop's own; All branches asks for one. */}
      {/* Issue #1866: the business's low stock number where the low items are, changed in place. */}
      {level === 'low' && !oneItem && <LowStockLine />}
      {(quiet || level === 'low') && all && <p className="hint" data-testid="choose-a-shop">Choose a shop to see {quiet ? 'what is not selling there' : 'suggested minimums'}.</p>}
      {quiet && !all && branchId !== null && <NotSellingList branchId={branchId} />}
      {!quiet && grouped && (all || branchId !== null) && (
        <>
          {!phone && <ListGroupBy chain={list.chain} order={STOCK_ORDER} names={STOCK_NAMES} onChange={list.setChain} />}
          <div data-tour="stock-list">
            <GroupedStock
              onHeads={phone ? setWorth : undefined}
              about={[...chips.filter((c) => c.on && c.key !== 'closed').map((c) => ordinaryCase(c.label)), ...(levelWords ? [levelWords.toLowerCase()] : []), /* The file never holds a closed shop. */ ...(all && showClosed ? ['without closed shops'] : []), ...(search.term ? [`"${search.term}"`] : [])]}
              view={list} filter={stockFilter} chain={withoutShop(list.chain, shopChosen)} enabled range={shopChosen ? { branchId } : {}}
              renderRows={(sel) => <OpenedStock sel={sel} filter={stockFilter} all={all} branchId={branchId} />}
            />
          </div>
        </>
      )}
      {!quiet && !grouped && (result.isPending || (result.data !== undefined && levelRead?.isPending)) && (all || branchId !== null) && <ListPending paused={(result.isPending ? result : levelRead ?? result).fetchStatus === 'paused'} instead={result.isPending ? (tooLong ? <Reach>{STOCK_TOO_LONG}</Reach> : undefined) : level === '' ? undefined : <Reach>{noLevelWords(level)}</Reach>}><SkeletonList label="Loading stock" /></ListPending>}
      {!quiet && noTotals && (shown ?? 0) > 0 && <p className="hint" role="status" data-testid="no-totals"><Reach>{NO_TOTALS}</Reach></p>}
      {!quiet && !grouped && (
        <>
          <NotInTheCopy queryKey={all ? manyKey : oneKey} inactive={inactiveChosen} closed={all && showClosed} />
          <AveragesOfAllShops queryKey={all ? manyKey : oneKey} shown={canCost && one.data?.some((r) => r.cost_minor !== undefined) === true} />
          <LevelFrom level={level} readAt={levelRead?.at} listAt={result.dataUpdatedAt} />
        </>
      )}
      {!quiet && !grouped && <Problem error={result.error} />}
      {!quiet && !grouped && uncheckedLevels && (
        <div role="alert" className="alert alert-info">
          <p>We could not check which items are low or out of stock.</p>
          <button type="button" className="btn-sm" onClick={() => { void reads.low.refetch(); void reads.out.refetch(); }}>Check again</button>
        </div>
      )}
      {!quiet && !grouped && shown === 0 && search.term && (!looking || madeHere) && (
        <NoItem
          onPhone={madeHere}
          term={search.term}
          onClear={search.clear}
          category={(categories.data ?? []).find((c) => c.id === categoryId)?.name}
          onSearchAll={() => { setCategoryId(''); setLevel(''); setNegativeOnly(false); setShowInactive(true); }}
          filtered={level !== '' || negativeOnly}
        />
      )}
      {!quiet && !grouped && (
      <div data-tour="stock-list">
      <ReadingRest queryKey={all ? manyKey : oneKey} fetching={result.isFetching} />
      <SearchResults fetching={finding}>
        {!all && oneRows && (phone
          ? <StockLines key={match} first={fromAddress.item} data={oneRows} showCost={canCost} correctable={correctable} elsewhere={elsewhere} levels={levels} />
          : <StockTable rows={oneRows} showCost={canCost} correctable={correctable} elsewhere={elsewhere} levels={levels} {...narrowing} />)}
        {all && manyData && (phone ? <StockLines key={match} first={fromAddress.item} data={manyData} showCost={canCost} correctable={correctable} showValue={showValue && canCost} showSellValue={canProfit} levels={levels} /> : <AllBranchesTable data={manyData} showCost={canCost} correctable={correctable} showValue={showValue && canCost} showSellValue={canProfit} levels={levels} {...narrowing} />)}
      </SearchResults>
      </div>
      )}
      {level === 'low' && !all && branchId !== null && !oneItem && <SuggestedMinimums branchId={branchId} />}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/stock')({ component: StockPage });
