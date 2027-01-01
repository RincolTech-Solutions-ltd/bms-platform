import { useOnTime } from '../../../app/ui/useOnTime';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLazyRoute, getRouteApi, useNavigate } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { BusyButton } from '../../../app/ui/BusyButton';
import { AddItemBelow } from '../../../app/ui/ItemCombobox';
import { retail, type GoodsReceiptRequest, type Product, type PurchaseOrder } from '../../../api/retail';
import { useCrumbLabel } from '../../../components/breadcrumbs';
import { SkeletonList } from '../../../components/states';
import { useOptionalStaff, useStaff } from '../context';
import { mayForget } from '../../../offline/keep-entry';
import { ClearForm, SentEarlier, UnsureEntry } from './clear-form';
import { CheckDay } from './cash-ui';
import { newIdempotencyKey, useDayDraft } from './idempotency';
import { UNITS, canUse, capabilityOn, forForm } from './permissions';
import {
  blankReceipt, blindLineFor, buildReceiptRequest, isReceived, NONE_ARRIVED, overOrdered, receiptProblem, receiveFactor, receiveFormFor, receiveLineFlaw, receiveTotal,
  sizeDiffers, withReceiveUnit, type ReceiveForm, type ReceiveLineForm,
} from './purchasing-state';
import { Field, FieldsNeededNote } from '../../../app/ui/Field';
import { ActionBar, ActionWords } from '../../../app/ui/ActionBar';
import { DateField } from '../../../app/ui/DateField';
import { useSavePress } from '../../../app/ui/save-press';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { howManyInEach, useFromNowOn } from '../../../app/glossary';
import { useOrderBranches } from './purchase-order-form';
import { BranchField, SupplierField, useSuppliers, type SupplierOption } from './purchasing-ui';
import { showQty } from './maths';
import { Gate, Problem, ProductPicker, buttonAmount, money, useIsPhone } from './ui';
import { ScanBar } from './scan';
import { PACK_UNUSABLE, plusOne } from './barcode-state';
import { hasOwnPrice, mayKeepSize, OWN_PRICE_KEEPS_SIZE, quantityIn, unitWord } from './units-state';
import { Hint } from '../../../app/ui/Hint';
import { Amounts } from '../../../components/Amounts';
import { useNavigateHere } from '../../../app/ui/still-here';

// Goods received (the purchasing capability, ADR-033, issue #198): what arrived from a supplier, against an order or with none (a
// "blind" receipt, which needs the supplier). Saving puts the goods into stock at the cost typed and, when a new selling price
// is typed, sets the item's price. The form starts with what is still to come on the order and its cost; the person changes
// what really arrived. Over-receiving is allowed only up to the allowance the business set, and the server says when it is too much.

