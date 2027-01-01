import type { Product } from '../../../api/retail';
import type { DeliverRequest, ItemsRequest, Order, OrderRequest, OrderSource, OrderStatus } from '../../../api/retail-orders';
import { milliOf, parseQty, qtyString, showQty } from './maths';
import { hasNoPrice, isOverride } from './price-state';
import { defaultPrice, lineFigures, lineHint, newLine, withUnit, type DraftLine, type Pricing } from './sale-state';
import { chosenPack, factorMilli, sellingPacks, unitWord } from './units-state';

// The rules of the customer order screens (issue #385, ADR-052), kept apart from the markup so they are tested on their own.
// An order is copied from a chat in seconds: the phone first (it finds the customer and their last place and fee), then the
// items, then the place and the fee. Stock is kept aside when the order is saved; the money is taken on delivery.

export const SOURCES: { value: OrderSource; label: string }[] = [
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'instagram', label: 'Instagram' },
  { value: 'facebook', label: 'Facebook' },
  { value: 'phone', label: 'Phone call' },
  { value: 'walk_in', label: 'Walk-in' },
  { value: 'other', label: 'Other' },
];

/** The words for a balance some of which open orders keep aside: what is free to sell and what is kept; null when nothing is kept. */
export function keptWords(qty: string | undefined, reserved: string | undefined): string | null {
  if (!reserved || milliOf(reserved) === 0) return null;
  const free = Math.max(0, milliOf(qty ?? '0') - milliOf(reserved));
  return `${showQty(qtyString(free))} free, ${showQty(reserved)} kept for orders`;
}

export const sourceLabel = (s: string | undefined): string => SOURCES.find((x) => x.value === s)?.label ?? 'Other';

/** The words and the colour of where an order stands. */
export function stepOf(status: string | undefined): { label: string; tone: 'info' | 'warning' | 'success' | 'danger' } {
  switch (status as OrderStatus) {
    case 'packed': return { label: 'Packed', tone: 'warning' };
    case 'out_for_delivery': return { label: 'Out for delivery', tone: 'warning' };
    case 'delivered': return { label: 'Delivered', tone: 'success' };
    case 'cancelled': return { label: 'Cancelled', tone: 'danger' };
    default: return { label: 'Ordered', tone: 'info' };
  }
}

export const isOpen = (o: Pick<Order, 'status'>): boolean => o.status === 'ordered' || o.status === 'packed' || o.status === 'out_for_delivery';

/** The next steps an open order offers, in the order a shop does them. */
export function nextSteps(o: Pick<Order, 'status'>): ('pack' | 'send' | 'deliver' | 'cancel')[] {
  if (o.status === 'ordered') return ['pack', 'send', 'deliver', 'cancel'];
  if (o.status === 'packed') return ['send', 'deliver', 'cancel'];
  if (o.status === 'out_for_delivery') return ['deliver', 'cancel'];
  return [];
}

/** The items of an order change only before it goes out (issue #393): while it is ordered or packed. */
export const itemsMayChange = (o: Pick<Order, 'status'>): boolean => o.status === 'ordered' || o.status === 'packed';

/**
 * The product of a line in a unit it is not sold in any more (issue #1654): the pack was switched off or made for buying only, or pack sizes
 * were turned off for the business. The unit of the order is put on it, marked as not for sale, so the line is still counted and named in it
 * and nobody can choose it for another line.
 */
function withOrderedUnit(product: Product, l: NonNullable<Order['lines']>[number]): Product {
  if (!l.unit_id || sellingPacks(product).some((k) => k.unit_id === l.unit_id)) return product;
  const was = product.packs?.find((k) => k.unit_id === l.unit_id);
  const qty = factorMilli(l.qty);
  const base = factorMilli(l.base_qty);
  const factor = qty && base ? qtyString(Number((base * 1000n) / qty)) : was?.factor;
  return { ...product, packs: [...(product.packs ?? []).filter((k) => k !== was), { ...was, unit_id: l.unit_id, unit: l.unit, factor, active: true, purpose: 'buy' }] };
}

