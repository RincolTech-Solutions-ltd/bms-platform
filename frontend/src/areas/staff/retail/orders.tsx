import { LineTable } from '../../../app/ui/LineTable';
import { HowPaid, MONEY_WAYS } from '../../../app/ui/HowPaid';
import { qtyWords } from './units-state';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createLazyRoute } from '@tanstack/react-router';
import { createContext, useContext, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { BusyButton } from '../../../app/ui/BusyButton';
import { AddItemBelow } from '../../../app/ui/ItemCombobox';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { businessToday, retail, type Product } from '../../../api/retail';
import { retailOrders, type Delivered, type Order, type OrderQuery, type OrderSource } from '../../../api/retail-orders';
import { NoResults, SearchBox, SearchResults } from '../../../app/ui/SearchBox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { EmptyState } from '../../../components/states';
import { useStaff } from '../context';
import { ClearForm, SentEarlier } from './clear-form';
import { CheckDay } from './cash-ui';
import { newIdempotencyKey, useDayDraft } from './idempotency';
import { showDate } from './maths';
import {
  SOURCES, blankDeliver, blankOrder, buildDeliverRequest, buildOrderRequest, deliverFigures, deliverProblem, feeOf, isOpen, itemsTotal,
  lookupKey, nextSteps, notedTyped, orderProblem, PAY_CHOICES, payChoicesFor, pricingProblem, sourceLabel, stepOf, type DeliverForm, type OrderDraft, NO_DAY,
} from './orders-state';
import { PRICE_OVERRIDE, UNITS, capabilityOn, holdsAt } from './permissions';
import { totalInstead, useOrderPrices } from './order-prices';
import { isOverride, pricedLines, reasonOk } from './price-state';
import { PricesNotRead } from './sale-price-list';
import { SalePrices } from './sale-search-prices';
import { defaultPrice, newLine, withUnit, type DraftLine } from './sale-state';
import { SaleLineCard } from './sale-line';
import { CustomerPicker, useNewCustomers } from './customer-picker';
import { AddHere, BranchLink, BuyerLink, ItemLink, SaleLink, ScreenLink, useBuyerOpens } from './screen-link';
import { Gate, Note, Problem, ProductPicker, buttonAmount, money, useBranchName, useBranchView, useIsPhone, useSingleBranch } from './ui';
import { Hint } from '../../../app/ui/Hint';
import { ContactLinks } from './contact-links';
import { ActionBar, ActionWords } from '../../../app/ui/ActionBar';
import { ListFoot, ListPending, RecordHeader, RecordLines, chipsFor, keepWithin, toTop } from './phone-list';
import { ReasonField, reasonGiven, useChangeReasons } from './change-reasons';
import { useAddressText, useBackCloses } from '../../../app/back';
import { Figures } from '../../../app/ui/Figures';
import { DateField } from '../../../app/ui/DateField';
import { Amounts } from '../../../components/Amounts';
import { useBusinessToday } from '../../../app/ui/useBusinessToday';
import { useOnTime } from '../../../app/ui/useOnTime';
import { useLateWords, useTypedBox } from '../../../app/ui/late-words';

// Customer orders with delivery (issue #385, ADR-052): orders that come by WhatsApp, Instagram, Facebook, a phone call or at the
// counter. Saving an order keeps its items aside so the till cannot sell them; nothing is paid yet. The order is packed, sent out
// with whoever delivers it, and on delivery the money is taken (all of it, part of it, or on credit) and it becomes a normal sale,
// with the delivery fee shown on its own. Cancelling puts the items back on the shelf and keeps the reason.

const invalidate = (client: ReturnType<typeof useQueryClient>) => {
  void client.invalidateQueries({ queryKey: ['retail', 'orders'] });
  void client.invalidateQueries({ queryKey: ['retail', 'order'] });
  void client.invalidateQueries({ queryKey: ['retail', 'stock'] });
  void client.invalidateQueries({ queryKey: ['retail', 'products'] });
  // Home's open orders, and on delivery its sales and takings (issue #485).
  void client.invalidateQueries({ queryKey: ['retail', 'home'] });
};

/** The money the customer pays on delivery, how, and what is left on credit. */
export function DeliverPanel({ order, onDone }: { order: Order; onDone: (d: Delivered) => void }) {
  const client = useQueryClient();
  const [form, setForm] = useState<DeliverForm>(blankDeliver());
  const today = useBusinessToday();
  const [key, setKey] = useState(newIdempotencyKey);
  // success-screen: OrderActions puts its Delivered, Sale made words in place of the order buttons through onDone
  const deliver = useMutation({
    mutationFn: () => retailOrders.deliver(order.id ?? '', buildDeliverRequest(order, form), key),
    meta: { success: `${order.order_no ? `Order ${order.order_no}` : 'Order'} delivered, sale made`, what: `The delivery and sale of ${order.order_no ? `order ${order.order_no}` : 'the order'}`, key },
    onSuccess: (d) => {
      setKey(newIdempotencyKey());
      invalidate(client);
      void client.invalidateQueries({ queryKey: ['retail', 'sales'] });
      onDone(d);
    },
  });
  const problem = deliverProblem(order, form);
  const typed = useTypedBox();
  const said = useLateWords(typed, problem, /^paid-/);
  const fig = deliverFigures(order, form);
  const later = form.choice === 'part' || form.choice === 'credit' || form.choice === 'account';
  return (
    <fieldset data-testid="deliver-panel" {...typed.on}>
      <legend>Delivered</legend>
      <Figures rows={[
        { label: 'Items', value: money(order.items_total_minor ?? 0) },
        { label: 'Delivery', value: money(order.delivery_fee_minor ?? 0) },
        { label: 'Total', value: money(order.total_minor ?? 0), strong: true },
      ]} />
      <HowPaid id={`pay-${order.id}`} ways={payChoicesFor(order)} value={form.choice} onChange={(choice) => setForm({ ...form, choice })} />
      <p className="hint" role="status">{PAY_CHOICES.find((c) => c.value === form.choice)?.label}.</p>
      {(form.choice === 'part' || form.choice === 'account') && (
        <>
          <label htmlFor={`paid-${order.id}`}>{form.choice === 'part' ? 'Amount paid now (at least the delivery fee)' : 'Amount paid now for the items (optional)'}</label>
          <MoneyAmountInput id={`paid-${order.id}`} value={form.paidNow} onChange={(v) => setForm({ ...form, paidNow: v })} />
        </>
      )}
      {later && (form.choice === 'part' || (form.choice === 'credit' && (order.delivery_fee_minor ?? 0) > 0) || (form.choice === 'account' && (feeOf(form.paidNow) ?? 0) > 0)) && (
        <>
          <HowPaid id={`paid-how-${order.id}`} label="How is the money taken now paid?" ways={MONEY_WAYS} value={form.paidNowMethod} onChange={(paidNowMethod) => setForm({ ...form, paidNowMethod })} />
        </>
      )}
      {later && (
        <>
          <DateField id={`due-${order.id}`} label="The customer will pay the rest by (optional)" min={today} value={form.dueDate} onChange={(dueDate) => setForm({ ...form, dueDate })} />
          <p className="hint">The rest goes on credit, like a credit sale: it shows in Credit sales until it is paid.</p>
        </>
      )}
      {fig && (
        <div className="rt-total rt-total-figures" aria-live="polite">
          <Figures rows={[{ label: 'Paid now', value: money(fig.now), strong: true }, fig.later > 0 && { label: 'On credit', value: money(fig.later) }]} />
        </div>
      )}
      <label htmlFor={`deliver-note-${order.id}`}>Note (optional)</label>
      <input id={`deliver-note-${order.id}`} value={form.note} maxLength={500} onChange={(e) => setForm({ ...form, note: e.target.value })} />
      {said && <p role="alert" className="rt-flag">{said}</p>}
      <Problem error={deliver.error} />
      <ActionBar>
        <BusyButton busy={deliver.isPending} type="button" className="rt-primary" notReady={problem !== null} onClick={() => deliver.mutate()}>
          <ActionWords amount={buttonAmount(fig?.now)}>Save: delivered and paid</ActionWords>
        </BusyButton>
      </ActionBar>
    </fieldset>
  );
}

/** What a delivery made: the sale, which opens it (issue #336), and what was paid now and left on credit. */
export function DeliveredNote({ done }: { done: Delivered }) {
  return (
    <div role="status" className="alert alert-success" data-testid="delivered">
      <p>Delivered. Sale <SaleLink saleId={done.sale_id}>{done.sale_no}</SaleLink> made: paid now <Amounts>{money(done.paid_now_minor ?? 0)}</Amounts><Amounts>{(done.owed_minor ?? 0) > 0 ? `, on credit ${money(done.owed_minor ?? 0)}` : ''}</Amounts>.</p>
    </div>
  );
}

/**
 * The order whose delivery is being recorded on the Orders page (issue #933, rule 3): one at a time, and while there is one,
 * New order and the new order's Save are plain, so Save: delivered and paid is the one primary. Outside the page it is null.
 */
const Delivering = createContext<{ id: string | null; set: Dispatch<SetStateAction<string | null>> } | null>(null);

/** The buttons of an open order: packed, out for delivery (with who takes it), delivered, cancel (with why). */
export function OrderActions({ order, onDelivered }: { order: Order; onDelivered?: (d: Delivered) => void }) {
  const { me } = useStaff();
  const client = useQueryClient();
  const [panel, setPanel] = useState<'send' | 'deliver' | 'cancel' | null>(null);
  const delivering = useContext(Delivering);
  const setDelivering = delivering?.set;
  const deliverOpen = panel === 'deliver' && (delivering === null || delivering.id === order.id);
  // Closing this delivery, or leaving the page, frees the page's one primary again.
  useEffect(() => {
    if (!deliverOpen || !setDelivering) return undefined;
    return () => setDelivering((id) => (id === order.id ? null : id));
  }, [deliverOpen, setDelivering, order.id]);
  // Another order's delivery opened: this card's form is closed, not only hidden.
  const elsewhere = delivering !== null && delivering.id !== null && delivering.id !== order.id;
  useEffect(() => {
    if (elsewhere && panel === 'deliver') setPanel(null);
  }, [elsewhere, panel]);
  const [rider, setRider] = useState(order.delivered_by ?? '');
  const [reason, setReason] = useState('');
  const reasonsAsked = useChangeReasons();
  const [done, setDone] = useState<Delivered | null>(null);
  const after = () => {
    setPanel(null);
    invalidate(client);
  };
  const which = order.order_no ? `Order ${order.order_no}` : 'Order';
  const pack = useMutation({ mutationFn: () => retailOrders.pack(order.id ?? ''), onSuccess: after, meta: { success: `${which} packed`, what: `The packing of ${order.order_no ? `order ${order.order_no}` : 'the order'}` } });
  const send = useMutation({ mutationFn: () => retailOrders.send(order.id ?? '', rider.trim()), onSuccess: after, meta: { success: `${which} out for delivery${rider.trim() ? ` with ${rider.trim()}` : ''}`, what: `The sending out of ${order.order_no ? `order ${order.order_no}` : 'the order'}` } });
  const cancel = useMutation({ mutationFn: () => retailOrders.cancel(order.id ?? '', reason.trim()), onSuccess: after, meta: { success: `${which} cancelled`, what: `The cancelling of ${order.order_no ? `order ${order.order_no}` : 'the order'}` } });
  const steps = nextSteps(order);
  // Delivering records a sale, so it is offered to whoever may sell at the order's shop.
  const maySell = holdsAt(me, 'retail.sale.create', order.branch_id);
  if (done) return <DeliveredNote done={done} />;
  if (steps.length === 0) return null;
  return (
    <>
      <div className="rt-row">
        {steps.includes('pack') && <BusyButton busy={pack.isPending} type="button" className="btn-sm" onClick={() => pack.mutate()}>Packed</BusyButton>}
        {steps.includes('send') && <button type="button" className="btn-sm" onClick={() => setPanel(panel === 'send' ? null : 'send')}>Out for delivery</button>}
        {steps.includes('deliver') && maySell && <button type="button" className="btn-sm" onClick={() => { setPanel(deliverOpen ? null : 'deliver'); if (!deliverOpen) setDelivering?.(order.id ?? null); }}>Delivered</button>}
        {steps.includes('cancel') && <button type="button" className="btn-sm" onClick={() => setPanel(panel === 'cancel' ? null : 'cancel')}>Cancel</button>}
      </div>
      {panel === 'send' && (
        <fieldset>
          <legend>Out for delivery</legend>
          <label htmlFor={`rider-${order.id}`}>Who takes it? (for example the rider&apos;s name)</label>
          <input id={`rider-${order.id}`} value={rider} maxLength={120} onChange={(e) => setRider(e.target.value)} />
          <BusyButton busy={send.isPending} type="button" disabled={rider.trim() === ''} onClick={() => send.mutate()}>Save: out for delivery</BusyButton>
        </fieldset>
      )}
      {deliverOpen && <DeliverPanel order={order} onDone={(d) => { setDone(d); setPanel(null); onDelivered?.(d); }} />}
      {panel === 'cancel' && (
        <fieldset>
          <legend>Cancel this order</legend>
          <ReasonField id={`cancel-${order.id}`} label="Why? (it stays on record, and the items go back on the shelf)" value={reason} onChange={setReason} asked={reasonsAsked} />
          <BusyButton busy={cancel.isPending} type="button" disabled={!reasonGiven(reasonsAsked, reason.trim().length >= 3)} onClick={() => cancel.mutate()}>Cancel the order</BusyButton>
        </fieldset>
      )}
      <Problem error={pack.error ?? send.error ?? cancel.error} />
    </>
  );
}

/** One order: who, where, when, what, how much, and where it stands. */
export function OrderSummary({ order, branchName }: { order: Order; branchName?: string }) {
  const step = stepOf(order.status);
  const opens = useBuyerOpens();
  return (
    <>
      <p>
        <strong>{order.order_no}</strong> <span className={`badge badge-${step.tone}`}>{step.label}</span> <span className="hint">from {sourceLabel(order.source)}</span>
      </p>
      <p className={opens(order.customer_id) ? 'target-line' : undefined}>
        <BuyerLink customerId={order.customer_id}>{order.customer_name}</BuyerLink>
        {order.customer_phone && <>, <a href={`tel:${order.customer_phone}`}>{order.customer_phone}</a></>}
      </p>
      <ContactLinks contact={order.customer_phone} name={order.customer_name} />
      <p className="hint">
        {order.delivery_place ? `Deliver to ${order.delivery_place}` : 'Collects at the shop'}
        {order.delivery_date ? `, on ${showDate(order.delivery_date)}` : ''}
        {order.delivered_by ? `, taken by ${order.delivered_by}` : ''}
        {branchName ? <>, from <BranchLink branchId={order.branch_id}>{branchName}</BranchLink></> : ''}
      </p>
      <div className="table-wrap" tabIndex={0}>
        <LineTable
          rows={order.lines ?? []}
          keyOf={(l, i) => l.line_no ?? i}
          columns={[
            { head: 'Item', is: 'item', cell: (l) => <ItemLink productId={l.product_id}>{l.description}</ItemLink> },
            { head: 'Qty', is: 'qty', cell: (l) => qtyWords(l.qty ?? '0', l.unit) },
            { head: 'Price', is: 'price', cell: (l) => money(l.unit_price_minor ?? 0) },
            { head: 'Total', is: 'total', cell: (l) => money(l.line_total_minor ?? 0) },
          ]}
        />
      </div>
      <Figures rows={[
        { label: 'Items', value: money(order.items_total_minor ?? 0) },
        { label: 'Delivery', value: money(order.delivery_fee_minor ?? 0) },
        { label: 'Total', value: money(order.total_minor ?? 0), strong: true },
      ]} />
      {order.notes && <p className="hint">{order.notes}</p>}
      {order.status === 'delivered' && <p className="hint">Delivered {showDate(order.delivered_on)}, sale <SaleLink saleId={order.sale_id}>{order.sale_no}</SaleLink></p>}
      {order.sale_voided && <p className="hint">The sale was voided, and its delivery fee with it.</p>}
      {order.fee_method === 'account' && !order.sale_voided && <p className="hint">{order.fee_paid_on ? `Delivery fee paid on ${showDate(order.fee_paid_on)}` : 'Delivery fee on the customer account, not paid yet'}</p>}
      {order.status === 'cancelled' && <p className="hint">Cancelled because: {order.cancel_reason}</p>}
    </>
  );
}

function OrderCard({ order, branchName }: { order: Order; branchName?: string }) {
  return (
    <li className="rt-card" data-testid={`order-${order.id}`}>
      <OrderSummary order={order} branchName={branchName} />
      <p><Link className="btn-sm" to="/staff/retail/orders/$orderId" params={{ orderId: order.id ?? '' }}>Open the order and its history</Link></p>
      {isOpen(order) && <OrderActions order={order} />}
    </li>
  );
}

/** The quick entry of an order copied from a chat: the phone first, then the items, the place and the fee. */
export function OrderForm({ branchId, onSaved }: { branchId: string; onSaved: (o: Order) => void }) {
  const { me } = useStaff();
  const delivering = (useContext(Delivering)?.id ?? null) !== null;
  const today = useBusinessToday();
  const { key, draft: typed, setDraft, finish, discard, sending, filled, chooseDay, dayNow, askDay } = useDayDraft<'deliveryDate', OrderDraft>(`order:${me.user_id ?? ''}:${branchId}`, 'deliveryDate', blankOrder(branchId, ''), undefined, { none: NO_DAY });
  const draft = filled(typed);
  const unitsOn = capabilityOn(me, 'retail', UNITS);
  const phoneKey = lookupKey(draft.phone);
  const found = useQuery({
    queryKey: ['retail', 'orders', 'lookup', phoneKey],
    queryFn: ({ signal }) => retailOrders.lookup(phoneKey ?? '', signal),
    enabled: phoneKey !== null,
  });
  const customers = useQuery({ queryKey: ['retail', 'customers'], queryFn: () => retail.listCustomers(), enabled: holdsAt(me, 'retail.sale.read', branchId) });
  // Issue #1654: a customer's price list prices the order when it is saved, so its prices are the ones shown.
  const lines = notedTyped(draft.lines);
  const prices = useOrderPrices(branchId, draft.customerId, lines);
  const reasonsAsked = useChangeReasons();
  const shown: OrderDraft = { ...draft, lines: pricedLines(lines, prices.pricing?.resolved) };
  const what = 'The new order';
  const save = useOnTime(useMutation({
    mutationFn: () => {
      sending();
      return retailOrders.create(buildOrderRequest(shown, prices.pricing, prices.unpriced), key);
    },
    onSuccess: (o) => {
      finish();
      onSaved(o);
    },
    meta: { success: (o: Order) => (o.order_no ? `Order ${o.order_no} saved` : 'Order saved'), what, key },
  }), { blocked: () => problem !== null, dayNow, what });
  const newCustomers = useNewCustomers(key);
  const update = (patch: Partial<OrderDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const setLine = (i: number, patch: { qty?: string; price?: string; typed?: boolean; reason?: string }) => setDraft((d) => ({ ...d, lines: d.lines.map((l, n) => (n === i ? { ...l, ...patch } : l)) }));
  const add = (p: Product) => setDraft((d) => (d.lines.some((l) => l.product.id === p.id) ? d : { ...d, lines: [...d.lines, newLine(p)] }));
  // Issue #1654: a price typed stays when the customer changes; the list prices the other lines again.
  const mayChange = holdsAt(me, PRICE_OVERRIDE, branchId);
  const listed = prices.pricing !== undefined || prices.unpriced;
  const changedPrice = (l: DraftLine, i: number) => (prices.unpriced ? l.typed === true : isOverride(l, prices.pricing?.resolved?.[i]));
  const problem = orderProblem(shown, today) ?? pricingProblem(shown.lines, prices.pricing)
    ?? (listed && !mayChange && shown.lines.some(changedPrice) ? 'Tap Use the list price on the items marked above: you may not change these prices.' : null)
    ?? (listed && reasonsAsked && shown.lines.some((l, i) => changedPrice(l, i) && !reasonOk(l.reason)) ? 'Give a reason for each changed price.' : null);
  const instead = totalInstead(prices, shown.lines);
  const hit = found.data?.found ? found.data : null;
  const items = itemsTotal(shown.lines);
  const fee = feeOf(draft.fee) ?? 0;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!problem && !save.isPending) save.mutate();
      }}
    >
      <SentEarlier formKey={key} />
      <fieldset data-tour="order-customer">
        <legend>Who ordered, and from where?</legend>
        <label htmlFor="order-phone">Phone number</label>
        <input id="order-phone" inputMode="tel" autoComplete="off" value={draft.phone} maxLength={100} onChange={(e) => update({ phone: e.target.value })} />
        {hit && (
          <div className="alert alert-info" data-testid="order-found">
            {/* Issue #1658: a customer of the list may have no order yet, or none in a branch this person sees. */}
            <p>{hit.orders ? `${hit.customer_name} ordered before (${hit.orders} ${hit.orders === 1 ? 'order' : 'orders'})${hit.delivery_place ? `, delivered to ${hit.delivery_place}` : ''}.` : `${hit.customer_name} is on your list.`}</p>
            <button type="button" className="btn-sm" onClick={() => update({
              name: hit.customer_name ?? draft.name,
              customerId: hit.customer_id ?? '',
              place: hit.delivery_place ?? draft.place,
              fee: hit.delivery_fee_minor !== undefined ? String(hit.delivery_fee_minor) : draft.fee,
            })}>Use these details</button>
          </div>
        )}
        <label htmlFor="order-name">Name</label>
        <input id="order-name" value={draft.name} maxLength={200} onChange={(e) => update({ name: e.target.value })} />
        <CustomerPicker id="order-buyer" label="Customer from the list (optional, needed to sell to them on credit when customer accounts are on)"
          placeholder="Not on the list" customers={customers} value={draft.customerId} onChange={(customerId) => update({ customerId })} newCustomers={newCustomers} quietWhenEmpty />
        <p id="order-source-label">Where did the order come from?</p>
        <div className="rt-row" role="radiogroup" aria-labelledby="order-source-label" data-tour="order-source">
          {SOURCES.map((s) => (
            <label key={s.value} className="check">
              <input type="radio" name="order-source" checked={draft.source === s.value} onChange={() => update({ source: s.value as OrderSource })} /> {s.label}
            </label>
          ))}
        </div>
      </fieldset>

      <div data-tour="order-items">
        <SalePrices.Provider value={prices.search}><ProductPicker id="order-search" branchId={branchId} showPrice={!prices.unpriced} onAdd={add} /></SalePrices.Provider>
      </div>
      <h2>Items</h2>
      {draft.lines.length === 0 && <EmptyState title="No items yet.">Type an item above and tap it in the list.</EmptyState>}
      {prices.pricing && !prices.pricing.checking && (Boolean(prices.error) || prices.units.failed) && <PricesNotRead error={prices.error} onAgain={prices.again} />}
      {shown.lines.length > 0 && <div className="line-cards">{shown.lines.map((l, i) => (
        <SaleLineCard
          key={`${l.product.id}-${i}`}
          line={l}
          index={i}
          unitsOn={unitsOn}
          price={prices.pricing ? { resolved: prices.pricing.resolved?.[i], listName: prices.answer?.price_list, canOverride: mayChange, state: l.typed ? undefined : prices.stateOf(i) } : prices.unpriced ? { canOverride: mayChange, unseen: true } : undefined}
          priceAsked={listed && !mayChange && changedPrice(l, i)}
          unpriced={prices.unpriced && !l.typed}
          unitPrice={(unitId) => prices.units.of(i, unitId)}
          onQty={(v) => setLine(i, { qty: v })}
          onPrice={(v) => setLine(i, { price: v, typed: true })}
          onReason={listed ? (v) => setLine(i, { reason: v }) : undefined}
          onReset={listed ? () => setLine(i, { price: String(defaultPrice(l.product, l.unitId)), typed: false, reason: '' }) : undefined}
          onUnit={(unitId) => setDraft((d) => ({ ...d, lines: d.lines.map((x, n) => (n === i ? withUnit(x, unitId) : x)) }))}
          onRemove={() => setDraft((d) => ({ ...d, lines: d.lines.filter((_, n) => n !== i) }))}
        />
      ))}</div>}
      {/* Issue #1048: the next item is added right here. */}
      <AddItemBelow picker="order-search" lines={draft.lines.map((l) => l.product.id ?? '')} focus={(i) => `qty-${i}`} />

      <fieldset data-tour="order-delivery">
        <legend>Delivery</legend>
        <label htmlFor="order-place">Deliver to (leave empty if the customer collects at the shop)</label>
        <input id="order-place" value={draft.place} maxLength={300} onChange={(e) => update({ place: e.target.value })} />
        <DateField id="order-date" label="Delivery day" min={today} value={draft.deliveryDate} onChange={chooseDay} />
        {askDay && <CheckDay day={draft.deliveryDate} words="The delivery is on" />}
        <label htmlFor="order-fee">Delivery fee (paid when the goods arrive)</label>
        <MoneyAmountInput id="order-fee" value={draft.fee} onChange={(v) => update({ fee: v })} />
        <label htmlFor="order-notes">Notes (optional, for example the colour or the time)</label>
        <input id="order-notes" value={draft.notes} maxLength={500} onChange={(e) => update({ notes: e.target.value })} />
      </fieldset>
      <div className="rt-total rt-total-figures" aria-live="polite">
        <Figures rows={[{ label: 'Items', value: instead ?? money(items) }, { label: 'Delivery', value: money(fee) }, ...(instead ? [] : [{ label: 'Total', value: money(items + fee), strong: true }])]} />
      </div>
      <Hint full>Saving keeps these items aside, so they are not sold at the till. Nothing is paid until the order is delivered.</Hint>
      {problem && draft.lines.length > 0 && <Note>{problem}</Note>}
      <Problem error={save.error} />
      <ActionBar aside={delivering}>
        <BusyButton busy={save.isPending} type="submit" className={delivering ? undefined : 'rt-primary'} notReady={problem !== null} data-tour="order-save">
          <ActionWords amount={instead ? undefined : buttonAmount(items + fee)}>Save the order</ActionWords>
        </BusyButton>
      </ActionBar>
      {draft.lines.length > 0 && <ClearForm save={save} formKey={key} onClear={() => { discard(); save.reset(); }}>Clear this order</ClearForm>}
    </form>
  );
}

