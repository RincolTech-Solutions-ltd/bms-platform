import { describe, expect, it } from 'vitest';
import type { Product } from '../../../api/retail';
import { buildPurchase, type RestockLine } from './restock';
import { checkToAsk, forOtherList, listState, listToSend, lowWords, pricedFrom, pricesNow, pricesToSend, shownPrice, typePrice, typedFor, wholesaleHold, wholesaleWrong, emptyWords, unitsOfItem, type PricesNow, type WholesaleUnit } from './wholesale-state';

// The wholesale prices on Quick add and Buy stock (issue #1613, ADR-243): the list they go in and what is sent. Invented figures.

const today = '2026-12-28';
const row = (minor: number, over: object = {}) => ({ unit_id: 'metre', min_qty: '0.000', price_minor: minor, valid_from: '2026-12-01', ...over });

describe('the list', () => {
  const wholesale = { id: 'w', name: 'Wholesale' };
  const hotels = { id: 'h', name: 'Hotels' };
  it('is made with the first price, is the only one, or is Wholesale, and can be chosen', () => {
    expect(listToSend(listState([], false, undefined), 'ref')).toEqual({ wholesale_list_ref: 'ref' });
    expect(listToSend(listState([hotels], false, undefined), 'ref')).toEqual({ wholesale_list_id: 'h' });
    expect(listToSend(listState([hotels, wholesale], false, undefined), 'ref')).toEqual({ wholesale_list_id: 'w' });
    expect(listToSend(listState([hotels, wholesale], false, 'h'), 'ref')).toEqual({ wholesale_list_id: 'h' });
    expect(listToSend(listState([{ ...wholesale, id: 'made', made: true }], false, undefined), 'ref')).toEqual({ wholesale_list_ref: 'made' });
  });
  it('is never guessed: several, all switched off, or not known here', () => {
    expect(listState([hotels, { id: 's', name: 'Schools' }], false, undefined).kind).toBe('choose');
    expect(listState([], true, undefined).kind).toBe('off');
    expect(listState(undefined, false, undefined).kind).toBe('unread');
    expect(listToSend(listState(undefined, false, undefined), 'ref')).toEqual({});
  });
});

describe('the prices', () => {
  it('now are those from any quantity, and one with days of its own is marked', () => {
    expect(pricesNow([row(900), row(800, { min_qty: '10.000' }), row(80_000, { unit_id: 'roll', valid_to: '2026-12-31' }), row(1, { valid_to: '2026-12-01' })], 'metre', today)).toEqual({ '': { minor: 900, dated: false }, roll: { minor: 80_000, dated: true } });
    expect(pricesNow([row(900, { valid_to: '2026-12-31' }), row(950, { valid_from: '2027-01-01' })], 'metre', today)).toEqual({ '': { minor: 900, dated: true } });
  });

  it('are sent only where they changed; one emptied is taken off', () => {
    const now = { '': { minor: 900, dated: false }, roll: { minor: 80_000, dated: false } };
    let typed = typePrice(undefined, now, '', '950');
    expect(shownPrice(typed, now, 'roll')).toBe('80000');
    expect(pricesToSend(typed, ['', 'roll'])).toEqual([{ price_minor: 950 }]);
    typed = typePrice(typed, now, 'roll', '');
    expect(pricesToSend(typed, ['', 'roll'])).toEqual([{ price_minor: 950 }, { unit_id: 'roll', clear: true }]);
    // Back at what it was: nothing to send, so a price someone else changed meanwhile is not put back.
    typed = typePrice(typePrice(typed, now, '', '900'), now, 'roll', '80,000');
    expect(typed).toEqual({});
    expect(pricesToSend(typed, ['', 'roll'])).toEqual([]);
  });

  it('left empty are not touched when what the list holds is not known', () => {
    expect(pricesToSend(typePrice(undefined, undefined, '', ''), [''])).toEqual([]);
    expect(pricesToSend(typePrice(undefined, undefined, '', '700'), [''])).toEqual([{ price_minor: 700 }]);
  });

  it('of a unit no longer on the form are not sent, and a list changed forgets what was taken off the other', () => {
    const now = { '': { minor: 900, dated: false } };
    const typed = { ...typePrice(undefined, now, '', ''), roll: { text: '80000' } };
    expect(pricesToSend(typed, [''])).toEqual([{ clear: true }]);
    expect(pricesToSend(forOtherList(typed), ['', 'roll'])).toEqual([{ unit_id: 'roll', price_minor: 80_000 }]);
    expect(wholesaleWrong({ '': { text: 'abc' } }, [''])).toBe(true);
    expect(wholesaleWrong({ roll: { text: 'abc' } }, [''])).toBe(false);
  });
});

