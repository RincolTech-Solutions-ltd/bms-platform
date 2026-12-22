import { useQuery } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { Fragment, memo, useCallback, useId, useMemo, useState, type ReactNode } from 'react';
import { retail, type AllBranchesStock, type StockRow } from '../../../api/retail';
import { WORDS } from '../../../app/glossary';
import { HelpTip } from '../../../app/ui/HelpTip';
import { RowChevron } from '../../../app/ui/ListRow';
import { SearchBox } from '../../../app/ui/SearchBox';
import { filterItems } from '../../../app/ui/itemFilter';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { branchLabel } from '../../../auth/branch';
import { icons } from '../../../components/icons';
import { EmptyState, SkeletonList } from '../../../components/states';
import { useStaff } from '../context';
import { milliOf, qtyString, showQty } from './maths';
import { keptWords } from './orders-state';
import { PRICES_AND_STOCK, PRICE_LISTS, canUse, capabilityOn, needsOf } from './permissions';
import { FindBar, NoItem, onlyMatch, useFindTerm } from './phone-find';
import { ItemLink } from './screen-link';
import { allBranchesKey } from './stock-elsewhere';
import { BranchRequired, Gate, NoStockHere, Problem, money, useBranchView, useIsPhone } from './ui';
import { packsAndPieces, packsAndPiecesParts, qtyWords, type PackSize } from './units-state';

// Prices and stock (issue #1384, FR-RET-142): one line per item with the quantity, the buying price and the selling price, and
// nothing but a search over it. The figures are the stock list's own reads (the same answers and the same keys as My stock with no
// filter), so opening it from My stock is instant and the phone keeps it for offline as it keeps My stock. The buying price is a
// column only when the server sent one: it leaves it out without retail.profit.read at the shop, or at every shop for All branches.
// The selling price is the item's own, one for the whole business; only a customer on a price list pays another.

/** One item as this screen shows it, from either read. An undefined price was not sent; 0 is one nobody has set. */
export interface PriceLine {
  id: string;
  name: string;
  code: string;
  category: string;
  qty: string;
  unit?: string;
  pack?: PackSize;
  /** What open customer orders keep aside, in Stock's words ("3 free, 5 kept for orders"); null when they keep nothing. */
  kept: string | null;
  sell?: number;
  cost?: number;
  /** The quantity in each shop, when every shop is chosen. */
  shops?: { id: string; name: string; qty: string; kept: string | null }[];
}

type Read = StockRow[] | AllBranchesStock;

/** The lines of one shop's stock list or of every shop's. */
export function linesOf(read: Read): PriceLine[] {
  if (Array.isArray(read)) return read.map((r) => ({ ...basics(r), qty: r.qty ?? '0', kept: keptWords(r.qty, r.reserved_qty) }));
  const names = new Map(read.branches.map((b) => [b.id, branchLabel(b)]));
  return read.items.map((r) => ({
    ...basics(r),
    qty: r.total_qty ?? '0',
    kept: keptEverywhere(r.balances ?? []),
    shops: (r.balances ?? []).map((b) => ({ id: b.branch_id ?? '', name: names.get(b.branch_id) ?? '', qty: b.qty ?? '0', kept: keptWords(b.qty, b.reserved_qty) })),
  }));
}

/** The shops' own words added up: what is free is counted shop by shop, so one below zero never takes from what another has free. */
function keptEverywhere(shops: { qty?: string; reserved_qty?: string }[]): string | null {
  const reserved = shops.reduce((sum, s) => sum + milliOf(s.reserved_qty ?? '0'), 0);
  const free = shops.reduce((sum, s) => sum + Math.max(0, milliOf(s.qty ?? '0') - milliOf(s.reserved_qty ?? '0')), 0);
  return keptWords(qtyString(free + reserved), qtyString(reserved));
}

const basics = (r: Pick<StockRow, 'product_id' | 'description' | 'code' | 'category' | 'unit' | 'standard_pack' | 'sell_minor' | 'cost_minor'>) => ({
  id: r.product_id ?? '',
  name: r.description ?? '',
  code: r.code ?? '',
  category: r.category ?? '',
  unit: r.unit,
  pack: r.standard_pack,
  sell: r.sell_minor,
  cost: r.cost_minor,
});

