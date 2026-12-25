import { describe, expect, it } from 'vitest';
import { filterItems, otherNameMatched } from './itemFilter';

// Issue #999: the phone's own item search. Fabricated items.

interface Item { name: string; code: string }
const texts = (i: Item) => [i.name, i.code];
const items: Item[] = [
  { name: 'Test Bulb 9W Warm', code: 'TST-0001' },
  { name: 'Test Lamp 15W', code: 'TST-0002' },
  { name: 'Test Café Plug', code: 'TST-0003' },
  { name: 'Warm Glow Strip', code: 'GLW-0004' },
];

describe('filterItems', () => {
  it('keeps the whole list for no words', () => {
    expect(filterItems(items, '', texts)).toEqual(items);
    expect(filterItems(items, '   ', texts)).toEqual(items);
  });

  it('matches words in any order on the name, and the whole code', () => {
    expect(filterItems(items, 'warm bulb', texts).map((i) => i.code)).toEqual(['TST-0001']);
    expect(filterItems(items, 'bulb warm', texts).map((i) => i.code)).toEqual(['TST-0001']);
    expect(filterItems(items, '9w test', texts).map((i) => i.code)).toEqual(['TST-0001']);
    expect(filterItems(items, 'glw-0004', texts).map((i) => i.name)).toEqual(['Warm Glow Strip']);
  });

  it('ignores case and accents, and the spaces around and between words', () => {
    expect(filterItems(items, 'CAFE', texts).map((i) => i.code)).toEqual(['TST-0003']);
    expect(filterItems(items, '  LAMP   15w ', texts).map((i) => i.code)).toEqual(['TST-0002']);
  });

  it('finds nothing when one word is missing', () => {
    expect(filterItems(items, 'bulb lamp', texts)).toEqual([]);
  });

  it('puts a name that starts with the first word, or the exact code, before the rest', () => {
    expect(filterItems(items, 'warm', texts).map((i) => i.code)).toEqual(['GLW-0004', 'TST-0001']);
    expect(filterItems(items, 'tst-0002', texts).map((i) => i.code)).toEqual(['TST-0002']);
  });

  it('puts the item whose code is the whole typed text above every name match', () => {
    const coded: Item[] = [{ name: 'Test Tst-0001 Holder', code: 'TST-0009' }, ...items];
    expect(filterItems(coded, 'TST-0001', texts).map((i) => i.code)).toEqual(['TST-0001', 'TST-0009']);
  });

  it('filters 5,000 items in a few milliseconds a key', () => {
    const many: Item[] = Array.from({ length: 5000 }, (_, i) => ({ name: `Test item number ${i} blue`, code: `TST-${String(i).padStart(4, '0')}` }));
    filterItems(many, 'warm up', texts);
    const start = performance.now();
    for (const typed of ['t', 'te', 'tes', 'test', 'test b', 'test bl', 'test blue 49']) filterItems(many, typed, texts);
    expect((performance.now() - start) / 7).toBeLessThan(25);
    expect(filterItems(many, 'blue 4999', texts)).toHaveLength(1);
  });
});

// Issue #1544: a typed word matches only the start of a word of the name, never letters inside a word, and the code only whole.
// Fabricated items.
describe('filterItems word start', () => {
  const blender: Item = { name: 'Saachi Blender', code: 'BLN-0007' };
  const battery: Item = { name: 'PLUTO AA', code: 'b3' };
  const remote: Item = { name: 'LG Remote', code: 'AA13' };
  const triple: Item = { name: 'Testa Cell (AAA) 4-pack', code: 'TST-0201' };
  const list = [blender, battery, remote, triple];

  it('finds a word by its start, not letters inside a word or in the code', () => {
    expect(filterItems(list, 'aa', texts)).toEqual([battery, triple]);
    expect(filterItems([blender], 'aa', texts)).toEqual([]);
    expect(filterItems([remote], 'aa', texts)).toEqual([]);
    expect(filterItems([remote], 'mote', texts)).toEqual([]);
  });

  it('starts a word after punctuation', () => {
    expect(filterItems(list, 'aaa', texts)).toEqual([triple]);
    expect(filterItems(list, 'pack', texts)).toEqual([triple]);
    expect(filterItems(list, '4-pa', texts)).toEqual([triple]);
  });

  it('finds an item by its whole code, at the top', () => {
    expect(filterItems(list, 'aa13', texts)).toEqual([remote]);
    expect(filterItems([...list, { name: 'Test Aa13 Cover', code: 'TST-0202' }], 'AA13', texts)[0]).toBe(remote);
    expect(filterItems(list, 'BLN-0007', texts)).toEqual([blender]);
    expect(filterItems(list, 'bln', texts)).toEqual([]);
  });

  it('takes words in any order, case and accents folded', () => {
    expect(filterItems(list, 'remote lg', texts)).toEqual([remote]);
    expect(filterItems(list, 'LG REM', texts)).toEqual([remote]);
    expect(filterItems([{ name: 'Test Crème Pot', code: 'TST-0203' }], 'CREM', texts)).toHaveLength(1);
    expect(filterItems([{ name: 'Test Crème Pot', code: 'TST-0203' }], 'reme', texts)).toEqual([]);
  });

  it('finds an extra text (a category) by the start of its words', () => {
    const three = (i: Item) => [i.name, i.code, 'Test Kitchen-Ware'];
    const fresh = { ...blender }; // its own object: the folded texts are kept per object
    expect(filterItems([fresh], 'ware', three)).toEqual([fresh]);
    expect(filterItems([fresh], 'itchen', three)).toEqual([]);
  });
});

