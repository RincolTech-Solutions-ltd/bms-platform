// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
  api: { getProduct: vi.fn(), similarProducts: vi.fn(), correctStock: vi.fn(), updateProduct: vi.fn(), editPrices: vi.fn(), listPurchases: vi.fn(), stockHistory: vi.fn() },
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
const bought = (id: string, day: string, cost: number) => ({ id, status: 'posted', purchased_on: day, lines: [{ product_id: 'other', cost_minor: 1 }, { product_id: 'p1', cost_minor: cost }] });

beforeEach(() => {
  api.getProduct.mockResolvedValue(item);
  itemStock.mockResolvedValue(stock());
  api.similarProducts.mockResolvedValue({ exact: [], similar: [] });
  api.listPurchases.mockResolvedValue({ items: [bought('b1', '2026-12-03', 3000)] });
  api.correctStock.mockImplementation((b: { new_qty: string }) => Promise.resolve({ id: 'k1', new_qty: b.new_qty }));
  api.updateProduct.mockImplementation((_id: string, version: number, b: object) => Promise.resolve({ ...item, ...b, version: version + 1 }));
  api.editPrices.mockImplementation((_id: string, version: number, { reason: _reason, ...b }: { sell_minor?: number; cost_minor?: number; reason: string }) => Promise.resolve({ ...item, ...b, version: version + 1 }));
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
const cost = (s: Sheet) => s.getByLabelText(/^Buying price/) as HTMLInputElement;
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const save = (s: Sheet) => fireEvent.submit(s.getByRole('button', { name: 'Save' }).closest('form') as HTMLFormElement);
const parts = async (s: Sheet) => (await s.findByTestId('change-parts')).textContent ?? '';
const refused = (code: string, message: string, extra: Record<string, unknown> = {}) => new RetailError(message, 409, code, extra);
const without = (...gone: string[]) => ({ ...owner, permissions: (owner.permissions ?? []).filter((p) => !gone.includes(p)), permission_scopes: Object.fromEntries(Object.entries(owner.permission_scopes ?? {}).filter(([p]) => !gone.includes(p))) }) as Me;

describe('changing an item in one sheet', () => {
  it('opens on what is there now, and shows the buying price with where it comes from', async () => {
    const s = await open();
    expect([qty(s).value, name(s).value, price(s).value]).toEqual(['10', 'Test Cable', '5,000']);
    // Issue #1865: the last price paid can be typed; the average is said, and only purchases move it (ADR-079).
    expect(cost(s).value).toBe('3,000');
    // Issue #1872: for one of the unit, so the price of a pack is not typed here.
    expect(s.getByLabelText('Buying price for one roll (UGX)')).toBe(cost(s));
    expect(s.getByTestId('change-cost').textContent).toMatch(/Profit uses the average at .+, UGX 2,900/);
    await waitFor(() => expect(s.getByTestId('change-cost').textContent).toMatch(/Last bought 3 Dec 2026 at UGX 3,000/));
    expect(s.getByRole('link', { name: 'Past purchases' }).getAttribute('href')).toBe('/staff/retail/restocks');
  });

  it('sends the quantity, the name and the price by their own routes, the price over the version the name left', async () => {
    const s = await open();
    type(qty(s), '6');
    fireEvent.click(s.getByRole('button', { name: 'I counted it wrongly' }));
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

  // Issue #1865: the buying price beside the selling price, in the one price change of the server.
  it('changes the buying price in the same tap: alone, or with the selling price in one request', async () => {
    const s = await open();
    type(cost(s), '3200');
    save(s);
    await waitFor(() => expect(api.editPrices).toHaveBeenCalledWith('p1', 4, { cost_minor: 3200, reason: '' }, expect.any(String)));
    expect(await screen.findByText('Saved. Buying price, UGX 3,200.')).toBeTruthy();
    cleanup();
    const t = await open();
    type(cost(t), '3200');
    type(price(t), '5500');
    save(t);
    await waitFor(() => expect(api.editPrices).toHaveBeenCalledTimes(2));
    expect(api.editPrices).toHaveBeenLastCalledWith('p1', 4, { sell_minor: 5500, cost_minor: 3200, reason: '' }, expect.any(String));
    expect(await screen.findByText('Saved. Selling price, UGX 5,500, and buying price, UGX 3,200.')).toBeTruthy();
  });

  it('warns by the buying price typed, and refuses an empty one', async () => {
    const s = await open();
    type(cost(s), '5000');
    expect(s.getByRole('note').textContent).toMatch(/not above the buying price, UGX 5,000/);
    type(cost(s), '');
    save(s);
    expect(s.getByText('Type the buying price.')).toBeTruthy();
    expect(api.editPrices).not.toHaveBeenCalled();
  });

  it('never undoes a buying price a purchase set meanwhile, and a colleague\'s selling price does not stand in its way', async () => {
    api.editPrices.mockRejectedValueOnce(refused('version_conflict', 'Changed'));
    const s = await open();
    type(cost(s), '3200');
    api.getProduct.mockResolvedValue({ ...item, cost_minor: 3400, version: 9 });
    save(s);
    expect(await parts(s)).toMatch(/Buying price, UGX 3,200: someone else changed it to UGX 3,400/);
    expect(cost(s).value).toBe('3,400');
    cleanup();
    api.getProduct.mockResolvedValue(item);
    api.editPrices.mockRejectedValueOnce(refused('version_conflict', 'Changed'));
    const t = await open();
    type(cost(t), '3200');
    api.getProduct.mockResolvedValue({ ...item, sell_minor: 7000, version: 9 });
    save(t);
    await waitFor(() => expect(api.editPrices).toHaveBeenLastCalledWith('p1', 9, { cost_minor: 3200, reason: '' }, expect.any(String)));
  });

  it('shows the buying price, and no box for it, to a person who may not change prices', async () => {
    const s = await open(without('retail.price.edit'));
    expect(s.queryByLabelText(/^Buying price/)).toBeNull();
    expect(s.getByTestId('change-cost').textContent).toMatch(/UGX 2,900.*The average of what you paid/);
    cleanup();
    // Someone who may change prices and does not see profit is told nothing of a cost (ADR-247).
    const t = await open(without('retail.profit.read'));
    expect(price(t)).toBeTruthy();
    expect(t.queryByLabelText(/^Buying price/)).toBeNull();
    expect(t.queryByTestId('change-cost')).toBeNull();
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

  it('needs no reason for a quantity while the business does not ask for reasons, and offers the two', async () => {
    const s = await open();
    type(qty(s), '6');
    expect(s.getByLabelText('Reason (if you like)')).toBeTruthy();
    expect(within(s.getByRole('group', { name: 'Ready reasons' })).getAllByRole('button')).toHaveLength(2);
    save(s);
    await waitFor(() => expect(api.correctStock).toHaveBeenCalledWith({ branch_id: one, product_id: 'p1', new_qty: '6.000', expected_qty: '10.000' }, expect.any(String)));
    expect(await screen.findByText(/^Saved\. Quantity at .*, 6 rolls\.$/)).toBeTruthy();
  });

  it('takes any words as the reason, a ready one changed into the person\'s own too, and sends them as written', async () => {
    const s = await open();
    type(qty(s), '6');
    fireEvent.click(s.getByRole('button', { name: 'I counted it wrongly' }));
    const reason = s.getByLabelText('Reason (if you like)') as HTMLInputElement;
    expect(reason.value).toBe('I counted it wrongly');
    type(reason, 'I counted it wrongly, four were in the other box');
    save(s);
    await waitFor(() => expect(api.correctStock).toHaveBeenCalledWith(expect.objectContaining({ reason_code: 'other', note: 'I counted it wrongly, four were in the other box' }), expect.any(String)));
  });

  it('asks why a quantity changes before it is sent where the business asks for reasons', async () => {
    const s = await open({ ...owner, require_change_reasons: true } as Me);
    expect(s.queryByLabelText(/^Reason/)).toBeNull();
    type(qty(s), '6');
    expect(s.getByText('That takes away 4 rolls.')).toBeTruthy();
    save(s);
    expect(s.getByText('Say why the quantity changes.')).toBeTruthy();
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
    expect(api.editPrices).toHaveBeenLastCalledWith('p1', 5, { sell_minor: 5500, reason: '' }, expect.any(String));
    // The first was refused, so this is a new change with a key of its own.
    expect(api.editPrices.mock.calls[1]?.[3]).not.toBe(api.editPrices.mock.calls[0]?.[3]);
  });

  it('never undoes a quantity that moved or a price a colleague set meanwhile', async () => {
    api.correctStock.mockRejectedValueOnce(refused('stock_moved', 'The quantity changed', { current_qty: '9.000' }));
    api.editPrices.mockRejectedValueOnce(refused('version_conflict', 'Changed'));
    const s = await open();
    type(qty(s), '6');
    fireEvent.click(s.getByRole('button', { name: 'I typed it wrongly' }));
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
    fireEvent.click(s.getByRole('button', { name: 'I typed it wrongly' }));
    save(s);
    await waitFor(() => expect(api.correctStock).toHaveBeenLastCalledWith(expect.objectContaining({ expected_qty: '9.000', new_qty: '6.000' }), expect.any(String)));
  });

  it('says that a quantity waits for approval, and what is saved beside it', async () => {
    api.correctStock.mockResolvedValue({ approval_id: 'a1' });
    const s = await open();
    type(qty(s), '1');
    fireEvent.click(s.getByRole('button', { name: 'I typed it wrongly' }));
    type(price(s), '5500');
    save(s);
    expect(await s.findByTestId('approval-waiting')).toBeTruthy();
    expect(s.getByTestId('approval-waiting').textContent).toMatch(/stays 10 rolls\. Changing it to 1 roll waits for an administrator/);
    expect(await parts(s)).toBe('Saved: Selling price, UGX 5,500.');
    expect(qty(s).value).toBe('10');
  });

  it('draws no empty box when all there is to say is that it waits', async () => {
    api.correctStock.mockResolvedValue({ approval_id: 'a1' });
    const s = await open();
    type(qty(s), '1');
    fireEvent.click(s.getByRole('button', { name: 'I typed it wrongly' }));
    save(s);
    await s.findByTestId('approval-waiting');
    expect(s.queryByTestId('change-parts')).toBeNull();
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
    fireEvent.click(s.getByRole('button', { name: 'I typed it wrongly' }));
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
    expect(s.getByTestId('change-offline').textContent).toMatch(/new selling or buying price is kept on this phone.*The quantity and the name need the internet/);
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

// The review of #1474: what the sheet says when an answer is lost, a read fails, or a part is not right.
const lostAnswer = () => new TypeError('Failed to fetch');
const why = (s: Sheet) => fireEvent.click(s.getByRole('button', { name: 'I typed it wrongly' }));
const slower = () => new Promise((r) => setTimeout(r, 20));
const again = async (s: Sheet) => { await slower(); save(s); };

describe('a change on a weak connection', () => {
  it('keeps the form, what is saved and what was typed when every later read fails', async () => {
    api.editPrices.mockRejectedValue(lostAnswer());
    const s = await open();
    type(qty(s), '6');
    why(s);
    type(price(s), '5500');
    api.getProduct.mockRejectedValue(lostAnswer());
    itemStock.mockRejectedValue(lostAnswer());
    save(s);
    const said = await parts(s);
    expect(said).toMatch(/Saved: Quantity at .*, 6 rolls\./);
    expect(said).toContain('Not known yet: Selling price, UGX 5,500.');
    expect(said).not.toContain('Not saved');
    expect(price(s).value).toBe('5,500');
  });

  it('reads the lists again when the sheet closes, not while it is open', async () => {
    api.editPrices.mockRejectedValue(refused('price_rule', 'That price is not allowed.'));
    const s = await open();
    const reads = itemStock.mock.calls.length;
    type(qty(s), '6');
    why(s);
    type(price(s), '5500');
    const refreshed = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    save(s);
    await parts(s);
    expect(refreshed).not.toHaveBeenCalled();
    expect(itemStock.mock.calls.length).toBe(reads);
    fireEvent.click(s.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(refreshed).toHaveBeenCalledTimes(1));
  });

  it('a lost answer to a quantity that is in: asks the server for that very change, and only then says Saved', async () => {
    api.correctStock.mockRejectedValueOnce(lostAnswer());
    const s = await open();
    type(qty(s), '6');
    why(s);
    itemStock.mockResolvedValue(stock('6.000'));
    save(s);
    expect(await screen.findByText(/^Saved\. Quantity at .*, 6 rolls\.$/)).toBeTruthy();
    expect(api.correctStock).toHaveBeenCalledTimes(2);
    expect(api.correctStock.mock.calls[1]).toEqual(api.correctStock.mock.calls[0]);
  });

  it('a lost answer nobody can check is not known yet: the entry stays as it was sent, a note too, and Save checks it', async () => {
    api.correctStock.mockRejectedValueOnce(lostAnswer());
    const s = await open();
    type(qty(s), '6');
    why(s);
    itemStock.mockRejectedValue(lostAnswer());
    save(s);
    expect(await parts(s)).toMatch(/^Not known yet: Quantity at .*, 6 rolls\. The internet dropped before the answer came\. Tap Save to check\.$/);
    type(qty(s), '7');
    expect(qty(s).value).toBe('6');
    await again(s);
    expect(await screen.findByText(/^Saved\. Quantity at .*, 6 rolls\.$/)).toBeTruthy();
    expect(api.correctStock.mock.calls[1]).toEqual(api.correctStock.mock.calls[0]);
  });

  it('a lost answer to a quantity that is not in says so, and sends the same entry under the same key', async () => {
    api.correctStock.mockRejectedValueOnce(lostAnswer());
    const s = await open();
    type(qty(s), '6');
    why(s);
    save(s);
    expect(await parts(s)).toMatch(/^Not saved:Quantity at .*, 6 rolls: the internet dropped, and it is still 10 rolls\. Tap Save to send it again\.$/);
    expect(api.correctStock).toHaveBeenCalledTimes(1);
    await again(s);
    await screen.findByText(/^Saved\. Quantity/);
    expect(api.correctStock.mock.calls[1]).toEqual(api.correctStock.mock.calls[0]);
  });

  it('says it is 6 now, and blames nobody, when the shelf already holds what was typed', async () => {
    api.correctStock.mockRejectedValueOnce(lostAnswer());
    const s = await open();
    type(qty(s), '6');
    why(s);
    save(s);
    await parts(s);
    // The first one came in late; with another reason this is another change.
    fireEvent.click(s.getByRole('button', { name: 'I counted it wrongly' }));
    api.correctStock.mockRejectedValueOnce(refused('stock_moved', 'The quantity changed', { current_qty: '6.000' }));
    await again(s);
    await waitFor(() => expect(s.getByTestId('change-parts').textContent).toMatch(/^Quantity at .*: it is 6 rolls now\.$/));
    expect(api.correctStock.mock.calls[1]?.[1]).not.toBe(api.correctStock.mock.calls[0]?.[1]);
    expect(qty(s).value).toBe('6');
  });

  it('never says someone else made a change that was this person\'s own, late', async () => {
    api.correctStock.mockRejectedValueOnce(lostAnswer());
    const s = await open();
    type(qty(s), '6');
    why(s);
    save(s);
    await parts(s);
    type(qty(s), '7');
    api.correctStock.mockRejectedValueOnce(refused('stock_moved', 'The quantity changed', { current_qty: '6.000' }));
    await again(s);
    await waitFor(() => expect(s.getByTestId('change-parts').textContent).toMatch(/7 rolls: it is 6 rolls now, as you had put in before/));
    expect(s.getByTestId('change-parts').textContent).not.toContain('someone else');
  });

  it('a lost answer to a name is checked against the item', async () => {
    api.updateProduct.mockRejectedValueOnce(lostAnswer()).mockRejectedValueOnce(refused('version_conflict', 'Changed'));
    const s = await open();
    type(name(s), 'Test Cable Two');
    api.getProduct.mockResolvedValue({ ...item, description: 'Test Cable Two', version: 5 });
    save(s);
    expect(await screen.findByText('Saved. Name, Test Cable Two.')).toBeTruthy();
  });

  it('gives each new change a new key, so 6, back to 10, and 6 again are three changes', async () => {
    api.editPrices.mockRejectedValue(refused('price_rule', 'That price is not allowed.'));
    const s = await open();
    type(price(s), '5500');
    for (const to of ['6', '10', '6']) {
      type(qty(s), to);
      why(s);
      await again(s);
      await waitFor(() => expect(api.correctStock).toHaveBeenLastCalledWith(expect.objectContaining({ new_qty: `${to}.000` }), expect.any(String)));
      await waitFor(() => expect(s.queryByLabelText(/^Reason/)).toBeNull());
    }
    expect(api.correctStock).toHaveBeenCalledTimes(3);
    expect(new Set(api.correctStock.mock.calls.map((c) => c[1])).size).toBe(3);
  });

  it('keeps the form when the phone goes offline with no copy, and holds Save until it is back', async () => {
    let online = true;
    const told = new Set<() => void>();
    const tell = () => told.forEach((f) => f());
    const offline = { ...offlineWith({}), connectivity: { online: () => online, subscribe: (f: () => void) => { told.add(f); return () => told.delete(f); } } } as unknown as Offline;
    const s = await open(owner, one, offline);
    type(name(s), 'Test Cable Two');
    online = false;
    act(() => tell());
    expect((await s.findByTestId('change-offline')).textContent).toMatch(/What you typed stays here/);
    expect(name(s).value).toBe('Test Cable Two');
    save(s);
    await slower();
    expect(api.similarProducts).not.toHaveBeenCalled();
    online = true;
    act(() => tell());
    await waitFor(() => expect(s.queryByTestId('change-offline')).toBeNull());
    expect(name(s).value).toBe('Test Cable Two');
    await again(s);
    expect(await screen.findByText('Saved. Name, Test Cable Two.')).toBeTruthy();
  });
});

describe('a change refused after the sheet has gone (#1568)', () => {
  const notice = () => document.querySelector('.toast-late .toast > span:not(.toast-icon)')?.textContent;
  const next = () => { fireEvent.click(document.querySelector('.toast-late button')!); return notice(); };
  const leave = async (s: Sheet, change: () => void) => {
    let refuse: (e: unknown) => void = () => undefined;
    api.correctStock.mockImplementationOnce(() => new Promise((_, no) => { refuse = no; }));
    type(qty(s), '6');
    why(s);
    change();
    save(s);
    await waitFor(() => expect(api.correctStock).toHaveBeenCalled());
    cleanup();
    render(<QueryClientProvider client={new QueryClient()}><DoneToast /></QueryClientProvider>);
    return (e: unknown) => act(async () => refuse(e));
  };

  it('is told part by part, by the name of the item', async () => {
    api.editPrices.mockRejectedValueOnce(new RetailError('That price is not allowed.', 422, 'price_rule'));
    const s = await open();
    const refuse = await leave(s, () => type(price(s), '5500'));
    await refuse(new RetailError('No permission.', 403, 'forbidden'));
    await waitFor(() => expect(notice()).toBe('Test Cable, Selling price, UGX 5,500 was not saved. That price is not allowed.'));
    expect(next()).toMatch(/^Test Cable, Quantity at .+, 6 rolls was not saved\. No permission\.$/);
    expect(next()).toBeUndefined();
  });
});

describe('every way to save makes the same checks', () => {
  const like = { id: 'p3', code: 'CB-3', description: 'Test Cables', category: 'Test', unit: 'roll' };
  it('sends nothing from the question about a similar name while the quantity has no reason or the price cannot be read', async () => {
    api.similarProducts.mockResolvedValue({ exact: [], similar: [like] });
    const s = await open({ ...owner, require_change_reasons: true } as Me);
    type(name(s), 'Test Cabel');
    save(s);
    const anyway = await s.findByRole('button', { name: /save it/ });
    type(qty(s), '6');
    fireEvent.click(anyway);
    expect(s.getByText('Say why the quantity changes.')).toBeTruthy();
    why(s);
    type(price(s), '');
    await slower();
    fireEvent.click(anyway);
    expect(s.getByText('Type the selling price.')).toBeTruthy();
    expect(api.updateProduct).not.toHaveBeenCalled();
    type(price(s), '5000');
    await slower();
    fireEvent.click(anyway);
    expect(await screen.findByText(/^Saved\. Quantity at .*, 6 rolls\. Name, Test Cabel\.$/)).toBeTruthy();
  });
});

describe('the last purchase', () => {
  it('is the latest one that still stands, by its own day, never one that was voided', async () => {
    api.listPurchases.mockResolvedValue({ items: [bought('b3', '2026-11-20', 2700), bought('b2', '2026-12-01', 2800), bought('b1', '2026-10-05', 3100)] });
    const s = await open();
    await waitFor(() => expect(s.getByTestId('change-cost').textContent).toMatch(/Last bought 1 Dec 2026 at UGX 2,800/));
    expect(api.listPurchases).toHaveBeenCalledWith(expect.objectContaining({ productId: 'p1', status: 'posted' }));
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
