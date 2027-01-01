import { useQuery } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { retailOrders, type CancelledOrder } from '../../../api/retail-orders';
import { showDate } from './maths';
import { sourceLabel } from './orders-state';
import { BuyerLink } from './screen-link';
import { Covers } from '../covers';
import { Choice, MAX_RANGE_DAYS } from './analytics-ui';
import { Gate, Problem, money, useBranchName, useBranchView, useIsPhone } from './ui';
import { PickMenu } from '../../../app/ui/PickMenu';
import { KeyFigure, KeyFigureRow } from '../../../app/ui/KeyFigure';
import { PeriodButton } from '../../../app/ui/ReportHead';
import { useRemembered, useReportDays } from './remembered';
import { showRange } from '../../../app/ui/PeriodPicker';
import { RowChevron } from '../../../app/ui/ListRow';
import { Figures } from '../../../app/ui/Figures';
import { ReadWaiting } from '../../../offline/saved-report';
import { Amounts } from '../../../components/Amounts';
import { WideTable } from '../../../app/ui/PhoneRows';

// The reports of customer orders (issue #385, ADR-052): delivery fees taken on the orders delivered, by day, by where the orders
// came from or by who delivered them, and the orders cancelled with their reasons. The sales themselves are in the sales reports.

type GroupBy = 'day' | 'source' | 'rider';
const GROUPS: { value: GroupBy; label: string }[] = [{ value: 'day', label: 'Day' }, { value: 'source', label: 'Where the order came from' }, { value: 'rider', label: 'Who delivered' }];

