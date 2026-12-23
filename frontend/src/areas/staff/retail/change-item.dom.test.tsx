// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { Product, StockMovement } from '../../../api/retail';
import { mockMe } from '../../../api/retail-mock';
import { OfflineProvider, type Offline } from '../../../offline/offline-context';
import { StaffContext } from '../context';

// One sheet that changes how many are in stock here, the name and the selling price of an item (issue #1472). Three saves by three routes:
// only what was changed goes, each over what the sheet opened on; a part that is refused, waits or was changed by someone else is named
// and stays, and nothing says Saved that is not. Fabricated names and amounts.

vi.setConfig({ testTimeout: 20_000 });
const { api, itemStock } = vi.hoisted(() => ({
  api: { getProduct: vi.fn(), similarProducts: vi.fn(), correctStock: vi.fn(), updateProduct: vi.fn(), editPrices: vi.fn(), priceHistory: vi.fn(), stockHistory: vi.fn() },
  itemStock: vi.fn(),
}));

vi.mock('@tanstack/react-router', async (original) => ({ ...(await original<typeof import('@tanstack/react-router')>()), Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> }));
vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return { ...real, retail: { ...real.retail, ...Object.fromEntries(Object.keys(api).map((name) => [name, (...a: unknown[]) => api[name as keyof typeof api](...a)])) } };
});
vi.mock('../../../api/item-page', () => ({ itemPageApi: { item: (...a: unknown[]) => itemStock(...a), movements: vi.fn() } }));

const { RetailError } = await import('../../../api/retail');
const { ChangeItem, mayChange } = await import('./change-item');
const { DoneToast } = await import('./toast');
const { correctionWords, differenceWords, movementTitle, quantityProblem, signedQty } = await import('./stock-correct-state');

const owner = { ...mockMe('admin'), require_change_reasons: false } as Me;
const [one = '', two = ''] = (owner.branches ?? []).map((b) => b.id ?? '');
const item: Product = { id: 'p1', code: 'CB-1', description: 'Test Cable', category: 'Test', category_id: 'c1', unit: 'roll', unit_id: 'u1', sell_minor: 5000, cost_minor: 3000, active: true, version: 4 };
const stock = (qty = '10.000') => ({ product_id: 'p1', shops: [{ branch_id: one, name: 'Test Shop One', qty, avg_cost_minor: 2900 }, { branch_id: two, name: 'Test Shop Two', qty: '0.000' }] });

beforeEach(() => {
  api.getProduct.mockResolvedValue(item);
  itemStock.mockResolvedValue(stock());
  api.similarProducts.mockResolvedValue({ exact: [], similar: [] });
  api.priceHistory.mockResolvedValue([{ id: 'h1', source: 'purchase', at: '2026-12-03T08:00:00Z', old_sell_minor: 5000, new_sell_minor: 5000, new_cost_minor: 3000 }]);
  api.correctStock.mockImplementation((b: { new_qty: string }) => Promise.resolve({ id: 'k1', new_qty: b.new_qty }));
  api.updateProduct.mockImplementation((_id: string, version: number, b: object) => Promise.resolve({ ...item, ...b, version: version + 1 }));
  api.editPrices.mockImplementation((_id: string, version: number, b: { sell_minor: number }) => Promise.resolve({ ...item, sell_minor: b.sell_minor, version: version + 1 }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  for (const f of [...Object.values(api), itemStock]) f.mockReset();
});

const offlineWith = (products: Record<string, Product[]>) => ({
  manager: false, othersWaiting: 0, catalogue: { products },
  connectivity: { online: () => false, subscribe: () => () => undefined },
  engine: { subscribe: () => () => undefined, snapshot: () => snapshot },
}) as unknown as Offline;
const snapshot = { items: [], syncing: false, needsSignIn: false };

async function open(me: Me = owner, branchId: string | null = one, offline: Offline | null = null) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch: branchId ?? 'all' }}><OfflineProvider value={offline}><ChangeItem productId="p1" name="Test Cable" branchId={branchId} /><DoneToast /></OfflineProvider></StaffContext.Provider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Change: Test Cable' }));
  const sheet = await screen.findByRole('dialog', { name: 'Change Test Cable' });
  await waitFor(() => expect(sheet.querySelector('form') ?? sheet.querySelector('[data-testid="item-offline-before"]')).not.toBeNull());
  return within(sheet);
}
type Sheet = Awaited<ReturnType<typeof open>>;
const qty = (s: Sheet) => s.getByLabelText(/^In stock at/) as HTMLInputElement;
const name = (s: Sheet) => s.getByLabelText('Name') as HTMLInputElement;
const price = (s: Sheet) => s.getByLabelText(/^Selling price/) as HTMLInputElement;
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const save = (s: Sheet) => fireEvent.submit(s.getByRole('button', { name: 'Save' }).closest('form') as HTMLFormElement);
const parts = async (s: Sheet) => (await s.findByTestId('change-parts')).textContent ?? '';
const refused = (code: string, message: string, extra: Record<string, unknown> = {}) => new RetailError(message, 409, code, extra);
const without = (...gone: string[]) => ({ ...owner, permissions: (owner.permissions ?? []).filter((p) => !gone.includes(p)), permission_scopes: Object.fromEntries(Object.entries(owner.permission_scopes ?? {}).filter(([p]) => !gone.includes(p))) }) as Me;

