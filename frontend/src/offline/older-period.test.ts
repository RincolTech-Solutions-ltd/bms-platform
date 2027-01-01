import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { olderDays, otherDays } from './older-period';

// Issue #1864, ADR-261 decision 7: offline, a choice not kept moves to the newest older days of the same report and shop, never a mix of periods.

describe('otherDays', () => {
  const wanted = ['retail', 'evaluation', 'summary', '2026-12-01', '2026-12-16'];
  it('gives the days of the same report and shop kept for other days', () => {
    expect(otherDays(wanted, ['retail', 'evaluation', 'summary', '2026-12-01', '2026-12-15'], '2026-12-01', '2026-12-16')).toEqual({ from: '2026-12-01', to: '2026-12-15' });
  });
  it('never takes another report, another shop or the same days', () => {
    expect(otherDays(wanted, ['retail', 'margins', 'summary', '2026-12-01', '2026-12-15'], '2026-12-01', '2026-12-16')).toBeNull();
    expect(otherDays(['retail', 'expenses', '2026-12-01', '2026-12-16', 'shop-a'], ['retail', 'expenses', '2026-12-01', '2026-12-15', 'shop-b'], '2026-12-01', '2026-12-16')).toBeNull();
    expect(otherDays(wanted, wanted, '2026-12-01', '2026-12-16')).toBeNull();
  });
  it('finds the days inside an object of the key', () => {
    const at = (from: string, to: string) => ['retail', 'sales-analysis', { branchId: 'shop-a', from, to, group: 'day' }];
    expect(otherDays(at('2026-12-01', '2026-12-16'), at('2026-11-01', '2026-11-30'), '2026-12-01', '2026-12-16')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
  });
  it('This month on the 1st, one day long, finds the whole of last month', () => {
    expect(otherDays(['retail', 'evaluation', 'summary', '2027-01-01', '2027-01-01'], ['retail', 'evaluation', 'summary', '2026-12-01', '2026-12-31'], '2027-01-01', '2027-01-01')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(otherDays(['retail', 'cash-why', 'shop-a', '2027-01-01'], ['retail', 'cash-why', 'shop-a', '2026-12-31'], '2027-01-01', '2027-01-01')).toEqual({ from: '2026-12-31', to: '2026-12-31' });
  });
  it('never takes a key whose other days do not match (a first day after the last)', () => {
    expect(otherDays(wanted, ['retail', 'evaluation', 'summary', '2026-12-20', '2026-12-10'], '2026-12-01', '2026-12-16')).toBeNull();
  });
});

describe('olderDays', () => {
  const at = (client: QueryClient, key: unknown[], data: unknown, updatedAt: number) => client.setQueryData(key, data, { updatedAt });
  const watch = (client: QueryClient, key: unknown[]) => new QueryObserver(client, { queryKey: key, queryFn: () => new Promise(() => undefined), networkMode: 'always' }).subscribe(() => undefined);

  it('the newest older days for which every read of the page is kept', () => {
    const client = new QueryClient();
    const summary = (from: string, to: string) => ['retail', 'evaluation', 'summary', from, to];
    const items = (from: string, to: string) => ['retail', 'item-by-shop', 'all', from, to, 50];
    at(client, summary('2026-12-01', '2026-12-15'), { a: 1 }, 2_000);
    at(client, items('2026-12-01', '2026-12-15'), { a: 1 }, 2_000);
    at(client, summary('2026-11-01', '2026-11-30'), { a: 1 }, 1_000);
    at(client, items('2026-11-01', '2026-11-30'), { a: 1 }, 1_000);
    // A newer copy of one read only: taking it would mix two periods on one page.
    at(client, summary('2026-12-01', '2026-12-14'), { a: 1 }, 3_000);
    watch(client, summary('2026-12-01', '2026-12-16'));
    watch(client, items('2026-12-01', '2026-12-16'));
    // Explain this, not yet tapped: switched off, so not a read of the page yet.
    new QueryObserver(client, { queryKey: ['retail', 'profit-explain', 'all', '2026-12-01', '2026-12-16'], enabled: false }).subscribe(() => undefined);
    expect(olderDays(client.getQueryCache().getAll(), '2026-12-01', '2026-12-16')).toBe('2026-12-01~2026-12-15');
  });

  it('nothing when the chosen days are on screen, or when no read of the page has older days kept', () => {
    const client = new QueryClient();
    watch(client, ['retail', 'evaluation', 'summary', '2026-12-01', '2026-12-16']);
    expect(olderDays(client.getQueryCache().getAll(), '2026-12-01', '2026-12-16')).toBe('');
    at(client, ['retail', 'evaluation', 'summary', '2026-12-01', '2026-12-16'], { a: 1 }, 1_000);
    at(client, ['retail', 'evaluation', 'summary', '2026-11-01', '2026-11-30'], { a: 1 }, 500);
    expect(olderDays(client.getQueryCache().getAll(), '2026-12-01', '2026-12-16')).toBe('');
  });

  it('never a read the phone does not keep, such as lending', () => {
    const client = new QueryClient();
    at(client, ['lending', 'statement', '2026-11-01', '2026-11-30'], { a: 1 }, 500);
    watch(client, ['lending', 'statement', '2026-12-01', '2026-12-16']);
    expect(olderDays(client.getQueryCache().getAll(), '2026-12-01', '2026-12-16')).toBe('');
  });
});