/** What an item needs said in words under its figures: a stock below zero, a selling price below the buying price. */
export function warningsOf(l: Pick<PriceLine, 'qty' | 'sell' | 'cost' | 'shops'>): string[] {
  const said: string[] = [];
  if (milliOf(l.qty) < 0) said.push('Stock is below zero');
  else if (l.shops?.some((s) => milliOf(s.qty) < 0)) said.push('Stock is below zero in a shop');
  if (l.cost !== undefined && l.sell !== undefined && l.sell > 0 && l.sell < l.cost) said.push('Sells below the buying price');
  return said;
}

/** Which price columns there are: those the server sent. */
interface Columns { cost: boolean; sell: boolean }

/** Out of stock is said only when no shop has any: 4 in one shop and 4 below zero in another add up to 0, and there are 4 on a shelf. */
function Quantity({ line: { qty, unit, shops } }: { line: PriceLine }) {
  if (milliOf(qty) === 0 && !shops?.some((s) => milliOf(s.qty) > 0)) return <span className="ps-word">Out of stock</span>;
  const number = showQty(qty);
  return <><span className="num">{number}</span><small>{qtyWords(qty, unit).slice(number.length)}</small></>;
}

/** The same quantity in cartons and pieces, for an item that holds at least one whole pack; its prices are for one piece. */
function inPacks(l: PriceLine): string | null {
  const parts = packsAndPiecesParts(l.qty, l.unit, l.pack);
  return parts.total ? parts.inPacks : null;
}

function Price({ minor }: { minor: number | undefined }) {
  if (!minor) return <span className="ps-word">No price yet</span>;
  const [code, amount] = money(minor).split(' ');
  return <span className="num"><small>{code} </small>{amount}</span>;
}

function Warnings({ line }: { line: PriceLine }) {
  const said = warningsOf(line);
  if (said.length === 0) return null;
  return <span className="ps-warning"><span aria-hidden="true">{icons.warning}</span>{said.join('. ')}</span>;
}

/** A figure of a phone line; its heading is over the list, so the name is for a screen reader, and shows when large text stacks the figures. */
function Figure({ name, children }: { name: string; children: ReactNode }) {
  return <span className="ps-figure"><span className="ps-figure-name">{name} </span><span>{children}</span></span>;
}

const IN_STOCK = 'In stock';

const IN_ALL = 'In all shops';

function LineBody({ line, columns, chevron }: { line: PriceLine; columns: Columns; chevron: ReactNode }) {
  return (
    <>
      <span className="ps-name">
        <span className="ps-title"><span>{line.name} </span>{inPacks(line) && <span className="ps-note">{inPacks(line)}</span>}</span>
        {chevron}
      </span>
      <span className="ps-figures">
        <Figure name={line.shops ? IN_ALL : IN_STOCK}><Quantity line={line} /></Figure>
        {columns.cost && <Figure name={WORDS.buyingPrice}><Price minor={line.cost} /></Figure>}
        {columns.sell && <Figure name={WORDS.sellingPrice}><Price minor={line.sell} /></Figure>}
      </span>
      {line.kept && <span className="ps-note">{line.kept}</span>}
      <Warnings line={line} />
    </>
  );
}

/** The quantity in each shop, and the way to the item. */
function EachShop({ line, id }: { line: PriceLine; id: string }) {
  return (
    <div id={id} className="ps-shops">
      <ul aria-label={`${line.name} in each shop`}>
        {(line.shops ?? []).map((s) => (
          <li key={s.id}>
            <span>{s.name}</span>
            <span className="num">{packsAndPieces(s.qty, line.unit, line.pack)}{milliOf(s.qty) < 0 && ', below zero'}{s.kept && <span className="ps-note">{s.kept}</span>}</span>
          </li>
        ))}
      </ul>
      <Link className="link-row" to="/staff/retail/items/$productId" params={{ productId: line.id }} aria-label={`Open ${line.name}`}>Open the item<RowChevron /></Link>
    </div>
  );
}

