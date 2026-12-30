import { describe, expect, it } from 'vitest';
import { RetailError, type Pack, type Product, type SaleLine } from '../../../api/retail';
import { buildPurchase, restockLineProblem, restockTotal, withUnit as restockWithUnit, type RestockLine } from './restock';
import { buildSaleRequest, defaultPrice, draftTotal, lineHint, newLine, withUnit, type Draft } from './sale-state';
import { factorProblem } from './catalogue-packs';
import { showQty } from './maths';
import { baseCostMinor, baseQtyMilli, enteredPriceMinor, enteredQty, packPriceMinor, packsAndPieces, packsAndPiecesMilli, packsAndPiecesProblem, quantityIn, qtyWords, samePack, spellingsOf, standardPack, listedWord, orExistingUnit, stockLimitHint, unitWord, unitWords } from './units-state';

// Units of measure (ADR-033, issue #194): the forms convert with the same rules as the server
// (Quantities.java) so a line is judged before it is sent. Names and amounts are fabricated.

const CARTON = '00000000-0000-4000-8000-0000000000c1';
const BOX = '00000000-0000-4000-8000-0000000000c2';

const pen: Product = {
  id: '00000000-0000-4000-8000-0000000000e1',
  code: 'T-PEN',
  description: 'Test pen',
  unit: 'piece',
  sell_minor: 100,
  cost_minor: 83,
  qty: '100.000',
  packs: [
    { id: 'k1', product_id: 'e1', unit_id: CARTON, unit: 'carton', factor: '12.000', active: true, version: 1 },
    { id: 'k2', product_id: 'e1', unit_id: BOX, unit: 'box', factor: '2.000', active: false, version: 1 },
  ],
};

const draft = (lines: Draft['lines']): Draft => ({ branchId: 'b1', method: 'cash', customerId: '', newBuyerName: '', newBuyerContact: '', dueDate: '', lines });

describe('conversions', () => {
  it('prices a pack from the base price, rounding half up once', () => {
    expect(packPriceMinor(83, '12.000')).toBe(996);
    expect(packPriceMinor(85, '12.500')).toBe(1063);
    expect(packPriceMinor(85, '12.250')).toBe(1041);
  });

  it('divides a pack cost by the factor, rounding half up', () => {
    expect(baseCostMinor(1000, '12.000')).toBe(83);
    expect(baseCostMinor(1002, '12.000')).toBe(84);
    expect(baseCostMinor(5, '2.000')).toBe(3);
    expect(baseCostMinor(1, '1000.000')).toBe(0);
  });

  it('converts a quantity exactly or not at all', () => {
    expect(baseQtyMilli(2000, '12.000')).toBe(24000);
    expect(baseQtyMilli(1, '1.500')).toBeNull(); // 0.001 of a pack of 1.5 is 0.0015
    expect(baseQtyMilli(2000, '1.500')).toBe(3000);
    expect(baseQtyMilli(99_999_999_999_999, '2.000')).toBeNull(); // does not fit numeric(14,3)
  });

  it('accepts a factor above zero with at most three places', () => {
    expect(factorProblem('12')).toBeNull();
    expect(factorProblem('12.5')).toBeNull();
    expect(factorProblem('0')).not.toBeNull();
    expect(factorProblem('0.5')).not.toBeNull(); // a pack holds at least one base unit
    expect(factorProblem('1')).toBeNull();
    expect(factorProblem('12,5')).not.toBeNull(); // a comma is refused, never dropped
    expect(factorProblem('1.2345')).not.toBeNull();
    expect(factorProblem('abc')).not.toBeNull();
  });
});