function LineCard({ line, index, order, onChange, onRemove, said, onLeave, wanted }: {
  line: ReceiveLineForm;
  /** What is wrong with the line is said: a box of it was left, or Save was pressed (issue #1407). */
  said: boolean;
  onLeave: () => void;
  /** No line has a quantity yet: Save goes to this first one. `said`: Save was pressed, so it says so. */
  wanted?: { said: boolean };
  index: number;
  order?: PurchaseOrder;
  onChange: (line: ReceiveLineForm) => void;
  onRemove?: () => void;
}) {
  const flaw = receiveLineFlaw(line);
  const words = flaw && said ? flaw.words : wanted?.said ? NONE_ARRIVED : null;
  // Wrong from the start for the first press of Save, marked for the person only once it is said.
  const box = (name: NonNullable<typeof flaw>['box']) => ({
    onBlur: onLeave,
    'aria-invalid': words !== null && (flaw?.box ?? 'qty') === name,
    'aria-describedby': words !== null && (flaw?.box ?? 'qty') === name ? `rc-flaw-${index}` : undefined,
    'data-needed': flaw?.box === name || (wanted !== undefined && name === 'qty') || undefined,
  });
  const more = overOrdered(line, order);
  // A new selling price applies in every shop: offered only to someone who may change prices (ADR-055).
  // Outside the staff layout (a test of the line alone) the server is the only judge, so the field shows.
  const staff = useOptionalStaff();
  const canPrice = !staff || (staff.me.permissions ?? []).includes('retail.price.edit');
  // D23 (#554): changing how many usually come in a pack changes the item, so it is offered only to someone who manages items.
  const canManageItems = !staff || (staff.me.permissions ?? []).includes('retail.catalogue.manage');
  const canChangePrices = !staff || (staff.me.permissions ?? []).includes('retail.price.edit');
  const pack = line.packs.find((k) => k.unit_id === line.unitId) ?? (line.packHasOwnPrice ? { has_own_price: true } : undefined);
  const keeps = mayKeepSize(pack, canManageItems, canChangePrices);
  const factor = receiveFactor(line);
  const differs = sizeDiffers(line);
  return (
    <li className="rt-card" data-testid={`receive-line-${index}`}>
      <p><strong>{line.description}</strong> ({line.code})</p>
      {line.orderedText !== undefined && (
        <p className="hint">Ordered {line.orderedText} {line.unitLabel}{line.stillToCome ? `, still to come ${line.stillToCome}` : ''}.</p>
      )}
      {line.packs.length > 0 && (
        <>
          <label htmlFor={`rc-unit-${index}`}>Received by</label>
          {/* empty: drawn only when the item has packs; its own unit is always there. */}
          <select id={`rc-unit-${index}`} value={line.unitId ?? ''} onChange={(e) => onChange(withReceiveUnit(line, e.target.value))}>
            <option value="">{unitWord(line.baseUnit)}</option>
            {line.packs.map((k) => <option key={k.unit_id} value={k.unit_id}>{unitWord(k.unit)} ({quantityIn(k.factor ?? '', line.baseUnit)})</option>)}
          </select>
        </>
      )}
      {line.unitId && (
        <div data-testid={`receive-size-${index}`}>
          <Field id={`rc-size-${index}`} required showError={said} data-needed={factor === null || undefined} inputMode="decimal" label={howManyInEach(line.baseUnit, line.unitLabel)}
            hint={`${line.orderLineId ? 'Ordered at' : 'Usually'} ${showQty(line.usualSize ?? '')}. Change it when this delivery's ${line.unitLabel} held a different number.`}
            error={factor === null ? 'Enter 1 or more, with at most three decimals.' : null}
            value={line.packSize ?? showQty(line.usualSize ?? '')} onChange={(e) => onChange({ ...line, packSize: e.target.value })} />
          {differs && canManageItems && !keeps && <p className="hint">{OWN_PRICE_KEEPS_SIZE}</p>}
          {differs && keeps && (
            <label>
              <input type="checkbox" checked={line.fromNowOn === true} onChange={(e) => onChange({ ...line, fromNowOn: e.target.checked })} />
              <span>{useFromNowOn(showQty(factor ?? ''))}</span>
            </label>
          )}
          {differs && (
            <p className="hint" data-testid={`receive-size-note-${index}`}>
              {line.fromNowOn && keeps
                ? `Every ${line.unitLabel} bought or sold after this one counts as ${showQty(factor ?? '')}.`
                : `Only this delivery counts as ${showQty(factor ?? '')} in each ${line.unitLabel}.`}
            </p>
          )}
        </div>
      )}
      <div className="rt-row">
        <div>
          <label htmlFor={`rc-qty-${index}`}>Received of {line.description} ({line.unitLabel})</label>
          <input id={`rc-qty-${index}`} inputMode="decimal" value={line.qty} placeholder="0" onChange={(e) => onChange({ ...line, qty: e.target.value })} {...box('qty')} />
        </div>
        <div>
          <label htmlFor={`rc-cost-${index}`}>Cost of one {line.unitLabel} of {line.description}</label>
          <MoneyAmountInput id={`rc-cost-${index}`} value={line.cost} onChange={(v) => onChange({ ...line, cost: v })} {...box('cost')} />
        </div>
      </div>
      {canPrice && (
        <>
          <label htmlFor={`rc-sell-${index}`}>New selling price of {line.description}, per {line.baseUnit} (optional)</label>
          <MoneyAmountInput id={`rc-sell-${index}`} value={line.sell} placeholder="Leave blank to keep the price" onChange={(v) => onChange({ ...line, sell: v })} {...box('sell')} />
        </>
      )}
      {more && <p role="note" className="alert alert-warning">This is more than was ordered. It is allowed only up to the amount the business has set; if it is too much, the server will say so.</p>}
      {words && <p id={`rc-flaw-${index}`} role="alert" className="rt-flag">{words}</p>}
      {isReceived(line) && flaw === null && <p data-testid={`receive-line-total-${index}`}>Worth <strong><Amounts>{money(receiveTotal([line]))}</Amounts></strong></p>}
      {onRemove && <button type="button" className="btn-ghost" onClick={onRemove} aria-label={`Remove ${line.description}`}>Remove</button>}
    </li>
  );
}

