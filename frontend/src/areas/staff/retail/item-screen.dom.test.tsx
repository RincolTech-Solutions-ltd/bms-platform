// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Sheet } from '../../../app/ui/Sheet';
import type { Product } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { PICKER_LABEL } from '../../../test-utils/item-picker';

// Issue #996: on a phone a tap on the item search opens a full screen picker (AppSheet's way). The box is fixed at the top
// with Back, the matches load as the seller types, a pick closes the screen and adds the item, Back closes without adding and the
// cursor returns to the form. On a wider screen the box and its list stay in the page. Fabricated items and amounts.

vi.setConfig({ testTimeout: 20000 });

const listProducts = vi.fn();
const listAllProducts = vi.fn();
const bulb: Product = { id: 'p1', code: 'TST-0001', description: 'Test Bulb 9W', unit: 'piece', sell_minor: 6000, active: true, qty: '12.000' };
const lamp: Product = { id: 'p2', code: 'TST-0002', description: 'Test Lamp 15W', unit: 'piece', sell_minor: 39000, active: true, qty: '0.000' };
const plug: Product = { id: 'p3', code: 'TST-0003', description: 'Test Plug', unit: 'piece', sell_minor: 2500, active: true, qty: '3.000', low_stock_level: '5.000' };

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return { ...real, retail: { listProducts: (...a: unknown[]) => listProducts(...a), listAllProducts: (...a: unknown[]) => listAllProducts(...a) } };
});

const { ProductPicker } = await import('./ui');
const me = mockMe('sales');
const branch = me.branches?.[0]?.id ?? '';

function phone(on: boolean) {
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
    matches: on && query.includes('max-width: 719px'),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })));
}

function Form({ onAdd }: { onAdd: (p: Product) => void }) {
  const [added, setAdded] = useState<string[]>([]);
  return (
    <div>
      <h1>Record a sale</h1>
      <ProductPicker id="t-search" branchId={branch} showPrice warnStock onAdd={(p) => { setAdded((a) => [...a, p.description ?? '']); onAdd(p); }} />
      <ul aria-label="On the sale">{added.map((a, i) => <li key={i}>{a}</li>)}</ul>
    </div>
  );
}

function open(onAdd: (p: Product) => void = () => undefined) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch, chooseBranch: () => undefined }}>
        <Form onAdd={onAdd} />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const trigger = () => screen.getByRole('button', { name: /by name, code or category/ });
const screenBox = () => screen.getByRole('combobox', { name: PICKER_LABEL }) as HTMLInputElement;
const typeIn = (text: string) => fireEvent.change(screenBox(), { target: { value: text } });
const matches = () => screen.queryAllByRole('option').filter((o) => o.tagName !== 'OPTION');

beforeEach(() => {
  listAllProducts.mockImplementation(() => Promise.resolve([bulb, lamp, plug]));
  listProducts.mockImplementation(({ query }: { query: string }) =>
    Promise.resolve([bulb, lamp, plug].filter((p) => (p.description ?? '').toLowerCase().includes(query.toLowerCase()))));
});

afterEach(async () => {
  cleanup();
  // The history steps the closed pickers took off land a moment later; let them land before the next test.
  await new Promise((r) => setTimeout(r, 30));
  listProducts.mockReset();
  listAllProducts.mockReset();
  vi.unstubAllGlobals();
});