describe('the sale form with a pack', () => {
  it('prices a carton at the sell price times the factor and totals the line in cartons', () => {
    const line = withUnit(newLine(pen), CARTON);
    expect(line.price).toBe('1200');
    expect(defaultPrice(pen, CARTON)).toBe(1200);
    expect(draftTotal([{ ...line, qty: '2' }])).toBe(2400);
  });

  it('sends the unit, and the price only when it is not the default for that unit', () => {
    const line = { ...withUnit(newLine(pen), CARTON), qty: '2' };
    expect(buildSaleRequest(draft([line])).lines[0]).toEqual({ product_id: pen.id, qty: '2.000', unit_id: CARTON });
    expect(buildSaleRequest(draft([{ ...line, price: '1100' }])).lines[0]).toEqual({ product_id: pen.id, qty: '2.000', unit_id: CARTON, unit_price_minor: 1100 });
  });

  it('sends a base unit line exactly as before', () => {
    expect(buildSaleRequest(draft([newLine(pen)])).lines[0]).toEqual({ product_id: pen.id, qty: '1.000' });
  });

  it('ignores a unit that is switched off or not a pack of the item', () => {
    const line = { ...newLine(pen), unitId: BOX };
    expect(buildSaleRequest(draft([line])).lines[0]).toEqual({ product_id: pen.id, qty: '1.000' });
  });

  it('warns in base units: stock is counted in pieces', () => {
    const line = { ...withUnit(newLine(pen), CARTON), qty: '8' }; // 96 pieces of 100
    expect(lineHint(line, true)).toBeNull();
    // Issue #1340: a carton line is told its limit in cartons and pieces, not in pieces alone.
    expect(lineHint({ ...line, qty: '9' }, true)).toBe('Only 8 cartons and 4 pieces (100 pieces) in stock at this branch.'); // 108 pieces
  });

  it('judges the price floor on the line total, not on the rounded price per piece', () => {
    const base = { ...withUnit(newLine(pen), CARTON), qty: '1' };
    expect(lineHint({ ...base, price: '996' }, true)).toBe('The price must be above what the item cost.'); // 996 = 12 x 83
    expect(lineHint({ ...base, price: '997' }, true)).toBeNull(); // 997 / 12 rounds to 83, still above cost
    const listed = { product_id: pen.id, qty: '1.000', unit_price_minor: 996, price_source: 'list' as const };
    expect(lineHint({ ...base, price: '996' }, true, listed)).toBeNull();
    expect(lineHint({ ...base, price: '995' }, true, listed)).toBe('The price is below what the item cost.');
    // What follows from a single price at the cost stands, also when it rounds to a little less (issue #1787).
    expect(lineHint({ ...base, price: '995' }, true, { ...listed, unit_price_minor: 995, piece_price_minor: 83 })).toBeNull();
  });

  it('refuses a quantity that does not convert exactly', () => {
    const odd: Product = { ...pen, packs: [{ id: 'k3', product_id: 'e1', unit_id: BOX, unit: 'box', factor: '1.500', active: true, version: 1 }] };
    const line = { ...withUnit(newLine(odd), BOX), qty: '0.001', price: '10' };
    expect(lineHint(line, true)).toContain('does not convert exactly');
  });
});

describe('the receipt shows the unit used', () => {
  const packLine: SaleLine = { qty: '24.000', unit_price_minor: 100, line_total_minor: 2400, sale_unit: 'carton', sale_qty: '2.000', sale_unit_price_minor: 1200, unit_factor: '12.000' };
  it('names the pack, its quantity and its price', () => {
    expect(enteredQty(packLine)).toBe('2 cartons');
    expect(enteredPriceMinor(packLine)).toBe(1200);
  });
  it('shows an older line in its base unit', () => {
    const old: SaleLine = { qty: '3.500', unit_price_minor: 100, line_total_minor: 350 };
    expect(enteredQty(old)).toBe('3.5');
    expect(enteredPriceMinor(old)).toBe(100);
  });
});