/** The order's items as lines to change, each with its product (as read now) and the price agreed; null until every product is read. */
export function itemsDraft(o: Pick<Order, 'lines'>, products: Record<string, Product | undefined>): DraftLine[] | null {
  const lines: DraftLine[] = [];
  for (const l of o.lines ?? []) {
    const product = products[l.product_id ?? ''];
    if (!product) return null;
    lines.push({ product: withOrderedUnit(product, l), qty: l.qty ?? '1', price: String(l.unit_price_minor ?? 0), lineNo: l.line_no, ...(l.unit_id ? { unitId: l.unit_id } : {}) });
  }
  return lines;
}

/** What stops the new items being saved, in plain words, or null. */
export function itemsProblem(lines: DraftLine[]): string | null {
  if (lines.length === 0) return 'Keep at least one item. To take every item off, cancel the order.';
  if (lines.some((l) => lineFigures(l) === null)) return 'Check the quantity and price on each item.';
  if (lines.some((l) => (lineHint(l, false) ?? '').includes('does not convert exactly'))) return 'Fix the items marked above.';
  return null;
}

type OrderLines = Pick<Order, 'lines'>;

/** The line of the order a draft line came from. */
const cameFrom = (o: OrderLines, l: DraftLine) => (l.lineNo === undefined ? undefined : o.lines?.find((x) => x.line_no === l.lineNo));

/**
 * The same, while the draft line is still in the unit ordered, or undefined. By the number of the line, never by what it holds: a new line can
 * be of the same item, unit and quantity as an old one, and two old ones can be at different prices. The unit is the line's own, also when it
 * is not sold any more: read as the single unit, 2 rolls would be 2 metres (issue #1654).
 */
function agreedLine(o: OrderLines, l: DraftLine) {
  const was = cameFrom(o, l);
  return was && (was.unit_id ?? '') === (l.unitId ?? '') ? was : undefined;
}

/** An item from the picker: a new line in its base unit, unless a base unit line of it is there already (an item and unit is one line). */
export function addItem(lines: DraftLine[], p: Product): DraftLine[] {
  return lines.some((l) => l.product.id === p.id && !l.unitId) ? lines : [...lines, newLine(p)];
}

/** The line with no price typed: at the price agreed when it is as it was ordered, else at the item's own. */
export function withoutTyped(o: OrderLines, l: DraftLine): DraftLine {
  const price = atAgreedQty(o, l) ? agreedLine(o, l)?.unit_price_minor ?? 0 : defaultPrice(l.product, l.unitId);
  return { ...l, price: String(price), typed: false, reason: undefined };
}

/**
 * A new quantity on a line. An item already on the order whose quantity changes is priced again as on a new order, so a price
 * left at the one agreed shows today's price instead; back at the quantity agreed, it shows the price agreed again. A price typed stays.
 */
export function withItemsQty(o: OrderLines, l: DraftLine, qty: string): DraftLine {
  const agreed = agreedLine(o, l);
  if (!agreed || l.typed) return { ...l, qty };
  const untouched = l.price === String(agreed.unit_price_minor ?? 0) || l.price === String(defaultPrice(l.product, l.unitId));
  return untouched ? withoutTyped(o, { ...l, qty }) : { ...l, qty };
}

/** The line in another unit; back in the unit and at the quantity ordered it is at the price agreed again. */
export const withItemsUnit = (o: OrderLines, l: DraftLine, unitId: string): DraftLine => withoutTyped(o, withUnit(l, unitId));

/**
 * A line of an item or a unit not sold any more, put back as it was ordered; null when there is nothing to put back. Such a unit is not among
 * the units to choose, so without this only closing the form would bring it back.
 */
export function putBack(o: OrderLines, l: DraftLine): DraftLine | null {
  const was = cameFrom(o, l);
  if (!was || keptLine(o, l)) return null;
  const sold = l.product.active !== false && (!was.unit_id || sellingPacks(l.product).some((k) => k.unit_id === was.unit_id));
  return sold ? null : withoutTyped(o, { ...l, qty: was.qty ?? '1', unitId: was.unit_id });
}

/**
 * Whether a line of the order was left as it is, and so keeps the price agreed whatever a price list says now: the same unit and quantity, and
 * no other price typed.
 */
export function keptLine(o: Pick<Order, 'lines'>, l: DraftLine): boolean {
  return atAgreedQty(o, l) && (!l.typed || l.price === String(agreedLine(o, l)?.unit_price_minor ?? 0));
}