describe('what was typed for one list', () => {
  const wholesale = { id: 'w', name: 'Wholesale' };
  const staff = { id: 's', name: 'Staff' };
  const one = listState([wholesale], false, undefined);
  const typed = typePrice(undefined, {}, '', '900', typedFor(one));
  const hold = (state: ReturnType<typeof listState>, t = typed) => wholesaleHold(t, [''], state)?.kind;

  it('holds the save while the list is not there, or is another one', () => {
    expect(hold(one)).toBeUndefined();
    expect(hold(listState(undefined, false, undefined))).toBe('unread');
    expect(hold(listState([], true, undefined))).toBe('off');
    expect(hold(listState([staff, { id: 'h', name: 'Hotels' }], false, undefined))).toBe('choose');
    expect(wholesaleHold(typed, [''], listState([staff], false, undefined))).toEqual({ kind: 'other', name: 'Wholesale' });
    // One emptied for Wholesale is held too: it never takes a price off the other list.
    expect(hold(listState([staff], false, undefined), typePrice(undefined, { '': { minor: 900, dated: false } }, '', '', typedFor(one)))).toBe('other');
    // Put in the other list by the person.
    expect(hold(listState([staff], false, undefined), forOtherList(typed, typedFor(listState([staff], false, undefined))))).toBeUndefined();
  });
  it('is the same list once the server has made it, or after it got another name', () => {
    const first = typePrice(undefined, {}, '', '900', typedFor(listState([], false, undefined)));
    expect(hold(one, first)).toBeUndefined();
    expect(hold(listState([staff], false, undefined), first)).toBe('other');
    expect(hold(listState([{ id: 'w', name: 'Trade' }], false, undefined))).toBeUndefined();
  });
  it('holds nothing where nothing would be sent, and a price typed over one with dates', () => {
    expect(hold(listState(undefined, false, undefined), {})).toBeUndefined();
    expect(wholesaleHold(typed, ['roll'], listState(undefined, false, undefined))).toBeNull();
    expect(wholesaleHold(typed, [''], one, { '': { minor: 1, dated: true } })?.kind).toBe('dated');
    expect(wholesaleHold({ '': { text: 'abc' } }, [''], one)?.kind).toBe('amount');
  });
  it('a price whose last day is today gives way to a new one', () => {
    expect(pricesNow([row(900, { valid_to: today })], 'metre', today)).toEqual({ '': { minor: 900, dated: false } });
  });
});

describe('what a unit left empty sells at', () => {
  const piece: WholesaleUnit = { id: '', word: 'piece', retailMinor: 6_000 };
  const roll: WholesaleUnit = { id: 'roll', word: 'roll', retailMinor: 600_000, holds: '100.000' };
  const list = { name: 'Wholesale' };
  const words = (units: WholesaleUnit[], typed: Record<string, string>, now: PricesNow | undefined = {}, of: { name: string; strict?: true } = list) =>
    emptyWords(units, Object.fromEntries(Object.entries(typed).map(([u, text]) => [u, { text }])), now, of);

  it('only the piece priced: the roll follows it, with how that is made, and the closed row says the figure (issue #1621)', () => {
    const w = words([piece, roll], { '': '4400' });
    expect(w.under('roll')).toBe('Left empty, one roll sells at UGX 440,000 (100 x UGX 4,400).');
    expect(w.under('')).toBeNull();
    expect(w.row).toBe('roll at UGX 440,000');
    // The price in the list now counts as one typed does.
    expect(words([piece, roll], {}, { '': { minor: 4_400, dated: false } }).under('roll')).toContain('UGX 440,000');
  });
  it('a roll that is cheaper at its own retail price keeps that one, also in a strict list; one with no retail price yet follows the piece', () => {
    for (const of of [list, { name: 'Trade', strict: true as const }]) {
      const w = words([piece, { ...roll, retailMinor: 400_000 }], { '': '4400' }, {}, of);
      expect(w.under('roll')).toBe('Left empty, one roll sells at its own retail price, UGX 400,000, which is lower.');
      expect(w.row).toBe('roll at the retail price');
    }
    // 0 is what is stored while nobody has set a selling price; null is a form with nothing typed yet.
    for (const retailMinor of [440_000, 0, null]) {
      for (const of of [list, { name: 'Trade', strict: true as const }]) {
        const w = words([piece, { ...roll, retailMinor }], { '': '4400' }, {}, of);
        expect(w.under('roll')).toBe('Left empty, one roll sells at UGX 440,000 (100 x UGX 4,400).');
        expect(w.row).toBe('roll at UGX 440,000');
      }
    }
    // Its size is not typed yet: nothing can be worked out.
    expect(words([piece, { ...roll, holds: null }], { '': '4400' }).under('roll')).toBe('Left empty, one roll sells at its retail price.');
  });
  it('only the roll priced: the piece sells at retail', () => {
    const w = words([piece, roll], { roll: '430000' });
    expect(w.under('')).toBe('Left empty, one piece sells at its retail price.');
    expect(w.row).toBe('piece at the retail price');
  });
  it('says nothing with both priced, with none, for an item without a package, or while the prices now are not known', () => {
    for (const w of [words([piece, roll], { '': '4400', roll: '430000' }), words([piece, roll], {}), words([piece], { '': '4400' }), emptyWords([piece, roll], { '': { text: '4400' } }, undefined, list)]) {
      expect([w.under(''), w.under('roll'), w.row]).toEqual([null, null, null]);
    }
  });
  it('names every package left empty, and says that a strict list does not sell what has no price to follow', () => {
    const box = { ...roll, id: 'box', word: 'box', holds: '12.000' };
    expect(words([piece, roll, box], { '': '4400' }).row).toBe('roll at UGX 440,000, box at UGX 52,800');
    expect(words([piece, roll, box], { roll: '430000' }).row).toBe('piece and box at the retail price');
    const trade = { name: 'Trade', strict: true as const };
    expect(words([piece, roll], { '': '4400' }, {}, trade).under('roll')).toBe('Left empty, one roll sells at UGX 440,000 (100 x UGX 4,400).');
    const strict = words([piece, roll, box], { roll: '430000' }, {}, trade);
    expect(strict.under('box')).toBe('Left empty, one box cannot be sold at Trade.');
    expect(strict.row).toBe('no price for piece and box');
  });
});

