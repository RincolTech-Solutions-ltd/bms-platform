import { describe, expect, it } from 'vitest';
import { GENERAL, problemWith, problemsOf, toWords, updateOf, type Row } from './profit-bands-state';

// The bands screen's own rules (issue #1064): the derived "to" of each band and the save body. Fabricated amounts.

const money = (minor: number) => `UGX ${minor}`;
const row = (key: number, from: number | null, profit: number | null = 1): Row => ({ key, fromCostMinor: from, minProfitMinor: profit });

describe('profit bands state (issue #1064)', () => {
  it('derives "to" from the next start up, whatever order the rows were typed in', () => {
    const rows = [row(1, 5001), row(2, 0), row(3, 2001)];
    expect(toWords(rows, 2, money)).toBe('UGX 2000');
    expect(toWords(rows, 3, money)).toBe('UGX 5000');
    expect(toWords(rows, 1, money)).toBe('and above');
    expect(toWords([...rows, row(4, null)], 4, money)).toBe('');
  });

  it('checks every set by name and sends the sets with their attachments', () => {
    const sets = [{ key: 9, id: 'set-1', name: ' Cables ', rows: [row(5, 0, 300)], categoryIds: ['c1'], priceListIds: ['l1'] }];
    expect(problemWith([row(1, 0, 500)], sets)).toBeNull();
    expect(problemWith([], [{ ...sets[0]!, name: 'cables' }, { ...sets[0]!, key: 10, id: undefined }])).toBe(
      'Another set is already called Cables. Give each set its own name.',
    );
    expect(updateOf([row(1, 0, 500)], sets)).toEqual({
      bands: [{ from_cost_minor: 0, min_profit_minor: 500 }],
      sets: [{ id: 'set-1', name: 'Cables', bands: [{ from_cost_minor: 0, min_profit_minor: 300 }], category_ids: ['c1'], price_list_ids: ['l1'] }],
    });
  });
});

describe('the folded rows (issue #1787)', () => {
  it('says which row is wrong, so that row stays open', () => {
    const sets = [{ key: 9, name: 'Cables', rows: [row(5, 0, 300)], categoryIds: [], priceListIds: [] }, { key: 10, name: ' ', rows: [row(6, 0, 300)], categoryIds: [], priceListIds: [] }];
    expect([...problemsOf([row(1, 100)], sets).keys()]).toEqual([GENERAL, 10]);
    expect(problemsOf([row(1, 0)], [sets[0]!]).size).toBe(0);
  });
});
