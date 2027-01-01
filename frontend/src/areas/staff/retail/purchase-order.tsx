import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute, getRouteApi } from '@tanstack/react-router';
import { useState } from 'react';
import { RetailError, retail, type PurchaseOrder } from '../../../api/retail';
import { useCrumbLabel } from '../../../components/breadcrumbs';
import { SkeletonList } from '../../../components/states';
import { useStaff } from '../context';
import { canManageUsers } from '../users/state';
import { qtyWords } from './units-state';
import { PURCHASE_APPROVE, PURCHASE_CREATE, canUse, holdsAt } from './permissions';
import { canCancelOrder, canEditOrder, canReceiveOrder, canSendOrder, canShareOrder, inLineUnit, orderStateWords, orderWaits, sentWords } from './purchasing-state';
import { Facts, ReasonPanel, StatusBadge, SupplierOwed, useActionKeys } from './purchasing-ui';
import { showDate } from './transfers';
import { showWhen } from '../../../api/business-day';
import { useToast as useToastOf } from './toast';
import { Problem, WaitingForApproval, errorWords, money, requestAnchor, useBranchName } from './ui';
import { BranchLink, ItemLink } from './screen-link';
import { PageTitle } from '../../../app/ui/PageFrame';
import { BusyButton } from '../../../app/ui/BusyButton';
import { Hint } from '../../../app/ui/Hint';
import { LineTable } from '../../../app/ui/LineTable';
import { reorder } from '../../../api/reorder';
import { orderCaption } from './reorder-state';
import { shareOrDownload } from './receipt-share';
import { Amounts } from '../../../components/Amounts';
import { RetailRefused } from '../switched-off';
import { ActionBar } from '../../../app/ui/ActionBar';
import { BesideSave } from '../../../app/ui/edit-form';

// One purchase order (the purchasing capability, ADR-033, issue #198): its lines with ordered, received and (for whoever manages
// supplier invoices) billed, its status and its receipts, and what may be done next: change a draft, send it, cancel it, or
// receive goods against it. Large orders wait for a second person: the order stays a draft until they approve it in Approvals. The server
// says on the order that it waits, so everybody who opens it reads the same, also after a reload (issue #1811).

/** Why a Send is refused when somebody else sent or answered the order since this page read it. */
const ELSEWHERE = ['order_waits_for_approval', 'order_not_draft'];