describe('changing an item in one sheet', () => {
  it('opens on what is there now, and shows the buying price with where it comes from', async () => {
    const s = await open();
    expect([qty(s).value, name(s).value, price(s).value]).toEqual(['10', 'Test Cable', '5,000']);
    const cost = await s.findByText(/The average of what you paid/);
    expect(s.getByTestId('change-cost').textContent).toContain('UGX 2,900');
    await waitFor(() => expect(cost.parentElement?.textContent).toMatch(/Last bought 3 Dec 2026 at UGX 3,000/));
    expect(s.getByRole('link', { name: 'Past purchases' }).getAttribute('href')).toBe('/staff/retail/restocks');
  });

  it('sends the quantity, the name and the price by their own routes, the price over the version the name left', async () => {
    const s = await open();
    type(qty(s), '6');
    fireEvent.click(s.getByRole('radio', { name: 'I counted it wrongly' }));
    type(name(s), 'Test Cable 2.5mm');
    type(price(s), '5500');
    save(s);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.correctStock).toHaveBeenCalledWith({ branch_id: one, product_id: 'p1', new_qty: '6.000', expected_qty: '10.000', reason_code: 'miscount' }, expect.any(String));
    expect(api.updateProduct).toHaveBeenCalledWith('p1', 4, { description: 'Test Cable 2.5mm' });
    expect(api.editPrices).toHaveBeenCalledWith('p1', 5, { sell_minor: 5500, reason: '' }, expect.any(String));
    const keys = [api.correctStock.mock.calls[0]?.[1], api.editPrices.mock.calls[0]?.[3]];
    expect(new Set(keys).size).toBe(2);
    expect(await screen.findByText(/^Saved\. Quantity at .*, 6 rolls\. Name, Test Cable 2\.5mm\. Selling price, UGX 5,500\.$/)).toBeTruthy();
  });

  it('sends only what was changed, and nothing when nothing was', async () => {
    const s = await open();
    type(price(s), '5200');
    save(s);
    await waitFor(() => expect(api.editPrices).toHaveBeenCalledTimes(1));
    expect(api.correctStock).not.toHaveBeenCalled();
    expect(api.updateProduct).not.toHaveBeenCalled();
    cleanup();
    save(await open());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.editPrices).toHaveBeenCalledTimes(1);
  });

  it('asks why a quantity changes before it is sent', async () => {
    const s = await open();
    expect(s.queryByRole('radio')).toBeNull();
    type(qty(s), '6');
    expect(s.getByText('That takes away 4 rolls.')).toBeTruthy();
    save(s);
    expect(s.getByText('Tap why the quantity changes.')).toBeTruthy();
    expect(api.correctStock).not.toHaveBeenCalled();
  });

  it('says exactly what is saved and what is not, keeps the rest, and sends only the rest again', async () => {
    api.editPrices.mockRejectedValueOnce(refused('price_rule', 'That price is not allowed.'));
    const s = await open();
    type(name(s), 'Test Cable Two');
    type(price(s), '5500');
    save(s);
    const said = await parts(s);
    expect(said).toContain('Saved: Name, Test Cable Two.');
    expect(said).toContain('Not saved:Selling price, UGX 5,500: That price is not allowed.');
    expect(screen.queryByText(/^Saved\. /)).toBeNull();
    expect(price(s).value).toBe('5,500');
    save(s);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.updateProduct).toHaveBeenCalledTimes(1);
    expect(api.editPrices).toHaveBeenLastCalledWith('p1', 5, { sell_minor: 5500, reason: '' }, api.editPrices.mock.calls[0]?.[3]);
  });

  it('never undoes a quantity that moved or a price a colleague set meanwhile', async () => {
    api.correctStock.mockRejectedValueOnce(refused('stock_moved', 'The quantity changed', { current_qty: '9.000' }));
    api.editPrices.mockRejectedValueOnce(refused('version_conflict', 'Changed'));
    const s = await open();
    type(qty(s), '6');
    fireEvent.click(s.getByRole('radio', { name: 'I typed it wrongly' }));
    type(price(s), '5500');
    api.getProduct.mockResolvedValue({ ...item, sell_minor: 7000, version: 9 });
    save(s);
    const said = await parts(s);
    expect(said).toMatch(/6 rolls: someone else changed it to 9 rolls/);
    expect(said).toMatch(/UGX 5,500: someone else changed it to UGX 7,000/);
    expect(said).not.toMatch(/^Saved:/);
    expect([qty(s).value, price(s).value]).toEqual(['9', '7,000']);
    expect(api.editPrices).toHaveBeenCalledTimes(1);
    type(qty(s), '6');
    fireEvent.click(s.getByRole('radio', { name: 'I typed it wrongly' }));
    save(s);
    await waitFor(() => expect(api.correctStock).toHaveBeenLastCalledWith(expect.objectContaining({ expected_qty: '9.000', new_qty: '6.000' }), expect.any(String)));
  });

  it('says that a quantity waits for approval, and what is saved beside it', async () => {
    api.correctStock.mockResolvedValue({ approval_id: 'a1' });
    const s = await open();
    type(qty(s), '1');
    fireEvent.click(s.getByRole('radio', { name: 'I typed it wrongly' }));
    type(price(s), '5500');
    save(s);
    expect(await s.findByTestId('approval-waiting')).toBeTruthy();
    expect(s.getByTestId('approval-waiting').textContent).toMatch(/stays 10 rolls\. Changing it to 1 roll waits for an administrator/);
    expect(await parts(s)).toBe('Saved: Selling price, UGX 5,500.');
    expect(qty(s).value).toBe('10');
  });

  it('stops before anything is sent when the name is taken', async () => {
    api.similarProducts.mockResolvedValue({ exact: [{ id: 'p2', code: 'CB-2', description: 'Test Cord' }], similar: [] });
    const s = await open();
    type(name(s), 'Test Cord');
    type(price(s), '5500');
    save(s);
    expect(await s.findByText(/This product already exists: Test Cord/)).toBeTruthy();
    expect(api.updateProduct).not.toHaveBeenCalled();
    expect(api.editPrices).not.toHaveBeenCalled();
  });

  it('asks which shop the quantity is of while every shop is chosen', async () => {
    const s = await open(owner, null);
    expect(s.queryByLabelText(/^In stock at/)).toBeNull();
    expect(name(s).value).toBe('Test Cable');
    type(s.getByLabelText('Which shop is the quantity of?'), two);
    expect(qty(s).value).toBe('0');
    type(qty(s), '3');
    fireEvent.click(s.getByRole('radio', { name: 'I typed it wrongly' }));
    save(s);
    await waitFor(() => expect(api.correctStock).toHaveBeenCalledWith(expect.objectContaining({ branch_id: two, expected_qty: '0.000', new_qty: '3.000' }), expect.any(String)));
  });

  it('shows each person only what they may change, and no button to one who may change nothing', async () => {
    const s = await open(without('retail.stocktake.commit', 'retail.price.edit', 'retail.profit.read'));
    expect(name(s)).toBeTruthy();
    expect(s.queryByLabelText(/^In stock at/)).toBeNull();
    expect(s.queryByLabelText(/^Selling price/)).toBeNull();
    expect(s.queryByTestId('change-cost')).toBeNull();
    expect(mayChange(without('retail.stocktake.commit', 'retail.price.edit', 'retail.catalogue.manage'), one)).toBe(false);
  });

  it('asks why the price changes where the business asks for reasons', async () => {
    const s = await open({ ...owner, require_change_reasons: true } as Me);
    type(price(s), '5500');
    save(s);
    expect(s.getByText('Say why the price changes.')).toBeTruthy();
    type(s.getByLabelText('Why is the price changing?'), 'New supplier');
    // A second press right after the first is held back by the button (BusyButton); a person is slower.
    await new Promise((r) => setTimeout(r, 20));
    save(s);
    await waitFor(() => expect(api.editPrices).toHaveBeenCalledWith('p1', 4, { sell_minor: 5500, reason: 'New supplier' }, expect.any(String)));
  });

  it('offline changes the price alone, on the copy this phone has, and says so; with no copy it says that', async () => {
    const s = await open(owner, one, offlineWith({ [one]: [item] }));
    expect(s.getByTestId('change-offline').textContent).toMatch(/new selling price is kept on this phone.*The quantity and the name need the internet/);
    expect(price(s).value).toBe('5,000');
    expect(s.queryByLabelText(/^In stock at/)).toBeNull();
    expect(s.queryByLabelText('Name')).toBeNull();
    cleanup();
    const none = await open(owner, one, offlineWith({}));
    expect(none.getByTestId('item-offline-before').textContent).toContain('You are offline');
  });

  it('keeps the rest of the item and the history of the quantity behind More', async () => {
    api.stockHistory.mockResolvedValue({ items: [{ id: 'm1', at: '2026-12-01T08:00:00Z', kind: 'adjustment', qty: '-4.000', by: owner.user_id, correction: { reason_code: 'miscount', old_qty: '10.000', new_qty: '6.000' } }] });
    const s = await open();
    fireEvent.click(s.getByRole('button', { name: 'More' }));
    expect(s.getByRole('link', { name: 'Category, unit, other names, sizes and photo' })).toBeTruthy();
    fireEvent.click(s.getByRole('button', { name: 'See its history here' }));
    expect((await s.findByTestId('history-line')).textContent).toMatch(/Quantity corrected: -4 rolls.*Corrected from 10 to 6\. Miscount\..*By you/);
  });
});

describe('the words of a changed quantity', () => {
  it('says what is wrong with a quantity, the difference, and which way a line moved, with the unit in its plural', () => {
    expect(quantityProblem('', '10.000')).toMatch(/^Type the right quantity/);
    expect(quantityProblem('10', '10.000')).toMatch(/^It is 10 already/);
    expect(quantityProblem('2.5', '10.000')).toBeNull();
    expect(differenceWords('12.5', '10.000', 'roll')).toBe('That adds 2.5 rolls.');
    expect(differenceWords('9', '10.000', 'roll')).toBe('That takes away 1 roll.');
    const m = (over: Partial<StockMovement>) => ({ id: 'm', kind: 'adjustment', qty: '1.000', ...over }) as StockMovement;
    expect(signedQty(m({ qty: '1.000' }), 'roll')).toBe('+1 roll');
    expect(signedQty(m({ qty: '-4.000' }), 'roll')).toBe('-4 rolls');
    expect(movementTitle(m({ source_type: 'retail.stocktake' }))).toBe('Stock count');
    expect(movementTitle(m({ source_type: 'retail.purchase_void' }))).toBe('Purchase voided');
    expect(correctionWords(m({}))).toBeNull();
  });
});
