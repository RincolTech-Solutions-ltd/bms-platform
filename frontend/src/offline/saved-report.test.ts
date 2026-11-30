import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { setBusinessZone } from '../api/retail';
import { mockMe } from '../api/retail-mock';
import { markDropped } from '../api/client';
import { READ_CACHE_MAX_BYTES, accessOf, forgetInMemory, isSavedCopy, keepReads, keptForReading, merged, restore, trimmed, type ReadEntry } from './read-cache';
import { nothingSaved, nothingSavedWords, savedTime, savedWords } from './saved-report';
import { memoryStore, scopeOf } from './store';

// The reports kept for reading offline (issue #976, ADR-132): which reads are kept, per period and shop, how a saved copy is
// told from live figures, and the words of the line. Every id and amount is invented.

const NOW = Date.parse('2026-11-30T12:00:00Z');
const DAY = 86_400_000;
const ADMIN = accessOf(mockMe('admin'));
const entry = (key: unknown[], data: unknown, at: number): ReadEntry =>
  ({ queryKey: key, queryHash: JSON.stringify(key), state: { data, dataUpdatedAt: at, status: 'success' } }) as unknown as ReadEntry;

describe('the reports kept offline', () => {
  it('keeps Daily profit, Sales analysis and Cash summary, each under its own period and shop', () => {
    for (const key of [
      ['retail', 'profit', 'b1', '2026-11-24', '2026-11-30'],
      ['retail', 'profit', 'all', '2026-11-01', '2026-11-30'],
      ['retail', 'sales-analysis', 'b1', '2026-11-01', '2026-11-30', 'day', 10, 30],
      ['retail', 'cash-daily', ['b1'], '2026-11-23', '2026-11-30'],
      ['retail', 'sales', { branchId: 'b1', from: '2026-11-30', to: '2026-11-30' }],
      ['retail', 'sales', 'summary', 'year', { branchId: 'b1' }, { to: '2026-11-30' }],
    ]) {
      expect(keptForReading(key), JSON.stringify(key)).toBe(true);
    }
    // Another period or another shop is another read: the copy of one is never shown for the other.
    const a = entry(['retail', 'profit', 'b1', '2026-11-24', '2026-11-30'], { profit_minor: 1 }, NOW);
    const b = entry(['retail', 'profit', 'b2', '2026-11-24', '2026-11-30'], { profit_minor: 2 }, NOW);
    const c = entry(['retail', 'profit', 'b1', '2026-11-01', '2026-11-30'], { profit_minor: 3 }, NOW);
    expect(merged([a], [b, c], NOW).map((e) => e.queryHash).sort()).toEqual([a, b, c].map((e) => e.queryHash).sort());
    // Lending reports stay out.
    expect(keptForReading(['lending', 'profit', 'all'])).toBe(false);
  });

  it('keeps the sales of a chosen period whole while it starts inside the 30 days, and not at all before', () => {
    setBusinessZone('Africa/Kampala');
    const page = { pages: [{ items: [{ id: 's1', sale_date: '2026-11-20', balance_minor: 0 }] }], pageParams: [null] };
    expect(trimmed(['retail', 'sales', { from: '2026-11-20', to: '2026-11-20' }], page, NOW)).toEqual(page);
    const old = { pages: [{ items: [{ id: 's2', sale_date: '2026-09-02', balance_minor: 500 }, { id: 's3', sale_date: '2026-09-02', balance_minor: 0 }] }], pageParams: [null] };
    // Never part of an old day shown as the whole day.
    expect(trimmed(['retail', 'sales', { from: '2026-09-02', to: '2026-09-02' }], old, NOW)).toBeUndefined();
    // Reports carry no sale rows to cut: kept as loaded.
    const profit = { rows: [{ date: '2026-09-02', profit_minor: 100 }] };
    expect(trimmed(['retail', 'profit', 'all', '2026-09-01', '2026-09-30'], profit, NOW)).toEqual(profit);
  });

  it('caps the size of the copy, newest reports first', () => {
    const big = (n: number) => 'x'.repeat(n);
    const older = entry(['retail', 'profit', 'b1', '2026-10-01', '2026-10-31'], big(READ_CACHE_MAX_BYTES / 2), NOW - DAY);
    const newer = entry(['retail', 'cash-daily', ['b1'], '2026-11-23', '2026-11-30'], big(READ_CACHE_MAX_BYTES / 2), NOW);
    expect(merged([older], [newer], NOW).map((e) => e.queryKey[1])).toEqual(['cash-daily']);
  });

  it('tells a copy put back from the phone from live figures, and forgets it at sign-out', async () => {
    const client = new QueryClient();
    const key = ['retail', 'profit', 'b1', '2026-11-24', '2026-11-30'];
    restore(client, { savedAt: NOW, access: ADMIN, entries: [entry(key, { profit_minor: 5 }, NOW - DAY)] }, NOW, ADMIN);
    const query = () => client.getQueryCache().find({ queryKey: key, exact: true })!;
    expect(isSavedCopy(query())).toBe(true);
    // The server answers again: live.
    client.setQueryData(key, { profit_minor: 6 }, { updatedAt: NOW });
    expect(isSavedCopy(query())).toBe(false);

    // Signed out: the copy leaves the phone and memory.
    const store = memoryStore();
    const scope = scopeOf('shop-one.example.test', 'u1');
    await store.putReadCache(scope, { savedAt: NOW, access: ADMIN, entries: [entry(key, { profit_minor: 5 }, NOW - DAY)] });
    restore(client, await store.readCache(scope), NOW, ADMIN);
    const keeper = keepReads(client, store, scope, ADMIN, () => NOW, 0);
    await keeper.forget();
    expect(await store.readCache(scope)).toBeNull();
    expect(client.getQueryCache().find({ queryKey: key, exact: true })).toBeUndefined();
    forgetInMemory(client);
  });
});

