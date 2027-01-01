import type { ReactNode } from 'react';
import { businessToday, type SalePayment, type SalesSummaryGroup } from '../../../api/retail';
import { CountChips } from '../../../app/ui/CountChips';
import { EmptyState } from '../../../app/ui/EmptyState';
import { KeyFigure } from '../../../app/ui/KeyFigure';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { PageColumns } from '../../../app/ui/PageFrame';
import { Loading } from '../../../components/states';
import { NothingSaved, nothingSaved, shownError, useReportOffline } from '../../../offline/saved-report';
import { Covers } from '../covers';
import { DrillTrail } from './drill-ui';
import { METHODS, methodLabel } from './sale-words';
import { SaleRow } from './sale-row';
import { AmountGroups } from './sales-amount-groups';
import { rowMeta } from './sales-chain';
import { More, useSales } from './sales-data';
import { dayName, figureLabel, figureNote } from './sales-days-state';
import { useGroupLevel, type GroupedFilter } from './sales-grouped';
import { salesWord } from './sales-grouped-state';
import { SoldAsCard, useSoldAs } from './sold-as';
import type { ReportView, ShopFigures } from './shop-rail';
import { Problem, money, useIsPhone } from './ui';

// All sales, day by day (issue #1509): what was sold in the days chosen as the one big amount, the newest day as its sales, and every
// earlier day as a row that opens. Every amount is one the server summed (GET /retail/sales/summary): the total and the counts of the
// chips from its ways of paying (four at most, so never cut), a day's from its days. The page that holds it (sales.tsx) keeps what is
// chosen, in the address.

/** The sales of the newest day shown before it opens: enough for a quiet day whole, and the earlier days still near. */
const FIRST_SALES = 10;

/** Sales paid in cash leave out what the Cash book line "Cash sales and payments" also counts, so the list says so (issue #1877). */
export const CASH_SALES_NOTE = 'Payments on credit sales and delivery fees taken in cash are not in this list, so it can come to less than the Cash book.';

const amountOf = (g: SalesSummaryGroup, view: ReportView): number | undefined => (view === 'profit' ? g.profit_minor : (g.total_minor ?? 0));
const shown = (minor: number | undefined) => (minor === undefined ? undefined : money(minor));
const sold = (g: SalesSummaryGroup) => (g.sales_count ?? 0) > 0;

type Level = ReturnType<typeof useGroupLevel>;

/** A read that is not here yet, failed, or is not on this phone: what stands in its place. Null once its figures are the ones asked for. */
export function waiting({ query }: Level, offline: boolean, from: string | undefined): ReactNode {
  if (nothingSaved({ ...query, data: query.isPlaceholderData ? undefined : query.data }, offline)) return <NothingSaved from={from} />;
  if (query.data && !query.isPlaceholderData) return null;
  const error = shownError({ data: undefined, error: query.error });
  if (!error) return <Loading />;
  return <Problem what="The sales could not be loaded." error={error} retry={() => void query.refetch()} />;
}

interface Rows {
  filter: GroupedFilter;
  view: ReportView;
  byAmount: boolean;
  /** Names who sold on each sale. */
  sellers: boolean;
  branchOf?: (id: string | undefined) => string;
  onOpen: (id: string) => void;
}

