import { RETAIL_CURRENCY, type PriceListItem, type WholesalePrice } from '../../../api/retail';
import { formatMinor, parseMinor } from '../../../components/money';
import { WHOLESALE, defaultList } from '../../../offline/price-lists';
import { milliOf, showQty } from './maths';
import { packPriceMinor } from './units-state';

// The wholesale prices filled in where an item is added (Quick add) or restocked (Buy stock), issue #1613 (ADR-243): which price list they
// go in, what the shop has now, and what is sent. Only a price the person changed is sent, so one changed elsewhere since the page was
// opened is never put back. The server keeps the rules; this decides what the fields show.

/** A list as the choice shows it. */
export interface ListName { id: string; name: string; /** Made on this phone and not sent yet: it is named by its temporary id. */ made?: true; /** It sells only what it has a price for. */ strict?: true }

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

/** The list a price was typed for: by its id, or by its name while the server has not made it yet. */
export interface TypedFor { id?: string; name: string }
/** A price typed: its text, what the list held when it was typed (undefined: not known here), and which list that is. */
export interface TypedPrice { text: string; was?: number | null; list?: TypedFor }
/** What is typed for one item, by unit; the item's own unit is ''. */
export type TypedPrices = Record<string, TypedPrice>;

/** The price in force now for each unit; `dated`: it has days still to come of its own, so it is changed on Price lists only. */
export type PricesNow = Record<string, { minor: number; dated: boolean } | undefined>;

/** The prices of one item from any quantity, by unit ('' for its own), from the rows of its list. */
export function pricesNow(rows: Pick<PriceListItem, 'unit_id' | 'min_qty' | 'price_minor' | 'valid_from' | 'valid_to' | 'status'>[], ownUnitId: string | undefined, today: string): PricesNow {
  const now: PricesNow = {};
  for (const r of rows) {
    if (r.status === 'ended' || (r.valid_to && r.valid_to < today) || milliOf(r.min_qty ?? '0') !== 0) continue;
    const unit = r.unit_id === ownUnitId ? '' : (r.unit_id ?? '');
    const later = (r.valid_from ?? '') > today;
    const was = now[unit];
    now[unit] = { minor: later && was ? was.minor : (r.price_minor ?? 0), dated: later || Boolean(r.valid_to && r.valid_to > today) || was !== undefined };
  }
  return now;
}

/** What the field shows: what was typed, else the price now. */
export const shownPrice = (typed: TypedPrices | undefined, now: PricesNow | undefined, unit: string): string => typed?.[unit]?.text ?? (now?.[unit] ? String(now[unit]?.minor) : '');

/** A unit the item is sold in: '' for its own, its word ("roll"), and what one costs for whoever may see it. */
export interface WholesaleUnit {
  id: string;
  word: string;
  costMinor?: number | null;
  /** What one sells for at retail: a package's own price, else its size times the price of the single unit. */
  retailMinor?: number | null;
  /** For a package: how many of the item's own unit it holds ("100.000"), and that unit's word for many ("metres"). */
  holds?: string | null;
  ownWords?: string;
}

/** What the units left empty sell at, once another has a price; null where there is nothing to say. */
export interface EmptyWords { /** Under the empty field of a unit. */ under: (unitId: string) => string | null; /** On the closed row, after the prices. */ row: string | null }

/**
 * Issue #1613: a unit with no price in the list sells at its retail price (ADR-033), so a roll can cost a wholesale buyer more than its
 * metres do. The owner is told where the price is left out, with both figures when the roll is the dearer one. Words only: the sale
 * takes what the server says.
 */
