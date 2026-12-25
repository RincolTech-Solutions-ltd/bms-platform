import { describe, expect, it } from 'vitest';
import shared from './itemFilter.cases.json';
import { filterItems } from './itemFilter';

// Issue #1548: the phone and the server find the same items in the same order. The server runs this same file against the database
// (ItemSearchCasesIT), so a change of the rule on one side only fails a test.

interface Item { code: string; name: string; category?: string; others?: string[] }

describe.each(shared.groups)('the one item search: $name', ({ items, cases }) => {
  it.each(cases)('"$typed" finds $found', ({ typed, found }) => {
    const list: Item[] = items;
    expect(filterItems(list, typed, (i) => [i.name, i.code, i.category || 'Zz Shelf'], (i) => i.others).map((i) => i.code)).toEqual(found);
  });
});
