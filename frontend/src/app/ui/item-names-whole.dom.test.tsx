// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '../../api/retail';
import { PickerRow } from '../../areas/staff/retail/ui';
import { ItemCombobox, ROW_PX, rowAt } from './ItemCombobox';
import type { LiveSearch } from './useLiveSearch';

// Issue #1068: in an item search the whole item name shows, wrapped onto as many lines as it needs, and the row grows to fit. Two
// colours of one roll differ only at the end of the name. The windowed list of the phone (issue #999) lays its rows out from their
// measured heights, so a two line row pushes the next one down instead of being drawn under it. Every item is invented.

const NAMES = ['Test / Sunbird Flex Coil - Black', 'Test / Sunbird Flex Coil - Yellow Green With A Long Name That Wraps', 'Test / Sunbird Flex Coil - Red'];
const items: Product[] = NAMES.map((description, i) => ({ id: `id-${i}`, code: `TST-${i + 10}`, description, unit: 'roll', sell_minor: 5000, qty: '3.000', low_stock_level: '5.000', active: true }));
const search = { text: '', term: '', pending: false, tooShort: false, page: 1, setText: () => undefined, clear: () => undefined, flush: () => undefined, setPage: () => undefined, inputProps: { value: '', onChange: () => undefined, onKeyDown: () => undefined } } as unknown as LiveSearch;

/** A ResizeObserver whose rows are as tall as `heightOf` says: what a browser reports once a long name has wrapped. */
function sizes(heightOf: (el: HTMLElement) => number, widthOf: () => number = () => 412) {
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
      const entries = [...o.els].map((target) => ({ target, borderBoxSize: [{ blockSize: heightOf(target as HTMLElement), inlineSize: widthOf() }] }) as unknown as ResizeObserverEntry);
      if (entries.length) o.cb(entries, {} as ResizeObserver);
    }
  });
}

/** With the query client the app always gives: a row on Sell reads its price through it (issue #1610). */
const draw = (ui: ReactElement) => render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

