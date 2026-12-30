// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '../api/retail';
import { ADD_CHOICE } from '../app/ui/PickerWithAdd';
import { chooseCategory } from '../test-utils/category-picker';
import { newItemRef } from './outbox';

// Issue #1746: on Sell the online and the offline fields take each other's place when the network goes or comes back. What was
// typed in Add it here, and the name of a customer, stay; the form says what can be done offline in the words the app has.
// Fabricated people, items and amounts.

vi.setConfig({ testTimeout: 20000 });
vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));
vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const createProduct = vi.fn();
const createStocktake = vi.fn();
const createCustomer = vi.fn();
const branchRoles = vi.fn();
const scanned = vi.fn();
/** What the search finds. */
let shelf: Product[] = [];
/** The customers saved on the phone. */
let onPhone: { id: string; name: string }[] = [];
vi.mock('../api/retail', async (original) => {
  const real = await original<typeof import('../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail,
      listCategories: () => Promise.resolve([{ id: 'c1', name: 'Test Soaps', active: true, product_count: 1, version: 1, code_prefix: 'SOP', next_code: 'SOP-0002' }]),
      listUnits: () => Promise.resolve([{ id: 'u1', name: 'piece', active: true, product_count: 1, version: 1 }]),
      similarProducts: () => Promise.resolve({ exact: [], similar: [] }),
      nameHints: () => Promise.resolve({ items: [], categories: [] }),
      listProducts: () => Promise.resolve(shelf),
      listCustomers: () => Promise.resolve([{ id: 'k1', name: 'Test Customer 01' }]),
      branchRoles: () => branchRoles(),
      findByBarcode: (...a: unknown[]) => scanned(...a),
      stockedBranches: () => Promise.reject(new TypeError('Failed to fetch')),
      createProduct: (...a: unknown[]) => createProduct(...a),
      createStocktake: (...a: unknown[]) => createStocktake(...a),
      commitStocktake: () => Promise.resolve({}),
      createCustomer: (...a: unknown[]) => createCustomer(...a),
    },
  };
});

const { mockMe } = await import('../api/retail-mock');
const { StaffContext } = await import('../areas/staff/context');
const { RecordSale, COUNT_NOT_KEPT, COUNT_NOT_KEPT_YET } = await import('../areas/staff/retail/sale');
const { KEPT_NOTE } = await import('../areas/staff/retail/new-item-here');
const { PHOTO_NOT_KEPT } = await import('../areas/staff/retail/item-photo');
const { OfflineProvider } = await import('./offline-context');
const { testOffline } = await import('./test-kit');
const { DoneToast } = await import('../areas/staff/retail/toast');
const { markDropped } = await import('../api/client');
const { setAccessToken } = await import('../auth/session');

const admin = mockMe('admin');
const branch = admin.branches?.[0]?.id ?? '';
const rope = { id: 'p-old', code: 'ROP-1', description: 'Test Rope 5m', unit: 'piece', sell_minor: 3000, cost_minor: 2000, qty: '4.000', active: true } as Product;
const catalogue = { pricesAsOf: new Date(Date.now() - 3_600_000).toISOString(), products: { [branch]: [rope] }, customers: [] };

beforeEach(() => {
  branchRoles.mockImplementation(() => Promise.reject(new TypeError('Failed to fetch')));
  setAccessToken('test-access-token');
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:test', revokeObjectURL: () => undefined }));
});
afterEach(() => {
  cleanup();
  createProduct.mockReset();
  createStocktake.mockReset();
  createCustomer.mockReset();
  branchRoles.mockReset();
  scanned.mockReset();
  shelf = [];
  onPhone = [];
  sessionStorage.clear();
  localStorage.clear();
});

function sell(online: boolean, me = admin) {
  const phone = testOffline(me, { online, catalogue: { ...catalogue, customers: onPhone } });
  if (!phone) throw new Error('an administrator sells offline');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // The shop is chosen in a select beside the page, as in the side menu.
  const at = (shop: string) => (
    <QueryClientProvider client={client}>
      <select aria-label="Shop in use" /><StaffContext.Provider value={{ me, branch: shop }}><OfflineProvider value={phone}><RecordSale /><DoneToast /></OfflineProvider></StaffContext.Provider>
    </QueryClientProvider>
  );
  const { rerender } = render(at(branch));
  return { phone, net: (up: boolean) => act(() => phone.connectivity.set(up)), shop: (id: string) => rerender(at(id)) };
}
const form = () => screen.getByRole('group', { name: 'Add a new item' });
const field = (label: RegExp) => within(form()).getByLabelText(label) as HTMLInputElement;
const type = (label: RegExp, value: string) => fireEvent.change(field(label), { target: { value } });
const typed = () => [/^Category/, /^Description/, /^Single unit/, /^Buying price/, /^Selling price/].map((l) => field(l).value);
const save = () => fireEvent.click(within(form()).getByRole('button', { name: 'Save the item' }));
const lines = () => [...document.querySelectorAll('.line-card')].map((c) => c.textContent ?? '');

async function searchNothing() {
  fireEvent.change(await screen.findByRole('combobox', { name: 'Find an item by name, code or category' }), { target: { value: 'Test Soap' } });
  return screen.findByRole('button', { name: 'Not in the list? Add it here' });
}
async function fill() {
  await within(form()).findByRole('option', { name: 'piece' });
  await chooseCategory(field(/^Category/), 'Test Soaps');
  type(/^Description/, 'Test Soap 09');
  type(/^Single unit/, 'u1');
  type(/^Buying price/, '1000');
  type(/^Selling price/, '1500');
}
const photo = () => fireEvent.change(form().querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [new File([new Uint8Array([137, 80, 78, 71])], 'soap.png', { type: 'image/png' })] } });