export function emptyWords(units: readonly WholesaleUnit[], typed: TypedPrices | undefined, now: PricesNow | undefined, list: Pick<ListName, 'name' | 'strict'>): EmptyWords {
  const texts = units.map((u) => shownPrice(typed, now, u.id).trim());
  const prices = texts.map((t) => (t === '' ? null : parseMinor(t, RETAIL_CURRENCY)));
  // Without the prices now, an empty box may well have one.
  if (now === undefined || prices.every((p) => p === null)) return { under: () => null, row: null };
  const empty = units.filter((_, i) => texts[i] === '');
  const names = empty.map((u) => u.word).join(' and ');
  const single = prices[units.findIndex((u) => u.id === '')] ?? null;
  const said = (minor: number) => formatMinor(minor, RETAIL_CURRENCY);
  return {
    row: empty.length === 0 ? null : list.strict ? `no price for ${names}` : `${names} at the retail price`,
    under: (unitId) => {
      const u = empty.find((x) => x.id === unitId);
      if (!u) return null;
      if (list.strict) return `Left empty, one ${u.word} cannot be sold at ${list.name}.`;
      const loose = u.id !== '' && single !== null && u.holds ? packPriceMinor(single, u.holds) : null;
      if (loose !== null && u.holds && u.retailMinor && u.retailMinor > loose) {
        return `Left empty, one ${u.word} sells at ${said(u.retailMinor)}. ${Number(showQty(u.holds)).toLocaleString('en-GB')} ${u.ownWords ?? 'of its unit'} at wholesale are ${said(loose)}.`;
      }
      return `Left empty, one ${u.word} sells at its retail price.`;
    },
  };
}

/** The list as a typed price remembers it; undefined while none is known. */
export function typedFor(state: ListState): TypedFor | undefined {
  if (state.kind === 'one') return { ...(state.list.made ? {} : { id: state.list.id }), name: state.list.name };
  return state.kind === 'new' ? { name: WHOLESALE } : undefined;
}

/** `typed` with one field changed; `now` undefined when the prices now are not known. Back at what the list holds, nothing is typed. */
export function typePrice(typed: TypedPrices | undefined, now: PricesNow | undefined, unit: string, text: string, list?: TypedFor): TypedPrices {
  const was = typed?.[unit] ? typed[unit]?.was : now ? (now[unit]?.minor ?? null) : undefined;
  const { [unit]: _old, ...rest } = typed ?? {};
  const same = was === undefined || was === null ? text.trim() === '' : parseMinor(text, RETAIL_CURRENCY) === was;
  return same ? rest : { ...rest, [unit]: { text, ...(was === undefined ? {} : { was }), ...(list ? { list } : {}) } };
}

/** Another list: a price typed stays, one taken off is forgotten, since it was another list's. */
export function forOtherList(typed: TypedPrices | undefined, list?: TypedFor): TypedPrices {
  return Object.fromEntries(Object.entries(typed ?? {}).filter(([, t]) => t.text.trim() !== '').map(([unit, t]) => [unit, { text: t.text, ...(list ? { list } : {}) }]));
}

/** True while a price typed cannot be read as an amount. */
export const wholesaleWrong = (typed: TypedPrices | undefined, units: readonly string[]): boolean =>
  units.some((u) => { const text = typed?.[u]?.text.trim() ?? ''; return text !== '' && parseMinor(text, RETAIL_CURRENCY) === null; });

/** Whether something typed would change a list if it were sent. */
const changes = (t: TypedPrice | undefined): t is TypedPrice => t !== undefined && (t.text.trim() !== '' || typeof t.was === 'number');
const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
const typedInto = (t: TypedPrice, list: TypedFor | undefined): boolean => t.list === undefined || (list !== undefined && ((t.list.id !== undefined && t.list.id === list.id) || sameName(t.list.name, list.name)));

/** What keeps a form with these prices from being saved, so that nothing typed is dropped or put in another list. */
export type WholesaleHold = { kind: 'unread' | 'off' | 'choose' | 'amount' | 'dated' } | { kind: 'other'; name: string };

export function wholesaleHold(typed: TypedPrices | undefined, units: readonly string[], state: ListState, now?: PricesNow): WholesaleHold | null {
  const some = units.filter((u) => changes(typed?.[u]));
  if (some.length === 0) return null;
  if (state.kind !== 'one' && state.kind !== 'new') return { kind: state.kind };
  const list = typedFor(state);
  const other = some.map((u) => typed?.[u]).find((t) => t !== undefined && !typedInto(t, list));
  if (other?.list) return { kind: 'other', name: other.list.name };
  if (wholesaleWrong(typed, units)) return { kind: 'amount' };
  return some.some((u) => now?.[u]?.dated === true) ? { kind: 'dated' } : null;
}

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
