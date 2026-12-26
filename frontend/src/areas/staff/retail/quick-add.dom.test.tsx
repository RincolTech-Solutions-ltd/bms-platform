// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import { RetailError } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { IDEMPOTENCY_UNSURE_CODES } from '../../../api/retail-errors';
import { readFileSync } from 'node:fs';
import { branchLabel } from '../../../auth/branch';
import { router as appRouter } from '../../../app/router';
import { TourProvider } from '../../../tour/host';
import { chooseCategory } from '../../../test-utils/category-picker';
import { StaffContext } from '../context';

// Quick add (issue #632; the owner's layout of issue #1161, ADR-174): one form and one tap for an item, its buying and selling
// price, how many pieces at each shop and how they were paid. Add sends one request, says what was added and where, and offers Add
// another and Sell it. A name already in the list offers to use that item and just add stock. Only someone who sees buying prices
// adds items. Offline, the form says what it can keep. Every item, shop, category and amount is fabricated.

vi.setConfig({ testTimeout: 20000 });

const quickAdd = vi.fn();
const setProductPhoto = vi.fn();
const createCategory = vi.fn();
const createUnit = vi.fn();
const addPack = vi.fn();
// An item already in the list with no packages, unless a test says otherwise (round 3 of the review of #716).
const noPacks = async (id: unknown) => ({ id, description: 'Test Rice 1kg', unit: 'pc', unit_id: 'u1' });
const getProduct = vi.fn((...a: unknown[]): Promise<unknown> => noPacks(a[0]));
let units: Record<string, unknown>[] = [];
const BULBS = [{ id: 'c1', name: 'Test Bulbs', active: true, product_count: 0, version: 1, code_prefix: 'BLB' }];
let categories: Record<string, unknown>[] = BULBS;

const suppliers = [{ id: 's1', name: 'Test Supplier 01', active: true }];

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail,
      listCategories: () => Promise.resolve(categories),
      createCategory: (...a: unknown[]) => createCategory(...a),
      createUnit: (...a: unknown[]) => createUnit(...a),
      addPack: (...a: unknown[]) => addPack(...a),
      suggestCategoryPrefix: () => Promise.resolve(''),
      listUnits: () => Promise.resolve(units),
      quickAdd: (...a: unknown[]) => quickAdd(...a),
      getProduct: (...a: unknown[]) => getProduct(...a),
      setProductPhoto: (...a: unknown[]) => setProductPhoto(...a),
      listSuppliers: () => Promise.resolve(suppliers),
    },
  };
});

const { ADD_CHOICE } = await import('../../../app/ui/PickerWithAdd');
const { QuickAddForm, addedLine, pieceUnit, readLastGroup, shareMinor, sharesOf, writeLastGroup } = await import('./quick-add');
const { refusedForCertain } = await import('../../../offline/keep-entry');

const owner = mockMe('admin');
const branch = owner.branches?.[0];
const other = owner.branches?.[1];

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The box of one shop's pieces, by the shop's name. */
const shopBox = (b: typeof branch) => screen.getByLabelText(new RegExp(`^${esc(branchLabel(b))}`)) as HTMLInputElement;
const typeShop = (b: typeof branch, value: string) => fireEvent.change(shopBox(b), { target: { value } });
/** The owner with one shop only: one box, named for it. */
const oneShop: Me = { ...owner, branches: [branch!] };
const choosePaid = (label: string) => fireEvent.click(screen.getByRole('radio', { name: label }));
/** The Add button holds itself for two ticks after a press (BusyButton's double press guard); a person is slower than that. */
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });

/** The owner who may not add stock (no retail.stocktake.commit): catalogue manage only. */
function catalogueOnly(): Me {
  const scopes = { ...(owner.permission_scopes ?? {}) };
  delete scopes['retail.stocktake.commit'];
  return { ...owner, permissions: (owner.permissions ?? []).filter((p) => p !== 'retail.stocktake.commit'), permission_scopes: scopes };
}

function open(me: Me, onSell = vi.fn(), initialName?: string, emptyShop = false) {
  // A router for the Turn on cartons line's help link, shown while packs are off (D76).
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/retail/quick-add'] }) });
  const page = (empty: boolean) => (
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me, branch: branch?.id ?? '', chooseBranch: () => undefined }}>
          <QuickAddForm onSell={onSell} initialName={initialName} emptyShop={empty} />
        </StaffContext.Provider>
      </QueryClientProvider>
    </RouterContextProvider>
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { rerender } = render(page(emptyShop));
  // The shop's catalogue answering again with an item, as it does once the first item is added.
  shopHasItems = () => rerender(page(false));
  return onSell;
}
let shopHasItems: () => void = () => undefined;

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

/** The owner chose Test Bulbs last time at every branch (issue #688), so the group is chosen for them. */
function rememberBulbs() {
  for (const b of owner.branches ?? []) writeLastGroup(owner.user_id ?? '', b.id ?? '', 'c1');
}

beforeEach(rememberBulbs);

afterEach(() => {
  cleanup();
  quickAdd.mockReset();
  setProductPhoto.mockReset();
  createCategory.mockReset();
  createUnit.mockReset();
  addPack.mockReset();
  getProduct.mockImplementation((...a: unknown[]) => noPacks(a[0]));
  window.localStorage.clear();
  categories = BULBS;
  units = [{ id: 'u1', name: 'pc', active: true, product_count: 0, version: 1 }];
});
units = [{ id: 'u1', name: 'pc', active: true, product_count: 0, version: 1 }];

// Issue #1153 (ADR-180, narrowing ADR-174 decision 5 for an empty shop only): what a shop with no item yet holds is opening stock.
describe('Paid with on a new shop (issue #1153)', () => {
  const checked = (label: string) => screen.getByRole('radio', { name: label }).getAttribute('aria-checked');

  it('starts on Stock I had before using the app while the shop has no item, and on Cash once it has one', async () => {
    open(owner, vi.fn(), undefined, true);
    await screen.findByTestId('qa-paid-with');
    expect(checked('Stock I had before using the app')).toBe('true');
    expect(checked('Cash')).toBe('false');
    act(() => shopHasItems());
    await waitFor(() => expect(checked('Cash')).toBe('true'));
  });

  it('starts on Cash in a shop that already has items (ADR-174 decision 5)', async () => {
    open(owner);
    await screen.findByTestId('qa-paid-with');
    expect(checked('Cash')).toBe('true');
  });

  it('never changes a choice the owner made when the shop gets its first item', async () => {
    open(owner, vi.fn(), undefined, true);
    await screen.findByTestId('qa-paid-with');
    choosePaid('Mobile money');
    act(() => shopHasItems());
    await new Promise((r) => setTimeout(r, 20));
    expect(checked('Mobile money')).toBe('true');
  });
});

