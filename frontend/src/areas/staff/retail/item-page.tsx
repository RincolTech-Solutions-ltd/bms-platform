import { qtyWords } from './units-state';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { createLazyRoute, getRouteApi } from '@tanstack/react-router';
import { useState } from 'react';
import { type ItemShop, type ItemStock, itemPageApi } from '../../../api/item-page';
import { businessToday, retail, type StockMovement } from '../../../api/retail';
import { BusyButton } from '../../../app/ui/BusyButton';
import { EmptyState } from '../../../app/ui/EmptyState';
import { PeriodButton } from '../../../app/ui/ReportHead';
import { Hint } from '../../../app/ui/Hint';
import { KeyFigure, KeyFigureRow } from '../../../app/ui/KeyFigure';
import { useCrumbLabel } from '../../../components/breadcrumbs';
import { SkeletonList } from '../../../components/states';
import { useOnline } from '../../../offline/offline-context';
import { useStaff } from '../context';
import { PriceHistory } from './catalogue-products';
import { ChangeItem } from './change-item';
import { canSeeCost, canSeeProfit, canUse } from './permissions';
import { ItemOnPhone, wasRefused, useKeepWhileChanging, useSavedItem, useSentId, useSlow } from './phone-items';
import { BranchLink } from './screen-link';
import { milliOf, showDate } from './maths';
import { StockTag, stockWord, useIsOut, type StockWord } from './stock-rows';
import { dayOf } from './usage-history';
import { ClosedNotCounted, Gate, Money, Problem, useBranchView } from './ui';
import { Reach } from '../../../offline/not-the-internet';

// The item page (issue #813, ADR-121): the owner checks that stock tallies by opening one item, as the old app allowed. At the top
// what each shop holds of it, then every delivery, sale, move in and out, use, damage, count and correction, newest first, with
// what the shop held just after it. A shop and dates narrow the list; the balances stay those of the whole history. Buying prices
// and profit show only when the server sends them (retail.profit.read; the average buying price also with the buying prices,
// ADR-247). Kept for reading offline like My stock (ADR-116).

/** What a movement was, in plain words. */
export function movementWords(m: Pick<StockMovement, 'kind' | 'source_type' | 'reverses_movement_id' | 'correction'>): string {
  if (m.correction) return 'Correction';
  if (m.source_type === 'retail.sale_void') return 'Sale cancelled';
  if (m.source_type === 'retail.purchase_void' || m.source_type === 'retail.goods_receipt_void') return 'Delivery cancelled';
  if (m.source_type === 'retail.sale_return_void') return 'Customer return cancelled';
  if (m.source_type === 'retail.usage_undo') return 'Usage or damage undone';
  if (m.reverses_movement_id) return 'Cancelled';
  switch (m.kind) {
    case 'opening': return 'Opening stock';
    case 'purchase': return 'Delivery';
    case 'sale': return 'Sale';
    case 'usage': return 'Used in the shop';
    case 'damage': return 'Damaged';
    case 'adjustment': return 'Count';
    case 'return': return 'Customer brought back';
    case 'legacy_balance': return 'Stock brought in from the old records';
    case 'transfer_out': return 'Moved out';
    case 'transfer_in': return 'Moved in';
    case 'return_to_supplier': return 'Sent back to the supplier';
    default: return 'Stock change';
  }
}

/** The query key of the item's movements; `until` is empty for up to today, so the key never carries today's date. */
export function movementsKey(productId: string, branchId: string, from: string, until: string) {
  return ['retail', 'item-movements', productId, branchId || 'all', from, until] as const;
}

/** "In 5 pieces" or "Out 2.5 pieces": the quantity of a movement without a sign, and which way it went. */
export function inOrOut(m: Pick<StockMovement, 'qty' | 'unit'>): string {
  const qty = m.qty ?? '0';
  const out = qty.startsWith('-');
  return `${out ? 'Out' : 'In'} ${qtyWords(out ? qty.slice(1) : qty, m.unit)}`;
}

const withUnit = (qty: string | undefined, unit: string | undefined): string => qtyWords(qty ?? '0', unit);

/** What there is of the item, as the page's one figure: in the shop in use, or in every shop. */
function HowMany({ shop, total, unit, others, word }: { /** None: every shop together. */ shop?: ItemShop; total?: string; unit?: string; /** Other shops are listed under it. */ others: boolean; word: StockWord | null }) {
  const all = withUnit(total, unit);
  const qty = shop ? shop.qty : total;
  return (
    <div className="item-here" data-testid={shop ? 'item-here' : 'item-total'}>
      <KeyFigure
        label={shop ? <>In stock at <span className="target-line"><BranchLink branchId={shop.branch_id}>{shop.name}</BranchLink></span>{shop.closed && ' (closed)'}</> : 'In stock in all shops'}
        covers="one record"
        value={withUnit(qty, unit)}
        note={shop?.avg_cost_minor != null ? <>Average buying price <Money minor={shop.avg_cost_minor} /> each</> : undefined}
      >
        {shop && others ? <KeyFigureRow label="All shops" value={<span data-testid="item-total">{all}</span>} /> : undefined}
      </KeyFigure>
      {word && <p><StockTag word={word} /></p>}
    </div>
  );
}