describe('the full screen item picker on a phone', () => {
  it('opens a full screen dialog with the box at the top and Back, over the form, when the search is tapped', () => {
    phone(true);
    open();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(trigger());
    const dialog = screen.getByRole('dialog', { name: PICKER_LABEL });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.parentElement).toBe(document.body);
    // The box is the first thing in the screen, after the Back button, and has the cursor.
    const controls = within(dialog).getAllByRole('button').concat(within(dialog).getAllByRole('combobox'));
    expect(controls.map((c) => c.getAttribute('aria-label'))).toContain('Back');
    expect(document.activeElement).toBe(screenBox());
    expect(dialog.className).toContain('ip-screen');
  });

  it('loads the matches as the seller types, in short rows with the price, the stock and Out or Low', async () => {
    phone(true);
    open();
    fireEvent.click(trigger());
    // Issue #999: the whole list is there before anything is typed.
    await waitFor(() => expect(matches()).toHaveLength(3));
    typeIn('test');
    expect(matches()).toHaveLength(3);
    expect(matches().map((o) => o.textContent)).toEqual(['Test Bulb 9W (TST-0001)UGX 6,00012 piece', 'Test Lamp 15W (TST-0002)UGX 39,0000 pieceOut', 'Test Plug (TST-0003)UGX 2,5003 pieceLow']);
    typeIn('lamp');
    // Instant: no waiting for a search to come back.
    expect(matches()).toHaveLength(1);
    expect(matches()[0]?.textContent).toContain('Test Lamp 15W');
    // No Add word on the row: the whole row is the control.
    expect(within(matches()[0] as HTMLElement).queryByText('Add')).toBeNull();
  });

  it('closes on a pick, adds the item once and puts the cursor back on the form', async () => {
    phone(true);
    const onAdd = vi.fn();
    open(onAdd);
    fireEvent.click(trigger());
    typeIn('bulb');
    const row = await screen.findByRole('option', { name: /^Test Bulb 9W/ });
    fireEvent.click(row);
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd.mock.calls[0]?.[0]).toMatchObject({ id: 'p1' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(screen.getByRole('list', { name: 'On the sale' })).getByText('Test Bulb 9W')).toBeTruthy();
    expect(document.activeElement).toBe(trigger());
  });

  it('closes with Back and adds nothing, and the cursor returns to the form', async () => {
    phone(true);
    const onAdd = vi.fn();
    open(onAdd);
    fireEvent.click(trigger());
    typeIn('bulb');
    await screen.findByRole('option', { name: /^Test Bulb 9W/ });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onAdd).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger());
    // Opened again, the box starts empty and the whole list shows.
    fireEvent.click(trigger());
    expect(screenBox().value).toBe('');
    await waitFor(() => expect(matches()).toHaveLength(3));
  });

  it('leaves the focus where the add put it, and does not steal it back', async () => {
    phone(true);
    function Moves() {
      return (
        <div>
          <input aria-label="Quantity of the new line" id="qty" />
          <ProductPicker id="t-search" branchId={branch} onAdd={() => setTimeout(() => document.getElementById('qty')?.focus(), 0)} />
        </div>
      );
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <StaffContext.Provider value={{ me, branch, chooseBranch: () => undefined }}><Moves /></StaffContext.Provider>
      </QueryClientProvider>,
    );
    fireEvent.click(trigger());
    typeIn('bulb');
    fireEvent.click(await screen.findByRole('option', { name: /^Test Bulb 9W/ }));
    await waitFor(() => expect(document.activeElement?.id).toBe('qty'));
  });

  it('closes on the phone Back gesture, which stays on the page, and locks the page scroll while open', async () => {
    // Let the history steps of the pickers closed by earlier tests land or expire first.
    await new Promise((r) => setTimeout(r, 300));
    phone(true);
    open();
    fireEvent.click(trigger());
    expect(document.body.style.overflow).toBe('hidden');
    expect((window.history.state as { itemScreen?: string } | null)?.itemScreen).toBe('t-search');
    // The real Back: the history goes below the picker's own step, and only then does it close (issue #1075, back.tsx).
    act(() => window.history.back());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.body.style.overflow).toBe('');
  });

  it('closes only the picker on one Back when it is open over a sheet, and the sheet on the next (issue #1075, review of 3b52dde)', async () => {
    await new Promise((r) => setTimeout(r, 300));
    phone(true);
    function InSheet() {
      const [shown, setShown] = useState(true);
      return (
        <Sheet open={shown} onClose={() => setShown(false)} title="Test sheet with a picker">
          <Form onAdd={() => undefined} />
        </Sheet>
      );
    }
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me, branch, chooseBranch: () => undefined }}>
          <InSheet />
        </StaffContext.Provider>
      </QueryClientProvider>,
    );
    fireEvent.click(trigger());
    expect(document.querySelector('.ip-screen')).not.toBeNull();
    act(() => window.history.back());
    await waitFor(() => expect(document.querySelector('.ip-screen')).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Test sheet with a picker' })).toBeTruthy();
    act(() => window.history.back());
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Test sheet with a picker' })).toBeNull());
  });

  it('closes on Escape without adding', () => {
    phone(true);
    const onAdd = vi.fn();
    open(onAdd);
    fireEvent.click(trigger());
    fireEvent.keyDown(screenBox(), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onAdd).not.toHaveBeenCalled();
  });
});