function picker(list: Product[]) {
  draw(
    <ItemCombobox id="names" label="Find an item" search={search} results={list} optionKey={(p) => p.id ?? ''} onPick={() => undefined}
      fullScreen local modal renderOption={(p) => <PickerRow product={p} term="" showPrice showStock warnStock />} />,
  );
  fireEvent.click(screen.getByRole('button', { name: /Find an item/ }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('an item search row shows the whole name (issue #1068)', () => {
  it('draws every name in full, with its code, the price, the stock and the badge under it', () => {
    sizes(() => ROW_PX);
    picker(items);
    const rows = screen.getAllByRole('option');
    expect(rows.map((r) => r.querySelector('.pr-name')?.textContent)).toEqual(NAMES.map((n, i) => `${n} (TST-${i + 10})`));
    const row = within(rows[1] as HTMLElement);
    expect(row.getByText('UGX 5,000', { exact: false })).toBeTruthy();
    expect(row.getByText('3 rolls')).toBeTruthy();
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

describe('the windowed list keeps its place as rows are measured (issue #1072)', () => {
  const many = [...items, ...Array.from({ length: 300 }, (_, i) => ({ ...items[0], id: `f-${i}`, code: `FLR-${i}`, description: `Filler ${i}` }) as Product)];
  const list = () => screen.getByRole('listbox');
  /** The list's scroll box with a scroll position the test can read back, and a view 400px tall. */
  function scrollBox() {
    const pop = list().parentElement as HTMLElement;
    let top = 0;
    Object.defineProperty(pop, 'scrollTop', { get: () => top, set: (v: number) => { top = v; }, configurable: true });
    Object.defineProperty(pop, 'clientHeight', { value: 400, configurable: true });
    return { pop, top: () => top, scrollTo: (v: number) => { top = v; fireEvent.scroll(pop); } };
  }

  it('rows above the view that measure taller keep the row at the top of the view where it was (no scroll anchoring on iOS)', () => {
    let tall = false;
    const report = sizes(() => (tall ? 2 * ROW_PX : ROW_PX));
    picker(many);
    const box = scrollBox();
    // Scrolled down to the top of row 100, 30px into it; the six rows drawn above it have not been measured yet.
    box.scrollTo(100 * ROW_PX + 30);
    const first = Number(screen.getAllByRole('option')[0]?.getAttribute('aria-posinset')) - 1;
    expect(first).toBeLessThan(100);
    tall = true;
    report();
    // Every drawn row measured twice as tall: the rows drawn above row 100 (from the first drawn one) grew, so row 100 now starts
    // that much lower, and the view moved with it, still 30px into row 100.
    expect(box.top()).toBe(100 * ROW_PX + (100 - first) * ROW_PX + 30);
  });

  // Issue #1091: a row drawn above the view is read in the same commit only once; one as tall as counted is not read again.
  it('reads a row above the view that is exactly ROW_PX tall once, not on every pass', () => {
    sizes(() => ROW_PX);
    picker(many);
    const box = scrollBox();
    let reads = 0;
    const real = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.row === undefined) return real.call(this);
      reads += 1;
      return { x: 0, y: 0, top: 0, left: 0, right: 412, bottom: ROW_PX, width: 412, height: ROW_PX, toJSON: () => ({}) } as DOMRect;
    });
    box.scrollTo(100 * ROW_PX + 30);
    expect(reads).toBeGreaterThan(0);
    reads = 0;
    box.scrollTo(100 * ROW_PX + 40);
    box.scrollTo(100 * ROW_PX + 20);
    expect(reads).toBe(0);
    // Nothing grew, so the view stays where it was put.
    expect(box.top()).toBe(100 * ROW_PX + 20);
  });

  // Issue #1166: a row drawn in the view was left to the observer's report, which WebKit can deliver late. Scrolled above the top
  // row before that report, it was put back as if it had just grown, though it had been drawn at its own height all along, so the
  // top row settled too high. Every new row is now read in the commit that draws it, and the top row goes back where it was drawn.
  // JUSTIFICATION-A3: one new test case; the rows need a laid out position (jsdom has none) for the put back to read.
  it('keeps the top row where it was drawn, and scrolling down past rows already drawn does not move the view', () => {
    const TALL = 2 * ROW_PX;
    sizes(() => TALL);
    picker(many);
    const box = scrollBox();
    // A browser's layout of the windowed list: the drawn rows, each TALL, under the top spacer, moved up by the scroll.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const drawn = this.dataset.row === undefined ? -1 : [...(this.parentElement?.children ?? [])].indexOf(this);
      const top = drawn < 0 ? 0 : parseFloat(list().style.paddingTop) - box.top() + drawn * TALL;
      const height = drawn < 0 ? 0 : TALL;
      return { x: 0, y: top, top, left: 0, right: 412, bottom: top + height, width: 412, height, toJSON: () => ({}) } as DOMRect;
    });
    const offsetOf = (row: number) => document.querySelector(`[aria-posinset="${row}"]`)?.getBoundingClientRect().top;
    // Row 101 (position 101) is 30px above the view's top while nothing is measured; the rows drawn around it all measure TALL.
    box.scrollTo(100 * ROW_PX + 30);
    expect(offsetOf(101)).toBe(-30);
    // Two rows down, both drawn and read already: nothing is put back, and the row two below sits where row 101 did.
    const settled = box.top();
    box.scrollTo(settled + 2 * TALL);
    expect(box.top()).toBe(settled + 2 * TALL);
    expect(offsetOf(103)).toBe(-30);
  });

  it('a new list width (a phone turned round) drops the heights measured at the old width', () => {
    let width = 412;
    let tall = true;
    const report = sizes(() => (tall ? 2 * ROW_PX : ROW_PX), () => width);
    picker(many);
    const box = scrollBox();
    report();
    // Far down, at a new width where every row fits on one line: the rows measured at the top no longer count as tall.
    box.scrollTo(150 * ROW_PX);
    width = 360;
    tall = false;
    report();
    const first = Number(screen.getAllByRole('option')[0]?.getAttribute('aria-posinset')) - 1;
    expect(list().style.paddingTop).toBe(`${first * ROW_PX}px`);
  });

  it('a highlight moved by the arrow keys whose row grows past the bottom of the view is scrolled up into it', () => {
    let tall = false;
    const report = sizes((el) => (tall && el.getAttribute('aria-posinset') === '7' ? 2 * ROW_PX : ROW_PX));
    picker(many);
    const box = scrollBox();
    report();
    const input = screen.getByRole('combobox');
    for (let i = 0; i < 10 && screen.getAllByRole('option')[6]?.getAttribute('aria-selected') !== 'true'; i++) fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getAllByRole('option')[6]?.getAttribute('aria-selected')).toBe('true');
    // Row 7 starts at 336 and ends at 392, inside the 400px view; measured twice as tall, it ends at 448, below the view.
    expect(box.top()).toBe(0);
    tall = true;
    report();
    expect(box.top()).toBe(7 * ROW_PX + ROW_PX - 400);
  });

  it('typing after the arrow keys lets the highlight go: a measurement no longer scrolls to it (#1087 review)', () => {
    let tall = false;
    const report = sizes((el) => (tall && el.getAttribute('aria-posinset') === '7' ? 2 * ROW_PX : ROW_PX));
    function Typed() {
      const [text, setText] = useState('');
      return (
        <ItemCombobox id="names" label="Find an item" search={{ ...search, text, term: text, setText, inputProps: { ...search.inputProps, value: text } }} results={many}
          optionKey={(p) => p.id ?? ''} onPick={() => undefined} fullScreen local modal renderOption={(p) => <PickerRow product={p} term="" showPrice showStock warnStock />} />
      );
    }
    draw(<Typed />);
    fireEvent.click(screen.getByRole('button', { name: /Find an item/ }));
    const box = scrollBox();
    report();
    const input = screen.getByRole('combobox');
    for (let i = 0; i < 10 && screen.getAllByRole('option')[6]?.getAttribute('aria-selected') !== 'true'; i++) fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getAllByRole('option')[6]?.getAttribute('aria-selected')).toBe('true');
    // A letter typed and taken back: the same words and list as before, so the highlight on row 7 comes back, but not as a keyed one.
    fireEvent.change(input, { target: { value: 'f' } });
    fireEvent.change(input, { target: { value: '' } });
    expect(screen.getAllByRole('option')[6]?.getAttribute('aria-selected')).toBe('true');
    tall = true;
    report();
    expect(box.top()).toBe(0);
  });

  it('a highlight under the pointer is not scrolled by a measurement', () => {
    let tall = false;
    const report = sizes((el) => (tall && el.getAttribute('aria-posinset') === '7' ? 2 * ROW_PX : ROW_PX));
    picker(many);
    const box = scrollBox();
    report();
    // Issue #1166: the first event over the list only sets where the pointer is; a real move highlights the row.
    fireEvent.mouseMove(screen.getAllByRole('option')[5] as HTMLElement, { clientX: 20, clientY: 300 });
    fireEvent.mouseMove(screen.getAllByRole('option')[6] as HTMLElement, { clientX: 20, clientY: 340 });
    expect(screen.getAllByRole('option')[6]?.getAttribute('aria-selected')).toBe('true');
    tall = true;
    report();
    expect(box.top()).toBe(0);
  });

  // Issue #1166: a browser sends mousemove with the pointer standing still when the rows move under it (WebKit's hover after a
  // scroll). That must not move the highlight, which may be the arrow keys', nor scroll the list for it.
  it('a pointer standing still while the rows move under it takes no highlight', () => {
    picker(many);
    fireEvent.mouseMove(screen.getAllByRole('option')[2] as HTMLElement, { clientX: 20, clientY: 150 });
    fireEvent.mouseMove(screen.getAllByRole('option')[3] as HTMLElement, { clientX: 20, clientY: 200 });
    expect(screen.getAllByRole('option')[3]?.getAttribute('aria-selected')).toBe('true');
    fireEvent.mouseMove(screen.getAllByRole('option')[4] as HTMLElement, { clientX: 20, clientY: 200 });
    expect(screen.getAllByRole('option')[3]?.getAttribute('aria-selected'), 'the highlight stays where the pointer last moved').toBe('true');
    expect(screen.getAllByRole('option')[4]?.getAttribute('aria-selected')).toBe('false');
  });
});
