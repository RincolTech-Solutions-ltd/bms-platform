// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RetailError, retail, type Customer, type PriceList, type PriceResolution, type Product, type ResolveRequest, type Sale, type SaleRequest } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { focusFirstMissing } from '../../../app/ui/Field';
import { OfflineProvider } from '../../../offline/offline-context';
import { offlineEntry } from '../../../offline/entries';
import type { EntryKind } from '../../../offline/outbox';
import { testOffline } from '../../../offline/test-kit';
import { StaffContext } from '../context';
import { saveDraft } from './idempotency';
import { SaleForm } from './sale';
import { SaleLineCard } from './sale-line';
import { PRICE_ABOVE_COST, newLine, type Draft } from './sale-state';
import { MOST, askPrices, otherUnitsOf } from './unit-prices';

// Sell says only a price the sale would take, and only a customer and a list that are really on it (issue #1502, review of #1503).
// The form is opened on a sale kept in this tab, as after a reload. Every name and figure is invented.

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const BRANCH = '00000000-0000-4000-8000-0000000000a1';
const admin = mockMe('admin');
const me = { ...admin, module_capabilities: { retail: ['units', 'price_lists'] } };
const SODA = { id: 'p1', description: 'Test soda', unit: 'piece', sell_minor: 1_000, qty: '48.000', active: true, packs: [{ unit_id: 'u', unit: 'carton', factor: '24.000', active: true, sell_minor: 24_000 }] } as unknown as Product;
const WHOLESALE = { id: 'w', name: 'Wholesale', active: true } as PriceList;
const HOTELS = { id: 'h', name: 'Hotels', active: true } as PriceList;
const BUYER_A = { id: 'a', name: 'Test Buyer 01', price_list_id: 'w' } as Customer;
const BUYER_B = { id: 'b', name: 'Test Buyer 02' } as Customer;

/** What the server says of each unit: 900 the piece and 21,000 the carton at Wholesale. */
const answer = (r: ResolveRequest, one: (unit: string | undefined) => object = () => ({})): PriceResolution => ({
  price_list_id: 'w', price_list: 'Wholesale', origin: 'request',
  lines: r.lines.map((l) => ({ product_id: l.product_id, qty: l.qty, price_source: 'list', unit_price_minor: l.unit_id ? 21_000 : 900, ...one(l.unit_id) })),
}) as PriceResolution;

beforeEach(() => {
  Object.assign(retail, createMockRetail());
  vi.spyOn(retail, 'listPriceLists').mockResolvedValue([WHOLESALE, HOTELS]);
  vi.spyOn(retail, 'listCustomers').mockResolvedValue([BUYER_A, BUYER_B]);
  vi.spyOn(retail, 'resolvePrices').mockImplementation((r) => Promise.resolve(answer(r)));
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

function sell(kept: Partial<Draft>, offline?: ReturnType<typeof testOffline>) {
  const draft: Draft = { branchId: BRANCH, method: 'cash', customerId: '', newBuyerName: '', newBuyerContact: '', dueDate: '', lines: [newLine(SODA)], ...kept };
  saveDraft(sessionStorage, `sale:${me.user_id}:${BRANCH}`, { key: 'k1', draft });
  const form = <SaleForm branchId={BRANCH} />;
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch: BRANCH }}>{offline ? <OfflineProvider value={offline}>{form}</OfflineProvider> : form}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}
const unit = (name: RegExp) => screen.findByRole('radio', { name });
const card = () => document.querySelector('.line-card') as HTMLElement;
const row = (name: RegExp) => screen.getByRole('button', { name });