/** The order: facts, lines and the receipts made against it. Billed columns show only when the server sent them. */
export function PurchaseOrderView({ order, nameOf, payable }: { order: PurchaseOrder; nameOf: (branchId: string | undefined) => string; payable?: boolean }) {
  const lines = order.lines ?? [];
  const showBilled = lines.some((l) => l.billed_qty !== undefined);
  return (
    <section aria-label="Purchase order" data-testid="purchase-order" data-tour="order-summary">
      <h2>{order.order_no} <StatusBadge words={orderStateWords(order)} warn={order.status === 'cancelled' || orderWaits(order)} /></h2>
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
        <LineTable
          rows={lines}
          keyOf={(l) => l.id ?? ''}
          foot="Order total"
          columns={[
            { head: 'Item', is: 'item', cell: (l) => <ItemLink productId={l.product_id}>{l.description}</ItemLink> },
            { head: 'Ordered', is: 'qty', cell: (l) => qtyWords(l.unit_qty ?? l.qty ?? '0', l.unit) },
            { head: 'Received', is: 'more', num: true, cell: (l) => qtyWords(inLineUnit(l.received_qty, l), l.unit) },
            showBilled && { head: 'Billed', is: 'more', num: true, cell: (l) => qtyWords(inLineUnit(l.billed_qty, l), l.unit) },
            { head: 'Cost of one', is: 'price', cell: (l) => money(l.unit_cost_minor ?? 0) },
            { head: 'Total', is: 'total', cell: (l) => money(l.line_total_minor ?? 0), sum: money(order.total_minor ?? 0) },
          ]}
        />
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
  // Said once (rule 15): the message is read out too, and what it says stays on the page: the status, and Receive goods.
  const { show, toast } = useToastOf();
  const nameOf = useBranchName();
  const keys = useActionKeys();
  const allowed = canUse(me, 'purchaseOrders');
  const orderKey = ['retail', 'purchase-order', orderId];
  const order = useQuery({ queryKey: orderKey, queryFn: () => retail.getPurchaseOrder(orderId), enabled: allowed });
  useCrumbLabel(order.data?.order_no);
  const done = (text: string) => {
    show(text, 'success');
    void queryClient.invalidateQueries({ queryKey: ['retail'] });
  };
  // toast-exempt: said elsewhere: done above shows the success toast, or a short message where it waits for a second person
  const send = useMutation({
    meta: { what: `The sending of ${order.data?.order_no ? `purchase order ${order.data.order_no}` : 'the purchase order'}`, key: () => keys.keyFor(orderId, 'send') },
    mutationFn: () => retail.sendPurchaseOrder(orderId, keys.keyFor(orderId, 'send')),
    onSuccess: (r) => {
      keys.done(orderId);
      // Those words stand under the title and the button at the bottom of the screen, so a short message says that the press worked.
      if (r.executed === false) {
        // Known at once, before the order is read again, so Send never stands there a second time.
        queryClient.setQueryData<PurchaseOrder>(orderKey, (o) => o && { ...o, pending_approval_id: r.approval_id, may_approve: false, may_withdraw: true });
        show('Sent for approval', 'info');
      } else done(sentWords(r.order));
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
    // Somebody else sent it, or changed it, since this page read it: the order is read again, so the page says where it stands.
    onError: (e) => {
      if (e instanceof RetailError && ELSEWHERE.includes(e.code ?? '')) void queryClient.invalidateQueries({ queryKey: ['retail'] });
    },
  });
  // toast-exempt: said elsewhere: done above shows the success toast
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
  const request = o && orderWaits(o) ? o.pending_approval_id : undefined;
  const opensApprovals = (me.permissions ?? []).includes('core.approvals.read');
  const approves = request !== undefined && o?.may_approve === true && opensApprovals;
  // "It waits already" is true until the request is answered: once the order was read again and waits no longer, those words go.
  // Everybody who could approve it wrote, changed or sent it (the only administrator, most often), so no approval is promised.
  const nobody = o?.approver_available === false && !approves;
  const after = o?.may_withdraw === true ? ', cancel this request and send the order again' : '; whoever sent the order then cancels the request and sends it again';
  const howOn = (me.permissions ?? []).includes('core.settings.manage')
    ? <>Nobody else can approve it now. {canManageUsers(me) ? <Link to="/staff/users">Add a second administrator</Link> : 'Add a second administrator'}. Or switch this approval off in <Link to="/staff/setup/approvals">Approval rules</Link>{after}.</>
    : 'Nobody else can approve it now. Ask an administrator to add a second one, or to switch this approval off in Approval rules.';
  const decide = request && <ActionBar><Link className="btn rt-primary" to="/staff/approvals" hash={requestAnchor(request)}>Approve or reject</Link></ActionBar>;
  // Said where Send is: whoever opens the order reads who refused it and why, until it is sent again or changed (issue #1835).
  const refused = o && canSendOrder(o) && o.refused && (
    <div role="status" className="alert alert-info" data-testid="order-refused">
      <p><strong>This order was not approved.</strong> {o.refused.by_name ?? 'The approver'} refused it on {showWhen(o.refused.at)}{o.refused.note ? `: ${o.refused.note}` : '.'}</p>
    </div>
  );
  // Somebody else's change ended the request: whoever asked reads it here (issue #1835).
  const requestClosed = o && canSendOrder(o) && !o.refused && o.request_closed && (
    <div role="status" className="alert alert-info" data-testid="order-request-closed">
      <p><strong>This order was not sent.</strong> Your request for approval was closed on {showWhen(o.request_closed.at)}. {o.request_closed.note}</p>
    </div>
  );
  const refusal = send.error instanceof RetailError && send.error.code === 'order_waits_for_approval' && !request && order.dataUpdatedAt > send.submittedAt ? null : send.error;
  return (
    <main className="rt">
      <PageTitle title={o?.order_no ?? 'Purchase order'} />
      {order.isPending && <SkeletonList label="Loading the order" />}
      <Problem error={order.error} />
      {request && (
        <WaitingForApproval
          title="Waits for approval."
          what="The order is not sent yet."
          who={approves ? 'You can approve it.' : nobody ? howOn : `Nothing changes until ${holdsAt(me, PURCHASE_APPROVE, o?.branch_id) ? 'another' : 'an'} administrator approves it.`}
          see={o?.may_withdraw === true && opensApprovals && request}
        />
      )}
      {o && <PurchaseOrderView order={o} nameOf={nameOf} payable={canUse(me, 'supplierPayments')} />}
      {approves && !mayAct && decide}
      {!mayAct && (refused || requestClosed)}
      {o && mayAct && (
        <div className="stack" data-tour="order-actions">
          <p className="cluster">
            {canEditOrder(o) && <Link className="btn-sm" to="/staff/retail/purchase-orders/$orderId/edit" params={{ orderId }}>Change this order</Link>}
          </p>
          {refused || requestClosed}
          {refusal && <BesideSave key={send.submittedAt}>{errorWords(refusal)}</BesideSave>}
          {approves && decide}
          {canSendOrder(o) && <ActionBar><BusyButton type="button" className="rt-primary" busy={send.isPending} onClick={() => send.mutate()}>Send to the supplier</BusyButton></ActionBar>}
          {canReceiveOrder(o) && <ActionBar><Link className="btn rt-primary" to="/staff/retail/purchase-orders/$orderId/receive" params={{ orderId }}>Receive goods</Link></ActionBar>}
          {canShareOrder(o) && <ShareOrder order={o} />}
          {canSendOrder(o) && <Hint full>Sending locks the order. A large order needs a second person to approve it first.</Hint>}
          {request && <Hint full>If this order is changed, its request for approval ends. Send it again after that.</Hint>}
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
        return await shareOrDownload(file, order.order_no ?? 'Purchase order', orderCaption(order));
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
