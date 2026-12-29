import { RETAIL_CURRENCY, type NewPriceListItem, type Pack, type PriceList, type PriceListItem, type Product } from '../../../api/retail';
import { daysBefore } from '../../../api/business-day';
import { nameKey } from './add-many-state';
import { formatMinor, parseMinor } from '../../../components/money';
import { milliOf, parseCount, qtyString } from './maths';
import { chosenPack, factorMilli, packPriceFromPiece, packWalkInPrice, quantityIn, sellingPacks, timesWords, unitWord } from './units-state';

// The price list editor's pure rules (ADR-033, issue #195): what a new price needs before it is sent, the units an
// item may be priced in, and the early warning when a price is not above cost. The server is the authority and
// refuses the same cases (422 validation, 409 price_item_overlap); this only saves a round trip. Prices are integer
// minor units per the chosen unit and no floating point is used.

/** The new-price form as typed. */
export interface ItemForm {
  product?: Product;
  /** The unit the price is for: the item's base unit or one of its active packs. */
  unitId: string;
  /** The quantity break in that unit; empty or 0 means from any quantity. */
  minQty: string;
  price: string;
  validFrom: string;
  /** The last day it applies; empty means open ended. */
  validTo: string;
}

export const emptyItemForm = (today: string): ItemForm => ({ unitId: '', minQty: '', price: '', validFrom: today, validTo: '' });

/** The units an item can be priced in: its base unit, then its active packs (the units capability). `name` is the unit alone. */
export function unitChoices(product: Product): { id: string; label: string; name: string; base: boolean }[] {
  const base = { id: product.unit_id ?? '', label: product.unit ?? 'unit', name: product.unit ?? 'unit', base: true };
  return [base, ...sellingPacks(product).map((k) => ({ id: k.unit_id ?? '', label: `${k.unit} (${quantityIn(k.factor ?? '', product.unit ?? '')})`, name: k.unit ?? 'unit', base: false }))];
}

/** Issue #1610: the unit the price is for, as its fields say it: "Price for one roll". */
export function pricedUnit(form: ItemForm): string {
  const units = form.product ? unitChoices(form.product) : [];
  return unitWord((units.find((u) => u.id === form.unitId) ?? units[0])?.name ?? 'unit').toLowerCase();
}

/** The form after choosing an item: its base unit is chosen first. */
export const withProduct = (form: ItemForm, product: Product): ItemForm => ({ ...form, product, unitId: product.unit_id ?? '' });

/** What stops the price being saved, in plain words, or null when it can be sent. */
export function itemProblem(form: ItemForm, today: string): string | null {
  if (!form.product) return 'Choose an item.';
  if (!form.unitId) return 'Choose the unit the price is for.';
  if (parseMinor(form.price, RETAIL_CURRENCY) === null) return 'Enter the price as a number.';
  if (form.minQty.trim() !== '' && parseCount(form.minQty) === null) return 'The quantity must be a number with at most three decimals.';
  if (form.validFrom === '') return 'Enter the first day the price applies.';
  if (form.validFrom < today) return 'A price cannot start in the past. A sale already made keeps its price.';
  if (form.validTo !== '' && form.validTo < form.validFrom) return 'The last day cannot be before the first day.';
  return null;
}

/** The request for a valid form; call only when itemProblem is null. */
export function buildItemRequest(form: ItemForm): NewPriceListItem {
  const min = form.minQty.trim() === '' ? 0 : (parseCount(form.minQty) ?? 0);
  return {
    product_id: form.product?.id ?? '',
    unit_id: form.unitId,
    min_qty: qtyString(min),
    price_minor: parseMinor(form.price, RETAIL_CURRENCY) ?? 0,
    valid_from: form.validFrom,
    ...(form.validTo !== '' ? { valid_to: form.validTo } : {}),
  };
}

/**
 * True when the price is not above the item's cost for that unit (a pack costs its factor times the base cost, rounded
 * half up once). Null when the cost is not in hand; asked for a reader of
 * profit only, since a person who sees buying prices alone types no price (ADR-247).
 */
export function belowCostHint(form: ItemForm): boolean | null {
  const cost = form.product?.cost_minor;
  const price = parseMinor(form.price, RETAIL_CURRENCY);
  if (cost === undefined || price === null || !form.product) return null;
  if (form.unitId === form.product.unit_id) return price <= cost;
  const pack = sellingPacks(form.product).find((k) => k.unit_id === form.unitId);
  const f = pack ? factorMilli(pack.factor) : null;
  if (f === null || f === undefined) return null;
  return price <= Number((BigInt(cost) * f + 500n) / 1000n);
}

/** "From any quantity" for no break, else "From 10". */
export const fromQty = (minQty: string | undefined): string => (Number(minQty ?? '0') > 0 ? `From ${Number(minQty)}` : 'Any quantity');