type View = 'open' | 'ordered' | 'packed' | 'out_for_delivery' | 'today' | 'overdue' | 'delivered' | 'cancelled' | 'all';
const VIEW_NAMES: readonly View[] = ['open', 'ordered', 'packed', 'out_for_delivery', 'today', 'overdue', 'delivered', 'cancelled', 'all'];

const VIEWS: { value: View; label: string }[] = [
  { value: 'open', label: 'All open orders' },
  { value: 'ordered', label: 'New (not packed)' },
  { value: 'packed', label: 'Packed' },
  { value: 'out_for_delivery', label: 'Out for delivery' },
  { value: 'today', label: 'To deliver today' },
  { value: 'overdue', label: 'Late' },
  { value: 'delivered', label: 'Delivered' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'all', label: 'Every order' },
];

const queryOf = (view: View): Pick<OrderQuery, 'status' | 'due'> =>
  view === 'today' ? { due: 'today' } : view === 'overdue' ? { due: 'overdue' } : view === 'all' ? {} : { status: view };

export function OrdersPage() {
  const { all, branchId } = useBranchView();
  const nameOf = useBranchName();
  const single = useSingleBranch();
  const { me } = useStaff();
  const atStore = (me.branches ?? []).some((b) => b.id === single.branchId && b.sells_goods === false);
  const client = useQueryClient();
  const search = useLiveSearch();
  // Issue #1075 (review of b292d9a): the step shown is in the address, each change a history step.
  const [view, setView] = useAddressText<View>('step', 'open', (raw) => VIEW_NAMES.includes(raw as View));
  // Issue #1075 (review of 3b52dde): the source filter is in the address too, each change a history step.
  const [source, setSource] = useAddressText<OrderSource | ''>('source', '', (raw) => SOURCES.some((s) => s.value === raw));
  const [making, setMaking] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [deliveringId, setDeliveringId] = useState<string | null>(null);
  const delivering = useMemo(() => ({ id: deliveringId, set: setDeliveringId }), [deliveringId]);
  const scope = all ? undefined : (branchId ?? undefined);
  const board = useQuery({ queryKey: ['retail', 'orders', 'board', scope ?? 'all'], queryFn: ({ signal }) => retailOrders.board(scope, signal), enabled: all || branchId !== null });
  const list = useInfiniteQuery({
    queryKey: ['retail', 'orders', scope ?? 'all', view, source, search.term],
    queryFn: ({ pageParam, signal }) => retailOrders.list({ branchId: scope, ...queryOf(view), source: source || undefined, query: search.term, cursor: pageParam, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor,
    enabled: all || branchId !== null,
    placeholderData: keepWithin(2, scope ?? 'all'),
  });
  const items = (list.data?.pages ?? []).flatMap((p) => p.items ?? []);
  const fetching = list.isPlaceholderData || (list.isFetching && !list.isFetchingNextPage && list.fetchStatus !== 'idle');
  const b = board.data;
  const tiles: { view: View; label: string; count: number | undefined }[] = [
    { view: 'ordered', label: 'New', count: b?.ordered },
    { view: 'packed', label: 'Packed', count: b?.packed },
    { view: 'out_for_delivery', label: 'Out for delivery', count: b?.out_for_delivery },
    { view: 'today', label: 'To deliver today', count: b?.due_today },
    { view: 'overdue', label: 'Late', count: b?.overdue },
  ];
  const phone = useIsPhone();
  useBackCloses(phone && making, () => setMaking(false));
  const help = 'Orders that come by WhatsApp, Instagram, Facebook, a phone call or at the counter. Saving an order keeps its items aside. The money is taken when it is delivered, and then it is a normal sale.';
  const store = atStore && <p className="hint">{single.branchName} is a store, and a store does not sell. Choose a shop to take an order.</p>;
  const chooseOne = <p className="hint">Choose one shop at the top to take an order.</p>;
  const form = single.branchId !== null && (
    <section aria-label="New order">
      <h2>New order for {single.branchName}</h2>
      <OrderForm
        key={`${single.branchId}-${formKey}`}
        branchId={single.branchId}
        onSaved={() => {
          setMaking(false);
          setFormKey((k) => k + 1);
          invalidate(client);
        }}
      />
      <button type="button" onClick={() => setMaking(false)}>Close the form</button>
    </section>
  );
  // In a phone's Filter sheet a choice is written in place: a history step of its own would take the open sheet's, and close it.
  const pickView = (next: View) => { setView(next, { push: !phone }); if (phone) toTop(); };
  const pickSource = (next: OrderSource | '') => { setSource(next, { push: !phone }); if (phone) toTop(); };
  const showing = (
    <>
      <label htmlFor="orders-view">Show</label>
      <select id="orders-view" value={view} onChange={(e) => pickView(e.target.value as View)}>
        {VIEWS.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
      </select>
      <label htmlFor="orders-source">From</label>
      <select id="orders-source" value={source} onChange={(e) => pickSource(e.target.value as OrderSource | '')}>
        <option value="">Every source</option>
        {SOURCES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
      </select>
    </>
  );
  const more = list.hasNextPage && (
    <button type="button" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
      {list.isFetchingNextPage ? 'Loading' : 'Show more'}
    </button>
  );
  const links = (
    <>
      <ScreenLink screen="ordersReport" to="/staff/retail/orders-report">Delivery fees and cancellations</ScreenLink>
      <ScreenLink screen="stock" to="/staff/retail/stock">My stock</ScreenLink>
      <ScreenLink screen="creditSales" to="/staff/retail/credit-sales">Credit sales</ScreenLink>
    </>
  );
  if (phone) {
    const heads: [string, string, string] = ['Step', 'Deliver on', 'Total'];
    const today = businessToday();
    // The five counters are the chips; a view that is none of them, or one source, is a chip of its own while it is on.
    const other = view !== 'open' && !tiles.some((t) => t.view === view) ? VIEWS.find((v) => v.value === view) : undefined;
    const chips = [
      ...(source ? chipsFor([{ value: source as string, label: `From ${sourceLabel(source)}` }], source as string, '', () => setSource('')) : []),
      ...(other ? chipsFor([other], view, 'open', setView) : []),
      ...chipsFor<View>(tiles.map((t) => ({ value: t.view, label: t.label, count: t.count })), view, 'open', setView),
    ];
    return (
      <Gate screen="orders" title="Orders">
        {making && !atStore && form ? form : (
          <>
            {store}
            {making && !atStore && chooseOne}
            <RecordHeader
              id="search-orders" label="Order number, name or phone" nouns={['order', 'orders']} search={search} fetching={fetching} count={list.data ? items.length : undefined} more={list.hasNextPage}
              chips={chips} where={all ? undefined : single.branchName} heads={heads} tour="orders-board" holds="orders-help"
              filter={{ onClear: () => { pickSource(''); pickView('open'); }, children: <div>{showing}{b && <p className="hint">Delivered today: {b.delivered_today}</p>}</div> }}
            />
            {list.isPending && list.fetchStatus !== 'idle' && <ListPending paused={list.fetchStatus === 'paused'} />}
            <Problem error={list.error ?? board.error} />
            {list.data && items.length === 0 && (search.term ? <NoResults term={search.term} onClear={search.clear} noun="orders" /> : <p className="empty-state">{atStore ? 'No orders here.' : 'No orders here. Take one with New order.'}</p>)}
            <div data-tour="orders-list">
              <SearchResults fetching={fetching}>
                <RecordLines
                  label="Orders" heads={heads} to={(id) => ({ to: '/staff/retail/orders/$orderId', params: { orderId: id } })}
                  lines={items.map((o) => ({
                    id: o.id ?? '', name: o.customer_name, note: o.order_no ?? '', more: all ? nameOf(o.branch_id) : undefined, first: stepOf(o.status).label,
                    second: o.delivery_date ? showDate(o.delivery_date) : 'No day', amount: o.total_minor ?? 0, warning: isOpen(o) && o.delivery_date && o.delivery_date < today ? 'Late' : undefined,
                  }))}
                />
              </SearchResults>
            </div>
            {more}
            <ListFoot>
              <Hint full tour="orders-help">{help}</Hint>
              <div className="stack" data-tour="orders-links">{links}</div>
            </ListFoot>
            {!atStore && <AddHere label="New order" onClick={() => setMaking(true)} tour="order-new" />}
          </>
        )}
      </Gate>
    );
  }
  const page = (
    <Gate screen="orders" title="Orders">
      <Hint tour="orders-help">{help}</Hint>
      <div className="rt-row" data-tour="orders-board" aria-label="Orders at each step">
        {tiles.map((t) => (
          <button key={t.view} type="button" className="find-chip" aria-pressed={view === t.view} onClick={() => setView(t.view)}>
            {t.label}: {t.count ?? '...'}
          </button>
        ))}
        {b && <span className="hint">Delivered today: {b.delivered_today}</span>}
      </div>
      {store}
      {/* While a delivery is recorded its Save has the bar, and New order stands here as a plain button. */}
      {!making && !atStore && (deliveringId === null
        ? <AddHere label="New order" onClick={() => setMaking(true)} tour="order-new" disabled={single.branchId === null} />
        : <p><button type="button" disabled={single.branchId === null} data-tour="order-new" onClick={() => setMaking(true)}>New order</button></p>)}
      {!making && !atStore && single.branchId === null && chooseOne}
      {making && !atStore && form}
      <div data-tour="orders-list">
        <SearchBox id="search-orders" label="Order number, name or phone" search={search} fetching={fetching} count={list.data ? items.length : undefined} more={list.hasNextPage} />
        {showing}
        {list.isPending && list.fetchStatus !== 'idle' && <p className="loading">Loading</p>}
        <Problem error={list.error ?? board.error} />
        {list.data && (
          <SearchResults fetching={fetching}>
            {items.length === 0 ? (
              search.term ? <NoResults term={search.term} onClear={search.clear} noun="orders" /> : <p className="empty-state">No orders here. Take one with New order.</p>
            ) : (
              <ul style={{ listStyle: 'none', padding: 0 }}>
                {items.map((o) => <OrderCard key={o.id} order={o} branchName={all ? nameOf(o.branch_id) : undefined} />)}
              </ul>
            )}
          </SearchResults>
        )}
        {more}
      </div>
      <p className="rt-row" data-tour="orders-links">{links}</p>
    </Gate>
  );
  return <Delivering.Provider value={delivering}>{page}</Delivering.Provider>;
}

export const Route = createLazyRoute('/staff/retail/orders')({ component: OrdersPage });
