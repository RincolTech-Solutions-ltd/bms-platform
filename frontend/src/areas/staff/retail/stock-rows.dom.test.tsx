// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { cleanup, render, waitFor } from '@testing-library/react';
import { useMemo } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { retail, type StockRow } from '../../../api/retail';
import { READ_CACHE_MAX_BYTES, entryOf, merged, type ReadEntry } from '../../../offline/read-cache';
import type { PriceLine } from './item-lines';
import { StockRows, useStockLevels, type Levels } from './stock-rows';

// The rows of My stock and the two lists behind their words (issue #1512, ADR-235). Every name and figure is invented.

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const NONE: ReadonlySet<string> = new Set();
const nothing = () => undefined;

describe('a large shop', () => {
  it('keeps My stock on the phone for reading offline, with the levels beside it', async () => {
    const all: StockRow[] = Array.from({ length: 6000 }, (_, i) => ({
      product_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, code: `TST-${i}`, description: `Test item number ${i} with an ordinary name`, category: 'Test Lighting and fittings',
      unit: 'piece', qty: i % 10 === 0 ? '0.000' : '24.000', reserved_qty: '0.000', negative: false, sell_minor: 150000, cost_minor: 120000, shops: [],
    }));
    const size = JSON.stringify(all).length;
    // The list fits by itself, and not with a quarter and a tenth of its rows once more.
    expect(size).toBeLessThan(READ_CACHE_MAX_BYTES);
    expect(size * 1.35).toBeGreaterThan(READ_CACHE_MAX_BYTES);
    vi.spyOn(retail, 'listStock').mockImplementation(async ({ level }) => {
      // The answers come one after another, the levels last, as they do from a server.
      await new Promise((done) => setTimeout(done, 5));
      return level === 'low' ? all.filter((_, i) => i % 4 === 0) : level === 'out' ? all.filter((_, i) => i % 10 === 0) : all;
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function Page() {
      const list = useQuery({ queryKey: ['retail', 'stock', 'b1', '', '', false, '', false], queryFn: () => retail.listStock({ branchId: 'b1', query: '', categoryId: '', negativeOnly: false }) });
      const screen = useMemo(() => ({ scope: 'stock:b1', at: list.dataUpdatedAt, rows: list.data?.map((r) => ({ id: r.product_id ?? '', qty: r.qty ?? '0' })) }), [list.data, list.dataUpdatedAt]);
      const { levels } = useStockLevels({ branchId: 'b1', includeInactive: false, includeClosed: false }, screen, list.data !== undefined);
      return <p>{levels.low && levels.out ? 'ready' : 'not yet'}</p>;
    }
    const { container } = render(<QueryClientProvider client={client}><Page /></QueryClientProvider>);
    await waitFor(() => expect(container.textContent).toBe('ready'), { timeout: 5000 });
    const now = Date.now();
    const fresh = client.getQueryCache().getAll().map((q) => entryOf(q, now)).filter((e): e is ReadEntry => e !== null);
    const kept = merged([], fresh, now);
    expect(kept.find((e) => e.queryKey[1] === 'stock' && (e.state.data as StockRow[]).length === 6000)).toBeTruthy();
    // Both levels are kept too, as ids alone.
    expect(kept).toHaveLength(3);
  });
});

describe('the rows', () => {
  it('draws again only the row whose word changed when the levels arrive', () => {
    const drawn: string[] = [];
    const lines = ['p1', 'p2', 'p3'].map((id): PriceLine => ({
      id, code: id, category: 'Test Lighting', qty: '2.000', unit: 'piece', pack: undefined, kept: null,
      get name() { drawn.push(id); return `Test item ${id}`; },
    } as unknown as PriceLine));
    const page = (levels: Levels) => <StockRows lines={lines} levels={levels} open={NONE} onToggle={nothing} detail={nothing as unknown as () => null} />;
    const { rerender, container } = render(page({}));
    expect(new Set(drawn).size).toBe(3);
    drawn.length = 0;
    rerender(page({ low: { ids: new Set(['p2']), unsure: NONE }, out: { ids: NONE, unsure: NONE } }));
    expect(new Set(drawn)).toEqual(new Set(['p2']));
    expect([...container.querySelectorAll('.badge')].map((b) => b.textContent)).toEqual(['Low']);
  });
});