describe('the delivery', () => {
  const cable = { id: 'p1', unit_id: 'metre', unit: 'metre', sell_minor: 1_000, packs: [{ unit_id: 'roll', unit: 'roll', factor: '100.000', active: true, purpose: 'both' }, { unit_id: 'drum', unit: 'drum', factor: '500.000', active: true, purpose: 'buy' }] } as Product;
  const line = (over: Partial<RestockLine> = {}): RestockLine => ({ product: cable, cost: '700', sell: '1000', qtyByBranch: { b1: '5' }, ...over });
  const build = (lines: RestockLine[], wholesale?: Parameters<typeof buildPurchase>[0]['wholesale']) => buildPurchase({ supplierId: 's', method: 'cash', lines, wholesale });
  const typed = { '': { text: '900' }, roll: { text: '85000' }, drum: { text: '1' } };

  it('is as before with no price typed, and carries the list and the prices of units sold otherwise', () => {
    const send = { wholesale_list_id: 'w' };
    expect(JSON.stringify(build([line()], { send, unitsOn: true }))).toBe(JSON.stringify(build([line()])));
    const body = build([line({ wholesale: typed })], { send, unitsOn: true });
    expect(body).toMatchObject({ wholesale_list_id: 'w', lines: [{ wholesale_prices: [{ price_minor: 900 }, { unit_id: 'roll', price_minor: 85_000 }] }] });
    // Someone who may not change price lists sends none, whatever a kept draft holds.
    expect(JSON.stringify(build([line({ wholesale: typed })]))).not.toContain('wholesale');
  });

  it('says the prices of an item once, however many lines it is on', () => {
    const body = build([line({ wholesale: { '': { text: '900' } } }), line({ unitId: 'roll', wholesale: { '': { text: '800' } } })], { send: { wholesale_list_id: 'w' }, unitsOn: true });
    expect(body.lines.map((l) => l.wholesale_prices)).toEqual([[{ price_minor: 900 }], undefined]);
  });
});

describe('a unit priced only from a larger quantity (issue #1625)', () => {
  const piece: WholesaleUnit = { id: '', word: 'piece', retailMinor: 6_000 };
  const roll: WholesaleUnit = { id: 'roll', word: 'roll', retailMinor: 600_000, holds: '100.000' };
  const from = pricedFrom([row(5_000, { min_qty: '20.000' }), row(4_000, { min_qty: '10.000' }), row(1, { min_qty: '5.000', valid_from: '2027-01-01' }), row(1, { min_qty: '3.000', valid_to: '2026-12-01' }), row(900, { unit_id: 'roll' })], 'metre', today);

  it('is known with its prices of today, the smallest quantity first', () => {
    expect(from).toEqual({ '': [{ min: '10.000', minor: 4_000 }, { min: '20.000', minor: 5_000 }] });
  });
  it('a package takes the price of the quantity it holds, and one priced itself from a quantity follows below that (issue #1621)', () => {
    expect(emptyWords([piece, roll], { '': { text: '4400' } }, {}, { name: 'Wholesale' }, { '': [{ min: '100.000', minor: 4_200 }, { min: '200.000', minor: 4_000 }] }).under('roll')).toBe('Left empty, one roll sells at UGX 420,000 (100 x UGX 4,200).');
    const five = { roll: [{ min: '5.000', minor: 400_000 }] };
    expect(emptyWords([piece, roll], { '': { text: '4400' } }, {}, { name: 'Wholesale' }, five).under('roll')).toBe('Under 5 rolls, one sells at UGX 440,000 (100 x UGX 4,400); from 5 the list has a price.');
    expect(emptyWords([piece, { ...roll, retailMinor: 400_000 }], { '': { text: '4400' } }, {}, { name: 'Wholesale', strict: true }, five).under('roll')).toBe('Under 5 rolls sell at the retail price; from 5 the list has a price.');
  });
  it('is never said to sell at retail at every quantity, nor to have no price', () => {
    const typed = { roll: { text: '430000' } };
    const w = emptyWords([piece, roll], typed, {}, { name: 'Wholesale' }, from);
    expect(w.under('')).toBe('Under 10 pieces sell at the retail price; from 10 the list has a price.');
    expect(w.row).toBe('piece priced from 10');
    const strict = emptyWords([piece, roll], typed, {}, { name: 'Wholesale', strict: true }, from);
    expect(strict.under('')).toBe('Under 10 pieces cannot be sold at Wholesale; from 10 they have a price.');
    expect(strict.row).toBe('piece priced from 10');
  });
  it('is said also when no unit has a price from any quantity, beside one that has none at all', () => {
    expect(emptyWords([piece, roll], {}, {}, { name: 'Wholesale' }, from).row).toBe('roll at UGX 500,000, piece priced from 10');
  });
});

