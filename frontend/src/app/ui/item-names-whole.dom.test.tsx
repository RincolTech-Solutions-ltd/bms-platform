// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '../../api/retail';
import { PickerRow } from '../../areas/staff/retail/ui';
import { ItemCombobox, ROW_PX, rowAt } from './ItemCombobox';
import type { LiveSearch } from './useLiveSearch';

// Issue #1068: in an item search the whole item name shows, wrapped onto as many lines as it needs, and the row grows to fit. Two
// colours of one roll differ only at the end of the name. The windowed list of the phone (issue #999) lays its rows out from their
// measured heights, so a two line row pushes the next one down instead of being drawn under it. Every item is invented.

const NAMES = ['Test / Copper Ray Roll - Black', 'Test / Copper Ray Roll - Yellow Green With A Long Name That Wraps', 'Test / Copper Ray Roll - Red'];
const items: Product[] = NAMES.map((description, i) => ({ id: `id-${i}`, code: `TST-${i + 10}`, description, unit: 'roll', sell_minor: 5000, qty: '3.000', low_stock_level: '5.000', active: true }));
const search = { text: '', term: '', pending: false, tooShort: false, page: 1, setText: () => undefined, clear: () => undefined, flush: () => undefined, setPage: () => undefined, inputProps: { value: '', onChange: () => undefined, onKeyDown: () => undefined } } as unknown as LiveSearch;

/** A ResizeObserver whose rows are as tall as `heightOf` says: what a browser reports once a long name has wrapped. */
function sizes(heightOf: (el: HTMLElement) => number) {
  const observers: { cb: ResizeObserverCallback; els: Set<Element> }[] = [];
  vi.stubGlobal('ResizeObserver', class {
    private o: { cb: ResizeObserverCallback; els: Set<Element> };
    constructor(cb: ResizeObserverCallback) { this.o = { cb, els: new Set() }; observers.push(this.o); }
    observe(el: Element) { this.o.els.add(el); }
    unobserve(el: Element) { this.o.els.delete(el); }
    disconnect() { this.o.els.clear(); }
  });
  /** Reports the size of every watched row, as a browser does after layout. */
  return () => act(() => {
    for (const o of observers) {
      const entries = [...o.els].map((target) => ({ target, borderBoxSize: [{ blockSize: heightOf(target as HTMLElement), inlineSize: 412 }] }) as unknown as ResizeObserverEntry);
      if (entries.length) o.cb(entries, {} as ResizeObserver);
    }
  });
}

function picker(list: Product[]) {
  render(
    <ItemCombobox id="names" label="Find an item" search={search} results={list} optionKey={(p) => p.id ?? ''} onPick={() => undefined}
      fullScreen local modal renderOption={(p) => <PickerRow product={p} term="" showPrice showStock warnStock />} />,
  );
  fireEvent.click(screen.getByRole('button', { name: /Find an item/ }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('an item search row shows the whole name (issue #1068)', () => {
  it('draws every name in full, with its code, the price, the stock and the badge under it', () => {
    sizes(() => ROW_PX);
    picker(items);
    const rows = screen.getAllByRole('option');
    expect(rows.map((r) => r.querySelector('.pr-name')?.textContent)).toEqual(NAMES.map((n, i) => `${n} (TST-${i + 10})`));
    const row = within(rows[1] as HTMLElement);
    expect(row.getByText('UGX 5,000', { exact: false })).toBeTruthy();
    expect(row.getByText('3 roll')).toBeTruthy();
    expect(row.getByTestId('stock-warning').textContent).toBe('Low');
    // Nothing on the row fixes its height: it grows with the name.
    for (const r of rows) expect(r.getAttribute('style')).toBeNull();
  });

  it('lays the windowed list out from the measured rows: a two line name makes its row taller and the rows after it lower', () => {
    const many = [...items, ...Array.from({ length: 300 }, (_, i) => ({ ...items[0], id: `f-${i}`, code: `FLR-${i}`, description: `Filler ${i}` }) as Product)];
    const report = sizes((el) => (el.dataset.row === 'id-1' ? 2 * ROW_PX : ROW_PX));
    picker(many);
    const list = () => screen.getByRole('listbox');
    // Before the browser has laid anything out, every row counts as ROW_PX.
    expect(list().style.paddingBottom).toBe(`${(many.length - screen.getAllByRole('option').length) * ROW_PX}px`);
    report();
    // The second row reported twice as tall: the list below the drawn rows is the same, the whole list one row taller.
    const drawn = screen.getAllByRole('option').length;
    expect(list().style.paddingTop).toBe('0px');
    expect(list().style.paddingBottom).toBe(`${(many.length - drawn) * ROW_PX}px`);
    const spacers = (top: number) => {
      const pop = list().parentElement as HTMLElement;
      Object.defineProperty(pop, 'scrollTop', { value: top, configurable: true });
      Object.defineProperty(pop, 'clientHeight', { value: 400, configurable: true });
      fireEvent.scroll(pop);
    };
    // Scrolled far down, the space above the drawn rows holds the tall row: one ROW_PX more than a count of rows times ROW_PX.
    spacers(100 * ROW_PX);
    const first = Number(screen.getAllByRole('option')[0]?.getAttribute('aria-posinset')) - 1;
    expect(list().style.paddingTop).toBe(`${(first + 1) * ROW_PX}px`);
  });

  it('finds the row under a point from the tops of rows of different heights', () => {
    const offsets = [0, 56, 168, 224];
    expect(rowAt(offsets, 0)).toBe(0);
    expect(rowAt(offsets, 55)).toBe(0);
    expect(rowAt(offsets, 56)).toBe(1);
    expect(rowAt(offsets, 167)).toBe(1);
    expect(rowAt(offsets, 168)).toBe(2);
    // Past the last row: the number of rows, so a window ending there draws up to the end.
    expect(rowAt(offsets, 1000)).toBe(3);
  });
});
