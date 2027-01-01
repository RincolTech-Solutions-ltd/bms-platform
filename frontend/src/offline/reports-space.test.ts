import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { entryOf, keptForReading, merged, neverKept, type ReadEntry } from './read-cache';

// Issue #1864: the reports kept for reading offline have a space of their own, so a long one never pushes out what the daily work needs.

const NOW = Date.parse('2026-12-30T09:00:00Z');
const read = (key: unknown[], chars: number, at = NOW): ReadEntry => {
  const client = new QueryClient();
  client.setQueryData(key, 'x'.repeat(chars), { updatedAt: at });
  return entryOf(client.getQueryCache().find({ queryKey: key })!, NOW)!;
};
const parts = (kept: ReadEntry[]) => kept.map((e) => e.queryKey[1]);
const size = (e: ReadEntry) => (e.state.data as string).length;

describe('the space for figures kept on the phone', () => {
  it('a new long report pushes out an older report, never the stock or the sales', () => {
    const kept = merged([read(['retail', 'stock', 'b1'], 60, NOW - 9_000), read(['retail', 'sales', {}], 40, NOW - 8_000), read(['retail', 'valuation', 'b1'], 60, NOW - 7_000)], [read(['retail', 'expenses', 'b1'], 50)], NOW, 100, size, 100);
    expect(parts(kept)).toEqual(['expenses', 'sales', 'stock']);
  });

  it('and the daily reads never push out a report', () => {
    const kept = merged([read(['retail', 'valuation', 'b1'], 60, NOW - 7_000)], [read(['retail', 'stock', 'b1'], 90), read(['retail', 'sales', {}], 90)], NOW, 100, size, 100);
    expect(parts(kept)).toContain('valuation');
  });

  it.each([['savings', true], ['expenses-report', true], ['evaluation', true], ['expense-to-edit', false], ['savings-settings', false], ['receipt-photo', false]])('%s is kept: %s', (part, kept) => {
    expect(keptForReading(['retail', part, 'b1'])).toBe(kept);
  });

  it('an evening report opened from its link is never kept', () => {
    expect(keptForReading(['retail', 'evening-report', '2026-12-30'])).toBe(true);
    expect(keptForReading(['retail', 'evening-report', 'link', 'made-up'])).toBe(false);
  });

  // Several years of these lists are thousands of rows: the steps (year, month, day) hold the totals, the phone keeps the recent records.
  it.each(['expenses', 'expensesReport', 'savings', 'bankings', 'withdrawals', 'advances', 'repayments'])('the steps of %s are kept, however far back they go', (list) => {
    const key = ['retail', `cash-${list}`, 'summary', 'year', { from: '2021-01-01', to: '2026-12-30' }];
    expect(keptForReading(key)).toBe(true);
    expect(neverKept(key, NOW)).toBe(false);
    expect(keptForReading(['retail', `cash-${list}`, 'other'])).toBe(false);
  });

  const LISTS: [string, (from?: string) => unknown[]][] = [
    ['expenses', (from) => ['retail', 'expenses', ['b1'], from, '2026-12-30']],
    ['savings', (from) => ['retail', 'savings', ['b1'], from, '2026-12-30']],
    ['bankings', (from) => ['retail', 'bankings', undefined, from, '2026-12-30']],
    ['withdrawals', (from) => ['retail', 'withdrawals', undefined, from, '2026-12-30']],
    ['repayments', (from) => ['retail', 'repayments', undefined, from, '2026-12-30']],
    ['advances', (from) => ['retail', 'advances', undefined, false, from, '2026-12-30']],
  ];
  it.each(LISTS)('the records of %s are kept whole for a recent period, and not at all for a longer one', (_, key) => {
    const entry = (k: unknown[]) => {
      const client = new QueryClient();
      client.setQueryData(k, [{ id: 'r1' }]);
      return entryOf(client.getQueryCache().find({ queryKey: k })!, NOW);
    };
    expect(entry(key('2026-09-30'))?.state.data).toEqual([{ id: 'r1' }]);
    expect(entry(key('2026-09-28'))).toBeNull();
    expect(neverKept(key('2026-09-28'), NOW)).toBe(true);
    // No period chosen, as the advances still open.
    expect(entry(key(undefined).slice(0, 3))).not.toBeNull();
  });
});