/** The day to end a price on now: today, or the day before it began for one that starts today or later, so it stops at once (ADR-243). */
export const endDay = (item: Pick<PriceListItem, 'valid_from'>, today: string): string => ((item.valid_from ?? '') >= today ? daysBefore(item.valid_from ?? today, 1) : today);

const minOf = (i: PriceListItem): number => milliOf(i.min_qty ?? '0');
const countsOn = (i: PriceListItem, day: string): boolean => (i.valid_from ?? '') <= day && (!i.valid_to || i.valid_to >= day);

/**
 * What a sale takes once `item` is ended now, said before the person confirms (issue #1624, ADR-243 decision 13): the price before it goes
 * on when it ended only because of this one, else from which day the item sells at its retail price, or at the list's price for a smaller
 * quantity, or not at all from a strict list. A package goes by the price of the single unit instead (issue #1621). `rows`: the prices of
 * the same item in the list, in force or coming; `product`: the item, for its packages.
 */
export function afterEnding(item: PriceListItem, rows: readonly PriceListItem[], strict: boolean, today: string, show: (day: string | undefined) => string, product?: Product): string {
  const from = item.valid_from ?? today;
  const ofItem = rows.filter((r) => r.id !== item.id && !(r.valid_to && r.valid_to < (r.valid_from ?? '')));
  const others = ofItem.filter((r) => r.unit_id === item.unit_id);
  const same = others.filter((r) => minOf(r) === minOf(item));
  const earlier = from > today ? same.find((r) => r.ended_by_item_id !== undefined && r.ended_by_item_id === item.id) : undefined;
  if (earlier) return `The price of ${formatMinor(earlier.price_minor ?? 0, RETAIL_CURRENCY)} goes on, with no last day.`;
  // The first day with no price of this quantity: today for one that starts today or later, tomorrow for one that has run.
  const first = from < today ? daysBefore(today, -1) : today;
  let day = first;
  for (let on = same.find((r) => countsOn(r, day)); on?.valid_to; on = same.find((r) => countsOn(r, day))) day = daysBefore(on.valid_to, -1);
  const there = others.filter((r) => countsOn(r, day));
  const smaller = there.filter((r) => minOf(r) < minOf(item)).sort((a, b) => minOf(b) - minOf(a))[0];
  const larger = there.filter((r) => minOf(r) > minOf(item)).sort((a, b) => minOf(a) - minOf(b))[0];
  const what = larger ? `fewer than ${Number(larger.min_qty)}` : 'it';
  const since = day === today ? 'From today' : `From ${show(day)}`;
  // A package with no price of its own goes by the single unit, so ending the single unit's price changes what it sells at too.
  // One that goes by the price of another quantity, or is held at its own retail price, before and after is left as it is.
  const left = product && item.unit_id === product.unit_id ? sellingPacks(product).filter((k) => !ofItem.some((r) => r.unit_id === k.unit_id && minOf(r) === 0 && countsOn(r, day))) : [];
  const oneOf = (k: Pack, units: readonly PriceListItem[]): number | 'refused' => {
    const by = units.filter((r) => minOf(r) <= milliOf(k.factor ?? '0')).sort((a, b) => minOf(b) - minOf(a))[0];
    const retail = packWalkInPrice(product?.sell_minor ?? 0, k);
    return by ? packPriceFromPiece(by.price_minor ?? 0, k.factor, retail) ?? retail : strict ? 'refused' : retail;
  };
  const moved = left.filter((k) => oneOf(k, [...there.filter((r) => minOf(r) !== minOf(item)), item]) !== oneOf(k, there));
  const names = moved.map((k) => unitWord(k.unit)).join(' and ');
  const also = moved.length === 0 ? '' : moved.length === left.length ? ' A package with no price of its own follows it.' : ` The ${names} with no price of its own ${moved.length > 1 ? 'follow' : 'follows'} it.`;
  if (smaller) return `${since} the price for a smaller quantity counts: ${formatMinor(smaller.price_minor ?? 0, RETAIL_CURRENCY)}.${also}`;
  const pack = product && item.unit_id !== product.unit_id ? chosenPack(product, item.unit_id) : undefined;
  const single = pack && ofItem.filter((r) => r.unit_id === product?.unit_id && countsOn(r, day) && minOf(r) <= milliOf(pack.factor ?? '0')).sort((a, b) => minOf(b) - minOf(a))[0];
  if (pack && single) {
    const minor = packPriceFromPiece(single.price_minor ?? 0, pack.factor, packWalkInPrice(product?.sell_minor ?? 0, pack));
    if (minor !== null) return `${since} ${larger ? `${what} sell at ${formatMinor(minor, RETAIL_CURRENCY)} each` : `it sells at ${formatMinor(minor, RETAIL_CURRENCY)}`} (${timesWords(pack.factor, single.price_minor ?? 0)}).`;
  }
  if (strict && !single) return `${since} ${what} cannot be sold to customers of this list.${also}`;
  return `${larger ? `${since} ${what} sell at the retail price.` : `${since} it sells at its retail price.`}${also}`;
}