describe('quick add', () => {
  it('reads top to bottom in the owner\'s order: name, category, unit, buying price, selling price, each shop, Paid with', async () => {
    open(owner);
    await waitFor(() => expect((screen.getByLabelText(/^Single unit/) as HTMLSelectElement).value).toBe('u1'));
    const order = ['qa-name', 'qa-category', 'qa-unit', 'qa-cost', 'qa-sell', `qa-qty-${branch?.id}`, `qa-qty-${other?.id}`]
      .map((id) => document.getElementById(id) as HTMLElement);
    order.push(screen.getByTestId('qa-paid-with'));
    for (let i = 1; i < order.length; i++) expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByLabelText(/^Buying price per pc/).getAttribute('aria-required')).toBe('true');
    expect(screen.queryByText(/\(optional\)/)).toBeNull();
    // Paid with starts on Cash: every item comes in bought.
    expect(screen.getByRole('radio', { name: 'Cash' }).getAttribute('aria-checked')).toBe('true');
  });

  it('adds the item and its stock at the one shop given pieces, bought with cash, and says so', async () => {
    quickAdd.mockResolvedValue({ product_id: 'p1', code: 'GNR-0001', description: 'Test Bulb 60W', unit: 'pc', item_made: true, category_made: true, unit_made: false, branch_id: branch?.id, qty: '600', paid_from: 'cash', paid_minor: 2_400_000, purchase_no: 'RP00000001' });
    const onSell = open(owner);
    await waitFor(() => expect((screen.getByLabelText(/^Single unit/) as HTMLSelectElement).value).toBe('u1'));
    type(/^Name/, 'Test Bulb 60W');
    type(/^Buying price/, '4000');
    type(/^Selling price/, '6,000');
    typeShop(branch, '600');
    expect(screen.getByTestId('qa-paid-total').textContent).toContain(`out of Cash at ${branchLabel(branch)}`);
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    await screen.findByTestId('qa-done');
    expect(quickAdd).toHaveBeenCalledTimes(1);
    const [body, key] = quickAdd.mock.calls[0] as [Record<string, unknown>, string];
    expect(body).toEqual({ description: 'Test Bulb 60W', sell_minor: 6000, cost_minor: 4000, category_id: 'c1', unit_id: 'u1', qty: '600.000', branch_id: branch?.id, paid_from: 'cash' });
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    expect(screen.getByTestId('qa-done').textContent).toBe(`Added 600 pcs at ${branchLabel(branch)}. Test Bulb 60W is saved.`);
    expect(screen.getByTestId('qa-paid').textContent).toContain('recorded as Buy stock RP00000001');
    fireEvent.click(screen.getByRole('button', { name: 'Sell it' }));
    expect(onSell).toHaveBeenCalledWith('p1', branch?.id);
  });

  it('splits the item across shops in one request, with each shop\'s total before Add (issue #1161)', async () => {
    quickAdd.mockResolvedValue({
      product_id: 'p2', description: 'Test Tube', unit: 'pc', item_made: true, qty: '15', paid_from: 'mobile_money', paid_minor: 15_000, purchase_no: 'RP00000002',
      shops: [{ branch_id: branch?.id, qty: '10', total_qty: '10', paid_minor: 10_000 }, { branch_id: other?.id, qty: '5', total_qty: '5', paid_minor: 5_000 }],
    });
    open(owner);
    type(/^Name/, 'Test Tube');
    type(/^Buying price/, '1000');
    type(/^Selling price/, '1500');
    typeShop(branch, '10');
    typeShop(other, '5');
    choosePaid('Mobile money');
    const total = screen.getByTestId('qa-paid-total').textContent ?? '';
    expect(total).toContain(`out of Mobile money at ${branchLabel(branch)}`);
    expect(total).toContain(`out of Mobile money at ${branchLabel(other)}`);
    expect(total).toContain('Total');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    await screen.findByTestId('qa-done');
    expect(quickAdd).toHaveBeenCalledTimes(1);
    const body = (quickAdd.mock.calls[0] as [Record<string, unknown>])[0];
    expect(body).toMatchObject({ paid_from: 'mobile_money', cost_minor: 1000, shops: [{ branch_id: branch?.id, qty: '10.000' }, { branch_id: other?.id, qty: '5.000' }] });
    expect(body).not.toHaveProperty('qty');
    expect(body).not.toHaveProperty('branch_id');
    expect(screen.getByTestId('qa-done').textContent).toBe(`Added 10 pcs at ${branchLabel(branch)} and 5 at ${branchLabel(other)}. Test Tube is saved.`);
    // Split, there is no one shop to sell from.
    expect(screen.queryByRole('button', { name: 'Sell it' })).toBeNull();
  });

  it('bought, needs pieces at one shop at least, and never sends without', async () => {
    open(owner);
    type(/^Name/, 'Test Cord');
    type(/^Buying price/, '300');
    type(/^Selling price/, '500');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    expect(await screen.findByText('Type how many you bought at one shop at least.')).toBeTruthy();
    expect(quickAdd).not.toHaveBeenCalled();
  });

  it('on credit asks for the supplier, then sends it with the purchase', async () => {
    quickAdd.mockResolvedValue({ product_id: 'p3', description: 'Test Nail', unit: 'pc', item_made: true, branch_id: branch?.id, qty: '100', paid_from: 'credit', paid_minor: 5000, purchase_no: 'RP00000003' });
    open(owner);
    type(/^Name/, 'Test Nail');
    type(/^Buying price/, '50');
    type(/^Selling price/, '100');
    typeShop(branch, '100');
    choosePaid('On credit');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    expect(await screen.findByTestId('qa-supplier-needed')).toBeTruthy();
    expect(quickAdd).not.toHaveBeenCalled();
    await screen.findByRole('option', { name: 'Test Supplier 01' });
    fireEvent.change(screen.getByLabelText(/^Supplier/), { target: { value: 's1' } });
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    await screen.findByTestId('qa-done');
    expect((quickAdd.mock.calls[0] as [Record<string, unknown>])[0]).toMatchObject({ paid_from: 'credit', supplier_id: 's1', qty: '100.000' });
    expect(screen.getByTestId('qa-paid').textContent).toContain('owed to the supplier');
  });

  it('with Stock I had before using the app sends opening stock, and an empty box is 0', async () => {
    quickAdd.mockResolvedValue({ product_id: 'p4', description: 'Test Soap', unit: 'pc', item_made: true, branch_id: other?.id, qty: '3', total_qty: '3' });
    open(owner);
    type(/^Name/, 'Test Soap');
    type(/^Buying price/, '1500');
    type(/^Selling price/, '2500');
    typeShop(other, '3');
    choosePaid('Stock I had before using the app');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    await screen.findByTestId('qa-done');
    const body = (quickAdd.mock.calls[0] as [Record<string, unknown>])[0];
    expect(body).toMatchObject({ qty: '3.000', branch_id: other?.id, cost_minor: 1500 });
    expect(body).not.toHaveProperty('paid_from');
  });

  it('needs the buying price: Add refuses without it and sends nothing', async () => {
    open(owner);
    type(/^Name/, 'Test Glue');
    type(/^Selling price/, '1500');
    typeShop(branch, '2');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    expect(await screen.findByText('Type what you paid for one pc, in UGX.')).toBeTruthy();
    expect(quickAdd).not.toHaveBeenCalled();
  });

  it('holds Add and says so when a shop given pieces is one where this person may not buy', () => {
    const scopes = { ...(owner.permission_scopes ?? {}), 'retail.purchase.create': { all_branches: false, branch_ids: [branch?.id ?? ''] } };
    open({ ...owner, permission_scopes: scopes });
    type(/^Name/, 'Test Pail');
    type(/^Buying price/, '1000');
    type(/^Selling price/, '1500');
    typeShop(other, '2');
    expect(screen.getByTestId('qa-paid-here').textContent).toContain(`You may not buy stock at ${branchLabel(other)}.`);
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    expect(quickAdd).not.toHaveBeenCalled();
  });

  it('shows one box named for the shop to an owner with one shop', async () => {
    open(oneShop);
    expect(screen.queryByTestId('qa-shops')).toBeNull();
    expect(await screen.findByLabelText(new RegExp(`^How many pcs at ${esc(branchLabel(branch))}`))).toBeTruthy();
  });

  it('tells someone who may not see buying prices that only such a person adds items, and shows no form', () => {
    open({ ...owner, permissions: (owner.permissions ?? []).filter((p) => p !== 'retail.profit.read') });
    expect(screen.getByTestId('qa-needs-cost').textContent).toBe('Only someone who sees buying prices can add items. Ask the owner.');
    expect(screen.queryByLabelText(/^Name/)).toBeNull();
  });

  it('leaves the unit out with no piece unit, so the server makes Piece, but always sends the category', async () => {
    quickAdd.mockResolvedValue({ product_id: 'p3', description: 'Test Soap', unit: 'Piece', item_made: true, category_made: false, unit_made: true, branch_id: branch?.id, qty: '1' });
    units = [];
    open(owner);
    await screen.findByTestId('qa-piece-made');
    type(/^Name/, 'Test Soap');
    type(/^Buying price/, '1500');
    type(/^Selling price/, '2500');
    typeShop(branch, '1');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    await screen.findByTestId('qa-done');
    const body = (quickAdd.mock.calls[0] as [Record<string, unknown>])[0];
    expect(body).toMatchObject({ category_id: 'c1' });
    expect(body).not.toHaveProperty('unit_id');
  });

  it('offers the existing item to just add stock to when the name is in the list', async () => {
    quickAdd.mockRejectedValueOnce(new RetailError('This product already exists: Test Rice 1kg (GNR-0001).', 422, 'duplicate_product_name', {
      existing_id: 'p9', existing_code: 'GNR-0001', existing_name: 'Test Rice 1kg', may_add_anyway: false,
    }));
    quickAdd.mockResolvedValueOnce({ product_id: 'p9', code: 'GNR-0001', description: 'Test Rice 1kg', unit: 'pc', item_made: false, branch_id: branch?.id, qty: '8', total_qty: '58' });
    open(owner);
    type(/^Name/, 'Test Rice 1kg');
    type(/^Buying price/, '4000');
    type(/^Selling price/, '5000');
    typeShop(branch, '8');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    const panel = await screen.findByTestId('name-exists');
    expect(screen.getByTestId('qa-adds-to').textContent).toBe('The 8 you typed is added to the stock it already has there.');
    fireEvent.click(within(panel).getByRole('button', { name: 'Use the existing one and just add stock' }));
    await screen.findByTestId('qa-done');
    const [body, key] = quickAdd.mock.calls[1] as [Record<string, unknown>, string];
    expect(body).toEqual({ product_id: 'p9', cost_minor: 4000, qty: '8.000', branch_id: branch?.id, paid_from: 'cash' });
    // The server answered the first request, so the second is a new one.
    expect(key).not.toBe((quickAdd.mock.calls[0] as [unknown, string])[1]);
    expect(screen.getByTestId('qa-done').textContent).toBe(`Added 8 pcs of Test Rice 1kg at ${branchLabel(branch)}. 58 pcs there now.`);
  });

  it('after a 502 on just add stock, names the panel button, which sends the same request again (issue #641)', async () => {
    quickAdd.mockRejectedValueOnce(new RetailError('This product already exists: Test Rice 1kg (GNR-0001).', 422, 'duplicate_product_name', {
      existing_id: 'p9', existing_code: 'GNR-0001', existing_name: 'Test Rice 1kg', may_add_anyway: false,
    }));
    quickAdd.mockRejectedValueOnce(new RetailError('Bad gateway', 502, 'bad_gateway'));
    quickAdd.mockResolvedValueOnce({ product_id: 'p9', code: 'GNR-0001', description: 'Test Rice 1kg', unit: 'pc', item_made: false, branch_id: branch?.id, qty: '8', total_qty: '58' });
    open(owner);
    type(/^Name/, 'Test Rice 1kg');
    type(/^Buying price/, '4000');
    type(/^Selling price/, '5000');
    typeShop(branch, '8');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    const panel = await screen.findByTestId('name-exists');
    const use = within(panel).getByRole('button', { name: 'Use the existing one and just add stock' });
    fireEvent.click(use);
    expect((await screen.findByTestId('qa-not-sure')).textContent).toBe('We could not tell whether this was saved. Tap Use the existing one and just add stock again: it sends exactly the same, and it is never added twice.');
    expect((screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(use);
    await screen.findByTestId('qa-done');
    const [, second, third] = quickAdd.mock.calls as [Record<string, unknown>, string][];
    expect(third?.[1]).toBe(second?.[1]);
    expect(third?.[0]).toEqual(second?.[0]);
  });

  it('says why there is no Sell it when the person may not sell at that branch', async () => {
    quickAdd.mockResolvedValue({ product_id: 'p7', description: 'Test Tray', unit: 'pc', item_made: true, branch_id: other?.id, qty: '2', total_qty: '2' });
    const scopes = { ...(owner.permission_scopes ?? {}), 'retail.sale.create': { all_branches: false, branch_ids: [branch?.id ?? ''] } };
    open({ ...owner, permission_scopes: scopes });
    type(/^Name/, 'Test Tray');
    type(/^Buying price/, '500');
    type(/^Selling price/, '700');
    typeShop(other, '2');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    await screen.findByTestId('qa-done');
    expect(screen.queryByRole('button', { name: 'Sell it' })).toBeNull();
    expect(screen.getByTestId('qa-not-here').textContent).toBe(`You do not sell at ${branchLabel(other)}, so Sell it is not offered here.`);
  });

  it('adds the item with no stock for someone who may not add stock, and says to ask', async () => {
    quickAdd.mockResolvedValue({ product_id: 'p4', description: 'Test Pen', unit: 'pc', item_made: true });
    open(catalogueOnly());
    expect(screen.getByTestId('qa-where-empty').textContent).toContain('The item is added with no stock. Ask your manager to add its stock.');
    type(/^Name/, 'Test Pen');
    type(/^Buying price/, '300');
    type(/^Selling price/, '500');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    await screen.findByTestId('qa-done');
    const body = (quickAdd.mock.calls[0] as [Record<string, unknown>])[0];
    expect(body).not.toHaveProperty('qty');
    expect(body).not.toHaveProperty('branch_id');
    expect(body).not.toHaveProperty('paid_from');
    expect(screen.queryByRole('button', { name: 'Sell it' })).toBeNull();
  });

  it('asks for a unit when the shop switched Piece off, and never sends without one', async () => {
    units = [{ id: 'u7', name: 'Piece', active: false, product_count: 0, version: 1 }, { id: 'u8', name: 'Tube', active: true, product_count: 0, version: 1 }];
    open(owner);
    type(/^Name/, 'Test Glue');
    type(/^Buying price/, '1000');
    type(/^Selling price/, '1500');
    typeShop(branch, '4');
    await screen.findByRole('option', { name: 'Tube' });
    expect(screen.queryByTestId('qa-piece-made')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    expect(await screen.findByText('The Piece unit is switched off. Choose a unit.')).toBeTruthy();
    expect(quickAdd).not.toHaveBeenCalled();
  });

  it('after an answer that may hide a save (a 502), Add sends exactly the same request with the same key, whatever was typed since', async () => {
    quickAdd.mockRejectedValueOnce(new RetailError('Bad gateway', 502, 'bad_gateway'));
    quickAdd.mockResolvedValueOnce({ product_id: 'p5', description: 'Test Torch', unit: 'pc', item_made: true, branch_id: branch?.id, qty: '10', total_qty: '10' });
    open(owner);
    type(/^Name/, 'Test Torch');
    type(/^Buying price/, '6000');
    type(/^Selling price/, '8000');
    typeShop(branch, '10');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    expect((await screen.findByTestId('qa-not-sure')).textContent).toBe('We could not tell whether this was saved. Tap Add again: it sends exactly the same, and it is never added twice.');
    expect((screen.getByTestId('qa-fields') as HTMLFieldSetElement).disabled).toBe(true);
    typeShop(branch, '20');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    await screen.findByTestId('qa-done');
    const [first, second] = quickAdd.mock.calls as [Record<string, unknown>, string][];
    expect(second?.[1]).toBe(first?.[1]);
    expect(second?.[0]).toEqual(first?.[0]);
    expect((second?.[0] as { qty?: string }).qty).toBe('10.000');
  });

  it('offers Start again only after the server refused for certain, and it clears the form', async () => {
    quickAdd.mockRejectedValueOnce(new RetailError('Bad gateway', 502, 'bad_gateway'));
    quickAdd.mockRejectedValueOnce(new RetailError('Choose a category.', 422, 'validation_failed'));
    open(owner);
    type(/^Name/, 'Test Mat');
    type(/^Buying price/, '2000');
    type(/^Selling price/, '3000');
    typeShop(branch, '1');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    await screen.findByTestId('qa-not-sure');
    expect(screen.queryByRole('button', { name: 'Start again' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    const again = await screen.findByRole('button', { name: 'Start again' });
    fireEvent.click(again);
    expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('');
    expect(shopBox(branch).value).toBe('');
    expect((screen.getByTestId('qa-fields') as HTMLFieldSetElement).disabled).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/^Name/)));
  });

  it('never refuses silently when the existing item is chosen with nothing to add', async () => {
    quickAdd.mockRejectedValueOnce(new RetailError('This product already exists: Test Rice 1kg (GNR-0001).', 422, 'duplicate_product_name', {
      existing_id: 'p9', existing_code: 'GNR-0001', existing_name: 'Test Rice 1kg', may_add_anyway: false,
    }));
    open(owner);
    type(/^Name/, 'Test Rice 1kg');
    type(/^Buying price/, '4000');
    type(/^Selling price/, '5000');
    choosePaid('Stock I had before using the app');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    const panel = await screen.findByTestId('name-exists');
    fireEvent.click(within(panel).getByRole('button', { name: 'Use the existing one and just add stock' }));
    expect(screen.getByTestId('qa-panel-note').textContent).toBe('Type how many you are adding, more than 0, then tap Use the existing one and just add stock again.');
    expect(quickAdd).toHaveBeenCalledTimes(1);
  });

  // JUSTIFICATION-A3: the review of #1163 asks for these three deleted tests back; the behaviour they prove still exists.
  it('keeps the existing item for someone who may not add stock, and clears the name so Add never loops', async () => {
    quickAdd.mockRejectedValueOnce(new RetailError('This product already exists: Test Pen (GNR-0002).', 422, 'duplicate_product_name', {
      existing_id: 'p8', existing_code: 'GNR-0002', existing_name: 'Test Pen', may_add_anyway: false,
    }));
    open(catalogueOnly());
    type(/^Name/, 'Test Pen');
    type(/^Buying price/, '300');
    type(/^Selling price/, '500');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    const panel = await screen.findByTestId('name-exists');
    fireEvent.click(within(panel).getByRole('button', { name: 'Keep the existing one' }));
    expect(screen.getByTestId('qa-kept').textContent).toBe('Test Pen is already in your items. Nothing new was added. To add stock to it, ask your manager.');
    expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('');
    expect(quickAdd).toHaveBeenCalledTimes(1);
  });

  it('closes the name panel and puts the person back in Name when they tap Change the name', async () => {
    quickAdd.mockRejectedValueOnce(new RetailError('This product already exists: Test Cup (GNR-0003).', 422, 'duplicate_product_name', {
      existing_id: 'p7', existing_code: 'GNR-0003', existing_name: 'Test Cup', may_add_anyway: false,
    }));
    open(owner);
    type(/^Name/, 'Test Cup');
    type(/^Buying price/, '500');
    type(/^Selling price/, '700');
    typeShop(branch, '2');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    const panel = await screen.findByTestId('name-exists');
    const name = screen.getByLabelText(/^Name/) as HTMLInputElement;
    expect(document.activeElement).not.toBe(name);
    fireEvent.click(within(panel).getByRole('button', { name: 'Change the name' }));
    expect(screen.queryByTestId('name-exists')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(name));
    expect(name.value).toBe('Test Cup');
    // The refusal is over once the person changes the name: it is not said again under the form.
    expect(screen.queryByText('This product already exists: Test Cup (GNR-0003).')).toBeNull();
  });

  it('takes a new key once the server refuses for certain', async () => {
    quickAdd.mockRejectedValueOnce(new RetailError('Choose a category.', 422, 'validation_failed'));
    quickAdd.mockResolvedValueOnce({ product_id: 'p6', description: 'Test Fan', unit: 'pc', item_made: true, branch_id: branch?.id, qty: '1', total_qty: '1' });
    open(owner);
    type(/^Name/, 'Test Fan');
    type(/^Buying price/, '7000');
    type(/^Selling price/, '9000');
    typeShop(branch, '1');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    await waitFor(() => expect(quickAdd).toHaveBeenCalledTimes(1));
    await screen.findByText('Choose a category.');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    await screen.findByTestId('qa-done');
    expect((quickAdd.mock.calls[1] as [unknown, string])[1]).not.toBe((quickAdd.mock.calls[0] as [unknown, string])[1]);
  });

  it('says it needs the internet when offline, and keeps what was typed', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    open(owner, vi.fn(), 'Test Lamp');
    type(/^Buying price/, '2000');
    type(/^Selling price/, '3000');
    typeShop(branch, '2');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    expect((await screen.findByTestId('qa-offline')).textContent).toBe('You are offline. Quick add needs the internet. Connect, then tap Add again.');
    expect(quickAdd).not.toHaveBeenCalled();
    expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('Test Lamp');
    online.mockRestore();
  });
});

describe('the category is General unless chosen (issue #688; Category wording, #1161; no detour, #1153, ADR-181)', () => {
  const group = () => screen.getByRole('combobox', { name: /^Category/ });
  const fill = () => {
    type(/^Name/, 'Test Lamp');
    type(/^Buying price/, '4000');
    type(/^Selling price/, '5000');
    typeShop(branch, '2');
  };
  const added = { product_id: 'p9', description: 'Test Lamp', unit: 'pc', item_made: true, category_made: true, branch_id: branch?.id, qty: '2' };

  it('says Category, never Group, starts on General and adds without a category: the server files it under General', async () => {
    window.localStorage.clear();
    quickAdd.mockResolvedValue(added);
    open(owner);
    expect(group().getAttribute('aria-required')).toBeNull();
    expect(group().textContent).toBe('General');
    expect(screen.getByText('Leave it on General if you are not sure. You can change it later.')).toBeTruthy();
    expect(screen.queryByText(/group/i)).toBeNull();
    fill();
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    await screen.findByTestId('qa-done');
    expect(quickAdd.mock.calls[0]?.[0]).not.toHaveProperty('category_id');
  });

  it('a brand new shop with no category saves its first item with no detour through + Add a category', async () => {
    window.localStorage.clear();
    categories = [];
    quickAdd.mockResolvedValue(added);
    open(owner, vi.fn(), undefined, true);
    await waitFor(() => expect(group().textContent).toBe('General'));
    expect(screen.queryByText('No categories yet.')).toBeNull();
    fill();
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    await screen.findByTestId('qa-done');
    expect(createCategory).not.toHaveBeenCalled();
    expect(quickAdd.mock.calls[0]?.[0]).not.toHaveProperty('category_id');
  });

  it('chooses the shop\'s own General once it has one, and sends it', async () => {
    window.localStorage.clear();
    categories = [...BULBS, { id: 'g1', name: 'General', active: true, product_count: 1, version: 1, code_prefix: 'GNR' }];
    quickAdd.mockResolvedValue(added);
    open(owner);
    await waitFor(() => expect(group().textContent).toBe('General'));
    fireEvent.click(group());
    expect((await screen.findAllByRole('option', { name: 'General' }))).toHaveLength(1);
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Search categories' }), { key: 'Escape' });
    fill();
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    await screen.findByTestId('qa-done');
    expect(quickAdd.mock.calls[0]?.[0]).toMatchObject({ category_id: 'g1' });
  });

  it('with General switched off by the owner, the category is needed: Add refuses, the box focused, nothing sent', async () => {
    window.localStorage.clear();
    categories = [...BULBS, { id: 'g1', name: 'General', active: false, product_count: 0, version: 2, code_prefix: 'GNR' }];
    open(owner);
    await waitFor(() => expect(group().getAttribute('aria-required')).toBe('true'));
    expect(group().textContent).toBe('Choose a category');
    fill();
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    expect(await screen.findByText('The General category is switched off. Choose a category.')).toBeTruthy();
    expect(document.activeElement).toBe(group());
    expect(quickAdd).not.toHaveBeenCalled();
  });

  it('adds a category in place: back on the form with it chosen and what was typed kept', async () => {
    window.localStorage.clear();
    createCategory.mockResolvedValue({ id: 'c7', name: 'Test Torches', active: true, version: 1, code_prefix: 'TRC' });
    open(owner);
    type(/^Name/, 'Test Torch');
    type(/^Buying price/, '7000');
    fireEvent.click(group());
    fireEvent.click(await screen.findByRole('button', { name: '+ Add a category' }));
    const sheet = await screen.findByRole('dialog', { name: 'Add a category' });
    fireEvent.change(within(sheet).getByLabelText(/^Name of the new category/), { target: { value: 'Test Torches' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Add category' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(createCategory).toHaveBeenCalledWith('Test Torches');
    expect(group().textContent).toBe('Test Torches');
    expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('Test Torch');
  });

  it('remembers the last category per person and shop once an item is added, and chooses it next time', async () => {
    window.localStorage.clear();
    quickAdd.mockResolvedValue({ product_id: 'p5', description: 'Test Fuse', unit: 'pc', item_made: true, branch_id: branch?.id, qty: '2' });
    open(owner);
    await chooseCategory(group(), 'Test Bulbs');
    expect(readLastGroup(owner.user_id ?? '', branch?.id ?? '')).toBeNull();
    type(/^Name/, 'Test Fuse');
    type(/^Buying price/, '300');
    type(/^Selling price/, '500');
    typeShop(branch, '2');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    await screen.findByTestId('qa-done');
    expect(readLastGroup(owner.user_id ?? '', branch?.id ?? '')).toBe('c1');
    cleanup();
    open(owner);
    await waitFor(() => expect(group().textContent).toBe('Test Bulbs'));
  });

  it('still offers + Add a category in the list when the shop has none yet', async () => {
    window.localStorage.clear();
    categories = [];
    open(owner);
    await waitFor(() => expect(group().textContent).toBe('General'));
    fireEvent.click(group());
    expect(await screen.findByRole('button', { name: '+ Add a category' })).toBeTruthy();
  });
});

describe('boxes or cartons, and the buying price per package (issue #1161)', () => {
  const packsOn: Me = { ...owner, module_capabilities: { ...owner.module_capabilities, retail: [...(owner.module_capabilities?.retail ?? []), 'units'] } };
  const PIECE = { id: 'u1', name: 'Piece', active: true, product_count: 0, version: 1 };
  const CARTON = { id: 'u9', name: 'Carton', active: true, product_count: 0, version: 1, is_package: true };
  const carton = (size: string) => {
    fireEvent.click(screen.getByRole('radio', { name: 'Yes' }));
    const row = screen.getByTestId('package-row');
    fireEvent.change(within(row).getByLabelText(/^Package/), { target: { value: 'u9' } });
    fireEvent.change(within(row).getByLabelText(/^How many pieces in one carton/), { target: { value: size } });
  };

  it('asks for boxes, cartons or rolls before the prices, the stock and the payment (issue #1508), with no usual buy or sell question, and shows what a carton costs', async () => {
    units = [PIECE, CARTON];
    open(packsOn);
    await screen.findByRole('option', { name: 'Piece' });
    expect(screen.getByText('Do you also buy or sell it in boxes, cartons or rolls?')).toBeTruthy();
    expect(screen.queryByText('How do you usually buy it, and for how much?')).toBeNull();
    const packs = screen.getByTestId('new-item-packages');
    for (const later of [screen.getByLabelText(/^Buying price/), screen.getByLabelText(/^Selling price/), shopBox(branch), screen.getByRole('radiogroup', { name: /How is it paid/ })]) {
      expect(packs.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(screen.getByLabelText(/^Single unit/).compareDocumentPosition(packs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    type(/^Buying price/, '1000');
    carton('24');
    expect(screen.getByTestId('package-cost').textContent).toBe('Costs you UGX 24,000 (24 x UGX 1,000).');
  });

  it('takes the buying price per carton: the app divides, and whole cartons are booked at the carton price', async () => {
    units = [PIECE, CARTON];
    quickAdd.mockResolvedValue({ product_id: 'p20', description: 'Test Bulb', unit: 'Piece', item_made: true, branch_id: branch?.id, qty: '48', paid_from: 'cash', paid_minor: 200_000, purchase_no: 'RP00000009' });
    open(packsOn);
    await screen.findByRole('option', { name: 'Piece' });
    type(/^Name/, 'Test Bulb');
    type(/^Selling price/, '5000');
    carton('24');
    fireEvent.click(screen.getByRole('radio', { name: 'carton' }));
    type(/^Buying price per carton/, '100,000');
    expect(screen.getByText('That is UGX 4,167 for one piece.')).toBeTruthy();
    typeShop(branch, '48');
    // Two whole cartons at the carton price, never 48 times the rounded piece cost.
    expect(screen.getByTestId('qa-paid-total').textContent).toContain('UGX 200,000');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    await screen.findByTestId('qa-done');
    expect((quickAdd.mock.calls[0] as [Record<string, unknown>])[0]).toMatchObject({
      cost_minor: 4167, qty: '48.000', paid_from: 'cash', paid_level_unit_id: 'u9', paid_level_cost_minor: 100_000,
      packs: [{ unit_id: 'u9', factor: '24', purpose: 'both', usual_buy: true }],
    });
  });

  it('asks only the package, the pieces in one and its selling price: no Used for, and every package for buying and selling', async () => {
    units = [PIECE, { ...CARTON, usual_pack: { size: '24', of_unit_id: 'u1', of_unit: 'Piece', purpose: 'buy' } }];
    open(packsOn);
    await screen.findByRole('option', { name: 'Piece' });
    carton('24');
    const row = screen.getByTestId('package-row');
    expect(within(row).queryByText('Used for')).toBeNull();
    expect(within(row).queryByRole('radio', { name: 'Buying' })).toBeNull();
    expect(within(row).queryByText(/times the piece price/)).toBeNull();
    // A carton whose usual pack is for buying is still offered as a buying price basis, and sold too.
    expect(screen.getByRole('radio', { name: 'carton' })).toBeTruthy();
    expect(within(row).getByLabelText(/^Selling price of one carton/)).toBeTruthy();
  });

  it('clears a price typed per carton once the carton is gone, and never books it as a price per piece (review of #1163)', async () => {
    units = [PIECE, CARTON];
    open(packsOn);
    await screen.findByRole('option', { name: 'Piece' });
    type(/^Name/, 'Test Lamp');
    type(/^Selling price/, '5000');
    carton('24');
    fireEvent.click(screen.getByRole('radio', { name: 'carton' }));
    type(/^Buying price per carton/, '100,000');
    typeShop(branch, '48');
    expect(screen.getByTestId('qa-paid-total').textContent).toContain('UGX 200,000');
    // No to packages: 48 x 100,000 would leave the till; the price is cleared instead and Add waits for a new one.
    fireEvent.click(screen.getByRole('radio', { name: 'No' }));
    expect((await screen.findByTestId('qa-cost-cleared')).textContent).toBe('The buying price was for one carton, which is no longer on the form, so it was cleared. Type what you paid for one piece.');
    const price = screen.getByLabelText(/^Buying price per piece/) as HTMLInputElement;
    expect(price.value).toBe('');
    expect(screen.queryByText(/UGX 4,800,000/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    expect(await screen.findByText('Type what you paid for one piece, in UGX.')).toBeTruthy();
    expect(quickAdd).not.toHaveBeenCalled();
    type(/^Buying price per piece/, '4000');
    expect(screen.queryByTestId('qa-cost-cleared')).toBeNull();
  });

  it('clears the carton price when the carton\'s size is cleared, and Add sends nothing', async () => {
    units = [PIECE, CARTON];
    open(packsOn);
    await screen.findByRole('option', { name: 'Piece' });
    type(/^Name/, 'Test Lamp');
    type(/^Selling price/, '5000');
    carton('24');
    fireEvent.click(screen.getByRole('radio', { name: 'carton' }));
    type(/^Buying price per carton/, '100,000');
    typeShop(branch, '48');
    fireEvent.change(within(screen.getByTestId('package-row')).getByLabelText(/^How many pieces in one carton/), { target: { value: '' } });
    await screen.findByTestId('qa-cost-cleared');
    expect((screen.getByLabelText(/^Buying price per piece/) as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    expect(quickAdd).not.toHaveBeenCalled();
  });

  // JUSTIFICATION-A3: the review of #1163 (finding 1) asks that every change of what the price is per clears it; one test.
  it('clears the price when Buying price per or the package of that row changes, either way (review of #1163)', async () => {
    units = [PIECE, CARTON, { id: 'u8', name: 'Box', active: true, product_count: 0, version: 1, is_package: true }];
    open(packsOn);
    await screen.findByRole('option', { name: 'Piece' });
    type(/^Name/, 'Test Lamp');
    type(/^Selling price/, '5000');
    carton('24');
    fireEvent.click(screen.getByRole('radio', { name: 'carton' }));
    type(/^Buying price per carton/, '100,000');
    typeShop(branch, '48');
    // The choice has its title in sight and stands before the price it is for (issue #1508).
    expect(screen.getByText('Buying price per').className).toBe('field-label');
    expect(screen.getByRole('radio', { name: 'carton' }).compareDocumentPosition(screen.getByLabelText(/^Buying price per carton/)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Carton to piece: 100,000 is never read as a price per piece (UGX 4,800,000 out of the till).
    fireEvent.click(screen.getByRole('radio', { name: 'Piece' }));
    expect((await screen.findByTestId('qa-cost-cleared')).textContent).toBe('The buying price was for one carton, so it was cleared when that changed. Type what you paid for one piece.');
    expect((screen.getByLabelText(/^Buying price per piece/) as HTMLInputElement).value).toBe('');
    expect(screen.queryByText(/UGX 4,800,000/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    expect(quickAdd).not.toHaveBeenCalled();
    // Piece to carton: 1,000 a piece is never read as 1,000 a carton.
    type(/^Buying price per piece/, '1000');
    expect(screen.queryByTestId('qa-cost-cleared')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'carton' }));
    expect((await screen.findByTestId('qa-cost-cleared')).textContent).toBe('The buying price was for one piece, so it was cleared when that changed. Type what you paid for one carton.');
    expect((screen.getByLabelText(/^Buying price per carton/) as HTMLInputElement).value).toBe('');
    // The row the price is per turns from a carton into a box: the carton price is cleared too.
    type(/^Buying price per carton/, '100,000');
    fireEvent.change(within(screen.getByTestId('package-row')).getByLabelText(/^Package/), { target: { value: 'u8' } });
    const cleared = (await screen.findByTestId('qa-cost-cleared')).textContent;
    expect(cleared).toContain('The buying price was for one carton');
    expect(cleared).toContain('Type what you paid for one box.');
    // The box's own price box: "Buying price per" alone also names the choice of what the price is per.
    expect((screen.getByLabelText(/^Buying price per box/) as HTMLInputElement).value).toBe('');
    // Add is pressed as a person would, after its double press guard let go of the first press.
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    await settle();
    expect(quickAdd).not.toHaveBeenCalled();
  });

  // JUSTIFICATION-A3: round 3 of the #691 review asks that a package word is never the item's own unit; restored after #1161.
  it('never takes a box, carton, dozen or pack as the item\'s own unit, even one added in place', async () => {
    // The server marks a package word `is_package` (issue #689, ADR-106); the screen reads only that flag.
    units = [PIECE, CARTON, { id: 'u8', name: 'Box', active: true, product_count: 0, version: 1, is_package: true }];
    const dozen = { id: 'u7', name: 'Dozen', active: true, product_count: 0, version: 1, is_package: true };
    createUnit.mockImplementation(async () => { units = [...units, dozen]; return dozen; });
    open(packsOn);
    await screen.findByRole('option', { name: 'Piece' });
    const unit = screen.getByLabelText(/^Single unit/) as HTMLSelectElement;
    expect([...unit.options].map((o) => o.text)).toEqual(['Choose a unit', 'Piece', '+ Add your own']);
    fireEvent.change(unit, { target: { value: ADD_CHOICE } });
    const sheet = await screen.findByRole('dialog', { name: 'Add a unit' });
    fireEvent.change(within(sheet).getByLabelText(/^Name of the new unit/), { target: { value: 'Dozen' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Add unit' }));
    expect(await screen.findByText('A dozen is a package. Choose a single unit, like piece, then add the dozen below.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    type(/^Name/, 'Test Egg');
    type(/^Buying price/, '400');
    type(/^Selling price/, '500');
    typeShop(branch, '12');
    fireEvent.click(screen.getByRole('button', { name: /^Add( UGX [\d,]+)?$/ }));
    expect(document.activeElement).toBe(screen.getByLabelText(/^Single unit/));
    expect(quickAdd).not.toHaveBeenCalled();
  });

  it('offers to turn cartons on while packs are off, and asks no packages question', () => {
    open(owner);
    expect(screen.queryByText('Do you also buy or sell it in boxes, cartons or rolls?')).toBeNull();
  });
});

describe('with the tour on (issue #642)', () => {
  // The live page after sign-in: the first-run tour starts by itself over Quick add, takes the focus and is closed. Before the fix
  // Quick add had focused Name on opening, so the tour's taking the focus was a blur of Name and its error showed at once.
  const scrollIntoView = Element.prototype.scrollIntoView;
  afterEach(() => {
    vi.unstubAllGlobals();
    Element.prototype.scrollIntoView = scrollIntoView;
  });

  it('opens with no error when the tour starts and is closed, and still shows it once the person leaves Name', async () => {
    vi.stubGlobal('CSS', { escape: (value: string) => value });
    Element.prototype.scrollIntoView = vi.fn();
    const fresh = { ...owner, tours: {} } as Me;
    const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/retail/quick-add'] }) });
    render(
      <RouterContextProvider router={router}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <StaffContext.Provider value={{ me: fresh, branch: branch?.id ?? '', chooseBranch: () => undefined }}>
            <TourProvider me={fresh} saveProgress={false}>
              <QuickAddForm />
            </TourProvider>
          </StaffContext.Provider>
        </QueryClientProvider>
      </RouterContextProvider>,
    );
    const name = screen.getByLabelText(/^Name/) as HTMLInputElement;
    // The bug's first half: Quick add focused Name on opening. Now nothing in the form has the focus.
    expect(document.activeElement).not.toBe(name);
    // The tour starts by itself and takes the focus into its dialog: before the fix that was the blur of Name.
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    expect(screen.queryByText('Type what the item is.')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close the tour' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Close the tour' })).toBeNull());
    await new Promise((done) => setTimeout(done, 10));
    expect(screen.queryByText('Type what the item is.')).toBeNull();
    expect(name.getAttribute('aria-invalid')).toBe('false');
    // Rule 10 is untouched: the person going into Name and leaving it empty sees the error.
    name.focus();
    fireEvent.blur(name);
    expect(screen.getByText('Type what the item is.')).toBeTruthy();
  });
});

describe('the words and defaults', () => {
  it('names the same idempotency codes as the server', () => {
    const java = readFileSync(`${process.cwd()}/../backend/src/main/java/com/rincoltech/bms/core/operations/Idempotency.java`, 'utf8');
    for (const code of IDEMPOTENCY_UNSURE_CODES) expect(java).toContain(`= "${code}";`);
    expect(IDEMPOTENCY_UNSURE_CODES).toHaveLength(2);
  });

  it('counts only a 4xx refusal other than the answers about the key itself as certain', () => {
    expect(refusedForCertain(new RetailError('x', 422, 'validation_failed'))).toBe(true);
    for (const e of [new RetailError('x', 502), new RetailError('x', 504), new RetailError('x', 0), new RetailError('x', 409, 'idempotency_in_progress'), new RetailError('x', 422, 'idempotency_key_reused'), new TypeError('fetch')]) {
      expect(refusedForCertain(e)).toBe(false);
    }
  });

  it('prefers Piece, then pc, of the switched-on units', () => {
    expect(pieceUnit([{ id: 'a', name: 'Box' }, { id: 'b', name: 'pc' }, { id: 'c', name: 'Piece', active: false }])?.id).toBe('b');
    expect(pieceUnit([{ id: 'a', name: 'Box' }])).toBeUndefined();
  });

  // Issue #728: the line leads with where the stock went, so an owner looking at another shop knows where to find it.
  it('says what was added and where, and nothing about stock when none was added', () => {
    expect(addedLine({ description: 'Test Bulb', unit: 'piece', item_made: true, qty: '600' }, 'Test Store')).toBe('Added 600 pieces at Test Store. Test Bulb is saved.');
    expect(addedLine({ description: 'Test Bulb', unit: 'piece', item_made: true, qty: '1' }, 'Test Store')).toBe('Added 1 piece at Test Store. Test Bulb is saved.');
    expect(addedLine({ description: 'Test Bulb', item_made: true }, 'Test Store')).toBe('Test Bulb added.');
    expect(addedLine({ description: 'Test Bulb', unit: 'piece', item_made: false, qty: '10', total_qty: '60' }, 'Test Store')).toBe('Added 10 pieces of Test Bulb at Test Store. 60 pieces there now.');
  });
});

describe('several shops, worked out (issue #1161)', () => {
  it('names each shop in the added line, the unit once', () => {
    const names: Record<string, string> = { a: 'Test Shop', b: 'Test Store' };
    expect(addedLine({ description: 'Test Bulb', unit: 'piece', item_made: true, qty: '15', shops: [{ branch_id: 'a', qty: '10' }, { branch_id: 'b', qty: '5' }] }, (id) => names[id] ?? ''))
      .toBe('Added 10 pieces at Test Shop and 5 at Test Store. Test Bulb is saved.');
  });

  it('reads an empty box as 0 and a box that is not a number as a problem', () => {
    expect(sharesOf([{ id: 'a' }, { id: 'b' }, { id: 'c' }], { a: '2.5', c: 'x' })).toEqual([{ branchId: 'a', milli: 2500 }, { branchId: 'b', milli: 0 }, { branchId: 'c', milli: null }]);
  });

  it('costs whole cartons at the carton price and only the pieces left over at the piece price', () => {
    expect(shareMinor(48_000, 4167, { unitId: 'u9', priceMinor: 100_000, milli: 24_000 })).toBe(200_000);
    expect(shareMinor(50_000, 4167, { unitId: 'u9', priceMinor: 100_000, milli: 24_000 })).toBe(208_334);
    expect(shareMinor(3_000, 1000)).toBe(3000);
  });
});
