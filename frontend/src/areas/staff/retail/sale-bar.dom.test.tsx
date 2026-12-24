// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Product, Sale } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { ActionBar } from '../../../app/ui/ActionBar';
import { StaffContext } from '../context';
import { pickItem } from '../../../test-utils/item-picker';

// Money first on the sale screen (#508, docs/ui-rules.md rules 6, 8 and 13): one primary action in a bar that
// sticks to the bottom of a phone and carries the live total, and feedback when an item goes on. Fabricated items.

vi.setConfig({ testTimeout: 20000 });

const bulb: Product = { id: 'p1', code: 'P003', description: 'Test Bulb 9W', unit: 'piece', sell_minor: 6000, active: true, qty: '12.000' };
const lamp: Product = { id: 'p2', code: 'P004', description: 'Test Lamp 15W', unit: 'piece', sell_minor: 39000, active: true, qty: '8.000' };
const cable: Product = { id: 'p3', code: 'P005', description: 'Test Cable 2m', unit: 'piece', sell_minor: 2500, active: true, qty: '30.000' };
// Addressable so a test can set what it resolves to and read what it was called with (review round 8, must-fix 5).
const createSale = vi.fn();

vi.mock('../../../api/retail', async (original) => ({
  ...(await original<typeof import('../../../api/retail')>()),
  retail: { listProducts: () => Promise.resolve([bulb, lamp, cable]), listCustomers: () => Promise.resolve([]), createSale: (...a: unknown[]) => createSale(...a) },
}));

const { RecordSale } = await import('./sale');
const me = mockMe('sales');
const branch = me.branches?.[0]?.id ?? '';

function open() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch, chooseBranch: () => undefined }}>
        <RecordSale />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const addItem = (name: string) => pickItem(name);

afterEach(() => {
  cleanup();
  createSale.mockReset();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the sale bar', () => {
  it('is the one primary action, and its button carries the live total', async () => {
    open();
    const bar = await screen.findByTestId('sale-bar');
    expect(bar.querySelectorAll('button[type="submit"]')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Record sale' })).toBe(bar.querySelector('button'));
    await addItem('Test Bulb 9W');
    await addItem('Test Lamp 15W');
    const action = screen.getByRole('button', { name: 'Record sale UGX 45,000' });
    expect(bar.contains(action)).toBe(true);
    expect(action.querySelector('.sale-bar-amount')?.textContent).toBe('UGX 45,000');
    expect(document.querySelectorAll('.rt-primary[type="submit"]')).toHaveLength(1);
  });

  it('says the total as it changes, and shows it once: on the button (issue #1502)', async () => {
    open();
    await addItem('Test Lamp 15W');
    const said = screen.getByTestId('sale-total');
    expect(said.textContent).toBe('Total UGX 39,000');
    expect(said.getAttribute('aria-live')).toBe('polite');
    expect(said.className).toBe('visually-hidden');
    expect(screen.getByRole('button', { name: 'Record sale UGX 39,000' })).toBeTruthy();
  });
});

describe('the bar height', () => {
  it('is measured while the bar sticks, follows it as it grows, and is cleared when the bar goes', async () => {
    let resized = () => undefined as void;
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: () => void) {
        resized = cb;
      }
      observe() {}
      disconnect() {}
    });
    let height = 81;
    const style = window.getComputedStyle;
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => (el instanceof HTMLElement && el.dataset.testid === 'sale-bar' ? ({ position: 'sticky' } as CSSStyleDeclaration) : style(el)));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ height }) as DOMRect);
    const root = document.documentElement.style;
    open();
    await screen.findByTestId('sale-bar');
    expect(root.getPropertyValue('--bottom-bar')).toBe('81px');
    // A large system font or a longer label makes the button taller.
    height = 104.5;
    resized();
    expect(root.getPropertyValue('--bottom-bar')).toBe('105px');
    cleanup();
    expect(root.getPropertyValue('--bottom-bar')).toBe('');
  });

  it('is not set where the bar sits in the form', async () => {
    open();
    await screen.findByTestId('sale-bar');
    expect(document.documentElement.style.getPropertyValue('--bottom-bar')).toBe('');
  });
});

describe('where the bar stands (issue #1407)', () => {
  it('is held to the bottom of the screen while it is the only one, and two never lie on each other', () => {
    const one = () => document.documentElement.hasAttribute('data-one-bar');
    const first = render(<ActionBar><button type="button">Test save 1</button></ActionBar>);
    expect(one()).toBe(true);
    const second = render(<ActionBar><button type="button">Test save 2</button></ActionBar>);
    expect(one()).toBe(false);
    second.unmount();
    expect(one()).toBe(true);
    first.unmount();
    expect(one()).toBe(false);
  });

  it('keeps its height on the page when the other of two goes', () => {
    const style = window.getComputedStyle;
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => (el.classList.contains('action-bar') ? ({ position: 'sticky' } as CSSStyleDeclaration) : style(el)));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return { height: this.dataset.testid === 'tall' ? 120 : 72 } as DOMRect; });
    const height = () => document.documentElement.style.getPropertyValue('--bottom-bar');
    const first = render(<ActionBar><button type="button">Test save 1</button></ActionBar>);
    const second = render(<ActionBar testId="tall"><button type="button">Test save 2</button></ActionBar>);
    second.unmount();
    expect(height()).toBe('72px');
    first.unmount();
    expect(height()).toBe('');
  });
});

