import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { listPendingApprovals } from '../../api/client';
import type { HomeSummary } from '../../api/retail-analytics';
import { retailOrders } from '../../api/retail-orders';
import { WORDS } from '../../app/glossary';
import { KeyFigure } from '../../app/ui/KeyFigure';
import { Card, ListRow, RowList } from '../../app/ui/ListRow';
import { PageColumns } from '../../app/ui/PageFrame';
import { Tile, TileGrid } from '../../app/ui/Tile';
import { useBusinessToday } from '../../app/ui/useBusinessToday';
import { ALL_BRANCHES, branchFilter } from '../../auth/branch';
import { icons } from '../../components/icons';
import { useStaff } from './context';
import { Covers } from './covers';
import { asOf, coversWords, placesWord } from './covers-words';
import type { homeParts } from './home-cards';
import { CLOSE_DAY } from './retail/close-day-state';
import { useSells } from './retail/nav';
import { useOwnToday } from './retail/own-sales';
import { canUse, recordsSalesOffline, showRetail, type RetailScreen } from './retail/permissions';
import { shortDate } from './retail/range-state';
import { money } from './retail/ui';
import { Reach } from '../../offline/not-the-internet';

// The top of Home for a shop (issue #1511, ADR-236): what was sold today, the four jobs done all day as one tap each, then what needs
// somebody. Every figure is the Home summary's own (GET /retail/reports/home), so nothing is counted here; a part the server left out,
// or this person may not open, is not drawn. A row says only what the answer says: the date the oldest credit was due, never a count of
// late customers it does not send.

type Parts = ReturnType<typeof homeParts>;
type Summary = UseQueryResult<HomeSummary>;

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** True while the summary is loading or failed (the card says so), and once it answered, when it holds the part. */
export function answered(home: Summary, part: keyof HomeSummary): boolean {
  return home.isPending || home.isError || home.data?.[part] !== undefined;
}

const QUICK: { screen: RetailScreen; to: string; label: string; icon: ReactNode }[] = [
  { screen: 'sale', to: '/staff/retail/sale', label: 'Sell', icon: icons.sale },
  { screen: 'restock', to: '/staff/retail/restock', label: WORDS.buyStock, icon: icons.restock },
  { screen: 'recordExpense', to: '/staff/retail/expenses/new', label: 'Expense', icon: icons.expenses },
  { screen: 'stocktake', to: '/staff/retail/stocktake', label: 'Count', icon: icons.stocktake },
];

/** The jobs of the day, one tap each: only the ones this person may do, and Sell only where they sell. */
function QuickButtons() {
  const { me } = useStaff();
  const sells = useSells(me);
  const mine = QUICK.filter((q) => canUse(me, q.screen) && (q.screen !== 'sale' || sells));
  if (mine.length === 0) return null;
  return (
    <div className="home-quick">
      <TileGrid label="Quick buttons" tour="home-quick">
        {mine.map((q) => <Tile key={q.to} to={q.to} icon={q.icon} label={q.label} />)}
      </TileGrid>
    </div>
  );
}

/** What was sold today: everybody's for whoever sees everybody's sales, else the person's own. */
function SoldToday({ parts, home }: { parts: Parts; home: Summary }) {
  const own = useOwnToday(!parts.sales && parts.summary);
  if (parts.sales) {
    if (!answered(home, 'sales_today')) return null;
    const sold = home.data?.sales_today;
    return (
      <KeyFigure
        label="Sold today" tour="home-sold" covers={<Covers of={home.data?.covers} days={asOf(home.data?.date)} />}
        value={sold ? money(sold.sales_minor ?? 0) : home.isError ? 'Could not load' : 'Loading'}
        note={sold && (sold.sale_count ? `${plural(sold.sale_count, 'sale', 'sales')} so far` : 'No sales yet')}
      />
    );
  }
  if (!parts.summary) return null;
  return (
    <KeyFigure
      label="You sold today" tour="home-sold" covers={<Covers of={own.data?.covers} days={asOf(own.day)} />}
      value={own.data ? money(own.data.total) : own.failed ? 'Could not load' : 'Loading'} note={own.data && (own.data.count ? `${plural(own.data.count, 'sale', 'sales')} so far` : 'No sales yet')}
    />
  );
}