export function OrdersReportPage() {
  const { all, branchId } = useBranchView();
  const nameOf = useBranchName();
  const phone = useIsPhone();
  const days = useReportDays('orders', 'Last 30 days');
  const { from, to } = days;
  const [groupBy, setGroupBy] = useRemembered<GroupBy>('orders.group', 'day', GROUPS);
  const scope = all ? undefined : (branchId ?? undefined);
  const valid = from !== '' && to !== '' && from <= to;
  const fees = useQuery({
    queryKey: ['retail', 'orders', 'fees', scope ?? 'all', from, to, groupBy],
    queryFn: ({ signal }) => retailOrders.fees({ branchId: scope, from, to, groupBy }, signal),
    enabled: valid && (all || branchId !== null),
    // Another way to group is of the same orders, so the totals stay while its rows load; other days or another shop keep nothing (issue #1731).
    placeholderData: (last, asked) => (asked?.queryKey[3] === (scope ?? 'all') && asked.queryKey[4] === from && asked.queryKey[5] === to ? last : undefined),
  });
  const cancelled = useQuery({
    queryKey: ['retail', 'orders', 'cancellations', scope ?? 'all', from, to],
    queryFn: ({ signal }) => retailOrders.cancellations({ branchId: scope, from, to }, signal),
    enabled: valid && (all || branchId !== null),
  });
  const groupWord = groupBy === 'day' ? 'Day' : groupBy === 'source' ? 'From' : 'Delivered by';
  const links = (
    <div className="link-rows" data-tour="orders-report-links">
      <Link className="link-row" to="/staff/retail/orders">Orders<RowChevron /></Link>
      <Link className="link-row" to="/staff/retail/sales">All sales<RowChevron /></Link>
    </div>
  );
  const grouping = <Choice id="orders-group" label="Group by" value={groupBy} options={GROUPS} onChange={setGroupBy} />;
  const head = <PeriodButton from={from} to={to} onChange={days.set} named={days.name} maxDays={MAX_RANGE_DAYS} tour="orders-report-range" />;
  // On a phone the orders cancelled are a row of the main figure, and their part shows only when there are some (issue #1410).
  const nothingCancelled = phone && cancelled.data !== undefined && (cancelled.data.items ?? []).length === 0;
  return (
    <Gate screen="ordersReport" title="Delivery fees and cancellations" head={head}>
      {!phone && links}

      <section aria-label="Delivery fees" data-tour="orders-report-fees">
        {!phone && <h2>Delivery fees taken</h2>}
        {!phone && grouping}
        <Problem error={fees.error} />
        <ReadWaiting read={fees} />
        {fees.data && (
          <>
            {phone ? (
              <KeyFigure label="Delivery fees taken" covers={<Covers of={fees.data.covers} days={showRange(fees.data.from ?? '', fees.data.to ?? '')} />} value={money(fees.data.fees_minor ?? 0)}>
                <KeyFigureRow label="Orders delivered" value={fees.data.orders ?? 0} />
                <KeyFigureRow label="Items" value={money(fees.data.items_minor ?? 0)} />
                {nothingCancelled && <KeyFigureRow label="Orders cancelled" value="0" />}
              </KeyFigure>
            ) : <div className="rt-total rt-total-figures"><Covers of={fees.data.covers} days={showRange(fees.data.from ?? '', fees.data.to ?? '')} />
              <Figures rows={[
                { label: 'Orders delivered', value: String(fees.data.orders ?? 0) },
                { label: 'Items', value: money(fees.data.items_minor ?? 0) },
                { label: 'Delivery fees', value: money(fees.data.fees_minor ?? 0), strong: true },
              ]} />
            </div>}
            {phone && (fees.data.rows ?? []).length > 0 && <PickMenu title="Group by" picks={GROUPS.map((g) => ({ value: g.value, label: `By ${g.label.toLowerCase()}` }))} value={groupBy} onPick={setGroupBy} />}
            {fees.isPlaceholderData ? <ReadWaiting read={{ isPending: true, fetchStatus: fees.fetchStatus }} /> : (fees.data.rows ?? []).length === 0 ? <p className="empty-state">No orders delivered on these days. Choose other days above.</p> : (
              <WideTable label="Delivery fees" heads={[groupWord, 'Delivery fees']} rows={(fees.data.rows ?? []).map((r) => ({
                key: r.key ?? '',
                title: groupBy === 'day' ? showDate(r.label) : r.label,
                note: `${r.orders} ${r.orders === 1 ? 'order' : 'orders'}, items ${money(r.items_minor ?? 0)}`,
                amount: money(r.fees_minor ?? 0),
              }))}><table>
                <thead><tr><th>{groupWord}</th><th className="num">Orders</th><th className="num">Items</th><th className="num">Delivery fees</th></tr></thead>
                <tbody>
                  {(fees.data.rows ?? []).map((r) => (
                    <tr key={r.key}><td>{groupBy === 'day' ? showDate(r.label) : r.label}</td><td className="num">{r.orders}</td><td className="num"><Amounts>{money(r.items_minor ?? 0)}</Amounts></td><td className="num"><Amounts>{money(r.fees_minor ?? 0)}</Amounts></td></tr>
                  ))}
                </tbody>
              </table></WideTable>
            )}
          </>
        )}
      </section>

      {!nothingCancelled && !(phone && cancelled.isPending) && <section aria-label="Cancelled orders" data-tour="orders-report-cancelled">
        <h2>Orders cancelled, and why</h2>
        <Problem error={cancelled.error} />
        {/* Said once: while the fees wait too, they say it. */}
        {!fees.isPending && <ReadWaiting read={cancelled} />}
        {cancelled.data && (
          <>
            <div className="rt-total rt-total-figures"><Covers of={cancelled.data.covers} days={showRange(cancelled.data.from ?? '', cancelled.data.to ?? '')} />
              <Figures rows={[{ label: 'Orders cancelled', value: String(cancelled.data.orders ?? 0) }, { label: 'Worth', value: money(cancelled.data.items_minor ?? 0), strong: true }]} />
            </div>
            {(cancelled.data.by_source ?? []).length > 0 && (
              <p className="hint">{(cancelled.data.by_source ?? []).map((r) => `${r.label}: ${r.orders}`).join(', ')}</p>
            )}
            {(cancelled.data.items ?? []).length === 0 ? <p className="empty-state">No orders cancelled on these days. Choose other days above.</p> : (
              <ul style={{ listStyle: 'none', padding: 0 }}>
                {(cancelled.data.items ?? []).map((c) => <CancelledRow key={c.id} c={c} branchName={all ? nameOf(c.branch_id) : undefined} />)}
              </ul>
            )}
          </>
        )}
      </section>}
      {phone && links}
    </Gate>
  );
}

/** A cancelled order: its number opens it, and the customer's name, inside the sentence, opens the account (issue #936). */
export function CancelledRow({ c, branchName }: { c: CancelledOrder; branchName?: string }) {
  return (
    <li className="rt-card">
      <Link to="/staff/retail/orders/$orderId" params={{ orderId: c.id ?? '' }}>{c.order_no}</Link>, {showDate(c.cancelled_on)}, <BuyerLink customerId={c.customer_id}>{c.customer_name}</BuyerLink>{', '}<Amounts>{money(c.items_total_minor ?? 0)}</Amounts>, from {sourceLabel(c.source)}{branchName ? `, ${branchName}` : ''}
      <p className="hint">Why: {c.reason}</p>
    </li>
  );
}

export const Route = createLazyRoute('/staff/retail/orders-report')({ component: OrdersReportPage });