describe('a price that is too low (issue #1625)', () => {
  const units: WholesaleUnit[] = [{ id: '', word: 'piece' }, { id: 'roll', word: 'roll', holds: '100.000' }, { id: 'box', word: 'box', holds: null }];
  const list = listState([{ id: 'w', name: 'Wholesale' }], false, undefined);
  it('is asked of the server for the prices typed only, with the list they go in and the cost once saved', () => {
    const typed = { '': { text: '900' }, roll: { text: '80,000' }, box: { text: '5' } };
    expect(checkToAsk({ productId: 'p', costMinor: 700 }, units, typed, list)).toEqual({ ids: ['', 'roll'], body: { product_id: 'p', price_list_id: 'w', cost_minor: 700, prices: [{ price_minor: 900 }, { price_minor: 80_000, factor: '100.000' }] } });
    expect(checkToAsk({ categoryId: 'c', costMinor: 700 }, units, { '': { text: '900' } }, listState([], false, undefined))?.body).toEqual({ category_id: 'c', cost_minor: 700, prices: [{ price_minor: 900 }] });
    // One the list has already is not judged again, nor one of an item nobody knows the cost of yet.
    expect(checkToAsk({ productId: 'p' }, units, {}, list)).toBeNull();
    expect(checkToAsk({ costMinor: null }, units, typed, list)).toBeNull();
    expect(checkToAsk({ productId: 'p' }, units, typed, listState(undefined, false, undefined))).toBeNull();
  });
  it('is said in the words of the rule the server used, with the lowest price only when it was sent', () => {
    const band = { ok: false, rule: 'minimum_profit' as const };
    expect(lowWords(900, 700, { ...band, lowest_price_minor: 1_200 })).toBe('Too low to sell at: the lowest price allowed is UGX 1,200.');
    expect(lowWords(900, undefined, band)).toBe('Too low to sell at: it is under the minimum profit.');
    expect(lowWords(699, 700, { ok: false, rule: 'at_cost', lowest_price_minor: 700 })).toBe('Too low to sell at: the lowest price allowed is UGX 700.');
    expect(lowWords(699, 700, { ok: false, rule: 'at_cost' })).toBe('This is below the buying price, UGX 700.');
    expect(lowWords(699, undefined, { ok: false, rule: 'at_cost' })).toBe('Too low to sell at: it is below the buying price.');
    expect(lowWords(700, 700, { ok: true, rule: 'minimum_profit' })).toBeNull();
    // Not answered: only who may see profit is told what the phone itself knows.
    expect([lowWords(699, 700, undefined), lowWords(700, 700, undefined), lowWords(699, undefined, undefined)]).toEqual(['This is below the buying price, UGX 700.', null, null]);
  });
  it('judges a package at the size this delivery gives it from now on', () => {
    const p = { id: 'p', unit: 'metre', unit_id: 'metre', packs: [{ unit_id: 'roll', unit: 'roll', factor: '100.000', active: true, purpose: 'both' }] } as Product;
    const [, usual] = unitsOfItem(p, { unitsOn: true, costMinor: 1_000, retailMinor: 1_500 });
    const [, bigger] = unitsOfItem(p, { unitsOn: true, costMinor: 1_000, retailMinor: 1_500, size: () => '120' });
    expect([usual?.costMinor, usual?.holds, bigger?.costMinor, bigger?.holds, bigger?.retailMinor]).toEqual([100_000, '100.000', 120_000, '120', 180_000]);
  });
});