/** The word under the page's figure. None left is called finished only by the server's own list, never by the movements that happen to be shown. */
function useFigureWord(item: ItemStock, shop: ItemShop | undefined, id: string, at: number): StockWord | null {
  const qty = (shop ? shop.qty : item.total_qty) ?? '0';
  const isOut = useIsOut({ branchId: shop?.branch_id ?? null, code: item.code ?? '', id, qty }, at);
  if (milliOf(qty) < 0) return { words: 'Below zero: count it', tone: 'danger' };
  const word = stockWord({ id, qty, shops: shop ? undefined : (item.shops ?? []).map((s) => ({ qty: s.qty ?? '0' })) }, {});
  if (word?.tone) return word;
  return isOut ? { words: 'Out of stock', tone: 'danger' } : null;
}

/** Another shop on one line. */
function ShopLine({ shop, unit }: { shop: ItemShop; unit?: string }) {
  return (
    <li className="item-shop" data-testid="item-shop">
      <span className="item-shop-name target-line"><BranchLink branchId={shop.branch_id}>{shop.name}</BranchLink>{shop.closed && <span className="hint"> (closed)</span>}</span>
      <strong className={shop.negative ? 'num rt-flag' : 'num'}>{withUnit(shop.qty, unit)}{shop.negative && ', below zero'}</strong>
    </li>
  );
}

/** One movement: what it was, its day and shop, and at the right how many and what the shop held just after it. */
function MoveRow({ m, shop }: { m: StockMovement; shop: string }) {
  return (
    <li className="item-move" data-testid="item-move">
      <div className="ps-line stock-row">
        <span className="list-row-text">
          <span className="list-row-title">{movementWords(m)}</span>
          <span className="ps-note">{showDate(dayOf(m))}, <BranchLink branchId={m.branch_id}>{shop}</BranchLink></span>
          {m.line_cost_minor != null && <span className="ps-note">At buying price <Money minor={m.line_cost_minor} /></span>}
          {m.profit_minor != null && <span className="ps-note">Profit on the sale <Money minor={m.profit_minor} /></span>}
          {!m.correction && m.note && <span className="ps-note">{m.note}</span>}
        </span>
        <span className="list-row-end">
          <span className="list-row-amount">{inOrOut(m)}</span>
          <span className="list-row-tag">In stock after <span className="num item-after" data-testid="item-after">{withUnit(m.balance_after, m.unit)}</span></span>
        </span>
      </div>
    </li>
  );
}

/**
 * Issue #1652 (ADR-247): the buying and selling prices of the item over time, for someone who may see buying prices and no profit.
 * An administrator has them under Change price on Items, which such a person cannot open. Read when it is opened.
 */
function BuyingPrices({ productId }: { productId: string }) {
  const [open, setOpen] = useState(false);
  const history = useQuery({ queryKey: ['retail', 'price-history', productId], queryFn: () => retail.priceHistory(productId), enabled: open });
  return (
    <details className="rt-card" data-testid="item-price-history" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Price history</summary>
      {open && history.isPending && (history.fetchStatus === 'paused' ? <p className="muted"><Reach>The price history shows when the phone is back online.</Reach></p> : <SkeletonList label="Loading the price history" />)}
      <Problem error={history.error} />
      {history.data && <PriceHistory changes={history.data} />}
    </details>
  );
}

