import type { ReactNode } from 'react';
import { EmptyState } from '../../../app/ui/EmptyState';
import { KeyFigure } from '../../../app/ui/KeyFigure';
import { Card, ListRow, RowList } from '../../../app/ui/ListRow';
import { PageColumns } from '../../../app/ui/PageFrame';
import { useReportOffline } from '../../../offline/saved-report';
import { Covers } from '../covers';
import { figureLabel, figureNote } from './sales-days-state';
import { DrillTrail } from './drill-ui';
import { waiting } from './sales-days';
import { useGroupLevel, type GroupedFilter } from './sales-grouped';
import { itemAmount, itemMeta } from './sales-items-state';
import type { ReportView, ShopFigures } from './shop-rail';
import { SoldAsCard, useSoldAs } from './sold-as';
import { money, useIsPhone } from './ui';

// All sales, All items (issue #1616): every item sold in the days chosen, one row each with its quantity, amount and profit across
// every sale, instead of the sales one by one. The big amount and the count are the server's, for the very filters of the day by day
// view (GET /retail/sales/summary at the Paid by level), so the two views always say the same total; each row is the server's sum of
// that item's lines (group_by=item), and a sale's total is the sum of its lines, so the rows add up to it. The rows come 50 at a
// time, the biggest first, and are never added up here (rule 68).

const shown = (minor: number | undefined) => (minor === undefined ? undefined : money(minor));

/** Who sold in these days under the other filters, for the Salesperson filter: the server's own list (group_by=seller), 50 a page. */
export function useSellers(filter: GroupedFilter, from: string, to: string, enabled: boolean) {
  const { items } = useGroupLevel('seller', { ...filter, sellerId: undefined }, { from: from || undefined, to }, enabled && from <= to);
  return items.map((g) => ({ id: g.key ?? '', name: g.label ?? 'Unknown' }));
}

export function SalesItems({ filter, from, to, picked, view, shops, onShop, switches, exporting, empty, onEveryDay, onSoldAs }: {
  /** The page's filters: the shop, the way of paying, the salesperson, the buyer, the item and what it was sold as. */
  filter: GroupedFilter;
  from: string;
  to: string;
  /** The choice of days tapped, by its name. */
  picked?: string;
  view: ReportView;
  /** Each shop's sales, where every shop is in view. */
  shops: ShopFigures[];
  onShop: (id: string) => void;
  /** Sales or Profit, and on a phone the way the page is grouped. */
  switches: ReactNode;
  exporting: ReactNode;
  /** In place of the plain words, when a search or a filter found nothing. */
  empty?: ReactNode;
  onEveryDay: () => void;
  /** Narrows the items to those sold at retail or at one price list (issue #1817); '' shows them all again. */
  onSoldAs: (key: string) => void;
}) {
  const offline = useReportOffline();
  const range = { from: from || undefined, to };
  const enabled = from <= to;
  const profit = view === 'profit';
  const methods = useGroupLevel('method', filter, range, enabled);
  const items = useGroupLevel('item', filter, range, enabled);
  const soldAs = useSoldAs(filter, range, enabled && (methods.query.data?.pages[0]?.available_levels ?? []).includes('sold_as'));
  const phone = useIsPhone();
  const chosen = filter.soldAs ? (soldAs.find((g) => g.key === filter.soldAs)?.label ?? (filter.soldAs === 'retail' ? 'Retail' : 'Price list')) : '';
  const label = figureLabel({ from, to, picked, day: '', method: filter.paymentMethod ?? '', profit });
  const wait = waiting(methods, offline, range.from);
  const ways = wait ? [] : methods.items;
  const count = ways.reduce((n, g) => n + (g.sales_count ?? 0), 0);
  const amounts = ways.map((g) => (profit ? g.profit_minor : (g.total_minor ?? 0)));
  const total = amounts.some((a) => a === undefined) ? undefined : amounts.reduce<number>((n, a) => n + (a ?? 0), 0);

  const itemsWait = waiting(items, offline, range.from);
  let list: ReactNode;
  if (itemsWait) list = wait ? null : itemsWait;
  else if (items.items.length === 0) {
    list = empty ?? <EmptyState text="No items sold in these days." action={from ? { label: 'See every day', onClick: onEveryDay } : undefined} />;
  } else {
    list = (
      <>
        <Card>
          <RowList label="All items">
            {items.items.map((g) => <ListRow key={g.key} title={g.label ?? 'Unknown item'} meta={itemMeta(g, profit)} amount={shown(itemAmount(g, profit))} />)}
          </RowList>
        </Card>
        {items.query.hasNextPage && !offline && (
          <button type="button" disabled={items.query.isFetchingNextPage} onClick={() => void items.query.fetchNextPage()}>{items.query.isFetchingNextPage ? 'Loading' : 'Show more items'}</button>
        )}
      </>
    );
  }

  const split = !wait && !chosen && soldAs.length > 0 && <SoldAsCard groups={soldAs} total={count} view={view} onPick={onSoldAs} />;
  const facts = ((!phone && split) || shops.length > 1) && (
    <>
      {!phone && split}
      {shops.length > 1 && (
        <Card title="Which shop">
          <RowList label="Which shop">
            {shops.map((s) => <ListRow key={s.id} title={s.name} amount={shown(profit ? s.profitMinor : s.salesMinor)} onClick={() => onShop(s.id)} />)}
          </RowList>
        </Card>
      )}
    </>
  );

  return (
    <>
      <DrillTrail crumbs={chosen ? [{ key: filter.soldAs ?? '', label: chosen }] : []} onRoot={() => onSoldAs('')} onJump={() => undefined} backButton={false} />
      <div className="figure-line">
        {wait ?? (
          <KeyFigure
            label={chosen ? `${chosen}, ${label.charAt(0).toLowerCase()}${label.slice(1)}` : label}
            covers={<Covers of={methods.query.data?.pages[0]?.covers} />}
            value={shown(total) ?? 'Not shown'}
            note={figureNote(count, range.from ?? '', range.to)}
          />
        )}
        <div className="figure-choices">{switches}</div>
      </div>
      {exporting}
      {phone && split}
      <PageColumns label="These sales in short" facts={facts || undefined}>
        <div className="sales-list">{list}</div>
      </PageColumns>
    </>
  );
}