/** The item picker of goods received without an order, which the Add an item button under its lines opens too (issue #1048). */
const RECEIVE_PICKER = 'receive-search';

/** The whole form, controlled by the page so a draft survives a reload. `blind` means no order: the supplier is asked for, and items are picked. */
export function ReceiveFormView({ form, askDay = false, blind, order, suppliers, branches, picker, busy, error, onChange, onSubmit }: {
  form: ReceiveForm;
  blind: boolean;
  order?: PurchaseOrder;
  suppliers: SupplierOption[];
  branches: { id?: string; name?: string; code?: string }[];
  picker?: ReactNode;
  busy?: boolean;
  error?: unknown;
  /** The form asks to look at its day (`useDayDraft`). */
  askDay?: boolean;
  onChange: (form: ReceiveForm) => void;
  onSubmit: () => void;
}) {
  const problem = receiptProblem(form, blind);
  const phone = useIsPhone();
  // Issue #1407: what is wrong is said once its box was left or Save was pressed; the first press of Save goes to the first wrong box.
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [pressed, setPressed] = useState(false);
  const press = useSavePress(() => setPressed(true));
  const leave = (line: string) => press.leave(() => setLeft((was) => (was.has(line) ? was : new Set(was).add(line))));
  const none = !form.lines.some(isReceived);
  const setLine = (i: number, line: ReceiveLineForm) => onChange({ ...form, lines: form.lines.map((l, n) => (n === i ? line : l)) });
  const about = (
    <>
      <DateField id="receive-date" label="Received on" value={form.receivedOn} onChange={(receivedOn) => onChange({ ...form, receivedOn })} />
      {askDay && <CheckDay day={form.receivedOn} />}
      <label htmlFor="receive-ref">Supplier&apos;s delivery note number (optional)</label>
      <input id="receive-ref" value={form.deliveryRef} maxLength={60} onChange={(e) => onChange({ ...form, deliveryRef: e.target.value })} />
    </>
  );
  const rest = (
    <>
      <label htmlFor="receive-note">Note (optional)</label>
      <input id="receive-note" value={form.note} maxLength={300} onChange={(e) => onChange({ ...form, note: e.target.value })} />
      <div data-tour="receive-hold">
        <label>
          <input type="checkbox" checked={form.hold === true} onChange={(e) => onChange({ ...form, hold: e.target.checked })} />
          <span>Hold until the landed cost is in</span>
        </label>
        <Hint full>Tick this when freight or duty is still to come. The delivery shows as held, not costed, until you add the landed cost or release the hold.</Hint>
      </div>
    </>
  );
  // On a phone the items come right after who and where, and the day (today already), the delivery note and the hold after them.
  const later = phone && blind;
  return (
    <form className="stack form-flow" {...press.form} onSubmit={(e) => { e.preventDefault(); if (!problem && !busy) onSubmit(); }} data-tour="receive-form">
      {(blind || form.lines.some((l) => l.unitId)) && <FieldsNeededNote />}
      <div className="stack" data-tour="receive-who">
        {blind ? (
          <SupplierField id="receive-supplier" required value={form.supplierId} suppliers={suppliers} onChange={(supplierId) => onChange({ ...form, supplierId })} />
        ) : (
          <p><strong>Supplier:</strong> {order?.supplier_name}</p>
        )}
        <BranchField id="receive-branch" required label="The goods go into" value={form.branchId} branches={branches} onChange={(branchId) => onChange({ ...form, branchId })} />
        {!later && about}
      </div>
      {!later && rest}
      {picker && <div data-tour="receive-items">{picker}</div>}
      <h2>What arrived</h2>
      {form.lines.length === 0 && <p className="empty-state" tabIndex={-1} data-needed={blind || undefined}>{blind ? 'No items yet. Type an item above and tap it in the list, or scan it.' : 'Everything on this order has arrived.'}</p>}
      <ul style={{ listStyle: 'none', padding: 0 }} data-tour="receive-lines">
        {form.lines.map((l, i) => (
          <LineCard key={l.key} line={l} index={i} order={order} onChange={(line) => setLine(i, line)} onRemove={blind ? () => onChange({ ...form, lines: form.lines.filter((_, n) => n !== i) }) : undefined}
            said={pressed || left.has(l.key)} onLeave={() => leave(l.key)} wanted={none && i === 0 ? { said: pressed } : undefined} />
        ))}
      </ul>
      {/* Issue #1048: goods with no order take the next item right here, from the picker above. */}
      {blind && picker && <AddItemBelow picker={RECEIVE_PICKER} lines={form.lines.map((l) => l.key)} focus={(i) => `rc-qty-${i}`} />}
      {later && about}
      {later && rest}
      <p className="rt-total" aria-live="polite" data-testid="receive-total">Worth <Amounts>{money(receiveTotal(form.lines))}</Amounts></p>
      {problem && (pressed || left.size > 0) && <p role="alert" className="rt-flag">{problem}</p>}
      <Problem error={error} />
      <ActionBar>
        <BusyButton busy={busy ?? false} type="submit" className="rt-primary" notReady={problem !== null} data-tour="receive-save"><ActionWords amount={buttonAmount(receiveTotal(form.lines))}>Save goods received</ActionWords></BusyButton>
      </ActionBar>
    </form>
  );
}

