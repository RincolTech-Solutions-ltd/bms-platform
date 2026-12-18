import { describe, expect, it } from 'vitest';
import { marginPercent, marginTags, marginWords, sortByMargin, type MarginFigures } from './sales-margin-state';

// The one margin helper of All sales (issue #1252): profit divided by sales as a whole percent, the words, the tags and the
// sort. Fabricated figures.

const f = (salesMinor: number | undefined, profitMinor: number | undefined): MarginFigures => ({ salesMinor, profitMinor });

describe('the margin of a row', () => {
  it('is profit divided by sales, as a whole percent', () => {
    expect(marginPercent(f(10_000, 2_840))).toBe(28);
    expect(marginPercent(f(10_000, 2_850))).toBe(29);
    expect(marginPercent(f(3_000, 1_000))).toBe(33);
    expect(marginPercent(f(5_000, -500))).toBe(-10);
  });

  it('is not said with no sales or no profit sent, never a division by zero', () => {
    expect(marginPercent(f(0, 0))).toBeNull();
    expect(marginPercent(f(undefined, 100))).toBeNull();
    expect(marginPercent(f(1_000, undefined))).toBeNull();
    expect(marginWords(f(0, 0))).toBe('-');
    expect(marginWords(f(10_000, 2_840))).toBe('28% of sales');
  });
});

describe('the tags and the sort', () => {
  const rows = [
    { key: 'a', fig: f(10_000, 2_800) },
    { key: 'b', fig: f(4_000, 2_000) },
    { key: 'c', fig: f(8_000, 800) },
    { key: 'd', fig: f(0, 0) },
  ];

  it('tags the best and the lowest margin, by the exact figure', () => {
    const tags = marginTags(rows, (r) => r.key, (r) => r.fig);
    expect([...tags.entries()]).toEqual([['b', 'best'], ['c', 'lowest']]);
    // Two rows that round to the same percent are still told apart.
    const close = marginTags([{ key: 'x', fig: f(1_000, 284) }, { key: 'y', fig: f(1_000, 281) }], (r) => r.key, (r) => r.fig);
    expect(close.get('x')).toBe('best');
    expect(close.get('y')).toBe('lowest');
  });

  it('tags nothing when fewer than two rows have a margin or they are all the same', () => {
    expect(marginTags([rows[0]!, rows[3]!], (r) => r.key, (r) => r.fig).size).toBe(0);
    expect(marginTags([{ key: 'x', fig: f(1_000, 250) }, { key: 'y', fig: f(2_000, 500) }], (r) => r.key, (r) => r.fig).size).toBe(0);
  });

  it('sorts by profit or by margin, largest first, rows without one last, ties in the order sent', () => {
    expect(sortByMargin(rows, 'profit', (r) => r.fig).map((r) => r.key)).toEqual(['a', 'b', 'c', 'd']);
    expect(sortByMargin(rows, 'margin', (r) => r.fig).map((r) => r.key)).toEqual(['b', 'a', 'c', 'd']);
    const tie = [{ key: 'x', fig: f(1_000, 100) }, { key: 'y', fig: f(1_000, 100) }, { key: 'z', fig: f(1_000, undefined) }];
    expect(sortByMargin(tie, 'margin', (r) => r.fig).map((r) => r.key)).toEqual(['x', 'y', 'z']);
    expect(sortByMargin(tie, 'profit', (r) => r.fig).map((r) => r.key)).toEqual(['x', 'y', 'z']);
  });
});
