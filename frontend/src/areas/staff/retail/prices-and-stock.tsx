import { useQuery } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { Fragment, memo, useId, useMemo } from 'react';
import { retail } from '../../../api/retail';
import { WORDS } from '../../../app/glossary';
import { HelpTip } from '../../../app/ui/HelpTip';
import { SearchBox } from '../../../app/ui/SearchBox';
import { filterItems } from '../../../app/ui/itemFilter';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { EmptyState, SkeletonList } from '../../../components/states';
import { useStaff } from '../context';
import { stockScope, useReadingAgain } from '../../../offline/item-figures';
import { EachShop, IN_ALL, IN_STOCK, ListedPrice, PhoneHeadings, PhoneLines, Price, Quantity, READING_AGAIN, Warnings, columnsOf, inPacks, linesOf, useOpenLines, type LinesProps, type Read } from './item-lines';
import { MINIMUM_PROFIT, PRICES_AND_STOCK, PRICE_LISTS, canUse, capabilityOn, maySetMinimumProfit, needsOf } from './permissions';
import { FindBar, NoItem, onlyMatch, useFindTerm } from './phone-find';
import { ItemLink } from './screen-link';
import { allBranchesKey } from './stock-elsewhere';
import { ReadingRest } from './stock-rows';
import { AveragesOfAllShops } from './stock-offline';
import { ListPending, STOCK_TOO_LONG } from './phone-list';
import { useOffline } from '../../../offline/offline-context';
import { useMadeHere } from '../../../offline/stock-on-phone';
import { OpenPriceHints, useOpenPrices, withOpenPrices } from './staff-prices';
import { BranchRequired, ClosedNotCounted, Gate, NoStockHere, Problem, useBranchView, useIsPhone } from './ui';
import { Reach } from '../../../offline/not-the-internet';

// Prices and stock (issue #1384, FR-RET-142): one line per item with the quantity, the buying price and the selling price, and
// nothing but a search over it. The figures are the stock list's own reads (the same answers and the same keys as My stock with no
// filter), so opening it from My stock is instant and the phone keeps it for offline as it keeps My stock. The buying price is a
// column only when the server sent one: it leaves it out without retail.profit.read at the shop, or at every shop for All branches.
// The selling price is the item's own, one for the whole business; a list the owner opened to staff (issue #1808) stands beside it, and a
// customer on any other list pays another.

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
          {columns.lists?.map((l) => <th key={l.id} className="num">{l.name}</th>)}
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => (
          <Fragment key={l.id}>
            <tr>
              <td><ItemLink productId={l.id}>{l.name}</ItemLink><Warnings line={l} /></td>
              <td className="num">
                <Quantity line={l} />
                {l.again && <div className="hint">{READING_AGAIN}</div>}
                {inPacks(l) && <div className="hint">{inPacks(l)}</div>}
                {l.kept && <div className="hint">{l.kept}</div>}
                {l.shops && <div><button type="button" className="btn-sm" aria-expanded={open.has(l.id)} aria-controls={open.has(l.id) ? `${base}-${l.id}` : undefined} aria-label={`Each shop: ${l.name}`} onClick={() => onToggle(l.id)}>Each shop</button></div>}
              </td>
              {columns.cost && <td className="num"><Price minor={l.cost} /></td>}
              {columns.sell && <td className="num"><Price minor={l.sell} /><OpenPriceHints prices={l.open} withOwn={!columns.lists} /></td>}
              {columns.lists?.map((list) => <td key={list.id} className="num"><ListedPrice line={l} list={list} /></td>)}
            </tr>
            {l.shops && open.has(l.id) && <tr className="row-detail"><td colSpan={2 + Number(columns.cost) + Number(columns.sell) + (columns.lists?.length ?? 0)}><EachShop line={l} id={`${base}-${l.id}`} /></td></tr>}
          </Fragment>
        ))}
      </tbody>
    </table></div>
  );
});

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
  // An item just changed says so until its new figures are here (issue #1603).
  const again = useReadingAgain(stockScope(all ? null : branchId));
  const shown = answered ? answer : here;
  const marked = useMemo(() => (again.size === 0 ? shown : shown?.map((l) => (again.has(l.id) ? { ...l, again: true } : l))), [shown, again]);
  // Paused is React Query's word for no network: the search on the phone is then the answer there is.
  const madeHere = useMadeHere(read(find.query).queryKey);
  const offline = searching && (answered ? madeHere : found.fetchStatus === 'paused');
  return {
    lines: marked,
    first: whole,
    wholeKey: read('').queryKey,
    answered: searching ? answered && !madeHere : whole.data !== undefined,
    offline,
    searching: searching && !answered && !offline && !found.error,
    error: whole.error ?? (searching ? found.error : null),
    closed: whole.data && !Array.isArray(whole.data) ? (whole.data.closed_branches ?? 0) : 0,
  };
}

export function PricesAndStockPage() {
  const { me } = useStaff();
  const { all, branchId } = useBranchView();
  const phone = useIsPhone();
  const tooLong = useOffline()?.stockTooLong;
  const search = useLiveSearch();
  const list = useLines(canUse(me, 'pricesAndStock'), all, branchId, search.term);
  const [open, toggle] = useOpenLines();
  // Issue #1808: the prices staff may use stand beside the selling price, in a column each; a phone has room for one, beside no buying price.
  const openPrices = useOpenPrices();
  const lines = useMemo(() => list.lines && withOpenPrices(list.lines, openPrices), [list.lines, openPrices]);
  const { cost, sell } = columnsOf(lines);
  const columns = useMemo(() => {
    const beside = sell && openPrices.lists.length > 0 && (!phone || (!cost && openPrices.lists.length === 1));
    return { cost, sell, ...(beside ? { lists: openPrices.lists } : {}) };
  }, [cost, sell, phone, openPrices]);
  const some = lines !== undefined && lines.length > 0;
  const listsNote = sell && capabilityOn(me, 'retail', PRICE_LISTS);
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
          {all && some && <ClosedNotCounted count={list.closed} />}
          {(listsNote || maySetMinimumProfit(me)) && (
            <div className="ps-notes">
              {listsNote && <p className="hint">Price list customers may pay another price.</p>}
              {/* Issue #1865: the owner looked for it here. */}
              {maySetMinimumProfit(me) && <Link to={MINIMUM_PROFIT.to} hash={MINIMUM_PROFIT.hash}>Set the minimum profit</Link>}
            </div>
          )}
          {list.first.isPending && <ListPending paused={list.first.fetchStatus === 'paused'} instead={tooLong ? <Reach>{STOCK_TOO_LONG}</Reach> : undefined}><SkeletonList label="Loading prices and stock" /></ListPending>}
          <AveragesOfAllShops queryKey={list.wholeKey} shown={cost && (list.lines?.length ?? 0) > 0} />
          <Problem error={list.error} />
          {none && search.term === '' && <EmptyState title="No items yet.">{canUse(me, 'restock') ? 'Buy stock to add items.' : 'Items show here once the owner adds them.'}</EmptyState>}
          {none && search.term !== '' && list.answered && <NoItem term={search.term} onClear={search.clear} />}
          {none && list.offline && <p className="empty-state" role="status"><Reach>Not in the list kept on this phone. Search again when you are online.</Reach></p>}
          <div data-tour="prices-stock-list">
            <ReadingRest queryKey={list.wholeKey} fetching={list.first.isFetching} />
            {some && <Lines lines={lines} columns={columns} open={open} onToggle={toggle} />}
          </div>
        </div>
      )}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/prices-and-stock')({ component: PricesAndStockPage });