describe('Add it here on Sell when the network goes or comes back (issue #1746)', () => {
  it('stays open with what was typed when the network goes, says what is kept, and puts the item on the sale', async () => {
    const { phone, net } = sell(true);
    fireEvent.click(await searchNothing());
    expect(field(/^Description/).value).toBe('Test Soap');
    await fill();
    type(/^How many you have here/, '3');
    photo();
    const [before, open] = [typed(), form()];
    net(false);
    expect(form()).toBe(open);
    expect(typed()).toEqual(before);
    expect(within(form()).getByTestId('sale-new-kept-note').textContent).toBe(KEPT_NOTE);
    // The count needs the internet: said in place of the number typed, which is there again when the network is.
    expect(within(form()).queryByLabelText(/^How many you have here/)).toBeNull();
    expect([...within(form()).getByTestId('sale-new-qty-not-kept').children].map((p) => p.textContent)).toEqual(COUNT_NOT_KEPT_YET);
    net(true);
    expect(field(/^How many you have here/).value).toBe('3');
    net(false);
    save();
    await waitFor(() => expect(lines()).toHaveLength(1));
    expect(lines()[0]).toContain('Test Soap 09');
    expect(createProduct).not.toHaveBeenCalled();
    expect(phone.engine.snapshot().items.map((i) => i.entry?.body)).toEqual([expect.objectContaining({ description: 'Test Soap 09', sell_minor: 1500, cost_minor: 1000 })]);
    // What stayed behind is said under the button, and stays there when the network is back.
    const left = `${COUNT_NOT_KEPT} ${PHOTO_NOT_KEPT}`;
    expect(screen.getByTestId('sale-new-note').textContent).toBe(left);
    net(true);
    expect(screen.getByTestId('sale-new-note').textContent).toBe(left);
  });

  it('stays open with what was typed when the network comes back, and then asks how many are here', async () => {
    const { phone, net } = sell(false);
    fireEvent.click(await screen.findByRole('button', { name: 'Not in the list? Add it here' }));
    expect(within(form()).queryByLabelText(/^How many you have here/)).toBeNull();
    await fill();
    const [before, open] = [typed(), form()];
    field(/^Selling price/).focus();
    net(true);
    expect(form()).toBe(open);
    // The scan box, which a till with a mouse starts in, is back too: the cursor stays where the person is typing.
    expect(document.getElementById('sale-scan')).toBeTruthy();
    expect(document.activeElement).toBe(field(/^Selling price/));
    expect(typed()).toEqual(before);
    save();
    expect(within(form()).getByText('Type how many you have here, more than 0.')).toBeTruthy();
    expect(createProduct).not.toHaveBeenCalled();
    type(/^How many you have here/, '3');
    createProduct.mockResolvedValue({ id: 'p9', code: 'SOP-0002', description: 'Test Soap 09', unit: 'piece', sell_minor: 1500, active: true });
    createStocktake.mockResolvedValue({ id: 'd1', lines: [] });
    // A press that was refused holds the button for a moment (BusyButton).
    await act(() => new Promise((done) => setTimeout(done, 50)));
    save();
    await waitFor(() => expect(createProduct).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(createStocktake).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(lines()).toHaveLength(1), { timeout: 5000 });
    expect(createStocktake).toHaveBeenCalledWith(expect.objectContaining({ lines: [{ product_id: 'p9', counted_qty: '3.000' }] }));
    expect(phone.engine.snapshot().items).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Not in the list? Add it here' })).toBeNull();
  });

  it('keeps the item on the phone under the id it was sent with when the network drops during the save', async () => {
    const { phone } = sell(true);
    fireEvent.click(await searchNothing());
    await fill();
    type(/^How many you have here/, '3');
    createProduct.mockImplementation(() => Promise.reject(markDropped(new TypeError('Failed to fetch'))));
    save();
    await waitFor(() => expect(lines()).toHaveLength(1));
    const [kept] = phone.engine.snapshot().items;
    expect(createProduct).toHaveBeenCalledTimes(1);
    expect(createProduct.mock.calls[0]?.[0]).toMatchObject({ client_ref: kept ? newItemRef(kept) : 'none' });
    expect(createStocktake).not.toHaveBeenCalled();
    expect(screen.getByTestId('sale-new-note').textContent).toBe(COUNT_NOT_KEPT);
  });
});

describe('Sell opened with no internet in a business with branch roles (review of #1753)', () => {
  const withRoles = { ...admin, module_capabilities: { ...admin.module_capabilities, retail: ['branch_roles'] } };
  const answers = () => {
    let answer: (roles: unknown[]) => void = () => undefined;
    branchRoles.mockImplementation(() => new Promise((done) => { answer = done; }));
    return (canSell: boolean) => act(async () => answer([{ branch_id: branch, role: canSell ? 'shop' : 'store', can_sell: canSell, can_receive: true }]));
  };

  it('keeps the open form while the roles are read once the network is back, and after', async () => {
    const roles = answers();
    const { net } = sell(false, withRoles);
    fireEvent.click(await screen.findByRole('button', { name: 'Not in the list? Add it here' }));
    await fill();
    // The category picker gives the cursor back to its button a moment after a choice.
    await waitFor(() => expect(document.activeElement).toBe(field(/^Category/)));
    const [before, open] = [typed(), form()];
    field(/^Selling price/).focus();
    net(true);
    await waitFor(() => expect(branchRoles).toHaveBeenCalled());
    expect(form()).toBe(open);
    await roles(true);
    expect(form()).toBe(open);
    expect(typed()).toEqual(before);
    expect(document.activeElement).toBe(field(/^Selling price/));
  });

  it('still stops the sale when the roles say this branch is a store', async () => {
    const roles = answers();
    const { net } = sell(false, withRoles);
    await screen.findByRole('button', { name: 'Not in the list? Add it here' });
    net(true);
    await waitFor(() => expect(branchRoles).toHaveBeenCalled());
    await roles(false);
    expect(await screen.findByTestId('store-branch')).toBeTruthy();
    expect(document.getElementById('sale-scan')).toBeNull();
  });

  it('opened with the network, waits for the roles before the form is drawn', async () => {
    const roles = answers();
    sell(true, withRoles);
    expect(await screen.findByText('Loading')).toBeTruthy();
    expect(document.getElementById('sale-scan')).toBeNull();
    await roles(true);
    await waitFor(() => expect(document.getElementById('sale-scan')).toBeTruthy());
  });
});