/** The last day of a price; one changed or taken off by its first day counted on none. */
export const lastDayWords = (item: Pick<PriceListItem, 'valid_from' | 'valid_to'>, show: (day: string | undefined) => string): string =>
  !item.valid_to ? 'No end' : item.valid_to < (item.valid_from ?? '') ? 'Changed by its first day' : show(item.valid_to);

export const STATUS_LABEL: Record<string, string> = { scheduled: 'Starts later', current: 'In force', ended: 'Ended' };

/**
 * Issue #1077: the words on a list's price for a caller who may see profit, or null when a sale from this list allows
 * the price. The server judges it against the floor a sale priced from this list uses (the list's band set, else the
 * item's category's, else the general bands) and names that floor; with no band at all the rule is above cost.
 */
export function priceFlag(item: Pick<PriceListItem, 'below_cost' | 'lowest_price_minor'>): string | null {
  if (!item.below_cost) return null;
  if (item.lowest_price_minor !== undefined) return `Below the lowest allowed price (${formatMinor(item.lowest_price_minor, RETAIL_CURRENCY)})`;
  return 'Not above cost';
}

// Issue #1345: an owner meant to add wholesale prices for three items and made three lists named after them instead. A list
// is a group of prices; these rules notice a new list that is named like an item and point at the list it belongs in.

/** The server's name key (bms_fold then bms_name_key, V63): accents removed, then nameKey. */
export const foldedKey = (text: string): string => nameKey(text.normalize('NFD').replace(/\p{M}+/gu, ''));

/**
 * The item a new list's name names: the item's name or one of its other names (also_called), with case, accents, spacing and
 * punctuation aside, or its whole code.
 */
export function itemNamed(name: string, products: readonly Product[]): Product | undefined {
  const key = foldedKey(name);
  if (key === '') return undefined;
  const code = name.trim().toLowerCase();
  const named = (p: Product) => [p.description ?? '', ...(p.also_called ?? [])].some((n) => foldedKey(n) === key);
  return products.find(named) ?? products.find((p) => (p.code ?? '').trim().toLowerCase() === code);
}

/**
 * The list a price most likely belongs in, other than {@code except}: a list that is switched on, Wholesale when there is
 * one, else the one with the most prices (the first of a tie). None when there is no other list.
 */
export function usualList(lists: readonly PriceList[], except?: string): PriceList | undefined {
  const open = lists.filter((l) => l.active !== false && l.id !== except);
  return open.find((l) => nameKey(l.name ?? '') === 'wholesale')
    ?? open.reduce<PriceList | undefined>((best, l) => (best === undefined || (l.current_items ?? 0) > (best.current_items ?? 0) ? l : best), undefined);
}

/** The items of a list, not its prices: one item priced by the piece and by the carton is still one item (current_products, #1345). */
export const itemsIn = (list: PriceList): number => list.current_products ?? list.current_items ?? 0;

/** "1 price in force or coming", "2 prices for 1 item, in force or coming" (issue #1610). */
export function pricesIn(list: PriceList): string {
  const prices = list.current_items ?? 0;
  const items = itemsIn(list);
  return `${prices} ${prices === 1 ? 'price' : 'prices'}${items !== prices ? ` for ${items} ${items === 1 ? 'item' : 'items'},` : ''} in force or coming`;
}

/** The lists whose one item has to be known before singleItemHint can speak: switched on, a single item, beside another list. */
export const mayBeOneItemsList = (list: PriceList, lists: readonly PriceList[]): boolean =>
  list.active !== false && itemsIn(list) === 1 && lists.filter((l) => l.active !== false).length > 1;

/** True when a list is named after an item: its code, or the words of the one name are all in the other. */
export function namedAfter(name: string, item: { code?: string; description?: string }): boolean {
  if ((item.code ?? '') !== '' && name.trim().toLowerCase() === item.code?.trim().toLowerCase()) return true;
  const words = (text: string) => foldedKey(text).split(' ').filter(Boolean);
  const list = words(name);
  const named = words(item.description ?? '');
  if (list.length === 0 || named.length === 0) return false;
  return list.every((w) => named.includes(w)) || named.every((w) => list.includes(w));
}

/**
 * The hint on a list made for one item by mistake (issue #1345): it is named after the only item it prices (`item`), and there is another
 * list its prices belong in. A list with a name of its own, such as Wholesale with its first item, is a real list just begun, so nothing
 * is said on it (issue #1610). Null too while the item is not known.
 */
export function singleItemHint(list: PriceList, lists: readonly PriceList[], item: { code?: string; description?: string } | undefined): string | null {
  if (!item || !mayBeOneItemsList(list, lists) || !namedAfter(list.name ?? '', item)) return null;
  const words = (where: string) => `Only one item: if it belongs in ${where}, price it there and switch this list off.`;
  const named = words(usualList(lists, list.id)?.name ?? 'another list');
  // A help line is at most 90 characters; a list with a long name is not named in it.
  return named.length <= 90 ? named : words('another list');
}