/** Whether a line of the order is in the unit and at the quantity ordered: with no price typed it is at the price agreed. */
export function atAgreedQty(o: Pick<Order, 'lines'>, l: DraftLine): boolean {
  const agreed = agreedLine(o, l);
  return agreed !== undefined && milliOf(agreed.qty ?? '0') === parseQty(l.qty);
}

/**
 * Why a line can only stay as it was ordered or come off, or null (issue #1654): the item is switched off, or not sold in that unit any more.
 * The server keeps such a line as agreed and refuses it at any other quantity or price, so its price is not asked for either.
 */
export function closedLine(o: Pick<Order, 'lines'>, l: DraftLine): string | null {
  if (keptLine(o, l)) return null;
  const name = l.product.description ?? 'This item';
  if (l.product.active === false) return shortNote(`${name} is switched off: put it back or take it off.`, 'This item is switched off: put it back or take it off.');
  if (!l.unitId || sellingPacks(l.product).some((k) => k.unit_id === l.unitId)) return null;
  const unit = chosenPack(l.product, l.unitId)?.unit;
  const notSold = (item: string, how: string) => `${item} is not sold ${how} any more: put it back or take it off.`;
  return shortNote(notSold(name, unit ? `by the ${unitWord(unit)}` : 'in that unit'), notSold('This item', 'in that unit'));
}

/** A note is at most 90 characters; an item with a long name is not named in it. */
const shortNote = (named: string, plain: string): string => (named.length <= 90 ? named : plain);

/**
 * The lines at the prices they are saved at, for a customer who may have a price list (issue #1654): the price agreed on a line left as it
 * is, the price typed, and on any other what the server says it takes.
 */
export function pricedItems(o: Pick<Order, 'lines'>, lines: DraftLine[], pricing: Pricing): DraftLine[] {
  return lines.map((l, i) => {
    if (keptLine(o, l)) return { ...l, price: String(agreedLine(o, l)?.unit_price_minor ?? 0) };
    const minor = pricing.resolved?.[i]?.unit_price_minor;
    return l.typed || minor === undefined ? l : { ...l, price: String(minor) };
  });
}

/** What stops lines whose prices the server gives, in plain words, or null; `kept`: the lines that need none. */
export function pricingProblem(lines: DraftLine[], pricing: Pricing | undefined, kept: (l: DraftLine) => boolean = () => false): string | null {
  if (!pricing || lines.every(kept)) return null;
  if (pricing.checking) return 'Checking the prices.';
  if (!pricing.resolved) return 'The prices could not be checked. Try again.';
  return lines.some((l, i) => !kept(l) && hasNoPrice(pricing.resolved?.[i])) ? 'A price list has no price for an item marked above.' : null;
}

/**
 * The new items for the server, each with the number of its line on the order, or 0 when it is new (issue #1657). A line left as it is (the
 * same unit and quantity at the price agreed) sends the price agreed, which the server keeps. Any other line is priced again exactly as on a
 * new order: it sends a price only when one was typed, and otherwise sends none, so the server prices it itself. A line at the quantity
 * agreed always sends its price, because without one the server keeps the price agreed.
 *
 * With `pricing` (price lists on and a customer, issue #1654) the price shown is the server's own. `unpriced`: the customer's list prices the
 * order and this person sees no price of it, so only a price they typed is one to send.
 */
export function buildItemsRequest(o: OrderLines, lines: DraftLine[], note: string, pricing?: Pricing, unpriced = false): ItemsRequest {
  return {
    lines: lines.map((l, i) => {
      const f = lineFigures(l);
      if (!f) throw new Error('invalid line');
      const sends = atAgreedQty(o, l) || typedPrice(l, i, f.priceMinor, pricing, unpriced);
      return {
        line_no: cameFrom(o, l)?.line_no ?? 0,
        product_id: l.product.id ?? '',
        qty: qtyString(f.qtyMilli),
        ...(l.unitId ? { unit_id: l.unitId } : {}),
        ...(sends ? { unit_price_minor: f.priceMinor } : {}),
        ...(sends && l.reason?.trim() ? { price_override_reason: l.reason.trim() } : {}),
      };
    }),
    ...(note.trim() ? { note: note.trim() } : {}),
  };
}

