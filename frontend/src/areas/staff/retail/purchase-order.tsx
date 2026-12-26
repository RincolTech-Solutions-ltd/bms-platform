import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute, getRouteApi } from '@tanstack/react-router';
import { useState } from 'react';
import { RetailError, retail, type PurchaseOrder } from '../../../api/retail';
import { useCrumbLabel } from '../../../components/breadcrumbs';
import { SkeletonList } from '../../../components/states';
import { useStaff } from '../context';
import { qtyWords } from './units-state';
import { PURCHASE_CREATE, canUse, holdsAt } from './permissions';
import { canCancelOrder, canEditOrder, canReceiveOrder, canSendOrder, canShareOrder, inLineUnit, orderStatusWords, sendOutcomeWords } from './purchasing-state';
import { Facts, ReasonPanel, StatusBadge, SupplierOwed, useActionKeys } from './purchasing-ui';
import { showDate } from './transfers';
import type { ToastTone } from './toast';
import { Problem, Success, money, useBranchName, useToast } from './ui';
import { BranchLink, ItemLink } from './screen-link';
import { PageTitle } from '../../../app/ui/PageFrame';
import { BusyButton } from '../../../app/ui/BusyButton';
import { Hint } from '../../../app/ui/Hint';
import { reorder } from '../../../api/reorder';
import { orderCaption } from './reorder-state';
import { shareOrDownload } from './receipt-share';
import { Amounts } from '../../../components/Amounts';
import { RetailRefused } from '../switched-off';
import { ActionBar } from '../../../app/ui/ActionBar';

// One purchase order (the purchasing capability, ADR-033, issue #198): its lines with ordered, received and (for whoever manages
// supplier invoices) billed, its status and its receipts, and what may be done next: change a draft, send it, cancel it, or
// receive goods against it. Large orders wait for a second person: the order stays a draft until they approve it in Approvals.