/** Issue #624: the receipt saved, and the lines whose "use from now on" was left out, said before opening the receipt. */
type SizesKept = { receiptId: string; notes: string[] };

/** `filled`: puts what the form filled in by itself into the draft as it is sent, and answers how to take it out after a clear refusal. */
function useSaveReceipt(key: string, { sending, dayNow }: { sending: () => void; dayNow: () => string }, finish: () => void, build: () => GoodsReceiptRequest, setKept: (kept: SizesKept) => void, what: string, filled?: () => () => void) {
  const queryClient = useQueryClient();
  const navigate = useNavigateHere();
  return useOnTime(useMutation({
    onMutate: () => {
      sending();
      return filled?.();
    },
    onError: (error, _sent, takeOut) => { if (mayForget(error, key)) takeOut?.(); },
    mutationFn: () => retail.createGoodsReceipt(build(), key),
    onSuccess: (receipt) => {
      finish();
      void queryClient.invalidateQueries({ queryKey: ['retail'] });
      const notes = (receipt.lines ?? []).flatMap((l) => (l.size_kept && l.size_kept_note ? [`${l.description}: ${l.size_kept_note}`] : []));
      if (notes.length > 0) setKept({ receiptId: receipt.id ?? '', notes });
      else void navigate({ to: '/staff/retail/goods-received/$receiptId', params: { receiptId: receipt.id ?? '' } });
    },
    // A receipt with sizes kept opens the Goods received saved note instead, which says it.
    meta: { success: (r: Awaited<ReturnType<typeof retail.createGoodsReceipt>>) => ((r?.lines ?? []).some((l) => l.size_kept && l.size_kept_note) ? null : r?.receipt_no ? `Goods received ${r.receipt_no} saved` : 'Goods received saved'), what, key },
  }), { dayNow, what });
}