describe('the restock form with a pack', () => {
  const line = (over: Partial<RestockLine> = {}): RestockLine => ({ product: pen, cost: '83', sell: '100', qtyByBranch: { b1: '3' }, ...over });

  it('moves the cost to the pack equivalent when the unit changes', () => {
    expect(restockWithUnit(line(), CARTON).cost).toBe('996');
    expect(restockWithUnit(line({ unitId: CARTON, cost: '996' }), '').cost).toBe('83');
  });

  it('sends the unit with the cost per pack and the quantity in packs', () => {
    const request = buildPurchase({ supplierId: '', purchasedOn: '2026-01-15', method: 'cash', lines: [line({ unitId: CARTON, cost: '1000' })] });
    expect(request.lines[0]).toMatchObject({ product_id: pen.id, unit_id: CARTON, cost_minor: 1000, sell_minor: 100, qty_by_branch: [{ branch_id: 'b1', qty: '3.000' }] });
    expect(restockTotal([line({ unitId: CARTON, cost: '1000' })])).toBe(3000);
  });

  it('sends a base unit line without a unit', () => {
    const request = buildPurchase({ supplierId: '', purchasedOn: '2026-01-15', method: 'cash', lines: [line()] });
    expect(request.lines[0]).not.toHaveProperty('unit_id');
  });

  it('refuses a pack quantity that does not convert exactly', () => {
    const odd: Product = { ...pen, packs: [{ id: 'k3', product_id: 'e1', unit_id: BOX, unit: 'box', factor: '1.500', active: true, version: 1 }] };
    expect(restockLineProblem({ product: odd, unitId: BOX, cost: '100', sell: '100', qtyByBranch: { b1: '0.001' } })).toContain('does not convert exactly');
    expect(restockLineProblem({ product: odd, unitId: BOX, cost: '100', sell: '100', qtyByBranch: { b1: '3' } })).toBeNull();
  });

  // Review of #687, round 5: Buy stock's words never show a short code a shop typed.
  it('says a short code unit and pack in full words in its problems', () => {
    const short: Product = { ...pen, unit: 'pc', packs: [{ id: 'k4', product_id: 'e1', unit_id: BOX, unit: 'ctn', factor: '2.500', active: true, version: 1 }] };
    const odd = restockLineProblem({ product: short, unitId: BOX, cost: '100', sell: '100', qtyByBranch: { b1: '0.001' } }) ?? '';
    const noSize = restockLineProblem({ product: short, unitId: BOX, cost: '100', sell: '100', qtyByBranch: { b1: '1' }, packSize: '' }) ?? '';
    expect(odd).toContain('to pieces');
    expect(noSize).toContain('pieces were in each carton');
    expect(`${odd} ${noSize}`).not.toMatch(/\bpcs?\b|\bctn\b/);
  });
});