describe('the full screen item picker, review of #997', () => {
  it('inside a sheet, is drawn in the sheet so a row takes a tap and Escape closes only the picker', async () => {
    phone(true);
    const onAdd = vi.fn();
    const onClose = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me, branch, chooseBranch: () => undefined }}>
          <Sheet open onClose={onClose} title="Test sheet">
            <ProductPicker id="s-search" branchId={branch} onAdd={onAdd} />
          </Sheet>
        </StaffContext.Provider>
      </QueryClientProvider>,
    );
    const sheet = await screen.findByRole('dialog', { name: 'Test sheet' });
    fireEvent.click(trigger());
    const picker = screen.getByRole('dialog', { name: PICKER_LABEL });
    // Inside the sheet's own content: Radix does not see a tap or a focus there as outside.
    expect(sheet.contains(picker)).toBe(true);
    fireEvent.keyDown(screenBox(), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: PICKER_LABEL })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(trigger());
    typeIn('bulb');
    const row = await screen.findByRole('option', { name: /^Test Bulb 9W/ });
    fireEvent.pointerDown(row);
    fireEvent.click(row);
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Test sheet' })).toBeTruthy();
  });

  it('after a pick the next key typed on the form opens the picker with that key in the box, for typing or a scanner', async () => {
    phone(true);
    open();
    fireEvent.click(trigger());
    typeIn('bulb');
    fireEvent.click(await screen.findByRole('option', { name: /^Test Bulb 9W/ }));
    expect(document.activeElement).toBe(trigger());
    fireEvent.keyDown(trigger(), { key: 'l' });
    expect(screenBox().value).toBe('l');
    expect(document.activeElement).toBe(screenBox());
    expect(screenBox().selectionStart).toBe(1);
    typeIn('lamp');
    fireEvent.click(await screen.findByRole('option', { name: /^Test Lamp 15W/ }));
    expect(screen.queryByRole('dialog')).toBeNull();
    // Tab on the button is not a typed key: it opens nothing by itself. (Enter is a native click, which opens it.)
    fireEvent.keyDown(trigger(), { key: 'Tab' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps a picker reopened by a typed key open when the earlier close lands its history step late', async () => {
    phone(true);
    open();
    fireEvent.click(trigger());
    typeIn('bulb');
    fireEvent.click(await screen.findByRole('option', { name: /^Test Bulb 9W/ }));
    // A scanner types on at once: the first key reopens the picker before the history step of the close has landed.
    fireEvent.keyDown(trigger(), { key: 'T' });
    expect(screen.getByRole('dialog')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('is as tall as the visual viewport, so the list ends above the keyboard, and follows it as it changes', () => {
    phone(true);
    const listeners = new Map<string, () => void>();
    const vv = { height: 420, offsetTop: 0, addEventListener: (t: string, f: () => void) => listeners.set(t, f), removeEventListener: (t: string) => listeners.delete(t) };
    vi.stubGlobal('visualViewport', vv);
    window.visualViewport = vv as unknown as VisualViewport;
    open();
    fireEvent.click(trigger());
    const panel = screen.getByRole('dialog', { name: PICKER_LABEL });
    expect(panel.style.height).toBe('420px');
    vv.height = 300;
    vv.offsetTop = 40;
    act(() => listeners.get('resize')?.());
    expect(panel.style.height).toBe('300px');
    expect(panel.style.transform).toBe('translateY(40px)');
  });
});

describe('the item picker on a wider screen', () => {
  it('stays the box with its list under it, with no full screen', async () => {
    phone(false);
    open();
    expect(screen.queryByRole('dialog')).toBeNull();
    typeIn('bulb');
    await screen.findByRole('option', { name: /^Test Bulb 9W/ });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
