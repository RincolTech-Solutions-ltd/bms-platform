import { RETAIL_CURRENCY, type PriceListItem, type WholesalePrice } from '../../../api/retail';
import { parseMinor } from '../../../components/money';
import { defaultList } from '../../../offline/price-lists';
import { milliOf } from './maths';

// The wholesale prices filled in where an item is added (Quick add) or restocked (Buy stock), issue #1613 (ADR-243): which price list they
// go in, what the shop has now, and what is sent. Only a price the person changed is sent, so one changed elsewhere since the page was
// opened is never put back. The server keeps the rules; this decides what the fields show.

/** A list as the choice shows it. */
export interface ListName { id: string; name: string; /** Made on this phone and not sent yet: it is named by its temporary id. */ made?: true }

/**
 * The list the prices go in. `new`: the business has none, so the first price makes Wholesale; `one`: known; `choose`: several and none
 * is named Wholesale, so the person says which; `off`: every list is switched off; `unread`: the lists are not known here.
 */
export type ListState = { kind: 'new' | 'off' | 'unread'; on: ListName[] } | { kind: 'choose'; on: ListName[] } | { kind: 'one'; list: ListName; on: ListName[] };

/** `on`: the lists switched on, undefined while they are not known; `anyOff`: there are others, switched off. */
export function listState(on: ListName[] | undefined, anyOff: boolean, chosen: string | undefined): ListState {
  if (on === undefined) return { kind: 'unread', on: [] };
  const list = on.find((l) => l.id === chosen) ?? defaultList(on);
  if (list) return { kind: 'one', list, on };
  return on.length > 0 ? { kind: 'choose', on } : { kind: anyOff ? 'off' : 'new', on };
}

/** A price typed: its text, and what the list held when it was typed (undefined: not known here). */
export interface TypedPrice { text: string; was?: number | null }
/** What is typed for one item, by unit; the item's own unit is ''. */
export type TypedPrices = Record<string, TypedPrice>;

/** The price in force now for each unit; `dated`: it has days of its own, so it is changed on Price lists only. */
export type PricesNow = Record<string, { minor: number; dated: boolean } | undefined>;

/** The prices of one item from any quantity, by unit ('' for its own), from the rows of its list. */
export function pricesNow(rows: Pick<PriceListItem, 'unit_id' | 'min_qty' | 'price_minor' | 'valid_from' | 'valid_to' | 'status'>[], ownUnitId: string | undefined, today: string): PricesNow {
  const now: PricesNow = {};
  for (const r of rows) {
    if (r.status === 'ended' || (r.valid_to && r.valid_to < today) || milliOf(r.min_qty ?? '0') !== 0) continue;
    const unit = r.unit_id === ownUnitId ? '' : (r.unit_id ?? '');
    const later = (r.valid_from ?? '') > today;
    const was = now[unit];
    now[unit] = { minor: later && was ? was.minor : (r.price_minor ?? 0), dated: later || Boolean(r.valid_to) || was !== undefined };
  }
  return now;
}

/** What the field shows: what was typed, else the price now. */
export const shownPrice = (typed: TypedPrices | undefined, now: PricesNow | undefined, unit: string): string => typed?.[unit]?.text ?? (now?.[unit] ? String(now[unit]?.minor) : '');

/** `typed` with one field changed; `now` undefined when the prices now are not known. Back at what the list holds, nothing is typed. */
export function typePrice(typed: TypedPrices | undefined, now: PricesNow | undefined, unit: string, text: string): TypedPrices {
  const was = typed?.[unit] ? typed[unit]?.was : now ? (now[unit]?.minor ?? null) : undefined;
  const { [unit]: _old, ...rest } = typed ?? {};
  const same = was === undefined || was === null ? text.trim() === '' : parseMinor(text, RETAIL_CURRENCY) === was;
  return same ? rest : { ...rest, [unit]: { text, ...(was === undefined ? {} : { was }) } };
}

/** Another list: a price typed stays, one taken off is forgotten, since it was another list's. */
export function forOtherList(typed: TypedPrices | undefined): TypedPrices {
  return Object.fromEntries(Object.entries(typed ?? {}).filter(([, t]) => t.text.trim() !== '').map(([unit, t]) => [unit, { text: t.text }]));
}

/** True while a price typed cannot be read as an amount. */
export const wholesaleWrong = (typed: TypedPrices | undefined, units: readonly string[]): boolean =>
  units.some((u) => { const text = typed?.[u]?.text.trim() ?? ''; return text !== '' && parseMinor(text, RETAIL_CURRENCY) === null; });

/** The prices to send for the units on the form, only those changed; a price emptied is taken off the list. */
export function pricesToSend(typed: TypedPrices | undefined, units: readonly string[]): WholesalePrice[] {
  return units.flatMap((unit): WholesalePrice[] => {
    const t = typed?.[unit];
    if (!t) return [];
    const of = unit === '' ? {} : { unit_id: unit };
    if (t.text.trim() === '') return typeof t.was === 'number' ? [{ ...of, clear: true }] : [];
    const minor = parseMinor(t.text, RETAIL_CURRENCY);
    return minor === null || minor === t.was ? [] : [{ ...of, price_minor: minor }];
  });
}

/** The list as the request names it: a list of the server by its id; the first one by the temporary id the phone gives it. */
export function listToSend(state: ListState, ref: string): { wholesale_list_id?: string; wholesale_list_ref?: string } {
  if (state.kind === 'one') return state.list.made ? { wholesale_list_ref: state.list.id } : { wholesale_list_id: state.list.id };
  return state.kind === 'new' ? { wholesale_list_ref: ref } : {};
}