/** What needs somebody now, each row the way to the page where it is done; and, always last, closing the day. */
function NeedsYou({ parts, home }: { parts: Parts; home: Summary }) {
  const { me, branch } = useStaff();
  const branchId = branch && branch !== ALL_BRANCHES ? branch : undefined;
  const today = useBusinessToday();
  const word = placesWord(me);
  // Only a session that cannot read the summary (no sales read) asks the orders board for the open orders.
  const board = useQuery({
    queryKey: ['retail', 'orders', 'board', branchId ?? 'all'],
    queryFn: ({ signal }) => retailOrders.board(branchId, signal),
    enabled: parts.orders && !parts.summary && branch !== null,
  });
  const decides = (me.permissions ?? []).includes('core.approvals.read');
  const approvals = useQuery({
    queryKey: ['approvals', branch, 'home'],
    queryFn: () => listPendingApprovals(branchFilter(branch)),
    enabled: decides && branch !== null,
  });
  const reads = [...(parts.summary ? [home] : []), ...(parts.orders && !parts.summary ? [board] : []), ...(decides ? [approvals] : [])];
  const owed = parts.sales ? home.data?.credit_owed : undefined;
  const late = owed?.owed_minor && owed.oldest_due_date && owed.oldest_due_date < today ? owed : undefined;
  const low = parts.lowStock ? (home.data?.low_stock ?? 0) : 0;
  const orders = !parts.orders ? 0 : parts.summary
    ? (home.data?.open_orders ?? 0)
    : (board.data?.ordered ?? 0) + (board.data?.packed ?? 0) + (board.data?.out_for_delivery ?? 0);
  const waiting = approvals.data?.items?.length ?? 0;
  const closes = canUse(me, 'closeDay');
  const nothing = !late && low === 0 && orders === 0 && waiting === 0;
  // Nothing needs you is said only once every read has answered now, never from an old copy or while offline (review of #1557).
  const loading = reads.some((q) => (q.isPending || nothing) && q.fetchStatus === 'fetching');
  const failed = reads.some((q) => q.isError || q.failureCount > 0 || (nothing && q.fetchStatus === 'paused'));
  if (reads.length === 0 && !closes) return null;
  return (
    <div data-tour="home-needs">
      <Card title="Needs your attention">
        <RowList label="Needs your attention">
          {late && (
            <ListRow
              to="/staff/retail/credit-sales/late" title="Some customers are late to pay" tag="Late" tone="warning"
              meta={`${plural(late.customers ?? 0, 'customer owes', 'customers owe')} ${money(late.owed_minor ?? 0)}. The oldest was due ${shortDate(late.oldest_due_date ?? '')}.`}
            />
          )}
          {low > 0 && <ListRow to="/staff/retail/stock" title={plural(low, 'item is low on stock', 'items are low on stock')} meta={coversWords(home.data?.stock_covers, word) || undefined} />}
          {orders > 0 && <ListRow to="/staff/retail/orders" title={plural(orders, 'order is open', 'orders are open')} meta={coversWords(home.data?.orders_covers, word) || undefined} />}
          {waiting > 0 && <ListRow to="/staff/approvals" title={`${waiting}${approvals.data?.next_cursor ? '+' : ''} ${waiting === 1 ? 'approval is' : 'approvals are'} waiting`} meta="Requests you made or may decide" />}
          {loading ? <ListRow title={<span className="muted">Loading</span>} />
            : failed ? <ListRow title={<span className="muted">Not everything could be checked</span>} />
              : nothing && reads.length > 0 && <ListRow title={<span className="muted">Nothing needs you now</span>} />}
          {closes && <ListRow to={CLOSE_DAY} title="Close the day" meta="See what is left to do today" tour="home-close-day" />}
        </RowList>
      </Card>
    </div>
  );
}

/** Today in the shop, the first thing on Home. `facts` stands beside it on a laptop and under it on a phone. */
export function HomeToday({ parts, home, facts }: { parts: Parts; home: Summary; facts?: ReactNode }) {
  const { me } = useStaff();
  return (
    <section aria-label="Your shop today" className="home-today" data-tour="home-today">
      <PageColumns label="Your shop today in more detail" facts={facts}>
        <SoldToday parts={parts} home={home} />
        <QuickButtons />
        <NeedsYou parts={parts} home={home} />
        {/* The shop owner did not know Sell works with no data (issue #763): one short line says so to whoever may sell. */}
        {recordsSalesOffline(me) && <p className="hint"><Reach>Sell works offline too: your sales send when you are back online.</Reach></p>}
        {showRetail(me) && <Card><RowList><ListRow to="/staff/retail" title="Open the shop" meta="Every shop page, and the figures of any days" /></RowList></Card>}
      </PageColumns>
    </section>
  );
}
