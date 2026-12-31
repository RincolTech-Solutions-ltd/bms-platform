import type { Me } from '../api/client';
import { businessToday, daysBefore } from '../api/business-day';
import type { PriceList, PriceListItem, Product, ResolvedLine, WholesalePrice, WholesaleSaved } from '../api/retail';
import type { ListChange } from '../api/saved-items';
import { lineTotalMinor, milliOf, qtyString } from '../areas/staff/retail/maths';
import { baseQtyMilli, chosenPack, packPriceFromPiece } from '../areas/staff/retail/units-state';
import { PRICELIST_MANAGE, PRICELIST_USE, PRICE_LISTS, SALE_CREATE, capabilityOn, holds, holdsAt } from '../areas/staff/retail/permissions';
import { beingChanged, newItemRef, type OutboxItem } from './outbox';
import type { Catalogue } from './store';

// The price lists on the phone (issue #1613, ADR-243): kept with the items copy, for whoever sets them and, of the lists opened to staff
// (issue #1808, ADR-254), for whoever sells, so Sell takes a price from a list
// and Buy stock shows the prices as they are now with no network. A price saved with Quick add or Buy stock is put in the copy from the
// server's answer; one still waiting on the phone is read from the entry that holds it. Only the prices are kept, never a cost.

/** The list a business starts with, as the server names it (WholesalePrices.LIST_NAME). */
export const WHOLESALE = 'Wholesale';

/**
 * A price in a list. `unit_id` is empty for the unit the item is counted in, when only that is known. `ended_by`: the later price that gave
 * it its last day (issue #1624), absent when a person chose the day.
 */
export interface SavedPrice { product_id: string; unit_id: string; min_qty: string; price_minor: number; valid_from?: string; valid_to?: string; ended_by?: string }

/** A list that is switched on. `staff`: opened to everyone who sells. `made`: made on this phone and not sent yet, under its temporary id. */
export interface SavedPriceList { id: string; name: string; strict: boolean; prices: SavedPrice[]; staff?: true; made?: true }

type Who = Pick<Me, 'permissions' | 'module_capabilities'>;

/** This person sets the price lists of a business that uses them. */
export const setsPriceLists = (me: Who): boolean => capabilityOn(me, 'retail', PRICE_LISTS) && holds(me, PRICELIST_MANAGE);

/** Whoever sets the lists has them on the phone, and whoever sells has those opened to staff: any other is what a customer was promised. */
export const keepsPriceLists = (me: Who): boolean => setsPriceLists(me) || (capabilityOn(me, 'retail', PRICE_LISTS) && holds(me, SALE_CREATE));

/** The lists of the copy this person may still have there: a list closed to staff, or a right taken away, leaves nothing behind. */
export const listsFor = (me: Who, lists: SavedPriceList[] | undefined): SavedPriceList[] | undefined =>
  (!keepsPriceLists(me) ? undefined : setsPriceLists(me) || !lists?.some((l) => !l.staff) ? lists : lists.filter((l) => l.staff));

/** May sell at this shop from any list, as the owner does; anyone else who sells there takes only a list opened to staff (the server's rule). */
export const takesAnyList = (me: Pick<Me, 'permissions' | 'permission_scopes' | 'branches'>, branchId: string | null | undefined): boolean =>
  holdsAt(me, PRICELIST_USE, branchId) && holds(me, PRICELIST_MANAGE);

/** A row of a list as the phone keeps it. */
export const savedPriceOf = (i: PriceListItem): SavedPrice => ({
  product_id: i.product_id ?? '', unit_id: i.unit_id ?? '', min_qty: i.min_qty ?? '0', price_minor: i.price_minor ?? 0,
  ...(i.valid_from ? { valid_from: i.valid_from } : {}), ...(i.valid_to ? { valid_to: i.valid_to } : {}), ...(i.valid_to && i.ended_by_item_id ? { ended_by: i.ended_by_item_id } : {}),
});

