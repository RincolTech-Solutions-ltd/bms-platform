import { RETAIL_CURRENCY, type PriceListItem, type Product, type WholesaleCheck, type WholesaleCheckRequest, type WholesalePrice } from '../../../api/retail';
import { formatMinor, parseMinor } from '../../../components/money';
import { WHOLESALE, defaultList } from '../../../offline/price-lists';
import { milliOf, showQty } from './maths';
import { packPriceFromPiece, packPriceMinor, packWalkInPrice, sellingPacks, timesWords, unitWord, unitWords } from './units-state';

// The wholesale prices filled in where an item is added (Quick add), restocked (Buy stock, issue #1613) or changed (its own page, issue
// #1628; ADR-243): which price list they go in, what the shop has now, and what is sent. Only a price the person changed is sent, so one changed elsewhere since the page was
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

/** The closed row with no price to show (issue #1641): "None" only when it is known that the item has none, so nobody thinks its prices are gone. */
export const nothingShown = (state: ListState, now: PricesNow | undefined): string => (state.kind === 'off' ? 'Switched off' : now === undefined ? 'Not read yet' : 'None');

/** The prices a unit has today only from a larger quantity ("10.000"), the smallest first, by unit ('' for its own). */
export type PricedFrom = Record<string, { min: string; minor: number }[] | undefined>;

/** Issue #1625: a unit with no price from any quantity may still have one from ten; it is then not said to sell at retail. */
export function pricedFrom(rows: Pick<PriceListItem, 'unit_id' | 'min_qty' | 'price_minor' | 'valid_from' | 'valid_to' | 'status'>[], ownUnitId: string | undefined, today: string): PricedFrom {
  const from: PricedFrom = {};
  for (const r of rows) {
    const counts = r.status !== 'ended' && (r.valid_from ?? '') <= today && (!r.valid_to || (r.valid_to >= today && r.valid_to >= (r.valid_from ?? '')));
    const qty = r.min_qty ?? '0';
    if (!counts || milliOf(qty) === 0) continue;
    const unit = r.unit_id === ownUnitId ? '' : (r.unit_id ?? '');
    from[unit] = [...(from[unit] ?? []), { min: qty, minor: r.price_minor ?? 0 }].sort((a, b) => milliOf(a.min) - milliOf(b.min));
  }
  return from;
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
  /** For a package: how many of the item's own unit it holds ("100.000"). */
  holds?: string | null;
}

/** The units an item has a wholesale price for: its own (''), then each package it is sold in. */
export const wholesaleUnitsOf = (p: Product, unitsOn: boolean): string[] => ['', ...(unitsOn ? sellingPacks(p).map((k) => k.unit_id ?? '') : [])];

/**
 * Those units as the row says them, for an item in the list. `costMinor`: what one of its own unit costs, for whoever may see it; `retailMinor`:
 * what one sells for; `size`: how many a package holds where this save changes that, so its cost and its price follow (issue #1625).
 */
export function unitsOfItem(p: Product, { unitsOn, costMinor, retailMinor, size }: { unitsOn: boolean; costMinor?: number | null; retailMinor: number | null; size?: (unitId: string) => string | undefined }): WholesaleUnit[] {
  return [
    { id: '', word: unitWord(p.unit) || 'item', costMinor, retailMinor },
    ...(unitsOn ? sellingPacks(p) : []).map((k): WholesaleUnit => {
      const factor = size?.(k.unit_id ?? '') ?? k.factor;
      return {
        id: k.unit_id ?? '', word: unitWord(k.unit) || 'pack', holds: factor,
        costMinor: costMinor === undefined || costMinor === null ? undefined : packPriceMinor(costMinor, factor),
        retailMinor: retailMinor === null ? null : packWalkInPrice(retailMinor, { ...k, factor }),
      };
    }),
  ];
}

/** What the units left empty sell at, once another has a price; null where there is nothing to say. */
export interface EmptyWords { /** Under the empty field of a unit. */ under: (unitId: string) => string | null; /** On the closed row, after the prices. */ row: string | null }

/**
 * What the sale takes for a unit left empty (issue #1621, ADR-246), said where the price is left out, since the figure is nowhere on the
 * list: a package follows the single unit's price, never above its own retail price; anything else sells at its retail price (ADR-033), or
 * not at all from a strict list. Words only: the sale takes what the server says.
 */