describe('the price of a unit', () => {
  it('is not shown where a strict list has none, as the sale would refuse it', async () => {
    vi.mocked(retail.resolvePrices).mockImplementation((r) => Promise.resolve(answer(r, (u) => (u ? { price_source: 'retail', unit_price_minor: 24_000, problem: 'no_price_in_list' } : {}))));
    sell({ priceListId: 'w' });
    expect(await unit(/^By the carton .* No price in the list$/)).toBeTruthy();
    expect(card().textContent).not.toContain('24,000');
  });

  it('is never the normal price under a list, neither while it is asked for nor when nobody answers, and can be asked for again', async () => {
    let fail: (e: Error) => void = () => undefined;
    vi.mocked(retail.resolvePrices).mockImplementation(() => new Promise((_, no) => { const before = fail; fail = (e) => { before(e); no(e); }; }));
    sell({ priceListId: 'w' });
    await screen.findByRole('radio', { name: 'Wholesale' });
    expect(card().textContent).not.toMatch(/UGX/);
    expect(row(/Record sale/).textContent).toBe('Record sale');
    act(() => fail(new TypeError('Failed to fetch')));
    expect(await unit(/^By the piece Price not known$/)).toBeTruthy();
    expect(await unit(/^By the carton .* Price not known$/)).toBeTruthy();
    expect(card().textContent).not.toMatch(/UGX/);
    // Asking for prices saves nothing, so it is never said that something may have been saved.
    expect(within(screen.getByTestId('prices-not-read')).getByRole('alert').textContent).toBe('The prices could not be read. Check the connection.');
    vi.mocked(retail.resolvePrices).mockImplementation((r) => Promise.resolve(answer(r)));
    fireEvent.click(row(/^Check the prices again$/));
    expect(await unit(/^By the piece UGX 900$/)).toBeTruthy();
    expect(await unit(/^By the carton .* UGX 21,000$/)).toBeTruthy();
    await waitFor(() => expect(row(/Record sale/).textContent).toContain('UGX 900'));
    expect(screen.queryByTestId('prices-not-read')).toBeNull();
  });

  it('that alone could not be read is said, with the way to ask again, while the price on the sale stands', async () => {
    vi.mocked(retail.resolvePrices).mockImplementation((r) => (r.lines[0]?.unit_id ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(answer(r))));
    sell({ priceListId: 'w' });
    expect(await unit(/^By the carton .* Price not known$/)).toBeTruthy();
    expect(await unit(/^By the piece UGX 900$/)).toBeTruthy();
    expect(within(screen.getByTestId('prices-not-read')).getByRole('button', { name: 'Check the prices again' })).toBeTruthy();
  });
});

describe('asking for many prices', () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => ({ product_id: `p${i}`, qty: '1.000' }));

  it('is done in parts the server takes, with no unit left out', async () => {
    vi.mocked(retail.resolvePrices).mockImplementation((r) => (r.lines.length > MOST ? Promise.reject(new Error('too many')) : Promise.resolve({ lines: r.lines.map((l) => ({ ...l, unit_price_minor: Number(l.product_id.slice(1)) })) } as PriceResolution)));
    const got = await askPrices({ lines: lines(MOST * 2 + 5) });
    expect(got).toEqual(lines(MOST * 2 + 5).map((_, i) => i));
    expect(retail.resolvePrices).toHaveBeenCalledTimes(3);
  });

  it('says a unit the server refuses on that unit alone', async () => {
    vi.mocked(retail.resolvePrices).mockImplementation((r) => {
      const at = r.lines.findIndex((l) => l.product_id === 'p1');
      return at >= 0 ? Promise.reject(new RetailError('no', 422, 'validation_failed', { errors: [{ field: `lines[${at}].unit_id`, code: 'invalid' }] })) : Promise.resolve({ lines: r.lines.map((l) => ({ ...l, unit_price_minor: 500 })) } as PriceResolution);
    });
    expect(await askPrices({ lines: lines(3) })).toEqual([500, 'refused', 500]);
  });
});