describe('scanning after a change of shop (review of #1753)', () => {
  it('takes the cursor from the shop select, so the next scan lands on the sale', async () => {
    const { shop } = sell(true);
    await waitFor(() => expect(document.getElementById('sale-scan')).toBeTruthy());
    screen.getByLabelText('Shop in use').focus();
    shop(admin.branches?.[1]?.id ?? '');
    await waitFor(() => expect(document.activeElement?.id).toBe('sale-scan'));
    scanned.mockResolvedValue({ product: rope });
    const box = document.activeElement as HTMLInputElement;
    fireEvent.change(box, { target: { value: '6001234567892' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(lines()).toHaveLength(1));
    expect(lines()[0]).toContain('Test Rope 5m');
  });
});

describe('what an earlier search offered (review of #1753)', () => {
  it('goes when the network goes, and is not back with it for words no longer searched', async () => {
    const { net } = sell(true);
    await searchNothing();
    expect(screen.getByRole('link', { name: /^Quick add "Test Soap"/ })).toBeTruthy();
    net(false);
    expect(screen.queryByRole('link', { name: /^Quick add/ })).toBeNull();
    net(true);
    await screen.findByRole('combobox', { name: 'Find an item by name, code or category' });
    expect(screen.queryByRole('link', { name: /^Quick add/ })).toBeNull();
  });
});

describe('Add it here on a phone, where the search covers the page (issue #1746)', () => {
  const realMedia = window.matchMedia;
  beforeEach(() => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width: 719px'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
  });
  afterEach(() => { vi.stubGlobal('matchMedia', realMedia); });
  const search = () => screen.getByRole('dialog', { name: /by name, code or category/ });
  const find = async (text: string) => {
    fireEvent.click(await screen.findByRole('button', { name: /by name, code or category/ }));
    fireEvent.change(within(search()).getByRole('combobox'), { target: { value: text } });
  };

  it.each([{ internet: 'with internet', online: true }, { internet: 'with no internet', online: false }])('$internet: the search that found nothing offers it, and the form opens on the same sale with what was typed', async ({ online }) => {
    const { phone } = sell(online);
    await find('rope');
    fireEvent.click(await within(search()).findByRole('option', { name: /^Test Rope 5m/ }));
    await waitFor(() => expect(lines()).toHaveLength(1));
    await find('Test Soap 09');
    fireEvent.click(await within(search()).findByRole('button', { name: 'Not in the list? Add it here' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(field(/^Description/).value).toBe('Test Soap 09');
    expect(lines()).toHaveLength(1);
    // Cancel goes back to the same sale; the search may offer it again.
    fireEvent.click(within(form()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group', { name: 'Add a new item' })).toBeNull();
    expect(lines()).toHaveLength(1);
    await find('Test Soap 10');
    fireEvent.click(await within(search()).findByRole('button', { name: 'Not in the list? Add it here' }));
    expect(field(/^Description/).value).toBe('Test Soap 10');
    await fill();
    if (online) {
      type(/^How many you have here/, '3');
      createProduct.mockResolvedValue({ id: 'p9', code: 'SOP-0002', description: 'Test Soap 09', unit: 'piece', sell_minor: 1500, active: true });
      createStocktake.mockResolvedValue({ id: 'd1', lines: [] });
    }
    save();
    await waitFor(() => expect(lines()).toHaveLength(2));
    expect(lines().join()).toContain('Test Soap 09');
    expect(phone.engine.snapshot().items).toHaveLength(online ? 0 : 1);
  });

  it('the next new item does not start with the name of the last one, also when something stayed to be said (review of #1753)', async () => {
    const { net } = sell(true);
    await find('Test Soap 09');
    fireEvent.click(await within(search()).findByRole('button', { name: 'Not in the list? Add it here' }));
    await fill();
    type(/^How many you have here/, '3');
    net(false);
    save();
    expect((await screen.findByTestId('sale-new-note')).textContent).toBe(COUNT_NOT_KEPT);
    fireEvent.click(screen.getByRole('button', { name: 'Not in the list? Add it here' }));
    expect(field(/^Description/).value).toBe('');
  });

  it('a second search with the form open keeps what was typed in it', async () => {
    sell(false);
    await find('Test Soap 09');
    fireEvent.click(await within(search()).findByRole('button', { name: 'Not in the list? Add it here' }));
    await fill();
    const before = typed();
    await find('Another soap');
    fireEvent.click(await within(search()).findByRole('button', { name: 'Not in the list? Add it here' }));
    expect(typed()).toEqual(before);
  });

  it('says whom to ask in the search to someone who may not add items', async () => {
    const seller = mockMe('sales');
    sell(true, seller);
    await find('Test Soap 09');
    expect(await within(search()).findByText(/^Not in the list\? Ask the owner/)).toBeTruthy();
    expect(within(search()).queryByRole('button', { name: 'Not in the list? Add it here' })).toBeNull();
  });
});

describe('the customer on Sell when the network goes or comes back (issue #1746)', () => {
  const wholesaler = { ...admin, module_capabilities: { ...admin.module_capabilities, retail: ['price_lists'] } };
  const row = (name: RegExp) => screen.findByRole('button', { name });
  const offlineName = () => screen.getByLabelText('Or the customer\'s name') as HTMLInputElement;
  async function typeInSheet(name: string) {
    fireEvent.click(await row(/^Customer/));
    await screen.findByRole('option', { name: 'Test Customer 01' });
    fireEvent.change(screen.getByLabelText(/^Customer \(optional\)/), { target: { value: ADD_CHOICE } });
    const sheet = await screen.findByRole('dialog', { name: 'Add a customer' });
    fireEvent.change(within(sheet).getByLabelText(/^Name of the new customer/), { target: { value: name } });
    return sheet;
  }

  it('a name typed for a new customer goes on in the offline field, which offers to keep it', async () => {
    const { net } = sell(true, wholesaler);
    await typeInSheet('Test Customer 09');
    net(false);
    await waitFor(() => expect(offlineName().value).toBe('Test Customer 09'));
    // The row stays open, so the name is seen where it went.
    expect((await row(/^Customer/)).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'Keep Test Customer 09 as a new customer' })).toBeTruthy();
  });

  it('a name in a sheet the person closed does not come back', async () => {
    const { net } = sell(true, wholesaler);
    fireEvent.click(within(await typeInSheet('Test Customer 09')).getByRole('button', { name: 'Cancel' }));
    net(false);
    await waitFor(() => expect(offlineName().value).toBe(''));
  });

  it('a name typed offline is the name on the receipt when the network is back, in the open row', async () => {
    const { net } = sell(false);
    fireEvent.click(await row(/^Customer/));
    fireEvent.change(offlineName(), { target: { value: 'Test Customer 08' } });
    net(true);
    const name = await row(/^Name on the receipt/);
    await waitFor(() => expect(name.textContent).toContain('Test Customer 08'));
    expect(name.getAttribute('aria-expanded')).toBe('true');
    expect((screen.getByLabelText('Customer name (optional)') as HTMLInputElement).value).toBe('Test Customer 08');
  });
});

describe('one new customer on Sell, however often it is sent (issue #1756)', () => {
  const wholesaler = { ...admin, module_capabilities: { ...admin.module_capabilities, retail: ['price_lists'] } };
  const NAME = 'Test Customer 09';
  const row = () => screen.findByRole('button', { name: /^Customer/ });
  const offlineName = () => screen.queryByLabelText('Or the customer\'s name') as HTMLInputElement | null;
  /** Sell with the add of a customer sent and not answered; `answer` settles it. */
  async function sent() {
    let answer: { ok: (c: unknown) => void; lost: () => void } = { ok: () => undefined, lost: () => undefined };
    createCustomer.mockImplementationOnce(() => new Promise((ok, no) => { answer = { ok, lost: () => no(new TypeError('Failed to fetch')) }; }));
    const page = sell(true, wholesaler);
    fireEvent.click(await row());
    await screen.findByRole('option', { name: 'Test Customer 01' });
    fireEvent.change(screen.getByLabelText(/^Customer \(optional\)/), { target: { value: ADD_CHOICE } });
    const sheet = await screen.findByRole('dialog', { name: 'Add a customer' });
    fireEvent.change(within(sheet).getByLabelText(/^Name of the new customer/), { target: { value: NAME } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Add customer' }));
    await waitFor(() => expect(createCustomer).toHaveBeenCalledTimes(1));
    return { ...page, answer: (c: unknown) => act(async () => answer.ok(c)), lose: () => act(async () => answer.lost()), ref: (createCustomer.mock.calls[0]?.[0] as { client_ref?: string }).client_ref };
  }

  it('the one kept offline goes under the id it was sent with online', async () => {
    const { net, lose, phone, ref } = await sent();
    net(false);
    await lose();
    fireEvent.click(await screen.findByRole('button', { name: `Keep ${NAME} as a new customer` }));
    await waitFor(() => expect(phone.engine.snapshot().items).toHaveLength(1));
    expect(ref).toMatch(/^[0-9a-f-]{36}$/);
    expect(phone.engine.snapshot().items[0]).toMatchObject({ id: ref, key: ref, entry: { kind: 'customer', body: { name: NAME, client_ref: ref } } });
  });

  it('an answer that comes once the screen is offline chooses the customer and leaves no typed name', async () => {
    const { net, answer } = await sent();
    net(false);
    await waitFor(() => expect(offlineName()?.value).toBe(NAME));
    await answer({ id: 'b9', name: NAME });
    await waitFor(() => expect(offlineName()).toBeNull());
    expect((screen.getByLabelText('Customer saved on this phone') as HTMLSelectElement).value).toBe('b9');
    expect((await row()).textContent).toContain(NAME);
  });

  it('such an answer changes nothing once another customer is typed or kept', async () => {
    const first = await sent();
    first.net(false);
    await waitFor(() => expect(offlineName()?.value).toBe(NAME));
    fireEvent.change(offlineName() as HTMLInputElement, { target: { value: 'Test Customer 10' } });
    await first.answer({ id: 'b9', name: NAME });
    expect(offlineName()?.value).toBe('Test Customer 10');
    cleanup();
    sessionStorage.clear();
    localStorage.clear();
    createCustomer.mockReset();
    const kept = await sent();
    kept.net(false);
    fireEvent.click(await screen.findByRole('button', { name: `Keep ${NAME} as a new customer` }));
    await waitFor(() => expect(kept.phone.engine.snapshot().items).toHaveLength(1));
    await kept.answer({ id: 'b9', name: NAME });
    expect((screen.getByLabelText('Customer saved on this phone') as HTMLSelectElement).value).toBe(kept.ref);
  });

  it('a credit sale sends the customer it adds under one id too', async () => {
    const onCredit = { ...admin, module_capabilities: { ...admin.module_capabilities, retail: ['customer_accounts'] } };
    createCustomer.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce({ id: 'b9', name: NAME, replayed: true });
    sell(true, onCredit);
    fireEvent.click(await screen.findByRole('radio', { name: /credit/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add a new customer' }));
    fireEvent.change(screen.getByLabelText('Customer name'), { target: { value: NAME } });
    for (const n of [1, 2]) {
      await waitFor(() => expect((screen.getByRole('button', { name: 'Add this customer' }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(screen.getByRole('button', { name: 'Add this customer' }));
      await waitFor(() => expect(createCustomer).toHaveBeenCalledTimes(n));
    }
    const refs = createCustomer.mock.calls.map((c) => (c[0] as { client_ref?: string }).client_ref);
    expect(refs[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(refs[1]).toBe(refs[0]);
    await waitFor(() => expect((screen.getByLabelText('Customer') as HTMLSelectElement).value).toBe('b9'));
    expect(screen.queryByTestId('customer-found')).toBeNull();
  });

  const toKeep = (name: string) => screen.findByRole('button', { name: `Keep ${name} as a new customer` });
  /** The first add is on its way; its sheet is closed. */
  const closed = async () => fireEvent.click(within(await screen.findByRole('dialog', { name: 'Add a customer' })).getByRole('button', { name: 'Cancel' }));

  it('a late answer leaves the name of another add in the offline field', async () => {
    const { net, answer } = await sent();
    await closed();
    createCustomer.mockImplementationOnce(() => new Promise(() => undefined));
    fireEvent.change(screen.getByLabelText(/^Customer \(optional\)/), { target: { value: ADD_CHOICE } });
    const sheet = await screen.findByRole('dialog', { name: 'Add a customer' });
    fireEvent.change(within(sheet).getByLabelText(/^Name of the new customer/), { target: { value: 'Test Customer 10' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Add customer' }));
    await waitFor(() => expect(createCustomer).toHaveBeenCalledTimes(2));
    net(false);
    await waitFor(() => expect(offlineName()?.value).toBe('Test Customer 10'));
    await answer({ id: 'b9', name: NAME });
    expect(offlineName()?.value).toBe('Test Customer 10');
    expect(await screen.findAllByText(`${NAME} is now in your customers.`)).not.toHaveLength(0);
    expect(screen.queryByText(`Added the customer ${NAME}.`)).toBeNull();
  });

  it('a late answer leaves the customer chosen from those on the phone', async () => {
    onPhone = [{ id: 'k1', name: 'Test Customer 01' }];
    const { net, answer } = await sent();
    net(false);
    await waitFor(() => expect(offlineName()?.value).toBe(NAME));
    const saved = () => screen.getByLabelText('Customer saved on this phone') as HTMLSelectElement;
    fireEvent.change(saved(), { target: { value: 'k1' } });
    await answer({ id: 'b9', name: NAME, replayed: false });
    expect(saved().value).toBe('k1');
  });

  it('a late answer leaves the receipt name changed while the network was back', async () => {
    const { net, answer } = await sent();
    net(false);
    await waitFor(() => expect(offlineName()?.value).toBe(NAME));
    net(true);
    fireEvent.click(await screen.findByRole('button', { name: /^Name on the receipt/ }));
    fireEvent.change(await screen.findByLabelText('Customer name (optional)'), { target: { value: 'Test Customer 10' } });
    net(false);
    await waitFor(() => expect(offlineName()?.value).toBe('Test Customer 10'));
    await answer({ id: 'b9', name: NAME, replayed: false });
    expect(offlineName()?.value).toBe('Test Customer 10');
  });

  it('a late answer leaves another buyer whose name stood on the sale before the add', async () => {
    const both = { ...admin, module_capabilities: { ...admin.module_capabilities, retail: ['price_lists', 'customer_accounts'] } };
    let ok: (c: unknown) => void = () => undefined;
    createCustomer.mockImplementationOnce(() => new Promise((yes) => { ok = yes; }));
    const { net } = sell(true, both);
    fireEvent.click(await screen.findByRole('radio', { name: /credit/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add a new customer' }));
    fireEvent.change(screen.getByLabelText('Customer name'), { target: { value: 'Test Customer 10' } });
    fireEvent.click(screen.getByRole('radio', { name: /cash/i }));
    fireEvent.click(await row());
    fireEvent.change(await screen.findByLabelText(/^Customer \(optional\)/), { target: { value: ADD_CHOICE } });
    const sheet = await screen.findByRole('dialog', { name: 'Add a customer' });
    fireEvent.change(within(sheet).getByLabelText(/^Name of the new customer/), { target: { value: NAME } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Add customer' }));
    await waitFor(() => expect(createCustomer).toHaveBeenCalledTimes(1));
    net(false);
    await waitFor(() => expect(offlineName()?.value).toBe('Test Customer 10'));
    await act(async () => ok({ id: 'b9', name: NAME, replayed: false }));
    expect(offlineName()?.value).toBe('Test Customer 10');
  });

  it('a name emptied and typed again offline is the next buyer, under another id', async () => {
    const { net, lose, phone, ref } = await sent();
    net(false);
    await lose();
    await waitFor(() => expect(offlineName()?.value).toBe(NAME));
    fireEvent.change(offlineName() as HTMLInputElement, { target: { value: '' } });
    fireEvent.change(offlineName() as HTMLInputElement, { target: { value: NAME } });
    fireEvent.click(await toKeep(NAME));
    await waitFor(() => expect(phone.engine.snapshot().items).toHaveLength(1));
    expect(phone.engine.snapshot().items[0]?.id).not.toBe(ref);
  });

  it('a late answer leaves another customer kept offline on the sale, also once the network is back', async () => {
    const { net, answer, phone } = await sent();
    net(false);
    await waitFor(() => expect(offlineName()?.value).toBe(NAME));
    fireEvent.change(offlineName() as HTMLInputElement, { target: { value: 'Test Customer 10' } });
    fireEvent.click(await toKeep('Test Customer 10'));
    await waitFor(() => expect(offlineName()).toBeNull());
    const kept = phone.engine.snapshot().items[0]?.id;
    net(true);
    const picker = await screen.findByLabelText(/^Customer \(optional\)/) as HTMLSelectElement;
    expect(picker.value).toBe(kept);
    await answer({ id: 'b9', name: NAME });
    expect((screen.getByLabelText(/^Customer \(optional\)/) as HTMLSelectElement).value).toBe(kept);
  });

  it('a name kept offline without a phone never goes under the id of an earlier visit', async () => {
    const first = await sent();
    await first.lose();
    cleanup();
    sessionStorage.clear();
    const { phone } = sell(false, wholesaler);
    fireEvent.click(await row());
    fireEvent.change(offlineName() as HTMLInputElement, { target: { value: NAME } });
    fireEvent.click(await toKeep(NAME));
    await waitFor(() => expect(phone.engine.snapshot().items).toHaveLength(1));
    expect(phone.engine.snapshot().items[0]?.id).not.toBe(first.ref);
  });

  it('the id outlives the sale it was sent from, until its add is answered', async () => {
    const first = await sent();
    await first.lose();
    cleanup();
    sessionStorage.clear();
    createCustomer.mockReset();
    expect((await sent()).ref).toBe(first.ref);
  });

  it('a name typed as the last one is being kept stays in the field', async () => {
    const { phone } = sell(false, wholesaler);
    fireEvent.click(await row());
    fireEvent.change(offlineName() as HTMLInputElement, { target: { value: NAME } });
    fireEvent.click(await toKeep(NAME));
    fireEvent.change(offlineName() as HTMLInputElement, { target: { value: 'Test Customer 10' } });
    await screen.findByTestId('kept-buyer');
    expect(phone.engine.snapshot().items).toHaveLength(1);
    expect(offlineName()?.value).toBe('Test Customer 10');
  });

  it('the same name kept twice offline is two customers', async () => {
    const { phone } = sell(false, wholesaler);
    fireEvent.click(await row());
    for (const n of [1, 2]) {
      fireEvent.change(offlineName() as HTMLInputElement, { target: { value: NAME } });
      fireEvent.click(await toKeep(NAME));
      await waitFor(() => expect(offlineName()).toBeNull());
      expect(phone.engine.snapshot().items).toHaveLength(n);
      fireEvent.change(screen.getByLabelText('Customer saved on this phone'), { target: { value: '' } });
    }
  });

  describe('on a credit sale', () => {
    const onCredit = { ...admin, module_capabilities: { ...admin.module_capabilities, retail: ['customer_accounts'] } };
    const refs = () => createCustomer.mock.calls.map((c) => (c[0] as { client_ref?: string }).client_ref);
    const fields = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Add a new customer' }));
      fireEvent.change(screen.getByLabelText('Customer name'), { target: { value: NAME } });
    };
    const number = (value: string) => fireEvent.change(screen.getByLabelText('Phone (optional)'), { target: { value } });
    async function press() {
      const n = createCustomer.mock.calls.length + 1;
      await waitFor(() => expect((screen.getByRole('button', { name: 'Add this customer' }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(screen.getByRole('button', { name: 'Add this customer' }));
      await waitFor(() => expect(createCustomer).toHaveBeenCalledTimes(n));
    }
    const buyer = () => screen.queryByLabelText('Customer') as HTMLSelectElement | null;
    async function open() {
      const page = sell(true, onCredit);
      fireEvent.click(await screen.findByRole('radio', { name: /credit/i }));
      await fields();
      return page;
    }
    /** Sent with one phone and no answer, then with another; the server has it with the first. */
    async function corrected() {
      await open();
      createCustomer.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce({ id: 'b9', name: NAME, contact: '0772 000 111', replayed: true });
      number('0772 000 111');
      await press();
      number('0701 000 222');
      await press();
      return screen.findByTestId('customer-found');
    }

    it('asks about the add of an earlier visit, also without phones: the debt is never put on the first one unasked', async () => {
      let ok: (c: unknown) => void = () => undefined;
      createCustomer.mockImplementationOnce(() => new Promise((yes) => { ok = yes; }));
      await open();
      await press();
      // Leaves Sell before the answer.
      cleanup();
      await act(async () => ok({ id: 'b9', name: NAME }));
      sessionStorage.clear();
      createCustomer.mockResolvedValueOnce({ id: 'b9', name: NAME, replayed: true }).mockResolvedValueOnce({ id: 'b10', name: NAME });
      await open();
      await press();
      const question = await screen.findByTestId('customer-found');
      expect(refs()[1]).toBe(refs()[0]);
      expect(buyer()).toBeNull();
      fireEvent.click(within(question).getByRole('button', { name: 'Add another customer' }));
      await waitFor(() => expect(buyer()?.value).toBe('b10'));
      expect(refs()[2]).not.toBe(refs()[1]);
    });

    it('says whose phone was found and lets the person use that customer', async () => {
      const question = await corrected();
      expect(question.textContent).toContain(`Already in your customers: ${NAME}, 0772 000 111.`);
      expect(question.textContent).toContain('You typed 0701 000 222. Is it the same person?');
      expect(question.textContent).toContain('If you use this customer, the number 0772 000 111 stays.');
      expect(refs()[1]).toBe(refs()[0]);
      expect(buyer()).toBeNull();
      fireEvent.click(within(question).getByRole('button', { name: 'Use this customer' }));
      await waitFor(() => expect(buyer()?.value).toBe('b9'));
      expect(createCustomer).toHaveBeenCalledTimes(2);
    });

    it('or adds another one with the typed phone, under one id of its own', async () => {
      const question = await corrected();
      createCustomer.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce({ id: 'b10', name: NAME, contact: '0701 000 222', replayed: true });
      fireEvent.click(within(question).getByRole('button', { name: 'Add another customer' }));
      await waitFor(() => expect(createCustomer).toHaveBeenCalledTimes(3));
      await press();
      await waitFor(() => expect(buyer()?.value).toBe('b10'));
      expect(createCustomer.mock.calls[2]?.[0]).toMatchObject({ name: NAME, contact: '0701 000 222' });
      expect(refs()[2]).not.toBe(refs()[1]);
      expect(refs()[3]).toBe(refs()[2]);
    });

    it('asks nothing when the number is only written another way, and the next one of that name is another customer', async () => {
      await open();
      createCustomer.mockResolvedValueOnce({ id: 'b9', name: NAME, contact: '+256772000111' }).mockResolvedValueOnce({ id: 'b10', name: NAME });
      number('0772 000 111');
      await press();
      await waitFor(() => expect(buyer()?.value).toBe('b9'));
      await fields();
      await press();
      await waitFor(() => expect(buyer()?.value).toBe('b10'));
      expect(refs()[1]).not.toBe(refs()[0]);
    });

    const lost = () => createCustomer.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const pickExisting = () => fireEvent.click(screen.getByRole('button', { name: 'Pick an existing customer' }));
    const typeName = (value: string) => fireEvent.change(screen.getByLabelText('Customer name'), { target: { value } });
    /** An add that waits for its answer. */
    async function waiting() {
      let ok: (c: unknown) => void = () => undefined;
      createCustomer.mockImplementationOnce(() => new Promise((yes) => { ok = yes; }));
      await press();
      return (c: unknown) => act(async () => ok(c));
    }

    it.each([
      ['Pick an existing customer was pressed', async () => { pickExisting(); await fields(); }],
      ['the name was typed again', async () => { typeName(''); typeName(NAME); }],
      ['the phone was typed and taken out', async () => { number('0701 000 222'); number(''); }],
    ])('asks who the next buyer of that name is once %s', async (_way, next) => {
      await open();
      lost();
      await press();
      await next();
      createCustomer.mockResolvedValueOnce({ id: 'b9', name: NAME, replayed: true });
      await press();
      expect(await screen.findByTestId('customer-found')).toBeTruthy();
      expect(refs()[1]).toBe(refs()[0]);
      expect(buyer()).toBeNull();
      // The question goes with the name it is about.
      typeName('Test Customer 10');
      expect(screen.queryByTestId('customer-found')).toBeNull();
    });

    it('asks who the next buyer of that name is when the lines were removed, not the sale cleared', async () => {
      shelf = [rope];
      await open();
      fireEvent.change(await screen.findByRole('combobox', { name: 'Find an item by name, code or category' }), { target: { value: 'Test Rope' } });
      fireEvent.click(await screen.findByRole('option', { name: /Test Rope 5m/ }));
      await waitFor(() => expect(lines()).toHaveLength(1));
      lost();
      await press();
      fireEvent.click(screen.getByRole('button', { name: 'Remove Test Rope 5m' }));
      await waitFor(() => expect(lines()).toHaveLength(0));
      typeName('');
      typeName(NAME);
      createCustomer.mockResolvedValueOnce({ id: 'b9', name: NAME, replayed: true });
      await press();
      expect(await screen.findByTestId('customer-found')).toBeTruthy();
      expect(buyer()).toBeNull();
    });

    it('the same press again asks when the customer has another phone, and not when it is the one typed', async () => {
      await open();
      number('0772 000 111');
      lost();
      await press();
      createCustomer.mockResolvedValueOnce({ id: 'b8', name: NAME, contact: '0701 000 222', replayed: true });
      await press();
      const question = await screen.findByTestId('customer-found');
      expect(buyer()).toBeNull();
      lost();
      fireEvent.click(within(question).getByRole('button', { name: 'Add another customer' }));
      await waitFor(() => expect(createCustomer).toHaveBeenCalledTimes(3));
      createCustomer.mockResolvedValueOnce({ id: 'b9', name: NAME, contact: '+256772000111', replayed: true });
      await press();
      await waitFor(() => expect(buyer()?.value).toBe('b9'));
    });

    it.each([['the name is typed again', false], ['the name stands untouched', true]])('offline the phone typed on credit is the first buyer\'s: %s', async (_how, untouched) => {
      const page = await open();
      number('0772 000 111');
      lost();
      await press();
      page.net(false);
      fireEvent.click(screen.getByRole('radio', { name: /cash/i }));
      fireEvent.click(await row());
      expect(offlineName()?.value).toBe(NAME);
      if (!untouched) {
        fireEvent.change(offlineName() as HTMLInputElement, { target: { value: '' } });
        fireEvent.change(offlineName() as HTMLInputElement, { target: { value: NAME } });
      }
      fireEvent.click(await toKeep(NAME));
      await waitFor(() => expect(page.phone.engine.snapshot().items).toHaveLength(1));
      expect(page.phone.engine.snapshot().items[0]?.id === refs()[0]).toBe(untouched);
    });

    it('a phone left on the credit fields is not taken for a name from the add sheet when the network goes', async () => {
      const both = { ...admin, module_capabilities: { ...admin.module_capabilities, retail: ['price_lists', 'customer_accounts'] } };
      const { net, phone } = sell(true, both);
      fireEvent.click(await screen.findByRole('radio', { name: /credit/i }));
      await fields();
      number('0772 000 111');
      typeName('');
      fireEvent.click(screen.getByRole('radio', { name: /cash/i }));
      fireEvent.click(await row());
      fireEvent.change(await screen.findByLabelText(/^Customer \(optional\)/), { target: { value: ADD_CHOICE } });
      const sheet = await screen.findByRole('dialog', { name: 'Add a customer' });
      fireEvent.change(within(sheet).getByLabelText(/^Name of the new customer/), { target: { value: NAME } });
      lost();
      fireEvent.click(within(sheet).getByRole('button', { name: 'Add customer' }));
      await within(sheet).findByText('Failed to fetch');
      net(false);
      fireEvent.click(await toKeep(NAME));
      await waitFor(() => expect(phone.engine.snapshot().items).toHaveLength(1));
      // The same press, so the same id.
      expect(phone.engine.snapshot().items[0]?.id).toBe(refs()[0]);
    });

    it('asks nothing about an add of an earlier visit that never reached the server', async () => {
      await open();
      lost();
      await press();
      cleanup();
      sessionStorage.clear();
      createCustomer.mockResolvedValueOnce({ id: 'b9', name: NAME, replayed: false });
      await open();
      await press();
      await waitFor(() => expect(buyer()?.value).toBe('b9'));
      expect(refs()[1]).toBe(refs()[0]);
    });

    it('a late answer leaves the same name typed again for the next buyer', async () => {
      await open();
      const answer = await waiting();
      pickExisting();
      await fields();
      await answer({ id: 'b9', name: NAME, replayed: false });
      expect((screen.getByLabelText('Customer name') as HTMLInputElement).value).toBe(NAME);
      expect(buyer()).toBeNull();
      const said = await screen.findByText(`${NAME} is now in your customers, but not chosen here.`);
      expect(said.closest('.toast')?.className).toContain('toast-info');
    });

    it('a late answer changes nothing on a sale that was sent meanwhile', async () => {
      shelf = [rope];
      const page = await open();
      const answer = await waiting();
      fireEvent.click(screen.getByRole('radio', { name: /cash/i }));
      fireEvent.change(await screen.findByRole('combobox', { name: 'Find an item by name, code or category' }), { target: { value: 'Test Rope' } });
      fireEvent.click(await screen.findByRole('option', { name: /Test Rope 5m/ }));
      await waitFor(() => expect(lines()).toHaveLength(1));
      // The session is over, so the sale stays on the form as it was sent.
      setAccessToken(null);
      fireEvent.click(screen.getByRole('button', { name: /^Record sale/ }));
      await screen.findByTestId('lost-answer');
      page.net(false);
      await answer({ id: 'b9', name: NAME, replayed: false });
      expect(screen.queryByText(`Customer ${NAME} added`)).toBeNull();
      expect(await screen.findByText(`${NAME} is now in your customers, but not chosen here.`)).toBeTruthy();
    });

    it('a late answer of an earlier visit says nothing once that customer was chosen', async () => {
      await open();
      const answer = await waiting();
      cleanup();
      sessionStorage.clear();
      createCustomer.mockResolvedValueOnce({ id: 'b9', name: NAME, replayed: true });
      await open();
      await press();
      fireEvent.click(within(await screen.findByTestId('customer-found')).getByRole('button', { name: 'Use this customer' }));
      await waitFor(() => expect(buyer()?.value).toBe('b9'));
      await answer({ id: 'b9', name: NAME, replayed: false });
      expect(screen.queryByText(new RegExp('is now in your customers'))).toBeNull();
      expect(buyer()?.value).toBe('b9');
    });

    it('a late answer leaves the customer chosen from the list meanwhile', async () => {
      await open();
      let ok: (c: unknown) => void = () => undefined;
      createCustomer.mockImplementationOnce(() => new Promise((yes) => { ok = yes; }));
      await press();
      fireEvent.click(screen.getByRole('button', { name: 'Pick an existing customer' }));
      fireEvent.change(buyer() as HTMLSelectElement, { target: { value: 'k1' } });
      await act(async () => ok({ id: 'b9', name: NAME }));
      expect(buyer()?.value).toBe('k1');
    });

    it('a late answer leaves another customer being typed', async () => {
      await open();
      let ok: (c: unknown) => void = () => undefined;
      createCustomer.mockImplementationOnce(() => new Promise((yes) => { ok = yes; }));
      await press();
      fireEvent.change(screen.getByLabelText('Customer name'), { target: { value: 'Test Customer 10' } });
      await act(async () => ok({ id: 'b9', name: NAME }));
      expect((screen.getByLabelText('Customer name') as HTMLInputElement).value).toBe('Test Customer 10');
    });
  });
});