export function ItemPageView({ item, productId, branch, readAt = 0 }: { item: ItemStock; productId: string; /** When the item was read. */ readAt?: number; /** The shop the person came from: `?branch=` (issue #336), else the one chosen at the top. It is first and large, and its movements show. */ branch?: string }) {
  const { me } = useStaff();
  const shops = item.shops ?? [];
  const here = shops.find((s) => s.branch_id === branch);
  // The only shop there is, is the one the figure is of.
  const first = here ?? (shops.length === 1 ? shops[0] : undefined);
  const word = useFigureWord(item, first, productId, readAt);
  const [branchId, setBranchId] = useState(shops.some((s) => s.branch_id === branch) ? (branch ?? '') : '');
  // Every day to start with (an empty first day), as All sales does; the balances are those of the whole history anyway.
  const today = businessToday();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState(today);
  // Up to today is sent as no last day, so the key holds no date and a copy kept yesterday is still found offline today.
  const until = to === today ? '' : to;
  const moves = useInfiniteQuery({
    queryKey: movementsKey(productId, branchId, from, until),
    queryFn: ({ pageParam, signal }) =>
      itemPageApi.movements({ productId, ...(branchId ? { branchId } : {}), ...(from ? { from } : {}), ...(until ? { to: until } : {}), ...(pageParam ? { cursor: pageParam } : {}), signal }),
    initialPageParam: '',
    getNextPageParam: (last) => last.next_cursor || undefined,
  });
  const items = (moves.data?.pages ?? []).flatMap((p) => p.items ?? []);
  // A closed shop is not among the shops above and its movements still show (issue #1582): never an empty name.
  const nameOf = (id: string | undefined) => shops.find((s) => s.branch_id === id)?.name ?? 'Another shop';
  const narrowed = branchId !== '' || from !== '' || to !== today;
  return (
    <>
      <p>
        {item.code && <span className="hint">Item code {item.code}</span>}
        {item.category && <span className="hint">. {item.category}</span>}
        {item.active === false && <span className="hint">. No longer sold</span>}
      </p>
      <section aria-label="In stock in each shop" data-tour="item-page-shops">
        {shops.length === 0 ? (
          <p className="hint">You see no shop of this item.</p>
        ) : (
          <>
            <HowMany shop={first} total={item.total_qty} unit={item.unit} others={shops.length > 1} word={word} />
            {shops.length > 1 && (
              <ul className="item-shops">
                {shops.filter((s) => s !== first).map((s) => <ShopLine key={s.branch_id} shop={s} unit={item.unit} />)}
              </ul>
            )}
          </>
        )}
        <ClosedNotCounted count={item.closed_branches} />
      </section>
      {canSeeCost(me) && !canSeeProfit(me) && <BuyingPrices productId={productId} />}
      {/* The one thing done with an item: always in reach at the bottom of the screen. */}
      <ChangeItem bar productId={productId} name={item.description ?? ''} branchId={here?.branch_id ?? null} />
      <section aria-label="Every movement of this item" data-tour="item-page-moves">
        <h2>Every movement, newest first</h2>
        <Hint>Each line shows what the shop held just after it, so you can check the count.</Hint>
        <div data-tour="item-page-filters">
          {shops.length > 1 && (
            <div>
              <label htmlFor="item-shop">Shop</label>
              {/* empty: shown only with two shops or more, and Every shop is always there. */}
              <select id="item-shop" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                <option value="">Every shop</option>
                {shops.map((s) => <option key={s.branch_id} value={s.branch_id}>{s.name}</option>)}
              </select>
            </div>
          )}
          <div className="rh-row"><PeriodButton from={from} to={to} openStart label="Days of the movements" onChange={(range) => { setFrom(range.from); setTo(range.to); }} /></div>
        </div>
        {moves.isPending && <SkeletonList label="Loading the movements" />}
        <Problem error={moves.error} />
        {moves.data && items.length === 0 && (
          narrowed
            ? <EmptyState text="Nothing moved for this choice." action={{ label: 'Show everything', onClick: () => { setBranchId(''); setFrom(''); setTo(today); } }} />
            : <EmptyState text="Nothing has moved for this item yet." {...(canUse(me, 'stocktake') ? { action: { label: 'Count it now', to: '/staff/retail/stocktake' } } : {})} />
        )}
        {items.length > 0 && (
          <div className="ps">
            <ul className="ps-list item-moves" aria-label="Movements">
              {items.map((m) => <MoveRow key={m.id} m={m} shop={nameOf(m.branch_id)} />)}
            </ul>
          </div>
        )}
        {moves.hasNextPage && (
          <BusyButton type="button" busy={moves.isFetchingNextPage} onClick={() => void moves.fetchNextPage()}>
            Show older movements
          </BusyButton>
        )}
      </section>
    </>
  );
}

const route = getRouteApi('/staff/retail/items/$productId');

export function ItemPage() {
  const { me } = useStaff();
  const { productId: asked } = route.useParams();
  // An item added on this phone has the id the server gave it once it was sent.
  const productId = useSentId(asked);
  const { branchId } = useBranchView();
  const branch = route.useSearch().branch ?? branchId ?? undefined;
  // Issue #1597: while the server's item cannot be had, the item is what this phone has of it; one added on this phone is not on the server yet.
  const online = useOnline();
  const saved = useSavedItem(asked, branchId);
  const item = useQuery({
    queryKey: ['retail', 'item-stock', productId],
    queryFn: ({ signal }) => itemPageApi.item(productId, signal),
    enabled: canUse(me, 'stock') && saved?.noServerId !== true,
  });
  const slow = useSlow(item.data === undefined && !wasRefused(item));
  const onPhone = useKeepWhileChanging(productId, saved, saved?.noServerId === true || (!item.data && !wasRefused(item) && (!online || slow || item.isError)));
  useCrumbLabel(item.data?.description);
  return (
    <Gate screen="stock" title={item.data?.description ?? 'Item'}>
      {onPhone.shown ? <ItemOnPhone saved={onPhone.shown} branchId={branchId} onChanging={onPhone.onChanging} />
        : item.isPending && (online ? <SkeletonList label="Loading the item" />
          : <p className="empty-state" role="status"><Reach>This item is not on this phone yet. It shows when you are online.</Reach></p>)}
      {/* A read that was waiting for the internet may still ask for an item not sent yet: that the server does not know it is no news. */}
      <Problem error={saved?.noServerId ? null : item.error} />
      {/* Keyed on the shop: this page stays mounted when `?branch=` or the shop at the top changes, and the shop is chosen on mount. */}
      {item.data && !onPhone.shown && <ItemPageView key={branch ?? ''} item={item.data} productId={productId} branch={branch} readAt={item.dataUpdatedAt} />}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/items/$productId')({ component: ItemPage });