describe('the words of a saved report', () => {
  it('says the date and time it was saved in the business time zone, and that the phone is offline', () => {
    expect(savedTime(Date.parse('2026-11-28T11:05:00Z'), 'Africa/Kampala')).toBe('28 Nov 2026 14:05');
    expect(savedTime(Date.parse('2026-11-01T21:30:00Z'), 'Africa/Kampala')).toBe('2 Nov 2026 00:30');
    expect(savedWords(Date.parse('2026-11-28T11:05:00Z'), true, 'Africa/Kampala')).toBe('Saved at 28 Nov 2026 14:05, you are offline. You can read this but not change anything.');
    expect(savedWords(Date.parse('2026-11-28T11:05:00Z'), false, 'Africa/Kampala')).toBe('Saved at 28 Nov 2026 14:05. Getting the latest figures.');
    // Online, a read again that failed never leaves the copy looking as if it were being brought up to date (review of #977).
    expect(savedWords(Date.parse('2026-11-28T11:05:00Z'), false, 'Africa/Kampala', true)).toBe('Saved at 28 Nov 2026 14:05. The latest figures could not be loaded, so these may be old.');
  });

  it('uses no dashes in what a shop owner reads', () => {
    for (const words of [savedWords(NOW, true, 'Africa/Kampala'), savedWords(NOW, false, 'Africa/Kampala'), savedWords(NOW, false, 'Africa/Kampala', true), nothingSavedWords('report', true), nothingSavedWords('sale', false), nothingSavedWords('sale', true), nothingSavedWords('report', true, true)]) {
      expect(words).not.toMatch(/[‒-―-]/);
    }
  });

  it('promises a copy only to a person whose phone keeps one (review of #977)', () => {
    expect(nothingSavedWords('report', true)).toBe('You are offline and this report is not saved on this phone yet. Open it once with internet and it will be here next time.');
    expect(nothingSavedWords('report', false)).toBe('You are offline. This report opens when you are back online.');
    expect(nothingSavedWords('sale', false)).toBe('You are offline. This sale opens when you are back online.');
    // A chosen period older than 30 days is never kept, so it is never promised (second review of #977).
    expect(nothingSavedWords('report', true, true)).toBe('You are offline. Sales older than 30 days are not saved on this phone, so these open when you are back online.');
    // A sale is kept only while recent or owing: the words say when it opens offline, never that it will.
    expect(nothingSavedWords('sale', true)).toBe('You are offline and this sale is not saved on this phone. A sale opens offline after you have seen it with internet, if it is from the last 30 days or still owes money.');
  });

  it('says nothing is saved only offline, for a report wanted and with no figures at all', () => {
    expect(nothingSaved({}, true)).toBe(true);
    expect(nothingSaved({}, false)).toBe(false);
    expect(nothingSaved({}, true, false)).toBe(false);
    expect(nothingSaved({ data: {} }, true)).toBe(false);
    // Online but the server cannot be reached: the read ran and the network dropped it, so nothing is saved, not an error.
    expect(nothingSaved({ isError: true, error: markDropped(new TypeError('Failed to fetch')) }, true)).toBe(true);
    // An answer the server sent stays the screen's own error.
    expect(nothingSaved({ isError: true, error: new Error('Server error') }, true)).toBe(false);
  });
});