/** Whether the price of a line is one that was typed and not the one the server takes by itself; `unpriced` as in {@link buildItemsRequest}. */
function typedPrice(l: DraftLine, i: number, minor: number, pricing: Pricing | undefined, unpriced: boolean): boolean {
  if (pricing) return isOverride(l, pricing.resolved?.[i]);
  return unpriced ? l.typed === true : minor !== defaultPrice(l.product, l.unitId);
}

/**
 * The lines of a new order as kept in this tab. A price that is not the item's own was typed, also in a draft of the version that did not note
 * it, and a typed price stays when the customer is chosen (issue #1654).
 */
export const notedTyped = (lines: DraftLine[]): DraftLine[] =>
  lines.map((l) => (l.typed || l.price === String(defaultPrice(l.product, l.unitId)) ? l : { ...l, typed: true }));

export interface OrderDraft {
  branchId: string;
  source: OrderSource;
  phone: string;
  customerId: string;
  name: string;
  place: string;
  deliveryDate: string;
  fee: string;
  notes: string;
  lines: DraftLine[];
}

/** What the draft of an order keeps for a delivery day that the person took out. */
export const NO_DAY = 'none';

export const blankOrder = (branchId: string, today: string): OrderDraft => ({
  branchId, source: 'whatsapp', phone: '', customerId: '', name: '', place: '', deliveryDate: today, fee: '', notes: '', lines: [],
});

/**
 * The digits of a phone number, enough of them to look the customer up, with the plus that says a country code follows: the
 * server compares the whole number, so +254 and +256 with the same nine digits are two people (issue #441).
 */
export function lookupKey(phone: string): string | null {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 9) return null;
  return phone.trimStart().startsWith('+') ? `+${digits}` : digits;
}

/** A whole number of shillings typed in a box, or null; empty is zero. */
export function feeOf(text: string): number | null {
  const t = text.replace(/[\s,]/g, '');
  if (t === '') return 0;
  return /^\d{1,13}$/.test(t) ? Number(t) : null;
}

export function itemsTotal(lines: DraftLine[]): number {
  return lines.reduce((sum, l) => sum + (lineFigures(l)?.totalMinor ?? 0), 0);
}

/** What stops the order being saved, in plain words, or null. */
export function orderProblem(d: OrderDraft, today: string): string | null {
  if (d.customerId === '' && d.name.trim() === '') return 'Type the name of the customer, or pick them from the list.';
  if (d.lines.length === 0) return 'Add at least one item.';
  if (d.lines.some((l) => lineFigures(l) === null)) return 'Check the quantity and price on each item.';
  if (d.lines.some((l) => (lineHint(l, false) ?? '').includes('does not convert exactly'))) return 'Fix the items marked above.';
  if (feeOf(d.fee) === null) return 'The delivery fee is a whole number of shillings.';
  if (d.deliveryDate !== '' && d.deliveryDate < today) return 'The delivery day cannot be before today.';
  return null;
}

/** `pricing`: price lists on and a customer from the list (issue #1654), so the prices shown are the server's own and only a typed one is sent; `unpriced` as in {@link buildItemsRequest}. */
export function buildOrderRequest(d: OrderDraft, pricing?: Pricing, unpriced = false): OrderRequest {
  const fee = feeOf(d.fee) ?? 0;
  return {
    branch_id: d.branchId,
    source: d.source,
    ...(d.customerId ? { customer_id: d.customerId } : {}),
    ...(d.name.trim() ? { customer_name: d.name.trim() } : {}),
    ...(d.phone.trim() ? { customer_phone: d.phone.trim() } : {}),
    ...(d.place.trim() ? { delivery_place: d.place.trim() } : {}),
    ...(d.deliveryDate ? { delivery_date: d.deliveryDate } : {}),
    delivery_fee_minor: fee,
    ...(d.notes.trim() ? { notes: d.notes.trim() } : {}),
    lines: d.lines.map((l, i) => {
      const f = lineFigures(l);
      if (!f) throw new Error('invalid line');
      const pack = chosenPack(l.product, l.unitId);
      const changed = typedPrice(l, i, f.priceMinor, pricing, unpriced);
      return {
        product_id: l.product.id ?? '',
        qty: qtyString(f.qtyMilli),
        ...(pack ? { unit_id: pack.unit_id } : {}),
        ...(changed ? { unit_price_minor: f.priceMinor } : {}),
        ...(changed && l.reason?.trim() ? { price_override_reason: l.reason.trim() } : {}),
      };
    }),
  };
}