// Issue #1286: other names are found too, after every item its own name or code matches. Fabricated names.
describe('filterItems with other names', () => {
  interface Named { name: string; code: string; others?: string[] }
  const own = (i: Named) => [i.name, i.code];
  const others = (i: Named) => i.others;
  const shoe: Named = { name: 'Test Brake Shoe', code: 'TST-0101', others: ['Test Mpapula'] };
  const bracket: Named = { name: 'Test Mpapula Bracket', code: 'TST-0102' };
  const cover: Named = { name: 'Test Chain Cover', code: 'TST-0103', others: ['Test Kifuba', 'Test Gogo'] };
  const list = [shoe, bracket, cover];

  it('ranks an other-name match after every own-name match', () => {
    expect(filterItems(list, 'mpapula', own, others)).toEqual([bracket, shoe]);
  });

  it('finds an item by any of its other names, words in any order', () => {
    expect(filterItems(list, 'kifuba', own, others)).toEqual([cover]);
    expect(filterItems(list, 'gogo test', own, others)).toEqual([cover]);
  });

  it('finds nothing by other names when none are passed', () => {
    expect(filterItems([{ ...cover }], 'kifuba', own)).toEqual([]);
  });

  it('matches other names by the start of a word only (issue #1544)', () => {
    expect(filterItems(list, 'fuba', own, others)).toEqual([]);
    expect(filterItems(list, 'kif', own, others)).toEqual([cover]);
    expect(otherNameMatched(own(cover), cover.others, 'fuba')).toBeNull();
    expect(otherNameMatched(own(cover), cover.others, 'KIF')).toBe('Test Kifuba');
    expect(otherNameMatched(own(cover), cover.others, 'tst-0103')).toBeNull();
  });

  it('names the other name only when the own texts do not explain the match', () => {
    expect(otherNameMatched(own(cover), cover.others, 'kifuba')).toBe('Test Kifuba');
    expect(otherNameMatched(own(cover), cover.others, 'chain')).toBeNull();
    expect(otherNameMatched(own(bracket), bracket.others, 'mpapula')).toBeNull();
    expect(otherNameMatched(own(cover), cover.others, '')).toBeNull();
  });
});

// Issue #1546: typed text with a digit or a dash also finds an item by the start of its code, after the name matches. Fabricated.
describe('filterItems code prefix', () => {
  const remote: Item = { name: 'LG Remote', code: 'AA13' };
  const master: Item = { name: 'Master Remote', code: 'AA12' };
  const pack: Item = { name: 'Test AA1 Pack', code: 'TST-0301' };
  const battery: Item = { name: 'PLUTO AA', code: 'b3' };
  const blenders: Item[] = ['0006', '0007', '0008'].map((n) => ({ name: `Test Blender ${n.slice(-1)}`, code: `BLN-${n}` }));
  const list = [remote, master, pack, battery, ...blenders];

  it('keeps plain letters off the code', () => {
    expect(filterItems(list, 'aa', texts)).toEqual([pack, battery]);
  });

  it('finds codes that start with the typed text, after any name matches', () => {
    expect(filterItems(list, 'aa1', texts)).toEqual([pack, remote, master]);
    expect(filterItems(list, ' AA1 ', texts)).toEqual([pack, remote, master]);
  });

  it('finds every code of a dashed prefix', () => {
    expect(filterItems(list, 'bln-0', texts)).toEqual(blenders);
  });

  it('puts the whole code first', () => {
    expect(filterItems(list, 'aa13', texts)).toEqual([remote]);
    expect(filterItems([master, remote, { name: 'Test Remote', code: 'AA130' }], 'aa13', texts).map((i) => i.code)).toEqual(['AA13', 'AA130']);
  });

  it('lists a name match once, in its name bucket', () => {
    const both: Item = { name: 'Aa1 Charger', code: 'AA14' };
    expect(filterItems([remote, both], 'aa1', texts)).toEqual([both, remote]);
  });

  it('compares a stored code trimmed and its spaces collapsed', () => {
    const spaced: Item = { name: 'Test Spaced', code: '  TST  0401 ' };
    expect(filterItems([spaced], 'tst 0401', texts)).toEqual([spaced]);
    expect(filterItems([{ ...spaced }], 'tst 04', texts)).toHaveLength(1);
    expect(filterItems([{ name: 'Test Spaced', code: ' TST-0402 ' }], 'tst-04', texts)).toHaveLength(1);
  });

  it('names no other name when the start of the code explains the match', () => {
    const others = ['Test Aa1 Kifaa'];
    expect(otherNameMatched([remote.name, remote.code], others, 'aa1')).toBeNull();
    expect(otherNameMatched([remote.name, 'TST-0501'], others, 'aa1')).toBe('Test Aa1 Kifaa');
  });

  it('ranks a code prefix before an item found only by another name', () => {
    const named = { name: 'Test Holder', code: 'TST-0601', also: ['Aa1 Holder'] };
    const coded = { name: 'Test Cap', code: 'AA19', also: [] as string[] };
    const t = (i: typeof named) => [i.name, i.code];
    expect(filterItems([named, coded], 'aa1', t, (i) => i.also)).toEqual([coded, named]);
  });
});