/** The order: facts, lines and the receipts made against it. Billed columns show only when the server sent them. */
export function PurchaseOrderView({ order, nameOf, payable }: { order: PurchaseOrder; nameOf: (branchId: string | undefined) => string; payable?: boolean }) {
  const lines = order.lines ?? [];
  const showBilled = lines.some((l) => l.billed_qty !== undefined);
  return (
    <section aria-label="Purchase order" data-testid="purchase-order" data-tour="order-summary">
      <h2>{order.order_no} <StatusBadge words={orderStatusWords(order.status)} warn={order.status === 'cancelled'} /></h2>
      <Facts
        rows={[
          ['Supplier', <SupplierOwed key="s" id={order.supplier_id} name={order.supplier_name} payable={payable} />],
          ['Goods go to', <BranchLink key="b" branchId={order.branch_id}>{nameOf(order.branch_id)}</BranchLink>],
          ['Ordered on', showDate(order.ordered_on)],
          ...(order.expected_on ? [['Expected on', showDate(order.expected_on)] as [string, string]] : []),
          ...(order.note ? [['Note', order.note] as [string, string]] : []),
          ...(order.status === 'cancelled' ? [['Cancelled because', order.cancel_reason ?? ''] as [string, string]] : []),
        ]}
      />
      <div className="table-wrap" tabIndex={0} data-tour="order-lines">
        <table>
          <thead>
            <tr>
              <th>Item</th>
              <th className="num">Ordered</th>
              <th className="num">Received</th>
              {showBilled && <th className="num">Billed</th>}
              <th className="num">Cost of one</th>
              <th className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id}>
                <td><ItemLink productId={l.product_id}>{l.description}</ItemLink></td>
                <td className="num">{qtyWords(l.unit_qty ?? l.qty ?? '0', l.unit)}</td>
                <td className="num">{qtyWords(inLineUnit(l.received_qty, l), l.unit)}</td>
                {showBilled && <td className="num">{qtyWords(inLineUnit(l.billed_qty, l), l.unit)}</td>}
                <td className="num">{money(l.unit_cost_minor ?? 0)}</td>
                <td className="num">{money(l.line_total_minor ?? 0)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="row-total"><td colSpan={showBilled ? 5 : 4}><strong>Order total</strong></td><td className="num"><strong><Amounts>{money(order.total_minor ?? 0)}</Amounts></strong></td></tr>
          </tfoot>
        </table>
      </div>
      <h3 data-tour="order-receipts">Goods received against this order</h3>
      {(order.receipts ?? []).length === 0 ? (
        <p className="empty-state">Nothing has been received yet.</p>
      ) : (
        <ul style={{ listStyle: 'none', padding: 0 }} data-testid="order-receipts">
          {(order.receipts ?? []).map((r) => (
            <li key={r.id} className="rt-card">
              <Link to="/staff/retail/goods-received/$receiptId" params={{ receiptId: r.id ?? '' }}>{r.receipt_no}</Link>, {showDate(r.received_on)}, <Amounts>{money(r.total_minor ?? 0)}</Amounts>
              {r.status === 'voided' && <> <StatusBadge words="Voided" warn /></>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const route = getRouteApi('/staff/retail/purchase-orders/$orderId');

export function PurchaseOrderPage() {
  const { orderId } = route.useParams();
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const { show, toast } = useToast();
  const nameOf = useBranchName();
  const keys = useActionKeys();
  const [message, setMessage] = useState<string | null>(null);
  const allowed = canUse(me, 'purchaseOrders');
  const order = useQuery({ queryKey: ['retail', 'purchase-order', orderId], queryFn: () => retail.getPurchaseOrder(orderId), enabled: allowed });
  useCrumbLabel(order.data?.order_no);
  const done = (text: string, tone: ToastTone = 'success') => {
    setMessage(text);
    show(text, tone);
    void queryClient.invalidateQueries({ queryKey: ['retail'] });
  };
  // toast-exempt: said elsewhere: done above shows the success toast through show(text, tone), its tone 'success' unless it waits for approval
  const send = useMutation({
    meta: { what: `The sending of ${order.data?.order_no ? `purchase order ${order.data.order_no}` : 'the purchase order'}`, key: () => keys.keyFor(orderId, 'send') },
    mutationFn: () => retail.sendPurchaseOrder(orderId, keys.keyFor(orderId, 'send')),
    onSuccess: (r) => {
      keys.done(orderId);
      done(sendOutcomeWords(r), r.executed === false ? 'info' : 'success');
    },
  });
  // toast-exempt: said elsewhere: done above shows the success toast through show(text, tone), its tone 'success' by default
  const cancel = useMutation({
    meta: { what: `The cancelling of ${order.data?.order_no ? `purchase order ${order.data.order_no}` : 'the purchase order'}`, key: (reason: string) => keys.keyFor(orderId, reason) },
    mutationFn: (reason: string) => retail.cancelPurchaseOrder(orderId, reason, keys.keyFor(orderId, reason)),
    onSuccess: (o) => {
      keys.done(orderId);
      done(`Cancelled ${o.order_no ?? 'the order'}.`);
    },
  });
  if (!allowed) return <RetailRefused title="Purchase order" screen="purchaseOrders" />;
  const o = order.data;
  const mayAct = o !== undefined && holdsAt(me, PURCHASE_CREATE, o.branch_id);
  return (
    <main className="rt">
      <PageTitle title={o?.order_no ?? 'Purchase order'} />
      {order.isPending && <SkeletonList label="Loading the order" />}
      <Problem error={order.error} />
      {message && <Success>{message}</Success>}
      {o && <PurchaseOrderView order={o} nameOf={nameOf} payable={canUse(me, 'supplierPayments')} />}
      {o && mayAct && (
        <div className="stack" data-tour="order-actions">
          <p className="cluster">
            {canEditOrder(o) && <Link className="btn-sm" to="/staff/retail/purchase-orders/$orderId/edit" params={{ orderId }}>Change this order</Link>}
          </p>
          {canSendOrder(o) && <ActionBar><BusyButton type="button" className="rt-primary" busy={send.isPending} onClick={() => send.mutate()}>Send to the supplier</BusyButton></ActionBar>}
          {canReceiveOrder(o) && <ActionBar><Link className="btn rt-primary" to="/staff/retail/purchase-orders/$orderId/receive" params={{ orderId }}>Receive goods</Link></ActionBar>}
          {canShareOrder(o) && <ShareOrder order={o} />}
          {canSendOrder(o) && <Hint full>Sending locks the order. A large order needs a second person to approve it first.</Hint>}
          <Problem error={send.error} />
          {canCancelOrder(o) && (
            <ReasonPanel openLabel="Cancel this order" question="Why is it cancelled?" hint="What was already received stays received. Nothing more can be received against a cancelled order." confirmLabel="Cancel the order" busy={cancel.isPending} error={cancel.error} onSubmit={(reason) => cancel.mutate(reason)} />
          )}
        </div>
      )}
      {toast}
    </main>
  );
}

/**
 * Issue #1150 (ADR-177): the order's PDF handed to the phone's share options, where the owner picks the supplier's WhatsApp
 * chat; a browser that cannot share files downloads it. Nothing is stored. A failed share says why under the button (review
 * of #1173): the server's reason (an order no longer sent), or a plain retry line when the PDF or the share did not go.
 * Closing the phone's share options is no failure.
 * JUSTIFICATION-A3: the one new button of the issue on this page, with its own busy state, note and failure.
 */
export function ShareOrder({ order }: { order: PurchaseOrder }) {
  const [note, setNote] = useState<string | null>(null);
  // toast-exempt: saves nothing: it shares or downloads a file and says which, or why it failed, under the button
  const share = useMutation({
    mutationFn: async (): Promise<'shared' | 'downloaded' | 'closed'> => {
      const blob = await reorder.orderPdf(order.id ?? '');
      const file = new File([blob], `${order.order_no ?? 'purchase-order'}.pdf`, { type: 'application/pdf' });
      try {
        return await shareOrDownload(file, order.order_no ?? 'Purchase order', orderCaption({ ...order, expected_on: order.expected_on ? showDate(order.expected_on) : undefined }));
      } catch (e) {
        if ((e as { name?: string }).name === 'AbortError') return 'closed';
        throw e;
      }
    },
    onMutate: () => setNote(null),
    onSuccess: (how) => setNote(how === 'downloaded' ? 'This browser cannot share files, so the order PDF was downloaded. Send it from your downloads.' : null),
  });
  const failed = share.error && !(share.error instanceof RetailError) ? new Error(SHARE_FAILED) : share.error;
  return (
    <div className="stack">
      <p className="cluster">
        <BusyButton type="button" className="btn-sm" busy={share.isPending} onClick={() => share.mutate()}>Share on WhatsApp</BusyButton>
      </p>
      {note && <Hint full>{note}</Hint>}
      <Problem error={failed} />
    </div>
  );
}

export const SHARE_FAILED = 'The order was not shared. Check the connection and tap Share on WhatsApp again.';

export const Route = createLazyRoute('/staff/retail/purchase-orders/$orderId')({ component: PurchaseOrderPage });