export type PayChoice = 'cash' | 'mobile_money' | 'bank' | 'part' | 'credit' | 'account';

export const PAY_CHOICES: { value: PayChoice; label: string; short: string }[] = [
  { value: 'cash', label: 'Cash, all of it', short: 'Cash' },
  { value: 'mobile_money', label: 'Mobile money, all of it', short: 'Mobile money' },
  { value: 'bank', label: 'Bank, all of it', short: 'Bank' },
  { value: 'part', label: 'Part now, the rest later', short: 'Part now' },
  { value: 'credit', label: 'All later (credit), fee paid now', short: 'Credit' },
  { value: 'account', label: 'On account, delivery fee too', short: 'On account' },
];

/** The payment choices an order offers: the account, fee included, only for a credit buyer on the list. */
export const payChoicesFor = (o: Pick<Order, 'customer_id' | 'delivery_fee_minor'>) =>
  PAY_CHOICES.filter((c) => c.value !== 'account' || (o.customer_id !== undefined && (o.delivery_fee_minor ?? 0) > 0));

export interface DeliverForm {
  choice: PayChoice;
  paidNow: string;
  paidNowMethod: 'cash' | 'mobile_money' | 'bank';
  dueDate: string;
  note: string;
}

export const blankDeliver = (): DeliverForm => ({ choice: 'cash', paidNow: '', paidNowMethod: 'cash', dueDate: '', note: '' });

/** What is paid at the door and what is left on credit, for the figures the form shows. */
export function deliverFigures(o: Pick<Order, 'items_total_minor' | 'delivery_fee_minor'>, f: DeliverForm): { now: number; later: number } | null {
  const total = (o.items_total_minor ?? 0) + (o.delivery_fee_minor ?? 0);
  if (f.choice === 'cash' || f.choice === 'mobile_money' || f.choice === 'bank') return { now: total, later: 0 };
  const now = f.choice === 'credit' ? (o.delivery_fee_minor ?? 0) : f.choice === 'account' ? (feeOf(f.paidNow) ?? null) : feeOf(f.paidNow);
  if (now === null) return null;
  return { now, later: total - now };
}

/** What stops the delivery being saved, in plain words, or null. The fee is always paid at the door. */
export function deliverProblem(o: Pick<Order, 'items_total_minor' | 'delivery_fee_minor'>, f: DeliverForm): string | null {
  const fig = deliverFigures(o, f);
  if (!fig) return 'Type the amount paid now in whole shillings.';
  const fee = o.delivery_fee_minor ?? 0;
  if (f.choice === 'part') {
    if (fig.now <= 0) return 'Type the amount paid now.';
    if (fig.now < fee) return 'The delivery fee is paid when the goods arrive, so take at least the fee now.';
    if (fig.later <= 0) return 'That is everything, so choose Cash, Mobile money or Bank.';
  }
  if (f.choice === 'account' && fig.now > (o.items_total_minor ?? 0)) return 'With the fee on the account, the money taken now cannot be more than the items.';
  return null;
}

export function buildDeliverRequest(o: Pick<Order, 'delivery_fee_minor'>, f: DeliverForm): DeliverRequest {
  const extra = { ...(f.note.trim() ? { note: f.note.trim() } : {}) };
  if (f.choice === 'cash' || f.choice === 'mobile_money' || f.choice === 'bank') return { payment_method: f.choice, ...extra };
  const now = f.choice === 'credit' ? (o.delivery_fee_minor ?? 0) : (feeOf(f.paidNow) ?? 0);
  return {
    payment_method: 'credit',
    ...(f.choice === 'account' ? { fee_on_account: true } : {}),
    ...(now > 0 ? { paid_now_minor: now, paid_now_method: f.paidNowMethod } : {}),
    ...(f.dueDate ? { due_date: f.dueDate } : {}),
    ...extra,
  };
}