/** One day as its sales. `whole`: the day was opened, so every sale of it is here; otherwise the newest, and a row for the rest. */
function DayOfSales({ day, group, whole, opened, onDay, filter, view, byAmount, sellers, branchOf, onOpen }: Rows & { day: string; group?: SalesSummaryGroup; whole: boolean; /** Alone on the page: its amount is the big one. */ opened: boolean; onDay: (day: string) => void }) {
  const today = businessToday();
  const { query, items, saved } = useSales({ ...filter, from: day, to: day }, true);
  const offline = useReportOffline();
  const count = group?.sales_count ?? 0;
  const cut = !whole && items.length > FIRST_SALES;
  const rows = (list: typeof items, rest = false) => (
    <RowList label={dayName(day, today)}>
      {list.map((s) => <SaleRow key={s.id} sale={s} today={today} onOpen={onOpen} amount={view === 'profit' ? (s.profit_minor ?? null) : undefined} seller={sellers} branchOf={branchOf} />)}
      {rest && <ListRow title={`See all ${salesWord(count)}`} onClick={() => onDay(day)} />}
    </RowList>
  );
  let body: ReactNode;
  if (nothingSaved({ ...query, data: query.isPlaceholderData ? undefined : query.data }, offline)) body = <NothingSaved from={day} />;
  else if (!query.data || query.isPlaceholderData) {
    const error = shownError({ data: undefined, error: query.error });
    body = error ? <div><Problem what="The sales of this day could not be loaded." error={error} retry={() => void query.refetch()} /></div> : <Loading />;
  } else if (items.length === 0) body = <p>No sales on this day.</p>;
  else if (byAmount) body = <div><AmountGroups key={view} items={items} view={view} more={query.hasNextPage} renderSales={rows} /></div>;
  else body = rows(cut ? items.slice(0, FIRST_SALES) : items, cut);
  return (
    <>
      <Card title={dayName(day, today)} action={group && !opened && <span className="list-row-amount">{shown(amountOf(group, view))}</span>}>{body}</Card>
      {(whole || byAmount) && !offline && !saved && <More query={query} />}
    </>
  );
}