/** The list prices go in when none is named, by the server's rule (ADR-243): Wholesale, else the only one that is switched on. */
export function defaultList<T extends { name?: string }>(on: readonly T[]): T | undefined {
  return on.find((l) => (l.name ?? '').trim().toLowerCase() === WHOLESALE.toLowerCase()) ?? (on.length === 1 ? on[0] : undefined);
}

const sameUnit = (p: SavedPrice, unitId: string, own: string | undefined): boolean => p.unit_id === unitId || (own !== undefined && own !== '' && [p.unit_id, unitId].every((u) => u === '' || u === own));
const anyQty = (p: SavedPrice): boolean => milliOf(p.min_qty) === 0;

interface Change { productId: string; unitId: string; own?: string; priceMinor?: number }

/** The list with one price changed, or taken off when `priceMinor` is absent. */
function withChange(list: SavedPriceList, c: Change): SavedPriceList {
  const rest = list.prices.filter((p) => !(p.product_id === c.productId && anyQty(p) && sameUnit(p, c.unitId, c.own)));
  return { ...list, prices: c.priceMinor === undefined ? rest : [...rest, { product_id: c.productId, unit_id: c.unitId, min_qty: '0', price_minor: c.priceMinor }] };
}

/** The copy with the prices the server has just saved (the `wholesale` of its answer); unchanged when no lists are kept. */
export function withSavedPrices(catalogue: Catalogue, saved: WholesaleSaved): Catalogue {
  const lists = catalogue.priceLists;
  if (!lists || !saved.price_list_id) return catalogue;
  const now = lists.find((l) => l.id === saved.price_list_id) ?? { id: saved.price_list_id, name: saved.price_list ?? WHOLESALE, strict: false, prices: [] };
  const next = (saved.prices ?? []).reduce((l, p) => withChange(l, { productId: p.product_id ?? '', unitId: p.unit_id ?? '', priceMinor: p.price_minor }), now);
  return { ...catalogue, priceLists: [...lists.filter((l) => l.id !== next.id), next] };
}

/** The list with one price as the Price lists page has just left it: added from a day, or ended on one. */
function withRow(list: SavedPriceList, item: PriceListItem, today: string): SavedPriceList {
  const row = savedPriceOf(item);
  const from = row.valid_from ?? '';
  const over = item.status === 'ended' || (row.valid_to !== undefined && row.valid_to < from);
  const cause = item.id ? { ended_by: item.id } : {};
  const rest = list.prices.flatMap((p) => {
    if (p.product_id !== row.product_id || !sameUnit(p, row.unit_id, undefined) || milliOf(p.min_qty) !== milliOf(row.min_qty)) return [p];
    // Issue #1624: one stopped before it started gives the price that ended only because of it its open end back, as the server does.
    if (over && from > today && (row.valid_to ?? '') < from && p.ended_by !== undefined && p.ended_by === item.id) {
      const { valid_to: _day, ended_by: _cause, ...open } = p;
      return [open];
    }
    // One the phone put in itself has no first day: it is the price of today, so only one from today takes its place at once.
    const since = p.valid_from ?? (from < today ? from : today);
    if (since === from) return [];
    if (over || row.valid_to || since > from) return [p];
    const lastDay = daysBefore(from, 1);
    if (!p.valid_to) return [{ ...p, valid_to: lastDay, ...cause }];
    // Its last day was set by a price that this one has just taken the place of.
    if (p.valid_to === lastDay && p.ended_by) return [{ ...p, ...cause }];
    return [p.valid_to >= from ? { ...p, valid_to: lastDay } : p];
  });
  return { ...list, prices: over ? rest : [...rest, row] };
}

/**
 * Whether the lists are read again for this change: a list was switched on whose prices the phone has not, so that Sell never offers it without
 * them, or a price was saved in a list the phone does not know, such as the Wholesale made with it. The answer of that save does not say whether
 * staff may use the list (issue #1808).
 */
