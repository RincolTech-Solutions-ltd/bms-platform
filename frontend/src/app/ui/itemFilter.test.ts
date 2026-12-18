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

  it('matches words in any order, on the name and on the code', () => {
    expect(filterItems(items, 'warm bulb', texts).map((i) => i.code)).toEqual(['TST-0001']);
    expect(filterItems(items, 'bulb warm', texts).map((i) => i.code)).toEqual(['TST-0001']);
    expect(filterItems(items, '9w tst', texts).map((i) => i.code)).toEqual(['TST-0001']);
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

  it('filters 5,000 items in a few milliseconds a key', () => {
    const many: Item[] = Array.from({ length: 5000 }, (_, i) => ({ name: `Test item number ${i} blue`, code: `TST-${String(i).padStart(4, '0')}` }));
    filterItems(many, 'warm up', texts);
    const start = performance.now();
    for (const typed of ['t', 'te', 'tes', 'test', 'test b', 'test bl', 'test blue 49']) filterItems(many, typed, texts);
    expect((performance.now() - start) / 7).toBeLessThan(25);
    expect(filterItems(many, 'blue 4999', texts)).toHaveLength(1);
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

  it('names the other name only when the own texts do not explain the match', () => {
    expect(otherNameMatched(own(cover), cover.others, 'kifuba')).toBe('Test Kifuba');
    expect(otherNameMatched(own(cover), cover.others, 'chain')).toBeNull();
    expect(otherNameMatched(own(bracket), bracket.others, 'mpapula')).toBeNull();
    expect(otherNameMatched(own(cover), cover.others, '')).toBeNull();
  });
});