export function emptyWords(units: readonly WholesaleUnit[], typed: TypedPrices | undefined, now: PricesNow | undefined, list: Pick<ListName, 'name' | 'strict'>, from: PricedFrom = {}): EmptyWords {
  const texts = units.map((u) => shownPrice(typed, now, u.id).trim());
  const prices = texts.map((t) => (t === '' ? null : parseMinor(t, RETAIL_CURRENCY)));
  // Without the prices now, an empty box may well have one.
  if (now === undefined || (prices.every((p) => p === null) && units.every((u) => from[u.id] === undefined))) return { under: () => null, row: null };
  const single = prices[units.findIndex((u) => u.id === '')] ?? null;
  const said = (minor: number) => formatMinor(minor, RETAIL_CURRENCY);
  const least = (u: WholesaleUnit) => from[u.id]?.[0]?.min;
  /** One of a package at the price of its single units: the figure and how it is made, or that its own retail price is the lower one. */
  const followed = (u: WholesaleUnit): { minor: number; made: string } | 'retail' | null => {
    const holds = u.id === '' ? null : u.holds;
    if (!holds) return null;
    // One package counts as the units it holds, so it takes their price from a larger quantity.
    const each = from['']?.filter((b) => milliOf(b.min) <= milliOf(holds)).at(-1)?.minor ?? single;
    if (each === null) return null;
    const minor = packPriceFromPiece(each, holds, u.retailMinor ?? Number.POSITIVE_INFINITY);
    return minor === null ? 'retail' : { minor, made: timesWords(holds, each) };
  };
  const empty = units.filter((_, i) => texts[i] === '').map((u) => ({ u, at: followed(u) }));
  const none = empty.filter((e) => least(e.u) === undefined);
  const named = (es: typeof empty) => es.map((e) => e.u.word).join(' and ');
  const retail = named(none.filter((e) => e.at === 'retail' || (e.at === null && !list.strict)));
  const refused = named(none.filter((e) => e.at === null && list.strict));
  return {
    row: [
      ...none.flatMap((e) => (e.at !== null && e.at !== 'retail' ? [`${e.u.word} at ${said(e.at.minor)}`] : [])),
      ...(retail === '' ? [] : [`${retail} at the retail price`]),
      ...(refused === '' ? [] : [`no price for ${refused}`]),
      ...empty.flatMap((e) => (least(e.u) === undefined ? [] : [`${e.u.word} priced from ${showQty(least(e.u) ?? '')}`])),
    ].join(', ') || null,
    under: (unitId) => {
      const e = empty.find((x) => x.u.id === unitId);
      if (!e) return null;
      const { u, at } = e;
      const start = least(u);
      if (start !== undefined) {
        const few = `Under ${showQty(start)} ${unitWords(u.word).toLowerCase()}`;
        if (at !== null && at !== 'retail') return `${few}, one sells at ${said(at.minor)} (${at.made}); from ${showQty(start)} the list has a price.`;
        return list.strict && at === null ? `${few} cannot be sold at ${list.name}; from ${showQty(start)} they have a price.` : `${few} sell at the retail price; from ${showQty(start)} the list has a price.`;
      }
      if (at === 'retail') return `Left empty, one ${u.word} sells at its own retail price, ${said(u.retailMinor ?? 0)}, which is lower.`;
      if (at !== null) return `Left empty, one ${u.word} sells at ${said(at.minor)} (${at.made}).`;
      return list.strict ? `Left empty, one ${u.word} cannot be sold at ${list.name}.` : `Left empty, one ${u.word} sells at its retail price.`;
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

/** The item whose prices are judged: one in the list, or one not saved yet by its category and what it costs. */
export interface JudgedItem { productId?: string; categoryId?: string; /** What one of its own unit costs once this is saved; undefined: as it is now. */ costMinor?: number | null }

/** The question to the server about the prices typed (issue #1625), and the unit of each; null when there is nothing to ask. */
export function checkToAsk(item: JudgedItem, units: readonly WholesaleUnit[], typed: TypedPrices | undefined, state: ListState): { ids: string[]; body: WholesaleCheckRequest } | null {
  if (state.kind !== 'one' && state.kind !== 'new') return null;
  const cost = item.costMinor ?? undefined;
  if (!item.productId && cost === undefined) return null;
  const asked = units.flatMap((u) => {
    const minor = parseMinor(typed?.[u.id]?.text ?? '', RETAIL_CURRENCY);
    // A package whose size is not known yet cannot be judged.
    return minor === null || (u.id !== '' && !u.holds) ? [] : [{ id: u.id, price: { price_minor: minor, ...(u.id === '' ? {} : { factor: u.holds ?? '1' }) } }];
  });
  if (asked.length === 0) return null;
  return {
    ids: asked.map((a) => a.id),
    body: {
      ...(item.productId ? { product_id: item.productId } : item.categoryId ? { category_id: item.categoryId } : {}),
      ...(state.kind === 'one' && !state.list.made ? { price_list_id: state.list.id } : {}),
      ...(cost === undefined ? {} : { cost_minor: cost }),
      prices: asked.map((a) => a.price),
    },
  };
}

/**
 * The words under a price that is too low, by the server's answer; until there is one, whoever may see profit is told of a price
 * below the cost, which a price in a list may not be (issue #1787). The lowest price is named only when the server sent it.
 */
export function lowWords(minor: number | null, costMinor: number | null | undefined, answer: WholesaleCheck | undefined): string | null {
  if (minor === null) return null;
  const said = (m: number) => formatMinor(m, RETAIL_CURRENCY);
  const cost = costMinor !== undefined && costMinor !== null && costMinor > 0 && minor < costMinor ? `This is below the buying price, ${said(costMinor)}.` : null;
  if (answer === undefined) return cost;
  if (answer.ok) return null;
  if (answer.lowest_price_minor === undefined && answer.rule !== 'minimum_profit') return cost ?? 'Too low to sell at: it is below the buying price.';
  return answer.lowest_price_minor === undefined ? 'Too low to sell at: it is under the minimum profit.' : `Too low to sell at: the lowest price allowed is ${said(answer.lowest_price_minor)}.`;
}