export const listToRead = (catalogue: Catalogue, change: ListChange): boolean =>
  'prices' in change ? catalogue.priceLists !== undefined && !catalogue.priceLists.some((l) => l.id === change.prices.price_list_id) : 'list' in change && change.list.active !== false && (change.list.current_items ?? 0) > 0 && !catalogue.priceLists?.some((l) => l.id === change.list.id);

/** The copy with a change the server has just made to the price lists; unchanged when no lists are kept. */
export function withListChange(catalogue: Catalogue, change: ListChange, today: string = businessToday()): Catalogue {
  const lists = catalogue.priceLists;
  if (!lists) return catalogue;
  if ('prices' in change) return withSavedPrices(catalogue, change.prices);
  if ('item' in change) return { ...catalogue, priceLists: lists.map((l) => (l.id === change.item.price_list_id ? withRow(l, change.item, today) : l)) };
  return withList(catalogue, lists, change.list);
}

function withList(catalogue: Catalogue, lists: SavedPriceList[], list: PriceList): Catalogue {
  const rest = lists.filter((l) => l.id !== list.id);
  if (list.active === false) return { ...catalogue, priceLists: rest, listsOff: rest.length === 0 };
  if (listToRead(catalogue, { list })) return { ...catalogue, listsOff: false };
  const held = lists.find((l) => l.id === list.id);
  return { ...catalogue, listsOff: false, priceLists: [...rest, { id: list.id ?? '', name: list.name ?? '', strict: list.strict === true, ...(list.staff_may_use ? { staff: true as const } : {}), prices: held?.prices ?? [] }] };
}

interface Body { wholesale_list_id?: string; wholesale_list_ref?: string; wholesale_prices?: WholesalePrice[]; lines?: { product_id: string; wholesale_prices?: WholesalePrice[] }[] }

/** The temporary id an entry kept on the phone gives the list Wholesale it makes; undefined for any other entry. */
export function listRefOf(item: OutboxItem): string | undefined {
  const { wholesale_list_id: named, wholesale_list_ref: ref } = (item.entry?.body ?? {}) as Body;
  return named === undefined && typeof ref === 'string' ? ref : undefined;
}

/** The temporary id of a list some entry on this phone has still to make: the next entry gives it the same, so there is one list. */
export const refInUse = (items: readonly OutboxItem[]): string | undefined => items.filter((i) => i.state !== 'sent' && i.state !== 'discarded' && !beingChanged(i)).map(listRefOf).find((r) => r !== undefined);

/**
 * The copy with the prices of the entries still on the phone, oldest first. One the server refused is not a price of the shop. A new item
 * keeps its prices under its temporary id until the real one is in the copy, as the item itself does (withNewItems).
 */
export function withKeptPrices(catalogue: Catalogue | null, items: readonly OutboxItem[]): Catalogue | null {
  if (!catalogue?.priceLists) return catalogue;
  let lists = catalogue.priceLists;
  const own = new Map(Object.values(catalogue.products).flat().map((p: Product) => [p.id, p.unit_id]));
  for (const item of [...items].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt))) {
    // One that is being changed (issue #1741) may lose its prices, so nothing is sold at them meanwhile.
    if (item.state === 'discarded' || item.state === 'failed' || beingChanged(item) || !item.entry) continue;
    const body = item.entry.body as Body;
    const ref = newItemRef(item);
    const entries = item.entry.kind === 'quick-add' && ref ? [{ product_id: ref, wholesale_prices: body.wholesale_prices }]
      // What was sent is in the copy from the answer to it.
      : item.entry.kind === 'purchase' && item.state !== 'sent' ? body.lines ?? [] : [];
    const changes = entries.flatMap((e) => (e.wholesale_prices ?? []).map((p): Change => ({ productId: e.product_id, unitId: p.unit_id ?? '', own: own.get(e.product_id) ?? item.entry?.newItem?.unit_id, ...(p.clear ? {} : { priceMinor: p.price_minor }) })));
    if (changes.length === 0) continue;
    const target: SavedPriceList | undefined = body.wholesale_list_id ? lists.find((l) => l.id === body.wholesale_list_id)
      : defaultList(lists) ?? (lists.length === 0 && catalogue.listsOff !== true && listRefOf(item) ? { id: listRefOf(item) ?? '', name: WHOLESALE, strict: false, prices: [], made: true } : undefined);
    if (!target) continue;
    const next = changes.reduce(withChange, target);
    lists = [...lists.filter((l) => l.id !== next.id), next];
  }
  return lists === catalogue.priceLists ? catalogue : { ...catalogue, priceLists: lists };
}

