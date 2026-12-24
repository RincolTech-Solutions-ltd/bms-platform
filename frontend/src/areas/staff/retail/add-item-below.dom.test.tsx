// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retail } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import type { Order } from '../../../api/retail-orders';
import { AddItemBelow, ItemCombobox, addedLine } from '../../../app/ui/ItemCombobox';
import { useLiveSearch } from '../../../app/ui/useLiveSearch';
import { OfflineProvider } from '../../../offline/offline-context';
import { testOffline } from '../../../offline/test-kit';
import { StaffContext } from '../context';
import { LabelsPage } from './labels';
import { OrderPage } from './order';
import { OrderForm } from './orders';
import { QuotationForm } from './quotations';
import { RestockForm } from './restock';
import { SaleForm } from './sale';
import { StocktakePage } from './stocktake';
import { TransferForm } from './transfer';
import { UsageForm } from './usage';
import { ReceiveBlindPage } from './goods-receive';
import { PurchaseOrderNewPage } from './purchase-order-form';

// Issue #1048 (FR-RET-109, ADR-149), the pilot shop's owner: on a list of 5 to 20 items, adding one more meant scrolling back up to the
// search. Every screen with an item search above its lines now has Add an item right under the last line. It is not drawn with no
// lines, it opens the screen's own item picker (full screen on a phone), and a pick adds the line, scrolls it into view and puts the
// cursor in its quantity box; Back adds nothing and leaves the cursor on the button. The retail adapter is the fabricated mock.

vi.setConfig({ testTimeout: 30000 });

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const ADMIN = { ...mockMe('admin'), module_capabilities: { retail: ['purchasing'] } };
const BRANCH = ADMIN.branches?.[0]?.id ?? '';
const BULB = 'LED bulb 9W screw';
const SOCKET = 'Double socket 13A';
const BULB_ID = '00000000-0000-4000-8000-0000000b0003';
const SOCKET_ID = '00000000-0000-4000-8000-0000000b0005';
const WAIT = { timeout: 8000 };

function phone(on: boolean) {
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
    matches: on && query.includes('max-width: 719px'),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })));
}