describe('stock in packs and pieces (issue #650)', () => {
  const carton = { unit: 'Carton', factor: '24.000' };
  it('shows whole packs, the pieces left and the total', () => {
    // Review of #710: one casing, the words of a sentence in lower case whatever the unit is named.
    expect(packsAndPieces('127.000', 'Piece', carton)).toBe('5 cartons and 7 pieces (127 pieces)');
    expect(packsAndPieces('24.000', 'Piece', carton)).toBe('1 carton (24 pieces)');
    expect(packsAndPieces('25.000', 'Piece', carton)).toBe('1 carton and 1 piece (25 pieces)');
    expect(packsAndPieces('48.500', 'Piece', carton)).toBe('2 cartons and 0.5 pieces (48.5 pieces)');
  });
  it('reads part of a pack and nothing in the base unit only', () => {
    expect(packsAndPieces('7.000', 'Piece', carton)).toBe('7 pieces');
    expect(packsAndPieces('1.000', 'Piece', carton)).toBe('1 piece');
    expect(packsAndPieces('0.000', 'Piece', carton)).toBe('0 pieces');
  });
  it('says how far short a negative stock is', () => {
    expect(packsAndPieces('-27.000', 'Piece', carton)).toBe('1 carton and 3 pieces short (27 pieces short)');
    expect(packsAndPieces('-3.000', 'Piece', carton)).toBe('3 pieces short');
  });
  it('shows an item with no pack in its unit in full words with a correct plural (issue #680)', () => {
    expect(packsAndPieces('127.000', 'Piece', undefined)).toBe('127 pieces');
    expect(packsAndPieces('1.000', 'Piece', undefined)).toBe('1 piece');
    expect(packsAndPieces('-1.000', 'Piece', undefined)).toBe('-1 piece');
    expect(packsAndPieces('8.000', 'piece', undefined)).toBe('8 pieces');
    expect(packsAndPieces('5.000', 'Piece', { unit: 'Pair', factor: '1.000' })).toBe('5 pieces');
    expect(packsAndPieces('5.000', undefined, carton)).toBe('5');
    expect(quantityIn('2.500', 'metre')).toBe('2.5 metres');
    expect(quantityIn('3.000', 'box')).toBe('3 boxes');
  });
  it('says a short code a shop typed as its full word, singular for exactly one (issue #680)', () => {
    expect(quantityIn('8.000', 'pc')).toBe('8 pieces');
    expect(quantityIn('1.000', 'pc')).toBe('1 piece');
    expect(quantityIn('12.000', 'PCS')).toBe('12 pieces');
    expect(quantityIn('2.000', 'ltr')).toBe('2 litres');
    expect(quantityIn('1.000', 'Kg')).toBe('1 kilogram');
    expect(quantityIn('3.000', 'ctn')).toBe('3 cartons');
    // The unit alone, as Sell, Buy stock and the packs page show it (review of #687).
    expect(unitWord('pc')).toBe('piece');
    expect(unitWord('ctn')).toBe('carton');
    expect(unitWord('Bulb')).toBe('Bulb');
    expect(unitWords('pc')).toBe('pieces');
    // Issue #698: from the one list the server reads too; "pce" and "mtrs" are new there, "liter" names litre but is shown as typed.
    expect(unitWord('PCE')).toBe('piece');
    expect(unitWords('mtrs')).toBe('metres');
    expect(unitWord('liter')).toBe('liter');
    expect(listedWord(' Liters ')).toBe('litre');
    expect(listedWord('Tray')).toBe('tray');
    expect(spellingsOf('carton')).toEqual(['carton', 'cartons', 'ctn', 'ctns']);
  });

  it('chooses the unit a refusal names, and leaves one that names none an error (review of #715)', async () => {
    const named = new RetailError('You already have Piece.', 409, 'unit_exists', { existing_id: 'u1', existing_name: 'Piece', existing_active: true });
    await expect(orExistingUnit(Promise.reject(named))).resolves.toMatchObject({ id: 'u1', name: 'Piece', reused: true });
    const unnamed = new RetailError('A unit with this name was added a moment ago. Reload the units.', 409, 'unit_exists', {});
    await expect(orExistingUnit(Promise.reject(unnamed))).rejects.toBe(unnamed);
    const off = new RetailError('You already have Piece.', 409, 'unit_exists', { existing_id: 'u1', existing_name: 'Piece', existing_active: false });
    await expect(orExistingUnit(Promise.reject(off))).rejects.toThrow('You already have Piece, switched off. Switch it on in Units.');
    expect(unitWords(undefined)).toBe('');
  });
  it('works with a pack of a decimal size', () => {
    expect(packsAndPieces('26.000', 'Kilogram', { unit: 'Sack', factor: '12.500' })).toBe('2 sacks and 1 kilogram (26 kilograms)');
    expect(packsAndPieces('26.000', 'kg', { unit: 'Sack', factor: '12.500' })).toBe('2 sacks and 1 kilogram (26 kilograms)');
  });
  it('reads packs and pieces as one quantity in pieces', () => {
    expect(packsAndPiecesMilli('5', '7', carton)).toBe(127_000);
    expect(packsAndPiecesMilli('5', '', carton)).toBe(120_000);
    expect(packsAndPiecesMilli('', '127', carton)).toBe(127_000);
    expect(packsAndPiecesMilli('0', '0', carton)).toBe(0);
    expect(packsAndPiecesMilli('2', '0.5', carton)).toBe(48_500);
    expect(packsAndPiecesMilli('', '', carton)).toBeNull();
    expect(packsAndPiecesMilli('1.5', '', carton)).toBeNull();
    expect(packsAndPiecesMilli('2', 'x', carton)).toBeNull();
    expect(packsAndPiecesMilli('99999999999999', '', carton)).toBeNull();
  });
  it('says plainly what cannot be read', () => {
    expect(packsAndPiecesProblem('1.5', '', 'Piece', 'Carton')).toBe('Type whole cartons, and the rest in pieces.');
    expect(packsAndPiecesProblem('2', 'x', 'Piece', 'Carton')).toBe('Type pieces as a number, with at most three decimals.');
    expect(packsAndPiecesProblem('2', '3', 'Piece', 'Carton')).toBeNull();
  });
  it('takes the pack the server marks standard, while it is active and holds more than one', () => {
    const [carton, box] = (pen.packs ?? []) as [Pack, Pack];
    expect(standardPack(pen)).toBeUndefined();
    expect(standardPack({ ...pen, packs: [{ ...carton, standard: true }, box] })?.unit).toBe('carton');
    expect(standardPack({ ...pen, packs: [carton, { ...box, standard: true }] })).toBeUndefined();
    expect(standardPack({ ...pen, packs: [{ ...carton, factor: '1.000', standard: true }] })).toBeUndefined();
    expect(standardPack({ ...pen, packs: undefined })).toBeUndefined();
  });
  it('only reads the flag the server sets, never ranking the packs itself (#660)', () => {
    // The rule lives in the server's one subquery and RetailUnitsIT pins its cases; these are the two payloads that IT asserts.
    // A client that ranked by size would take the carton in the second; a client that ranked by usual pack could not, since
    // a pack carries no usual pack. So the PWA takes whichever pack is marked, even the smaller one.
    const box: Pack = { id: 'k2', product_id: 'e1', unit_id: BOX, unit: 'box', factor: '10.000', active: true, version: 1, purpose: 'both' };
    const carton: Pack = { id: 'k1', product_id: 'e1', unit_id: CARTON, unit: 'carton', factor: '24.000', active: true, version: 1, purpose: 'both' };
    expect(standardPack({ ...pen, packs: [box, { ...carton, standard: true }] })?.unit).toBe('carton');
    expect(standardPack({ ...pen, packs: [{ ...box, standard: true }, carton] })?.unit).toBe('box');
    expect(standardPack({ ...pen, packs: [box, carton] })).toBeUndefined();
  });
  it('tells a pack changed in unit or size from the same one', () => {
    expect(samePack({ unit: 'Carton', factor: '24' }, { unit: 'Carton', factor: '24.000' })).toBe(true);
    expect(samePack({ unit: 'Carton', factor: '24.000' }, { unit: 'Carton', factor: '30.000' })).toBe(false);
    expect(samePack({ unit: 'Carton', factor: '24.000' }, { unit: 'Dozen', factor: '24.000' })).toBe(false);
    expect(samePack({ unit: 'Carton', factor: '24.000' }, undefined)).toBe(false);
  });
});