export function SalesDays({ from, to, picked, day, onDay, method, onMethod, shops, onShop, switches, exporting, empty, onEveryDay, onSoldAs, ...rows }: Rows & {
  from: string;
  to: string;
  /** The choice of days tapped, by its name. */
  picked?: string;
  /** The one day opened, or none. */
  day: string;
  onDay: (day: string) => void;
  method: SalePayment | '';
  onMethod: (method: SalePayment | '') => void;
  /** Each shop's sales, where every shop is in view. */
  shops: ShopFigures[];
  onShop: (id: string) => void;
  /** Sales or Profit, and on a phone the way the page is grouped. */
  switches: ReactNode;
  exporting: ReactNode;
  /** In place of the plain words, when a search or a filter found nothing. */
  empty?: ReactNode;
  onEveryDay: () => void;
  /** Opens the items sold at retail or at one price list (issue #1817). */
  onSoldAs: (key: string) => void;
}) {
  const { filter, view, sellers } = rows;
  const today = businessToday();
  const offline = useReportOffline();
  const range = day ? { from: day, to: day } : { from: from || undefined, to };
  const enabled = from <= to;
  const paid = { ...filter, paymentMethod: method || undefined };
  const methods = useGroupLevel('method', filter, range, enabled);
  const days = useGroupLevel('day', paid, range, enabled);
  const people = useGroupLevel('seller', paid, range, enabled && sellers);
  // Not with an item chosen: the big amount is then of the whole sales that hold it, which its own lines do not add up to (review of #1819).
  const soldAs = useSoldAs(paid, range, enabled && !filter.productId && (methods.query.data?.pages[0]?.available_levels ?? []).includes('sold_as'));
  const phone = useIsPhone();
  const wait = waiting(methods, offline, range.from);
  const ways = wait ? [] : methods.items.filter(sold);
  const counted = method ? ways.filter((g) => g.key === method) : ways;
  const count = counted.reduce((n, g) => n + (g.sales_count ?? 0), 0);
  const amounts = counted.map((g) => amountOf(g, view));
  const total = amounts.some((a) => a === undefined) ? undefined : amounts.reduce<number>((n, a) => n + (a ?? 0), 0);
  const chips = [
    { value: '' as const, label: 'All', count: wait ? undefined : ways.reduce((n, g) => n + (g.sales_count ?? 0), 0) },
    ...METHODS.filter((m) => m.value === method || ways.some((g) => g.key === m.value)).map((m) => ({
      value: m.value, label: m.value === 'mobile_money' ? 'MoMo' : m.label, count: wait ? undefined : (ways.find((g) => g.key === m.value)?.sales_count ?? 0),
    })),
  ];

  const daysWait = waiting(days, offline, range.from);
  const newest = day || days.items[0]?.key;
  const earlier = day ? [] : days.items.slice(1);
  let list: ReactNode;
  if (daysWait) list = wait ? null : daysWait;
  else if (!newest || (day && days.items.length === 0 && count === 0)) {
    list = empty ?? <EmptyState
      text={method ? 'No sales were paid this way in these days.' : day ? 'No sales on this day.' : 'No sales in these days. A sale shows here once it is recorded with Sell.'}
      action={from && !day ? { label: 'See every day', onClick: onEveryDay } : undefined}
    />;
  } else {
    list = (
      <>
        {!day && to === today && newest !== today && <p className="hint">No sales yet today.</p>}
        <DayOfSales {...rows} filter={paid} day={newest} group={days.items[0]} opened={day !== ''} whole={day !== '' || earlier.length === 0} onDay={onDay} />
        {earlier.length > 0 && (
          <Card>
            <RowList label="Earlier days">
              {earlier.map((g) => <ListRow key={g.key} title={dayName(g.key ?? '', today)} meta={salesWord(g.sales_count ?? 0)} amount={shown(amountOf(g, view))} onClick={() => onDay(g.key ?? '')} />)}
            </RowList>
          </Card>
        )}
        {!day && days.query.hasNextPage && !offline && (
          <button type="button" disabled={days.query.isFetchingNextPage} onClick={() => void days.query.fetchNextPage()}>{days.query.isFetchingNextPage ? 'Loading' : 'Show earlier days'}</button>
        )}
      </>
    );
  }

  const split = !wait && soldAs.length > 0 && <SoldAsCard groups={soldAs} total={count} view={view} onPick={onSoldAs} />;
  const facts = !wait && ways.length > 0 && (
    <>
      {!phone && split}
      {!method && (
        <Card title="How it was paid">
          <RowList label="How it was paid">
            {methods.items.map((g) => <ListRow key={g.key} title={methodLabel(g.key)} meta={rowMeta(g, false)} amount={shown(amountOf(g, view))} />)}
          </RowList>
        </Card>
      )}
      {sellers && people.items.length > 0 && !people.query.isPlaceholderData && (
        <Card title="Who sold">
          <RowList label="Who sold">
            {people.items.map((g) => <ListRow key={g.key} title={g.label ?? 'Unknown'} meta={salesWord(g.sales_count ?? 0)} amount={shown(amountOf(g, view))} />)}
            {people.query.hasNextPage && <ListRow title="Show more people" onClick={() => void people.query.fetchNextPage()} />}
          </RowList>
        </Card>
      )}
      {shops.length > 1 && (
        <Card title="Which shop">
          <RowList label="Which shop">
            {shops.map((s) => <ListRow key={s.id} title={s.name} amount={shown(view === 'profit' ? s.profitMinor : s.salesMinor)} onClick={() => onShop(s.id)} />)}
          </RowList>
        </Card>
      )}
    </>
  );

  return (
    <>
      <DrillTrail crumbs={day ? [{ key: day, label: dayName(day, today) }] : []} onRoot={() => onDay('')} onJump={() => undefined} backButton={false} />
      <div className="figure-line">
        {wait ?? (
          <KeyFigure
            tour="sales-total"
            label={figureLabel({ from, to, picked, day, method, profit: view === 'profit' })}
            covers={<Covers of={methods.query.data?.pages[0]?.covers} />}
            value={shown(total) ?? 'Not shown'}
            note={figureNote(count, range.from ?? '', range.to)}
          />
        )}
        <div className="figure-choices">{switches}</div>
      </div>
      {exporting}
      {/* Nothing to choose when the read failed, or when nothing was sold: a way of paying already chosen stays, to be taken off. */}
      {!(wait && methods.query.isError) && (method !== '' || wait || ways.length > 0) && <CountChips label="How it was paid" tour="sales-paid" chips={chips} value={method} onChange={onMethod} />}
      {method === 'cash' && <p className="hint" data-testid="sales-cash-note">{CASH_SALES_NOTE}</p>}
      {phone && split}
      <PageColumns label="These sales in short" facts={facts || <></>}>
        <div data-tour="sales-groups" className="sales-list">{list}</div>
      </PageColumns>
    </>
  );
}