beforeEach(async () => {
  sessionStorage.clear();
  localStorage.clear();
  Object.assign(retail, createMockRetail());
  const read = await retail.capabilities();
  await retail.changeCapabilities({ purchasing: true }, read.version);
  phone(true);
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
});

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function open(node: ReactElement) {
  return render(
    <QueryClientProvider client={client()}>
      <StaffContext.Provider value={{ me: ADMIN, branch: BRANCH }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

/** A page that navigates once saved (a purchase order, goods received) under a memory router. */
function routed(path: string, Page: () => ReactElement) {
  const root = createRootRoute({
    component: () => (
      <QueryClientProvider client={client()}>
        <StaffContext.Provider value={{ me: ADMIN, branch: BRANCH }}>
          <Outlet />
        </StaffContext.Provider>
      </QueryClientProvider>
    ),
  });
  const staff = createRoute({ getParentRoute: () => root, path: '/staff' });
  const retailRoute = createRoute({ getParentRoute: () => staff, path: '/retail' });
  const page = createRoute({ getParentRoute: () => retailRoute, path, component: Page });
  const router = createRouter({ routeTree: root.addChildren([staff.addChildren([retailRoute.addChildren([page])])]), history: createMemoryHistory({ initialEntries: [`/staff/retail${path}`] }) });
  return render(<RouterProvider router={router} />);
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Picks `name` in the item picker screen that is open (full screen on a phone, a card on a laptop). */
async function pickInScreen(name: string) {
  const dialog = await screen.findByRole('dialog', {}, WAIT);
  fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: name } });
  fireEvent.click(await within(dialog).findByRole('option', { name: new RegExp(`^${escaped(name)}`) }, WAIT));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

/** The search at the top of the screen, as a person starts the list: its button on a phone opens the picker. */
async function pickFromTop(picker: string, name: string) {
  await waitFor(() => expect(document.getElementById(`${picker}-open`)).not.toBeNull(), WAIT);
  fireEvent.click(document.getElementById(`${picker}-open`) as HTMLElement);
  await pickInScreen(name);
}

const addBelow = (picker: string) => screen.queryByTestId(`${picker}-add-below`);
const follows = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

/** One screen: its picker, how it is drawn, and the id of the quantity box of line `i` (a pattern where packs may come first). */
interface Case {
  name: string;
  picker: string;
  draw: () => void;
  qty: (i: number) => RegExp;
}

const CASES: Case[] = [
  { name: 'Sell', picker: 'sale-search', draw: () => open(<SaleForm branchId={BRANCH} />), qty: (i) => new RegExp(`^qty-${i}$`) },
  { name: 'Buy stock', picker: 'restock-search', draw: () => open(<RestockForm />), qty: (i) => new RegExp(`^q-${i}-${BRANCH}$`) },
  { name: 'Move stock', picker: 'transfer-search', draw: () => open(<TransferForm fromBranchId={BRANCH} />), qty: (i) => new RegExp(`^tq-${i}(-packs)?$`) },
  { name: 'Damaged or used', picker: 'usage-search', draw: () => open(<UsageForm branchId={BRANCH} />), qty: (i) => new RegExp(`^uq-${i}$`) },
  { name: 'New order', picker: 'order-search', draw: () => open(<OrderForm branchId={BRANCH} onSaved={() => undefined} />), qty: (i) => new RegExp(`^qty-${i}$`) },
  { name: 'New quotation', picker: 'quote-search', draw: () => open(<QuotationForm branchId={BRANCH} onSaved={() => undefined} />), qty: (i) => new RegExp(`^qty-${i}$`) },
  { name: 'Barcode labels', picker: 'labels-search', draw: () => open(<LabelsPage />), qty: (i) => new RegExp(`^labels-count-${i}$`) },
  { name: 'Purchase order', picker: 'order-search', draw: () => routed('/purchase-orders/new', PurchaseOrderNewPage), qty: (i) => new RegExp(`^qty-${i}$`) },
  { name: 'Receive goods without an order', picker: 'receive-search', draw: () => routed('/goods-received/new', ReceiveBlindPage), qty: (i) => new RegExp(`^rc-qty-${i}$`) },
];

const qtyBox = (pattern: RegExp) => [...document.querySelectorAll('input')].find((el) => pattern.test(el.id));

/** Waits until `get` finds its element, and returns it. */
function found<T>(get: () => T | null | undefined, what: string): Promise<T> {
  return waitFor(() => {
    const el = get();
    if (el === null || el === undefined) throw new Error(`not drawn yet: ${what}`);
    return el;
  }, WAIT);
}

describe.each(CASES)('Add an item under the lines of $name (issue #1048)', ({ picker, draw, qty }) => {
  it('is not drawn with no lines, then stands right under the last line', async () => {
    draw();
    await waitFor(() => expect(document.getElementById(`${picker}-open`)).not.toBeNull(), WAIT);
    expect(addBelow(picker)).toBeNull();
    await pickFromTop(picker, BULB);
    const first = await found(() => qtyBox(qty(0)), 'line 0');
    const add = addBelow(picker) as HTMLElement;
    expect(add).not.toBeNull();
    expect(add.textContent).toBe('Add an item');
    expect(add.querySelector('svg')).not.toBeNull();
    expect(follows(first, add)).toBe(true);
    // Below the search too: it is the second way in, the search stays where it is.
    expect(follows(document.getElementById(`${picker}-open`) as HTMLElement, add)).toBe(true);
  });

  it('opens the same picker, adds the line and puts the cursor in its quantity box', async () => {
    draw();
    await pickFromTop(picker, BULB);
    const add = await found(() => addBelow(picker), 'Add an item');
    fireEvent.click(add);
    // The same full screen picker the search opens, with the same label.
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    expect(within(dialog).getByRole('combobox').getAttribute('id')).toBe(`${picker}-screen`);
    await pickInScreen(SOCKET);
    await waitFor(() => expect(document.activeElement?.id ?? '').toMatch(qty(1)), WAIT);
    const second = qtyBox(qty(1)) as HTMLElement;
    // Still right under the new last line.
    expect(follows(second, addBelow(picker) as HTMLElement)).toBe(true);
  });

  it('closes on Back without adding, and leaves the cursor on the button', async () => {
    draw();
    await pickFromTop(picker, BULB);
    const add = await found(() => addBelow(picker), 'Add an item');
    fireEvent.click(add);
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(qtyBox(qty(1))).toBeUndefined();
    expect(document.activeElement).toBe(addBelow(picker));
  });
});

describe('Add an item under the counted lines of Count stock (issue #1048)', () => {
  const count = (id: string) => (document.getElementById(`count-${id}-packs`) ?? document.getElementById(`count-${id}`)) as HTMLInputElement | null;

  it('is not drawn before a count, then opens the picker and puts the cursor in the next item\'s count', async () => {
    open(<StocktakePage />);
    await waitFor(() => expect(document.getElementById('count-search-open')).not.toBeNull(), WAIT);
    await screen.findByRole('heading', { name: /^Counted items/ }, WAIT);
    expect(addBelow('count-search')).toBeNull();
    await pickFromTop('count-search', BULB);
    await waitFor(() => expect(document.activeElement).toBe(count(BULB_ID)), WAIT);
    fireEvent.change(document.getElementById(`count-${BULB_ID}`) as HTMLInputElement, { target: { value: '5' } });
    // On a phone the item stands alone (issue #1476); the counted lines are on the list.
    fireEvent.click(screen.getByRole('button', { name: 'Back to the list' }));
    const bulb = document.getElementById(`count-${BULB_ID}`) as HTMLInputElement;
    const add = await found(() => addBelow('count-search'), 'Add an item');
    expect(follows(bulb, add)).toBe(true);
    expect(follows(add, screen.getByRole('heading', { name: /^Not counted yet/ }))).toBe(true);
    fireEvent.click(add);
    await pickInScreen(SOCKET);
    await waitFor(() => expect(document.activeElement).toBe(count(SOCKET_ID)), WAIT);
  });

  it('on a laptop opens the same picker as a card and puts the cursor in the next item\'s count (review of #1050)', async () => {
    phone(false);
    open(<StocktakePage />);
    const top = await screen.findByRole('combobox', { name: 'Find an item by name, code or category' }, WAIT);
    fireEvent.change(top, { target: { value: BULB } });
    fireEvent.click(await screen.findByRole('option', { name: new RegExp(`^${escaped(BULB)}`) }, WAIT));
    const bulb = await found(() => document.getElementById(`count-${BULB_ID}`), 'the bulb\'s count') as HTMLInputElement;
    fireEvent.change(bulb, { target: { value: '5' } });
    fireEvent.blur(bulb);
    fireEvent.click(await found(() => addBelow('count-search'), 'Add an item'));
    expect((await screen.findByRole('dialog', {}, WAIT)).className).toContain('ip-modal');
    await pickInScreen(SOCKET);
    await waitFor(() => expect(document.activeElement).toBe(count(SOCKET_ID)), WAIT);
  });
});

describe('Add an item under the items of an order being changed (issue #1048)', () => {
  it('stands under the order\'s lines and adds the next item with the cursor in its quantity', async () => {
    const order = {
      id: 'o1', order_no: 'OR000001', branch_id: BRANCH, ordered_on: '2026-12-01', source: 'whatsapp', customer_name: 'Test Customer 01',
      delivery_fee_minor: 0, currency: 'UGX', items_total_minor: 6000, total_minor: 6000, status: 'ordered', created_at: '2026-12-01T08:00:00Z',
      created_by: ADMIN.user_id, version: 1,
      lines: [{ line_no: 1, product_id: BULB_ID, code: 'P003', description: BULB, qty: '1', unit: 'piece', unit_price_minor: 6000, line_total_minor: 6000, base_qty: '1' }],
      history: [{ step: 'ordered', by_user: ADMIN.user_id, at: '2026-12-01T08:00:00Z' }],
    } as Order;
    const c = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    c.setQueryData(['retail', 'order', 'o1'], order);
    render(
      <QueryClientProvider client={c}>
        <StaffContext.Provider value={{ me: ADMIN, branch: BRANCH }}>
          <OrderPage orderId="o1" />
        </StaffContext.Provider>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Change the items' }, WAIT));
    const add = await found(() => addBelow('order-items-search'), 'Add an item');
    expect(follows(document.getElementById('qty-0') as HTMLElement, add)).toBe(true);
    fireEvent.click(add);
    await pickInScreen(SOCKET);
    await waitFor(() => expect(document.activeElement?.id).toBe('qty-1'), WAIT);
    // Review of #1050: once every line is taken off again, the button goes and the search at the top is the start.
    fireEvent.click(screen.getByRole('button', { name: `Remove ${SOCKET}` }));
    fireEvent.click(screen.getByRole('button', { name: `Remove ${BULB}` }));
    await waitFor(() => expect(addBelow('order-items-search')).toBeNull(), WAIT);
  });
});

describe('Add an item on a laptop (issue #1048)', () => {
  it('opens the same picker as a card, so the page does not scroll back up, and adds the line with the cursor in it', async () => {
    phone(false);
    open(<SaleForm branchId={BRANCH} />);
    // On a laptop the search is the box with its list under it.
    const top = await screen.findByRole('combobox', { name: 'Find an item by name, code or category' }, WAIT);
    fireEvent.change(top, { target: { value: BULB } });
    fireEvent.click(await screen.findByRole('option', { name: new RegExp(`^${escaped(BULB)}`) }, WAIT));
    const add = await found(() => addBelow('sale-search'), 'Add an item');
    fireEvent.click(add);
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    expect(dialog.className).toContain('ip-modal');
    await pickInScreen(SOCKET);
    await waitFor(() => expect(document.activeElement?.id).toBe('qty-1'), WAIT);
  });
});

describe('the line a pick added (review of #1050)', () => {
  it('is found by the keys, wherever the screen put it, and none when no line was added', () => {
    expect(addedLine(['a'], ['a', 'b'])).toBe(1);
    expect(addedLine(['a', 'c'], ['b', 'a', 'c'])).toBe(0);
    expect(addedLine(['a', 'a'], ['a', 'a', 'a'])).toBe(2);
    expect(addedLine(['a', 'b'], ['a', 'b'])).toBe(-1);
    expect(addedLine(['a', 'b'], ['a'])).toBe(-1);
  });
});

describe('Add an item with no picker drawn (review of #1050)', () => {
  it('offers the search at the top instead of doing nothing', () => {
    render(<><input id="ghost-search" aria-label="Find" /><AddItemBelow picker="ghost-search" lines={['a']} /></>);
    fireEvent.click(screen.getByRole('button', { name: 'Add an item' }));
    expect(document.activeElement?.id).toBe('ghost-search');
  });

  it('never opens a picker the screen switched off (review of #1050)', () => {
    function Off() {
      const search = useLiveSearch();
      return (
        <>
          <ItemCombobox id="off-search" label="Find an item" fullScreen disabled search={search} results={undefined} optionKey={(i: string) => i} renderOption={(i) => i} onPick={() => undefined} />
          <AddItemBelow picker="off-search" lines={['a']} />
        </>
      );
    }
    render(<Off />);
    fireEvent.click(screen.getByRole('button', { name: 'Add an item' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Add an item and the rest of Sell (review of #1050)', () => {
  it('goes away again once every line is removed', async () => {
    open(<SaleForm branchId={BRANCH} />);
    await pickFromTop('sale-search', BULB);
    await found(() => addBelow('sale-search'), 'Add an item');
    fireEvent.click(screen.getByRole('button', { name: `Remove ${BULB}` }));
    await waitFor(() => expect(addBelow('sale-search')).toBeNull());
  });

  it('opens the offline picker, from the copy on the phone, when the phone is offline', async () => {
    const items = await retail.listProducts({ branchId: BRANCH });
    const offline = testOffline(ADMIN, { online: false, catalogue: { pricesAsOf: new Date().toISOString(), products: { [BRANCH]: items }, customers: [] } });
    if (!offline) throw new Error('an admin sells offline');
    render(
      <QueryClientProvider client={client()}>
        <StaffContext.Provider value={{ me: ADMIN, branch: BRANCH }}>
          <OfflineProvider value={offline}><SaleForm branchId={BRANCH} /></OfflineProvider>
        </StaffContext.Provider>
      </QueryClientProvider>,
    );
    await screen.findByTestId('offline-note', {}, WAIT);
    await pickFromTop('sale-search', BULB);
    fireEvent.click(await found(() => addBelow('sale-search'), 'Add an item'));
    await pickInScreen(SOCKET);
    await waitFor(() => expect(document.activeElement?.id).toBe('qty-1'), WAIT);
  });

  it('leaves the scan box working: a scan after an add tops up its line, and the button stays under the last line', async () => {
    await retail.addBarcode(BULB_ID, { code: '4006381333931' });
    open(<SaleForm branchId={BRANCH} />);
    await pickFromTop('sale-search', BULB);
    fireEvent.click(await found(() => addBelow('sale-search'), 'Add an item'));
    await pickInScreen(SOCKET);
    await waitFor(() => expect(document.activeElement?.id).toBe('qty-1'), WAIT);
    // Issue #1407: on a phone the Scan box opens from the scan button in the search; this browser has no camera.
    fireEvent.click(await screen.findByRole('button', { name: 'Type or scan a barcode' }));
    const scan = await screen.findByLabelText('Scan here');
    fireEvent.change(scan, { target: { value: '4006381333931' } });
    fireEvent.keyDown(scan, { key: 'Enter' });
    await waitFor(() => expect((document.getElementById('qty-0') as HTMLInputElement).value).toBe('2'), WAIT);
    expect(document.getElementById('qty-2')).toBeNull();
    expect(follows(document.getElementById('qty-1') as HTMLElement, addBelow('sale-search') as HTMLElement)).toBe(true);
  });
});

describe('Add an item on Buy stock (review of #1050)', () => {
  it('stands right under the last line, before the payment, with the supplier last after it (PR #1046)', async () => {
    open(<RestockForm />);
    await pickFromTop('restock-search', BULB);
    const add = await found(() => addBelow('restock-search'), 'Add an item');
    const line = document.getElementById(`q-0-${BRANCH}`) as HTMLElement;
    const paid = document.querySelector('[data-tour="restock-paid"]') as HTMLElement;
    const supplier = document.querySelector('[data-tour="restock-supplier"]') as HTMLElement;
    // Issue #1045 (PR #1046, merged): items, Add an item, Paid how, then the supplier last.
    expect(follows(line, add)).toBe(true);
    expect(follows(add, paid)).toBe(true);
    expect(follows(paid, supplier)).toBe(true);
    expect(follows(add, supplier)).toBe(true);
  });

  it('with no branch chosen at the top, puts the cursor in the first quantity box of the new line (review of #1050)', async () => {
    render(
      <QueryClientProvider client={client()}>
        <StaffContext.Provider value={{ me: ADMIN, branch: '' }}><RestockForm /></StaffContext.Provider>
      </QueryClientProvider>,
    );
    await pickFromTop('restock-search', BULB);
    fireEvent.click(await found(() => addBelow('restock-search'), 'Add an item'));
    await pickInScreen(SOCKET);
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('input[id^="q-1-"]')), WAIT);
    expect(document.activeElement?.id).toMatch(/^q-1-/);
  });

  it('draws the held two-line stock hint block while the stock is read, then the hint in the same block', async () => {
    // The stock read is held back until the test lets it go, so the held block is seen for certain (review of #1050).
    const read = retail.getProduct.bind(retail);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((done) => { release = done; });
    vi.spyOn(retail, 'getProduct').mockImplementation(async (id) => { await gate; return read(id); });
    open(<RestockForm />);
    await pickFromTop('restock-search', BULB);
    const add = await found(() => addBelow('restock-search'), 'Add an item');
    const held = await found(() => screen.queryByTestId(`branch-stock-0-${BRANCH}-held`), 'the held block');
    expect(held.className).toContain('stock-hint');
    expect(screen.queryByTestId(`branch-stock-0-${BRANCH}`)).toBeNull();
    expect(follows(held, add)).toBe(true);
    release();
    const hint = await found(() => screen.queryByTestId(`branch-stock-0-${BRANCH}`), 'the stock hint');
    expect(hint.className).toContain('stock-hint');
    expect(screen.queryByTestId(`branch-stock-0-${BRANCH}-held`)).toBeNull();
    vi.restoreAllMocks();
  });

  it('is back under the lines of a purchase kept as a draft, and still adds to it', async () => {
    open(<RestockForm />);
    await pickFromTop('restock-search', BULB);
    fireEvent.click(await found(() => addBelow('restock-search'), 'Add an item'));
    await pickInScreen(SOCKET);
    await waitFor(() => expect(document.activeElement?.id).toBe(`q-1-${BRANCH}`), WAIT);
    cleanup();
    open(<RestockForm />);
    const add = await found(() => addBelow('restock-search'), 'Add an item');
    expect(follows(await found(() => document.getElementById(`q-1-${BRANCH}`), 'kept line 1'), add)).toBe(true);
    fireEvent.click(add);
    await pickInScreen('Single switch 1 gang');
    await waitFor(() => expect(document.activeElement?.id).toBe(`q-2-${BRANCH}`), WAIT);
  });
});

describe('Add an item on a laptop keeps the box at the top as it was (review of #1050)', () => {
  it('neither follows the card\'s words nor opens a list, and has its own words back when the card closes', async () => {
    phone(false);
    open(<SaleForm branchId={BRANCH} />);
    const top = (await screen.findByRole('combobox', { name: 'Find an item by name, code or category' }, WAIT)) as HTMLInputElement;
    fireEvent.change(top, { target: { value: BULB } });
    fireEvent.click(await screen.findByRole('option', { name: new RegExp(`^${escaped(BULB)}`) }, WAIT));
    fireEvent.change(top, { target: { value: 'soc' } });
    fireEvent.click(await found(() => addBelow('sale-search'), 'Add an item'));
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    const card = within(dialog).getByRole('combobox') as HTMLInputElement;
    expect(card.value).toBe('');
    fireEvent.change(card, { target: { value: 'switch' } });
    expect(top.value).toBe('soc');
    expect(top.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(await within(dialog).findByRole('option', { name: /^Single switch 1 gang/ }, WAIT));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement?.id).toBe('qty-1'), WAIT);
    expect(top.value).toBe('soc');
    expect(document.getElementById('qty-2')).toBeNull();
  });
});
