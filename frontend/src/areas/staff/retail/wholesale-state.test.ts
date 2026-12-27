import { describe, expect, it } from 'vitest';
import type { Product } from '../../../api/retail';
import { buildPurchase, type RestockLine } from './restock';
import { forOtherList, listState, listToSend, pricesNow, pricesToSend, shownPrice, typePrice, wholesaleWrong } from './wholesale-state';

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