/** On a phone: a line is one tap target, which opens the item, or with every shop chosen opens the quantity in each shop. */
const PhoneLines = memo(function PhoneLines({ lines, columns, open, onToggle }: LinesProps) {
  const base = useId();
  return (
    <ul className="ps-list" data-columns={1 + Number(columns.cost) + Number(columns.sell)} aria-label="Items">
      {lines.map((l) => (
        <li key={l.id}>
          {l.shops ? (
            <button type="button" className="ps-line" aria-expanded={open.has(l.id)} aria-controls={open.has(l.id) ? `${base}-${l.id}` : undefined} onClick={() => onToggle(l.id)}>
              <LineBody line={l} columns={columns} chevron={<RowChevron />} />
            </button>
          ) : (
            <Link className="ps-line" to="/staff/retail/items/$productId" params={{ productId: l.id }}>
              <LineBody line={l} columns={columns} chevron={<RowChevron />} />
            </Link>
          )}
          {l.shops && open.has(l.id) && <EachShop line={l} id={`${base}-${l.id}`} />}
        </li>
      ))}
    </ul>
  );
});

interface LinesProps { lines: PriceLine[]; columns: Columns; open: ReadonlySet<string>; onToggle: (id: string) => void }

/** On a laptop: the same figures as a table. */
const TableLines = memo(function TableLines({ lines, columns, open, onToggle }: LinesProps) {
  const base = useId();
  return (
    <div className="table-wrap" tabIndex={0}><table className="ps-table">
      <thead>
        <tr>
          <th>Item</th>
          <th className="num">{lines[0]?.shops ? IN_ALL : IN_STOCK}</th>
          {columns.cost && <th className="num" aria-label={WORDS.buyingPrice}>{WORDS.buyingPrice} <HelpTip tip="averageBuyingPrice" /></th>}
          {columns.sell && <th className="num">{WORDS.sellingPrice}</th>}
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => (
          <Fragment key={l.id}>
            <tr>
              <td><ItemLink productId={l.id}>{l.name}</ItemLink><Warnings line={l} /></td>
              <td className="num">
                <Quantity line={l} />
                {inPacks(l) && <div className="hint">{inPacks(l)}</div>}
                {l.kept && <div className="hint">{l.kept}</div>}
                {l.shops && <div><button type="button" className="btn-sm" aria-expanded={open.has(l.id)} aria-controls={open.has(l.id) ? `${base}-${l.id}` : undefined} aria-label={`Each shop: ${l.name}`} onClick={() => onToggle(l.id)}>Each shop</button></div>}
              </td>
              {columns.cost && <td className="num"><Price minor={l.cost} /></td>}
              {columns.sell && <td className="num"><Price minor={l.sell} /></td>}
            </tr>
            {l.shops && open.has(l.id) && <tr><td colSpan={2 + Number(columns.cost) + Number(columns.sell)}><EachShop line={l} id={`${base}-${l.id}`} /></td></tr>}
          </Fragment>
        ))}
      </tbody>
    </table></div>
  );
});

/** The headings of a phone's figures, in the sticky search bar, so they stay in view while the list scrolls. */
function PhoneHeadings({ columns, all }: { columns: Columns; all: boolean }) {
  return (
    <div className="ps-headings" data-columns={1 + Number(columns.cost) + Number(columns.sell)}>
      <span aria-hidden="true">{all ? IN_ALL : IN_STOCK}</span>
      {columns.cost && <span><HelpTip tip="averageBuyingPrice" /><span aria-hidden="true">{WORDS.buyingPrice}</span></span>}
      {columns.sell && <span aria-hidden="true">{WORDS.sellingPrice}</span>}
    </div>
  );
}

/**
 * The whole list, and the server's answer to a search (it also knows barcodes and an item's other names). Until that answer is in,
 * and with no network at all, the phone searches the list it holds by name, code and category.
 */