// Issue #1201: Sell's item picker said "2 piece" where My stock says "2 pieces"; every count with its unit goes through qtyWords.
describe('qtyWords', () => {
  it('makes the unit plural after any count but exactly one, lower case, as My stock writes it', () => {
    expect(qtyWords('2.000', 'piece')).toBe('2 pieces');
    expect(qtyWords('1.000', 'piece')).toBe('1 piece');
    expect(qtyWords('0', 'piece')).toBe('0 pieces');
    expect(qtyWords('28', 'Piece')).toBe('28 pieces');
    expect(qtyWords('3.000', 'pc')).toBe('3 pieces');
    expect(qtyWords('-1.000', 'box')).toBe('-1 box');
    expect(qtyWords('2.500', 'metre')).toBe('2.5 metres');
  });

  // Review of #1208: only the unit word changes; the number is exactly what showQty writes, big, decimal or negative.
  it('writes the number exactly as showQty does', () => {
    for (const qty of ['0', '1.000', '-1.000', '-2.000', '2.500', '0.250', '1500.000', '1234567.125', '-0.500', '12', '1,500']) {
      for (const unit of ['piece', 'Pair', 'kg', 'roll']) {
        expect(qtyWords(qty, unit).startsWith(`${showQty(qty)} `), `${qty} ${unit}`).toBe(true);
        expect(quantityIn(qty, unit).startsWith(`${showQty(qty)} `), `${qty} ${unit}`).toBe(true);
      }
      expect(qtyWords(qty, undefined)).toBe(showQty(qty));
    }
    // One is singular whatever its sign; every other count is plural.
    expect(qtyWords('-1.000', 'box')).toBe('-1 box');
    expect(qtyWords('-2.000', 'box')).toBe('-2 boxes');
    expect(qtyWords('1500.000', 'piece')).toBe('1500 pieces');
  });

  it('never adds an s to a code it does not know or a unit already plural', () => {
    expect(qtyWords('3.000', 'kg')).toBe('3 kilograms');
    expect(qtyWords('3.000', 'kgs')).toBe('3 kilograms');
    expect(qtyWords('3.000', 'kilos')).toBe('3 kilos');
    expect(qtyWords('3.000', 'g')).toBe('3 g');
    expect(qtyWords('3.000', 'l')).toBe('3 l');
    expect(qtyWords('2.000', 'Pairs')).toBe('2 pairs');
    expect(qtyWords('2.000', 'bags')).toBe('2 bags');
    expect(qtyWords('2.000', 'glass')).toBe('2 glasses');
    expect(qtyWords('2.000', 'bunch')).toBe('2 bunches');
    expect(unitWords('kgs')).toBe('kilograms');
    expect(unitWords('bags')).toBe('bags');
    expect(unitWords('g')).toBe('g');
  });

  it('says the count alone when there is no unit', () => {
    expect(qtyWords('4.000', undefined)).toBe('4');
    expect(qtyWords('4.000', '')).toBe('4');
  });
});