describe('adding an item', () => {
  it('slides the line in, pops the count beside Items and buzzes once', async () => {
    const vibrate = vi.fn(() => true);
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { vibrate }));
    open();
    expect(document.querySelector('.count-badge')).toBeNull();
    await addItem('Test Bulb 9W');
    expect(vibrate).toHaveBeenCalledWith(10);
    expect(document.querySelector('.count-badge')?.classList.contains('count-pop')).toBe(true);
    expect(document.querySelectorAll('.line-card')).toHaveLength(1);
    expect(document.querySelectorAll('.line-new')).toHaveLength(1);
    const first = document.querySelector('.count-badge');
    expect(screen.getByRole('heading', { name: /^Items/ }).textContent).toBe('Items 1 on the sale');
    await addItem('Test Lamp 15W');
    const second = document.querySelector('.count-badge');
    expect(second?.textContent).toBe('2 on the sale');
    // A new element each time, so the pop runs again.
    expect(second).not.toBe(first);
  });

  it('gives no buzz and no pop when the item is already on the sale, and no pop on a removal', async () => {
    const vibrate = vi.fn(() => true);
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { vibrate }));
    open();
    await addItem('Test Bulb 9W');
    await addItem('Test Lamp 15W');
    expect(vibrate).toHaveBeenCalledTimes(2);
    const badge = document.querySelector('.count-badge');
    await addItem('Test Bulb 9W');
    expect(vibrate).toHaveBeenCalledTimes(2);
    // The refusal is an info toast, never the green check of an add (#508, docs/ui-rules.md rule 16).
    const toast = document.querySelector('.toast');
    expect(toast?.className).toBe('toast toast-info');
    expect(toast?.textContent).toBe('Test Bulb 9W is already on the sale. Change its quantity below.');
    expect(document.querySelectorAll('.line-card')).toHaveLength(2);
    expect(document.querySelector('.count-badge')).toBe(badge);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Test Bulb 9W' }));
    expect(document.querySelector('.count-badge')?.textContent).toBe('1 on the sale');
    expect(document.querySelector('.count-badge')).toBe(badge);
    expect(document.querySelectorAll('.line-new')).toHaveLength(0);
  });

  it('does not pop the count when a saved draft is restored with its lines', async () => {
    open();
    await addItem('Test Bulb 9W');
    await addItem('Test Lamp 15W');
    await addItem('Test Cable 2m');
    expect(document.querySelector('.count-badge')?.textContent).toBe('3 on the sale');
    // The cashier reloads or comes back to Record a sale: the draft kept on the phone comes back with no add.
    cleanup();
    open();
    expect((await screen.findByRole('heading', { name: /^Items/ })).textContent).toBe('Items 3 on the sale');
    expect(document.querySelectorAll('.line-card')).toHaveLength(3);
    expect(document.querySelector('.count-badge')).not.toBeNull();
    expect(document.querySelector('.count-pop')).toBeNull();
    expect(document.querySelectorAll('.line-new')).toHaveLength(0);
  });

  it('adds the item where the phone cannot vibrate', async () => {
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { vibrate: undefined }));
    open();
    await addItem('Test Bulb 9W');
    expect(document.querySelectorAll('.line-card')).toHaveLength(1);
  });
});