/**
 * The list a sale names, when it was made on this phone and has been sent since: the server's own list then. The sale keeps any other id.
 */
export function realListId(id: string | undefined, items: readonly OutboxItem[], lists: readonly { id?: string; name?: string; active?: boolean }[] | undefined): string | undefined {
  if (!id || !lists || lists.some((l) => l.id === id) || !items.some((i) => i.state === 'sent' && listRefOf(i) === id)) return id;
  return defaultList(lists.filter((l) => l.active !== false))?.id ?? id;
}

const counts = (p: SavedPrice, today: string): boolean => (p.valid_from ?? '') <= today && (!p.valid_to || p.valid_to >= today);

/** The price of an item in a list for a quantity of a unit, by the server's rule: the largest quantity break it reaches, on the day. */
export function listPrice(list: SavedPriceList, item: Pick<Product, 'id' | 'unit_id'>, unitId: string | undefined, qtyMilli: number, today: string): SavedPrice | undefined {
  return list.prices
    .filter((p) => p.product_id === item.id && sameUnit(p, unitId ?? '', unitId ? undefined : item.unit_id) && milliOf(p.min_qty) <= qtyMilli && counts(p, today))
    .sort((a, b) => milliOf(b.min_qty) - milliOf(a.min_qty))[0];
}

/**
 * What the server would say of a line's price, from the phone: the list's; for a package with none of its own the one that follows from the
 * single unit (issue #1621, ADR-246); or `normalMinor` when the list has neither (a strict list refuses it) or that is lower.
 */
export function resolvedHere(list: SavedPriceList, item: Pick<Product, 'id' | 'unit_id' | 'packs'>, unitId: string | undefined, qtyMilli: number, normalMinor: number, today: string): ResolvedLine {
  const hit = listPrice(list, item, unitId, qtyMilli, today);
  const pack = hit ? undefined : chosenPack(item, unitId);
  const pieces = pack && baseQtyMilli(qtyMilli, pack.factor);
  const piece = pieces ? listPrice(list, item, undefined, pieces, today) : undefined;
  const followed = piece ? packPriceFromPiece(piece.price_minor, pack?.factor, normalMinor) : null;
  const price = hit?.price_minor ?? followed ?? normalMinor;
  const from = hit ? { price_list_id: list.id, break_min_qty: hit.min_qty }
    : followed !== null ? { price_list_id: list.id, break_min_qty: '0.000', piece_price_minor: piece?.price_minor, pieces: pack?.factor }
      // Held at its own lower retail price: the price of the single unit still says that the list has one (issue #1621).
      : piece ? { piece_price_minor: piece.price_minor, pieces: pack?.factor } : list.strict ? { problem: 'no_price_in_list' } : {};
  return {
    product_id: item.id ?? '', ...(unitId ? { unit_id: unitId } : {}), qty: qtyString(qtyMilli), unit_price_minor: price, line_total_minor: lineTotalMinor(price, qtyMilli),
    price_source: hit || followed !== null ? 'list' : 'retail', ...from,
  } as ResolvedLine;
}

/** The lists on the phone that Sell offers: none while no list has a price that counts today, so a shop without them sees no choice. */
export function listsToOffer(lists: readonly SavedPriceList[] | undefined, today: string): SavedPriceList[] {
  return lists?.some((l) => l.prices.some((p) => counts(p, today))) ? [...lists] : [];
}
