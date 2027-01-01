import { Link, createLazyRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { NoResults, SearchBox, SearchResults } from '../../../app/ui/SearchBox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { ExportButton } from '../../../app/ui/ExportButton';
import { retail, type PurchaseOrder } from '../../../api/retail';
import { Loading } from '../../../components/states';
import { orderStateWords, orderWaits } from './purchasing-state';
import { MoreButton, StatusBadge, useCursorList } from './purchasing-ui';
import { showDate } from './transfers';
import { Gate, Problem, money, useIsPhone } from './ui';
import { WORDS } from '../../../app/glossary';
import { RowChevron } from '../../../app/ui/ListRow';
import { Amounts } from '../../../components/Amounts';
import { AddButton, ScreenLink } from './screen-link';
import { ListFoot, ListPending, RecordHeader, RecordLines, chipsFor } from './phone-list';

// Purchase orders (the purchasing capability, ADR-033, issue #198): the orders to suppliers, newest first, found by their number
// or the supplier's name. Restock is still there for buying without an order. The search is the shared live search: the term is
// never put in the address.

const STATUSES: { value: string; label: string }[] = [
  { value: '', label: 'All' },
  { value: 'draft', label: 'Draft' },
  // A draft sent to a second person: a state of its own, which Draft leaves out (issue #1835).
  { value: 'waits_for_approval', label: 'Waits for approval' },
  { value: 'sent', label: 'Sent' },
  { value: 'partly_received', label: 'Partly received' },
  { value: 'received', label: 'Received' },
  { value: 'cancelled', label: 'Cancelled' },
];

/** One order: its number, status, supplier, date, value and a way in. */
export function OrderRow({ row }: { row: PurchaseOrder }) {
  return (
    <li className="rt-card" data-testid={`order-${row.order_no}`}>
      <p>
        <strong>{row.order_no}</strong> <StatusBadge words={orderStateWords(row)} warn={row.status === 'cancelled' || orderWaits(row)} />
        <br />
        {row.supplier_name}, {showDate(row.ordered_on)}, <strong><Amounts>{money(row.total_minor ?? 0)}</Amounts></strong>
      </p>
      <p className="hint">
        {row.line_count ?? 0} {row.line_count === 1 ? 'item' : 'items'}{row.expected_on ? `, expected ${showDate(row.expected_on)}` : ''}.
      </p>
      <p>
        <Link className="btn-sm" to="/staff/retail/purchase-orders/$orderId" params={{ orderId: row.id ?? '' }} aria-label={`Open order ${row.order_no}`}>Open</Link>
      </p>
    </li>
  );
}

export function PurchaseOrdersPage() {
  const search = useLiveSearch();
  const query = search.term;
  const [status, setStatus] = useState('');
  const list = useCursorList(['retail', 'purchase-orders', query, status], (cursor, signal) => retail.listPurchaseOrders({ query, status, cursor, signal }));
  const phone = useIsPhone();
  const help = (
    <p className="hint" data-tour="purchase-orders-help">
      An order tells a supplier what you want and at what cost. When the goods arrive, open the order and choose Receive goods. Buying without an order is still done in{' '}
      <Link to="/staff/retail/restock">{WORDS.buyStock}</Link>, or with Goods received.
    </p>
  );
  const reorder = (
    <Link className="link-row" to="/staff/retail/reorder" data-tour="purchase-orders-reorder">
      Running out: what to order this week<RowChevron />
    </Link>
  );
  const exporting = <ExportButton exportKey="retail.export.purchase_orders" what="the orders on screen" params={{ q: query || undefined, status: status || undefined }} />;
  const add = <AddButton screen="purchaseOrders" to="/staff/retail/purchase-orders/new" label="New purchase order" tour="purchase-orders-new" />;
  if (phone) {
    const heads: [string, string, string] = ['Status', 'Ordered on', 'Total'];
    return (
      <Gate screen="purchaseOrders" title="Purchase orders">
        <RecordHeader
          id="search-orders" label="Search by order number or supplier" nouns={['order', 'orders']} search={search} fetching={list.finding} count={list.query.data ? list.rows.length : undefined} more={list.query.hasNextPage}
          chips={chipsFor(STATUSES.filter((o) => o.value !== ''), status, '', setStatus)} heads={heads}
        />
        {exporting}
        {list.query.isPending && <ListPending paused={list.query.fetchStatus === 'paused'} />}
        <Problem error={list.query.error} />
        {list.query.data && list.rows.length === 0 && (query ? <NoResults term={query} onClear={search.clear} noun="orders" /> : <p className="empty-state">{status ? 'No orders like that. Tap the chip to see every order.' : 'No purchase orders yet. Make the first one with New purchase order.'}</p>)}
        <div data-tour="purchase-orders-list">
          <SearchResults fetching={list.finding}>
            <RecordLines
              label="Purchase orders" heads={heads} to={(id) => ({ to: '/staff/retail/purchase-orders/$orderId', params: { orderId: id } })}
              lines={list.rows.map((o) => ({
                id: o.id ?? '', name: o.supplier_name, note: o.order_no ?? '', parts: [`${o.line_count ?? 0} ${o.line_count === 1 ? 'item' : 'items'}`, ...(o.expected_on ? [`expected ${showDate(o.expected_on)}`] : [])],
                first: orderWaits(o) ? <span className="record-state">{orderStateWords(o)}</span> : orderStateWords(o), second: showDate(o.ordered_on), amount: o.total_minor ?? 0,
              }))}
            />
          </SearchResults>
        </div>
        <MoreButton list={list} noun="orders" />
        <ListFoot>
          {reorder}
          <ScreenLink screen="goodsReceived" to="/staff/retail/goods-received">Goods received</ScreenLink>
          {help}
        </ListFoot>
        {add}
      </Gate>
    );
  }
  return (
    <Gate screen="purchaseOrders" title="Purchase orders">
      {help}
      <p className="cluster">
        <Link className="btn-sm" to="/staff/retail/goods-received">Goods received</Link>
      </p>
      {/* Issue #1150: the items that run out before the next delivery, and one tap to order them. */}
      {reorder}
      {list.query.isPending && <Loading />}
      <Problem error={list.query.error} />
      <SearchBox id="search-orders" label="Search by order number or supplier" search={search} fetching={list.finding} count={list.query.data ? list.rows.length : undefined} more={list.query.hasNextPage} />
      {/* Issue #1321 (ADR-196): every order under the search and status on screen; the search is kept masked. */}
      {exporting}
      <fieldset>
        <legend>Show</legend>
        <p className="cluster">
          {STATUSES.map((s) => (
            <button key={s.value} type="button" className="find-chip" aria-pressed={status === s.value} onClick={() => setStatus(s.value)}>{s.label}</button>
          ))}
        </p>
      </fieldset>
      {list.query.data && list.rows.length === 0 && (query ? <NoResults term={query} onClear={search.clear} noun="orders" /> : <p className="empty-state">No purchase orders yet. Make one with New purchase order.</p>)}
      <SearchResults fetching={list.finding}>
        <ul style={{ listStyle: 'none', padding: 0 }} data-tour="purchase-orders-list">
          {list.rows.map((r) => <OrderRow key={r.id} row={r} />)}
        </ul>
      </SearchResults>
      <MoreButton list={list} noun="orders" />
      {add}
    </Gate>
  );
}

export const Route = createLazyRoute('/staff/retail/purchase-orders')({ component: PurchaseOrdersPage });