function useLines(allowed: boolean, all: boolean, branchId: string | null, term: string) {
  const find = useFindTerm(term);
  const read = (query: string) => ({
    queryKey: all
      ? allBranchesKey({ query, categoryId: '', negativeOnly: false, level: '', includeClosed: false, includeInactive: false })
      : ['retail', 'stock', branchId, query, '', false, '', false],
    queryFn: ({ signal }: { signal: AbortSignal }): Promise<Read> => (all ? retail.listStockAllBranches({ query, signal }) : retail.listStock({ branchId: branchId ?? '', query, signal })),
  });
  const ready = allowed && (all || branchId !== null);
  const searching = term !== '';
  const whole = useQuery<Read>({ ...read(''), enabled: ready });
  const found = useQuery<Read>({ ...read(find.query), enabled: ready && searching });
  const lines = useMemo(() => whole.data && linesOf(whole.data), [whole.data]);
  const here = useMemo(() => (searching && lines ? filterItems(lines, term, (l) => [l.name, l.code, l.category]) : lines), [searching, lines, term]);
  const { match } = find;
  const answer = useMemo(() => found.data && onlyMatch(linesOf(found.data), match, (l) => l.id), [found.data, match]);
  const answered = searching && !find.looking && answer !== undefined;
  // Paused is React Query's word for no network: the search on the phone is then the answer there is.
  const offline = searching && !answered && found.fetchStatus === 'paused';
  return {
    lines: answered ? answer : here,
    first: whole,
    answered: searching ? answered : whole.data !== undefined,
    offline,
    searching: searching && !answered && !offline && !found.error,
    error: whole.error ?? (searching ? found.error : null),
    closed: whole.data && !Array.isArray(whole.data) ? (whole.data.closed_branches ?? 0) : 0,
  };
}

const NONE: ReadonlySet<string> = new Set();

export function PricesAndStockPage() {
  const { me } = useStaff();
  const { all, branchId } = useBranchView();
  const phone = useIsPhone();
  const search = useLiveSearch();
  const list = useLines(canUse(me, 'pricesAndStock'), all, branchId, search.term);
  const [open, setOpen] = useState(NONE);
  const toggle = useCallback((id: string) => setOpen((was) => {
    const next = new Set(was);
    if (!next.delete(id)) next.add(id);
    return next;
  }), []);
  const lines = list.lines;
  const cost = lines?.some((l) => l.cost !== undefined) ?? false;
  const sell = lines?.some((l) => l.sell !== undefined) ?? false;
  const columns = useMemo(() => ({ cost, sell }), [cost, sell]);
  const some = lines !== undefined && lines.length > 0;
  const none = lines !== undefined && lines.length === 0;
  const Lines = phone ? PhoneLines : TableLines;
  return (
    <Gate screen="pricesAndStock" title={PRICES_AND_STOCK}>
      {!all && branchId === null ? <BranchRequired permissions={needsOf('pricesAndStock')} /> : (
        <div className="ps">
          <FindBar tour="prices-stock-search">
            <SearchBox id="prices-stock-search" label="Search by name, code or barcode" search={search} fetching={list.searching} count={lines?.length} />
            {phone && some && <PhoneHeadings columns={columns} all={all} />}
          </FindBar>
          {branchId !== null && <NoStockHere branchId={branchId} />}
          {all && some && list.closed > 0 && <p className="hint">{list.closed === 1 ? '1 closed shop with stock is not counted.' : `${list.closed} closed shops with stock are not counted.`}</p>}
          {sell && capabilityOn(me, 'retail', PRICE_LISTS) && <p className="hint">Price list customers may pay another price.</p>}
          {list.first.isPending && (list.first.fetchStatus === 'paused'
            ? <p className="empty-state" role="status">This list is not on this phone yet. It shows when you are online.</p>
            : <SkeletonList label="Loading prices and stock" />)}
          <Problem error={list.error} />
          {none && search.term === '' && <EmptyState title="No items yet.">{canUse(me, 'restock') ? 'Buy stock to add items.' : 'Items show here once the owner adds them.'}</EmptyState>}
          {none && search.term !== '' && list.answered && <NoItem term={search.term} onClear={search.clear} />}
          {none && list.offline && <p className="empty-state" role="status">Not in the list kept on this phone. Search again when you are online.</p>}
          <div data-tour="prices-stock-list">
            {some && <Lines lines={lines} columns={columns} open={open} onToggle={toggle} />}
          </div>
        </div>
      )}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/prices-and-stock')({ component: PricesAndStockPage });