describe('the list of the sale', () => {
  const choose = async (name: string) => fireEvent.click(await screen.findByRole('radio', { name }));
  const buyer = (id: string) => fireEvent.change(document.getElementById('price-customer') as HTMLElement, { target: { value: id } });

  it('goes with the customer again once the choice is undone, and never stays for the next one', async () => {
    sell({ customerId: 'a' });
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Wholesale' }).getAttribute('aria-checked')).toBe('true'));
    await choose('Hotels');
    // Retail cannot be chosen beside the customer's own list, and the reason stays while another list is chosen.
    expect((screen.getByRole('radio', { name: 'Retail' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('price-list-in-force').textContent).toContain('so Retail is not offered');
    await choose('Wholesale');
    buyer('b');
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Retail' }).getAttribute('aria-checked')).toBe('true'));
    await waitFor(() => expect(vi.mocked(retail.resolvePrices).mock.lastCall?.[0]).toMatchObject({ customer_id: 'b' }));
    expect(vi.mocked(retail.resolvePrices).mock.lastCall?.[0].price_list_id).toBeUndefined();
  });

  it('switched off since the sale was kept is said, with one tap out of it, even when it was the only one', async () => {
    vi.mocked(retail.listPriceLists).mockResolvedValue([{ ...WHOLESALE, active: false }]);
    vi.mocked(retail.resolvePrices).mockImplementation((r) => (r.price_list_id ? Promise.reject(new RetailError('No such price list, or it is switched off.', 422, 'validation_failed', { errors: [{ field: 'price_list_id' }] })) : Promise.resolve(answer(r, () => ({ price_source: 'retail', unit_price_minor: 1_000 })))));
    sell({ priceListId: 'w' });
    expect((await screen.findByTestId('price-list-off')).textContent).toContain('is switched off');
    fireEvent.click(row(/^Use the normal prices$/));
    expect(screen.queryByTestId('price-list-off')).toBeNull();
    await waitFor(() => expect(row(/Record sale/).getAttribute('data-not-ready')).not.toBe('true'), { timeout: 3000 });
  });
});

describe('a unit that does not come to exact items at this quantity', () => {
  it('is not asked for, so the server never refuses the other units with it', async () => {
    const half = { ...SODA, packs: [...(SODA.packs ?? []), { unit_id: 'odd', unit: 'bundle', factor: '0.333', active: true }] } as Product;
    const line = { ...newLine(half), qty: '0.5' };
    expect(otherUnitsOf({ branchId: BRANCH, customerId: '', priceListId: 'w', lines: [line] })?.keys).toEqual(['0:u']);
    sell({ priceListId: 'w', lines: [line] });
    expect(await unit(/^By the bundle .* Not sold like this$/)).toBeTruthy();
    expect(await unit(/^By the carton .* UGX 21,000$/)).toBeTruthy();
    expect(screen.queryByTestId('prices-not-read')).toBeNull();
  });
});

// Review of #1503: whatever becomes of the prices, the amount on the button is the amount recorded or kept, or nothing is saved.
describe('the amount on the button is the amount kept, in every state', () => {
  const TEMP_BUYER = '00000000-0000-4000-8000-000000000701';
  const TEMP_ITEM = '00000000-0000-4000-8000-000000000702';
  const NEW_ITEM = { ...SODA, id: TEMP_ITEM, description: 'Test new soda', packs: [] } as unknown as Product;
  const known = new Set(['', 'a', 'b']);
  const listOf = (r: { price_list_id?: string; customer_id?: string }) => r.price_list_id ?? (r.customer_id === 'a' ? 'w' : undefined);
  const refusal = (field: string) => new RetailError('Refused.', 422, 'validation_failed', { errors: [{ field }] });

  /** Prices and records as the server does: the list of the sale or of the customer, and no temporary id. */
  function server({ off = false } = {}) {
    const priced = (r: { price_list_id?: string; customer_id?: string; lines: { product_id: string; unit_id?: string }[] }) => {
      if (off && r.price_list_id) throw refusal('price_list_id');
      if (!known.has(r.customer_id ?? '')) throw refusal('customer_id');
      if (r.lines.some((l) => l.product_id === TEMP_ITEM)) throw refusal('lines[0].product_id');
      return r.lines.map((l) => (listOf(r) ? (l.unit_id ? 21_000 : 900) : l.unit_id ? 24_000 : 1_000));
    };
    vi.mocked(retail.resolvePrices).mockImplementation(async (r) => {
      const prices = priced(r);
      return { ...(listOf(r) ? { price_list_id: 'w', price_list: 'Wholesale', origin: r.price_list_id ? 'request' : 'customer' } : {}), lines: r.lines.map((l, i) => ({ ...l, price_source: listOf(r) ? 'list' : 'retail', unit_price_minor: prices[i] })) } as PriceResolution;
    });
    return vi.spyOn(retail, 'createSale').mockImplementation(async (r: SaleRequest) => {
      const prices = priced(r);
      return { id: 's1', total_minor: r.lines.reduce((sum, l, i) => sum + (l.unit_price_minor ?? prices[i] ?? 0) * Number(l.qty), 0), lines: [] } as unknown as Sale;
    });
  }
  const phone = (online: boolean) => {
    const o = testOffline(me, { online, catalogue: { pricesAsOf: new Date().toISOString(), products: { [BRANCH]: [SODA] }, customers: [{ id: 'a', name: 'Test Buyer 01' }] } });
    if (!o) throw new Error('an admin sells offline');
    return o;
  };
  const addedHere = (o: ReturnType<typeof phone>, kind: EntryKind, ref: string, name: string) =>
    o.engine.queue(offlineEntry({ kind, key: ref, scope: o.scope, branchId: BRANCH, branchName: 'Test Shop A', detail: name, body: { name, client_ref: ref }, now: new Date() } as Parameters<typeof offlineEntry>[0]));
  const button = () => screen.getByRole('button', { name: /^(Record sale|Save on this phone|Try again)/ });
  const amount = () => Number(/UGX ([\d,]+)/.exec(button().textContent ?? '')?.[1]?.replace(/,/g, '') ?? NaN);
  const settled = async (text: RegExp) => { await waitFor(() => expect(document.querySelector('.sale-form')?.textContent).toMatch(text), { timeout: 3000 }); };
  const two = [{ ...newLine(SODA), qty: '2' }];

  type Outcome = number | 'not saved';
  const states: { name: string; outcome: Outcome; arrange: () => Promise<ReturnType<typeof phone>> }[] = [
    { name: 'no list, the prices known', outcome: 2_000, arrange: async () => { server(); const o = phone(true); sell({ lines: two }, o); await waitFor(() => expect(button().getAttribute('data-not-ready')).not.toBe('true')); return o; } },
    { name: 'a customer with a list', outcome: 1_800, arrange: async () => { server(); const o = phone(true); sell({ customerId: 'a', lines: two }, o); await settled(/1,800/); return o; } },
    { name: 'loading', outcome: 'not saved', arrange: async () => { server(); vi.mocked(retail.resolvePrices).mockImplementation(() => new Promise(() => undefined)); const o = phone(true); sell({ customerId: 'a', lines: two }, o); await settled(/Checking the prices/); return o; } },
    { name: 'failed', outcome: 'not saved', arrange: async () => { server(); vi.mocked(retail.resolvePrices).mockRejectedValue(new TypeError('Failed to fetch')); const o = phone(true); sell({ customerId: 'a', lines: two }, o); await settled(/Price not known/); return o; } },
    { name: 'refused by a strict list', outcome: 'not saved', arrange: async () => { server(); vi.mocked(retail.resolvePrices).mockImplementation((r) => Promise.resolve(answer(r, () => ({ price_source: 'retail', unit_price_minor: 1_000, problem: 'no_price_in_list' })))); const o = phone(true); sell({ priceListId: 'w', lines: two }, o); await settled(/No price in the list/); return o; } },
    { name: 'a list switched off', outcome: 'not saved', arrange: async () => { server({ off: true }); vi.mocked(retail.listPriceLists).mockResolvedValue([{ ...WHOLESALE, active: false }]); const o = phone(true); sell({ priceListId: 'w', lines: two }, o); await settled(/is switched off/); await settled(/Price not known/); return o; } },
    { name: 'a customer not sent yet', outcome: 2_000, arrange: async () => { server(); const o = phone(true); await addedHere(o, 'customer', TEMP_BUYER, 'Test Buyer 09'); sell({ customerId: TEMP_BUYER, lines: two }, o); await settled(/kept on this phone at the prices shown here/); return o; } },
    { name: 'an item not sent yet, for a customer with a list', outcome: 3_000, arrange: async () => { server(); const o = phone(true); await addedHere(o, 'item', TEMP_ITEM, 'Test new soda'); sell({ customerId: 'a', lines: [...two, newLine(NEW_ITEM)] }, o); await settled(/kept on this phone at the prices shown here/); return o; } },
    { name: 'an item not sent yet, at a chosen list', outcome: 3_000, arrange: async () => { server(); const o = phone(true); await addedHere(o, 'item', TEMP_ITEM, 'Test new soda'); sell({ priceListId: 'w', lines: [...two, newLine(NEW_ITEM)] }, o); await settled(/kept on this phone at the prices shown here/); return o; } },
    { name: 'offline', outcome: 2_000, arrange: async () => { server(); const o = phone(false); sell({ customerId: 'a', lines: two }, o); await settled(/You are offline/); return o; } },
    { name: 'back online', outcome: 1_800, arrange: async () => { server(); const o = phone(false); sell({ customerId: 'a', lines: two }, o); await settled(/You are offline/); act(() => o.connectivity.set(true)); await settled(/1,800/); return o; } },
    { name: 'gone offline after the list priced it', outcome: 2_000, arrange: async () => { server(); const o = phone(true); sell({ customerId: 'a', lines: two }, o); await settled(/1,800/); act(() => o.connectivity.set(false)); await settled(/You are offline/); return o; } },
  ];

  it.each(states)('$name', async ({ outcome, arrange }) => {
    const o = await arrange();
    const recorded = vi.mocked(retail.createSale);
    const shown = amount();
    fireEvent.submit(document.querySelector('form.sale-form') as HTMLFormElement);
    if (outcome === 'not saved') {
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
      expect(shown, 'no amount is shown').toBeNaN();
      expect(recorded).not.toHaveBeenCalled();
      expect(o.engine.snapshot().items.filter((i) => i.request)).toEqual([]);
      return;
    }
    expect(shown).toBe(outcome);
    let kept: number | undefined;
    await waitFor(async () => {
      const sent = recorded.mock.results[0];
      kept = sent ? (await (sent.value as Promise<Sale>)).total_minor : o.engine.snapshot().items.find((i) => i.request && !i.entry)?.totalMinor;
      expect(kept).toBeDefined();
    });
    expect(kept, 'what is saved is what was shown').toBe(shown);
  });

  it('catches cash that is too little for a customer not sent yet', async () => {
    server();
    const o = phone(true);
    await addedHere(o, 'customer', TEMP_BUYER, 'Test Buyer 09');
    sell({ customerId: TEMP_BUYER, lines: two }, o);
    // The customer is named as typed on this phone.
    expect(row(/^Customer /).textContent).toContain('Test Buyer 09');
    fireEvent.change(document.getElementById('amount-received') as HTMLElement, { target: { value: '500' } });
    fireEvent.submit(document.querySelector('form.sale-form') as HTMLFormElement);
    expect(await screen.findByText('Enter at least the total, UGX 2,000.')).toBeTruthy();
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(o.engine.snapshot().items.filter((i) => i.request && !i.entry)).toEqual([]);
  });

  it('stays the amount sent when the answer was lost, on Try again and when it is kept, whatever is asked after', async () => {
    const recorded = server();
    const o = phone(true);
    const { unmount } = sell({ customerId: 'a', lines: two }, o);
    await settled(/1,800/);
    // The form closes before the answer: the request is kept with the sale.
    recorded.mockImplementation(() => new Promise(() => undefined));
    fireEvent.submit(document.querySelector('form.sale-form') as HTMLFormElement);
    await waitFor(() => expect(recorded).toHaveBeenCalled());
    const stored = JSON.parse(sessionStorage.getItem(`retail-draft:sale:${me.user_id}:${BRANCH}`) ?? '{}') as { draft: Draft };
    unmount();
    vi.mocked(retail.resolvePrices).mockRejectedValue(new TypeError('Failed to fetch'));
    const again = phone(false);
    sell(stored.draft, again);
    expect(amount()).toBe(1_800);
    act(() => again.connectivity.set(true));
    await waitFor(() => expect(button().textContent).toContain('Try again'));
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
    expect(amount()).toBe(1_800);
    act(() => again.connectivity.set(false));
    fireEvent.submit(document.querySelector('form.sale-form') as HTMLFormElement);
    await waitFor(() => expect(again.engine.snapshot().items.find((i) => i.request)?.totalMinor).toBe(1_800));
  });
});

describe('the customer row', () => {
  it('names a customer whose name is not loaded in words, never None, and is open with a way to try again', async () => {
    vi.mocked(retail.listCustomers).mockRejectedValue(new TypeError('Failed to fetch'));
    sell({ customerId: 'a' });
    expect(row(/^Customer /).textContent).toContain('Chosen, name not loaded');
    await waitFor(() => expect(row(/^Customer /).getAttribute('aria-expanded')).toBe('true'));
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('keeps a customer the read list does not hold in the choice, so it can be taken off', async () => {
    sell({ customerId: 'not-sent-yet' });
    await waitFor(() => expect((document.getElementById('price-customer') as HTMLSelectElement).selectedOptions[0]?.textContent).toBe('Chosen, name not loaded'));
    fireEvent.change(document.getElementById('price-customer') as HTMLElement, { target: { value: '' } });
    expect(row(/^Customer /).textContent).toContain('None');
  });

  it('shows, offline, the name typed for the receipt while online, which is the one sent', () => {
    const offline = testOffline(me, { online: false, catalogue: { pricesAsOf: new Date().toISOString(), products: { [BRANCH]: [SODA] }, customers: [] } });
    if (!offline) throw new Error('an admin sells offline');
    sell({ cashName: 'Test Buyer 03' }, offline);
    expect(row(/^Customer /).textContent).toContain('Test Buyer 03');
    fireEvent.click(row(/^Customer /));
    expect((screen.getByLabelText("Or the customer's name") as HTMLInputElement).value).toBe('Test Buyer 03');
    fireEvent.change(screen.getByLabelText("Or the customer's name"), { target: { value: '' } });
    expect(row(/^Customer /).textContent).toContain('None');
  });
});

describe('the price of an item', () => {
  const noop = () => undefined;

  it('changed by the seller is not said to be the normal price', () => {
    const resolved = { product_id: 'p1', price_source: 'retail', unit_price_minor: 1_000 } as const;
    render(<SaleLineCard line={{ ...newLine(SODA), price: '950', typed: true }} index={0} unitsOn price={{ resolved, listName: 'Wholesale', canOverride: true }} onQty={noop} onPrice={noop} onUnit={noop} onReason={noop} onRemove={noop} />);
    expect(screen.getByTestId('normal-price-0').textContent).toBe('Wholesale has no price for the piece.');
    expect(card().textContent).toContain('Changed from UGX 1,000.');
  });

  it('cannot be typed where a strict list has none, and a price typed before is not hidden', () => {
    const strict = { product_id: 'p1', price_source: 'retail', unit_price_minor: 1_000, problem: 'no_price_in_list' } as const;
    const line = (typed: boolean) => <SaleLineCard line={{ ...newLine(SODA), ...(typed ? { price: '950', typed } : {}) }} index={0} unitsOn price={{ resolved: strict, listName: 'Wholesale', canOverride: true }} onQty={noop} onPrice={noop} onUnit={noop} onReason={noop} onRemove={noop} />;
    const { rerender } = render(line(false));
    const box = () => document.getElementById('price-0') as HTMLInputElement;
    expect([box().readOnly, box().value]).toEqual([true, '']);
    rerender(line(true));
    expect([box().readOnly, box().value]).toEqual([true, '950']);
  });

  it('not above the cost is marked as the wrong field, so Record sale leads to it', () => {
    render(
      <StaffContext.Provider value={{ me, branch: BRANCH }}>
        <form><SaleLineCard line={{ ...newLine({ ...SODA, cost_minor: 1_000 } as Product) }} index={0} unitsOn onQty={noop} onPrice={noop} onUnit={noop} onRemove={noop} /></form>
      </StaffContext.Provider>,
    );
    expect(screen.getByRole('alert').textContent).toBe(PRICE_ABOVE_COST);
    expect(focusFirstMissing(document.querySelector('form') as HTMLFormElement)).toBe(true);
    expect(document.activeElement?.id).toBe('price-0');
  });
});