/** Issue #624: goods received are saved, but a pack with its own price kept its usual size; said before moving on. */
export function SizesKeptNote({ kept }: { kept: SizesKept }) {
  const navigate = useNavigate();
  return (
    <section aria-label="Goods received saved" data-testid="sizes-kept">
      <h2>Goods received saved</h2>
      {kept.notes.map((n) => <p key={n} role="note" className="alert alert-info">{n}</p>)}
      <button type="button" className="rt-primary" onClick={() => void navigate({ to: '/staff/retail/goods-received/$receiptId', params: { receiptId: kept.receiptId } })}>
        Open the goods received
      </button>
    </section>
  );
}

const orderRoute = getRouteApi('/staff/retail/purchase-orders/$orderId/receive');

/** Receive goods against a sent order: one line for each order line that still has something to come. */
export function ReceiveAgainstOrderPage() {
  const { orderId } = orderRoute.useParams();
  const { me } = useStaff();
  const { branches, defaultBranch } = useOrderBranches();
  const allowed = canUse(me, 'goodsReceived');
  const order = useQuery({ queryKey: ['retail', 'purchase-order', orderId], queryFn: () => retail.getPurchaseOrder(orderId), enabled: allowed });
  useCrumbLabel(order.data?.order_no ? `Receive ${order.data.order_no}` : undefined);
  const { key, draft, finish, discard, sending, putBack, filled, keep, dayNow, askDay } = useDayDraft<'receivedOn', ReceiveForm>(`goods-received:${me.user_id ?? ''}:${orderId}`, 'receivedOn', blankReceipt(defaultBranch));
  // Until something is edited the form is the order's own: what is still to come, at the cost ordered. The first edit keeps the whole form.
  const base = filled(draft.lines.length === 0 && order.data ? { ...receiveFormFor(order.data, defaultBranch), ...(draft.branchId ? { branchId: draft.branchId } : {}) } : draft);
  // Issue #624: the order's lines carry no packs, so the items' packs are read to know which has its own selling price.
  const unitsOn = capabilityOn(me, 'retail', UNITS);
  const productIds = [...new Set((order.data?.lines ?? []).flatMap((l) => (l.unit_id && l.product_id ? [l.product_id] : [])))];
  const packs = useQueries({ queries: productIds.map((id) => ({ queryKey: ['retail', 'packs', id], queryFn: () => retail.listPacks(id), enabled: allowed && unitsOn })) });
  const priced = new Set(packs.flatMap((q) => (q.data ?? []).filter((k) => hasOwnPrice(k)).map((k) => `${k.product_id}:${k.unit_id}`)));
  const form = priced.size === 0 ? base : { ...base, lines: base.lines.map((l) => (priced.has(`${l.productId}:${l.unitId}`) ? { ...l, packHasOwnPrice: true } : l)) };
  const [kept, setKept] = useState<SizesKept | null>(null);
  const save = useSaveReceipt(key, { sending, dayNow }, finish, () => buildReceiptRequest(form, orderId), setKept, `What was received on ${order.data?.order_no ? `order ${order.data.order_no}` : 'the order'}`, () => {
    // Kept as it is sent: what is still to come may be less when it is sent again, and one key is one entry (issue #1576).
    keep(form);
    return () => putBack(() => draft);
  });
  const open = order.data?.status === 'sent' || order.data?.status === 'partly_received';
  // A delivery that was sent from here may be the one that completed the order: the form stays, to send it again and to start a new one.
  const checking = draft.lines.length > 0 && !mayForget(save.error, key);
  return (
    <Gate screen="goodsReceived" title={order.data?.order_no ? `Receive goods for ${order.data.order_no}` : 'Receive goods'}>
      {order.isPending && <SkeletonList label="Loading the order" />}
      <Problem error={order.error} />
      {order.data && !open && !checking && <p className="empty-state">Goods can be received only against an order that has been sent and is not yet complete.</p>}
      {order.data && !open && checking && <p role="status" className="alert alert-info">This order takes no more goods. The delivery below may already be in it.</p>}
      {kept && <SizesKeptNote kept={kept} />}
      {order.data && (open || checking) && !kept && (
        <>
          <SentEarlier formKey={key} />
          <ReceiveFormView form={form} askDay={askDay} blind={false} order={order.data} suppliers={[]} branches={branches} busy={save.isPending} error={save.error} onChange={keep} onSubmit={() => save.mutate()} />
          <UnsureEntry save={save} formKey={key} onClear={() => { discard(); save.reset(); }} />
        </>
      )}
    </Gate>
  );
}