describe('more than the branch holds (issue #1306)', () => {
  it('says out of stock at zero or below, never "Only 0 Piece"', () => {
    expect(stockLimitHint('0.000', 'Piece')).toBe('Out of stock at this branch.');
    expect(stockLimitHint('-2.000', 'Piece')).toBe('Out of stock at this branch.');
    expect(stockLimitHint('0.000', undefined)).toBe('Out of stock at this branch.');
    expect(stockLimitHint('0.000', 'Piece', { unit: 'Carton', factor: '12' })).toBe('Out of stock at this branch.');
  });

  it('says one in the singular and more in the plural, in lower case', () => {
    expect(stockLimitHint('1.000', 'Piece')).toBe('Only 1 piece in stock at this branch.');
    expect(stockLimitHint('2.000', 'Piece')).toBe('Only 2 pieces in stock at this branch.');
    expect(stockLimitHint('12.000', 'pc')).toBe('Only 12 pieces in stock at this branch.');
    expect(stockLimitHint('1.000', 'roll')).toBe('Only 1 roll in stock at this branch.');
    expect(stockLimitHint('3.000', 'roll')).toBe('Only 3 rolls in stock at this branch.');
    expect(stockLimitHint('0.500', 'kg')).toBe('Only 0.5 kilograms in stock at this branch.');
  });

  it('counts items when the item has no unit', () => {
    expect(stockLimitHint('1.000', undefined)).toBe('Only 1 item in stock at this branch.');
    expect(stockLimitHint('4.000', '')).toBe('Only 4 items in stock at this branch.');
  });

  it('on the sale form, the line over the stock says it the same way', () => {
    expect(lineHint({ ...newLine({ ...pen, qty: '0.000' }), qty: '1' }, true)).toBe('Out of stock at this branch.');
    expect(lineHint({ ...newLine({ ...pen, qty: '-1.000' }), qty: '1' }, true)).toBe('Out of stock at this branch.');
    expect(lineHint({ ...newLine({ ...pen, qty: '1.000' }), qty: '2' }, true)).toBe('Only 1 piece in stock at this branch.');
    expect(lineHint({ ...newLine({ ...pen, qty: '5.000' }), qty: '6' }, true)).toBe('Only 5 pieces in stock at this branch.');
  });
});