describe('the sale screen stylesheet', () => {
  const css = (file: string) => readFileSync(join(process.cwd(), 'src/app/ui', file), 'utf8');

  it('sticks the bar full width to the bottom of a phone, lifts the toast above it and keeps focused fields clear of it', () => {
    const retail = css('retail.css');
    // The bar is the kit's ActionBar since issue #526: the sale's bar is one of its uses.
    const phone = css('kit.css').match(/@media \(max-width: 719px\) \{\s*\.action-bar \{([^}]*)\}/);
    expect(phone?.[1]).toMatch(/position: sticky;\s*bottom: 0;/);
    expect(phone?.[1]).toMatch(/margin: [^;]*calc\(-1 \* var\(--space-4\)\)/);
    expect(css('kit.css')).toMatch(/:root\[data-one-bar\] \.action-bar \{\s*position: fixed;/);
    expect(css('kit.css')).toMatch(/:root\[data-one-bar\] \.app-shell \{\s*padding-bottom: var\(--bottom-bar, 0px\);/);
    // The height comes from SaleBar's measure, never a fixed figure behind :has().
    expect(retail).not.toMatch(/:has\(\.sale-bar\)/);
    expect(retail).toMatch(/:root \{\s*scroll-padding-bottom: calc\(var\(--bottom-bar, 0px\)/);
    expect(retail).toMatch(/\.sale-form \{\s*padding-bottom: var\(--bottom-bar, 0px\);/);
    expect(css('feedback.css')).toMatch(/\.toast \{[^}]*bottom: calc\([^;]*var\(--bottom-bar, 0px\)/);
  });

  it('draws every amount in tabular figures, and animates only transform and opacity', () => {
    const retail = css('retail.css');
    const amounts = css('base.css').match(/((?:[.\w -]+,\s*)+[.\w -]+) \{\s*font-variant-numeric: tabular-nums;/)?.[1] ?? '';
    for (const cls of ['.num', '.rt-total', '.sale-bar-amount', '.an-stat-value', '.line-foot']) expect(amounts).toContain(cls);
    for (const name of ['rt-line-in', 'rt-count-pop']) {
      const frames = retail.match(new RegExp(`@keyframes ${name} \\{([\\s\\S]*?)\\n\\}`))?.[1] ?? '';
      expect([...frames.matchAll(/([a-z-]+):/g)].map((m) => m[1]).every((p) => p === 'opacity' || p === 'transform')).toBe(true);
    }
    expect(retail).toMatch(/\.line-new \{\s*animation: rt-line-in var\(--motion\) var\(--ease-out\);/);
    // The pop is its own class, never on the badge itself, so a badge that mounts without an add stays still.
    expect(retail).toMatch(/\.count-pop \{\s*animation: rt-count-pop var\(--motion\) var\(--ease-out\);/);
    expect(retail.match(/\.count-badge \{[^}]*\}/)?.[0]).not.toMatch(/animation/);
  });
});

// JUSTIFICATION-A3: issue #1021 point 5 asks for a DOM test on the Sell screen of the live grouping and the stored integer.
describe('the selling price field (issue #1021)', () => {
  it('groups the price as it is typed, key by key, in the one money format, and keeps the plain integer for the line total', async () => {
    open();
    await addItem('Test Bulb 9W');
    // The price is one tap away, on the amount (issue #1502).
    expect(screen.queryByRole('textbox', { name: 'Selling price' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /edit price$/ }));
    const price = screen.getByRole('textbox', { name: 'Selling price' }) as HTMLInputElement;
    expect(price.value).toBe('6,000');
    // Stepped one keystroke at a time rather than the whole value in one change (review round 7, should-fix 5), the
    // same as MoneyAmountInput's own unit tests and sale-change.dom.test.tsx's key-by-key case: 3 -> 30 -> 300 -> 3,000
    // -> 30,000. The line total and the sale bar's own total are read from the same `lineFigures(line)` call that
    // `buildSaleRequest` uses for the request's own `unit_price_minor` (`sale-state.ts`), so a wrong stored digit here
    // would show up as a wrong total too.
    fireEvent.change(price, { target: { value: '' } });
    expect(price.value).toBe('');
    for (const [key, expected] of [['3', '3'], ['0', '30'], ['0', '300'], ['0', '3,000'], ['0', '30,000']] as const) {
      fireEvent.change(price, { target: { value: price.value + key } });
      expect(price.value).toBe(expected);
    }
    expect(screen.getByTestId('line-total-0').textContent).toBe('Line total UGX 30,000');
    expect(screen.getByTestId('sale-total').textContent).toBe('Total UGX 30,000');
  });

  // Review round 8, must-fix 5: the line total is read from the same stored value the request sends, but that is an
  // argument, not proof; this asserts the request body directly, the same way edit-sale.dom.test.tsx already does
  // for its own changed price ("sends the gg2 case once...", `unit_price_minor: 25000`).
  it('sends the digit-only stored price in the request body, not the grouped display text', async () => {
    createSale.mockResolvedValue({
      id: 's1', sale_no: 'RS00000021', branch_id: branch, sale_date: '2026-12-05', payment_method: 'cash', status: 'completed',
      total_minor: 30000, paid_minor: 30000,
      lines: [{ product_id: bulb.id, description: bulb.description, qty: '1.000', unit_price_minor: 30000, line_total_minor: 30000 }],
    } satisfies Sale);
    open();
    await addItem('Test Bulb 9W');
    const price = document.getElementById('price-0') as HTMLInputElement;
    fireEvent.change(price, { target: { value: '' } });
    for (const key of ['3', '0', '0', '0', '0']) fireEvent.change(price, { target: { value: price.value + key } });
    expect(price.value).toBe('30,000');
    fireEvent.click(screen.getByRole('button', { name: /^Record sale/ }));
    await waitFor(() => expect(createSale).toHaveBeenCalledTimes(1));
    expect(createSale.mock.calls[0]?.[0].lines?.[0]).toMatchObject({ product_id: bulb.id, unit_price_minor: 30000 });
  });

  it('accepts a pasted amount with commas or a currency prefix, down to the plain digits it means', async () => {
    open();
    await addItem('Test Bulb 9W');
    const price = document.getElementById('price-0') as HTMLInputElement;
    fireEvent.change(price, { target: { value: '30,000' } });
    expect(price.value).toBe('30,000');
    fireEvent.change(price, { target: { value: 'UGX 45,000' } });
    expect(price.value).toBe('45,000');
    expect(screen.getByTestId('sale-total').textContent).toBe('Total UGX 45,000');
  });
});