/** Receive goods with no order: the supplier, then the items, how many and at what cost. */
export function ReceiveBlindPage() {
  const { me } = useStaff();
  const phone = useIsPhone();
  const help = <Hint>Use this when goods arrive with no purchase order. Choose the supplier, add what arrived and what it cost.</Hint>;
  const { branches, defaultBranch } = useOrderBranches();
  const unitsOn = capabilityOn(me, 'retail', UNITS);
  const { key, draft, setDraft, finish, discard, sending, filled, keep, dayNow, askDay } = useDayDraft<'receivedOn', ReceiveForm>(`goods-received:${me.user_id ?? ''}:blind`, 'receivedOn', blankReceipt(defaultBranch));
  const suppliers = useSuppliers(draft.supplierId);
  const [kept, setKept] = useState<SizesKept | null>(null);
  const save = useSaveReceipt(key, { sending, dayNow }, finish, () => buildReceiptRequest(filled(draft)), setKept, `What was received from ${suppliers.find((s) => s.id === draft.supplierId)?.name ?? 'the supplier'}`);
  // A scan (issue #345): the item arrives at 1, or one more on its line in the pack the barcode is on.
  const scanAdd = (p: Product, unitId?: string) => {
    const fresh = blindLineFor(forForm(p, me), unitsOn, newIdempotencyKey());
    const unit = fresh.packs.some((k) => k.unit_id === unitId) ? unitId : undefined;
    // A pack this form cannot use is refused, never received as one piece.
    if (unitId && !unit) return PACK_UNUSABLE;
    setDraft((d) => {
      const at = d.lines.findIndex((l) => l.productId === p.id && !l.orderLineId && (l.unitId ?? '') === (unit ?? ''));
      return at < 0
        ? { ...d, lines: [...d.lines, { ...(unit ? withReceiveUnit(fresh, unit) : fresh), qty: '1' }] }
        : { ...d, lines: d.lines.map((l, i) => (i === at ? { ...l, qty: plusOne(l.qty) } : l)) };
    });
    return undefined;
  };
  const picker = (
    <>
      <ProductPicker id={RECEIVE_PICKER} scanBar="receive-scan" showStock={false} onAdd={(p: Product) => setDraft((d) => ({ ...d, lines: [...d.lines, blindLineFor(forForm(p, me), unitsOn, newIdempotencyKey())] }))} />
      <ScanBar id="receive-scan" inSearch onFound={scanAdd} />
    </>
  );
  return (
    <Gate screen="goodsReceived" title="Receive goods without an order">
      <SentEarlier formKey={key} />
      {!phone && help}
      {kept ? <SizesKeptNote kept={kept} /> : <ReceiveFormView form={filled(draft)} askDay={askDay} blind suppliers={suppliers} branches={branches} picker={picker} busy={save.isPending} error={save.error} onChange={keep} onSubmit={() => save.mutate()} />}
      {!kept && draft.lines.length > 0 && <ClearForm className="btn-ghost" save={save} formKey={key} onClear={() => { discard(); save.reset(); }} />}
      {phone && help}
    </Gate>
  );
}

export const OrderReceiveRoute = createLazyRoute('/staff/retail/purchase-orders/$orderId/receive')({ component: ReceiveAgainstOrderPage });
export const BlindRoute = createLazyRoute('/staff/retail/goods-received/new')({ component: ReceiveBlindPage });

