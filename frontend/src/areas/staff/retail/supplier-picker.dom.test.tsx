// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { businessToday, retail, type Supplier } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { pickItem } from '../../../test-utils/item-picker';
import { StaffContext } from '../context';
import { CHOOSE_SUPPLIER, RestockForm } from './restock';

// FR-RET-119 (issue #1049, ADR-138 as amended): the Supplier field of Buy stock is the shared data picker (DataPicker), the same
// component as the Item and Beneficiary fields. On open it lists every supplier A to Z (case blind), typing filters, "+ Add a
// supplier" is the last row and adds in the shared sheet through the one supplier list (no second read of it), nothing is chosen
// at open, Save with none says "Choose the supplier." under the field, and offline it opens on the list the phone kept. Each test
// opens the picker by its button, which the native select it replaces did not have. Fabricated names.

vi.setConfig({ testTimeout: 20000 });

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const admin = mockMe('admin');
const branch = admin.branches?.[0]?.id ?? '';
const ITEM = 'LED bulb 9W screw';
const SUPPLIERS: Supplier[] = [
  { id: 's-z', name: 'Zulu Traders', active: true },
  { id: 's-b', name: 'beta Wholesale', active: true },
  { id: 's-a', name: 'Alpha Depot', active: true },
  { id: 's-off', name: 'Test Closed Supplier', active: false },
];

beforeEach(() => {
  Object.assign(retail, createMockRetail());
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

function open(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me: admin, branch }}>
        <RestockForm draftName="restock-supplier-picker:test" />
      </StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const field = () => screen.getByRole('button', { name: /^Supplier/ });
const openPicker = async () => fireEvent.click(await screen.findByRole('button', { name: /^Supplier/ }));
const rows = () => within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.textContent);
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });

describe('FR-RET-119: the Buy stock supplier is the shared data picker (issue #1049)', () => {
  it('opens on every active supplier A to Z, case blind, with + Add a supplier last, and none chosen', async () => {
    vi.spyOn(retail, 'listSuppliers').mockResolvedValue(SUPPLIERS);
    open();
    await openPicker();
    expect(screen.getByRole('dialog', { name: 'Supplier' })).toBeTruthy();
    await waitFor(() => expect(rows()).toEqual(['Alpha Depot', 'beta Wholesale', 'Zulu Traders', '+ Add a supplier']));
    expect(screen.queryByRole('option', { selected: true })).toBeNull();
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Supplier' }), { key: 'Escape' });
    expect(field().textContent).toBe('Choose the supplier');
    expect(field().className).not.toContain('ip-chosen');
  });

  it('filters as the person types, and a tap chooses the supplier', async () => {
    vi.spyOn(retail, 'listSuppliers').mockResolvedValue(SUPPLIERS);
    open();
    await openPicker();
    await screen.findByRole('option', { name: 'Zulu Traders' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Supplier' }), { target: { value: 'WHOLE' } });
    expect(rows()).toEqual(['beta Wholesale', '+ Add a supplier']);
    fireEvent.click(screen.getByRole('option', { name: 'beta Wholesale' }));
    expect(screen.queryByRole('dialog', { name: 'Supplier' })).toBeNull();
    expect(field().textContent).toBe('beta Wholesale');
  });

  it('adds a supplier from the last row through the one supplier list, and chooses it', async () => {
    const list = vi.spyOn(retail, 'listSuppliers').mockResolvedValue(SUPPLIERS);
    const create = vi.spyOn(retail, 'createSupplier').mockResolvedValue({ id: 's-new', name: 'Test New Supplier', active: true });
    open();
    await openPicker();
    fireEvent.click(await screen.findByRole('option', { name: '+ Add a supplier' }));
    const sheet = await screen.findByRole('dialog', { name: 'Add a supplier' });
    fireEvent.change(within(sheet).getByLabelText(/^Name of the new supplier/), { target: { value: 'Test New Supplier' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Add supplier' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add a supplier' })).toBeNull());
    expect(create).toHaveBeenCalledTimes(1);
    expect(field().textContent).toBe('Test New Supplier');
    // The same list the field reads (['retail', 'suppliers']): read once on open, once again after the add, never a list of its own.
    expect(list.mock.calls.length).toBeLessThanOrEqual(2);
    await openPicker();
    await waitFor(() => expect(rows()).toContain('Test New Supplier'));
  });

  it('asks for the supplier at Save with the message under the field, and takes the person to it', async () => {
    vi.spyOn(retail, 'listSuppliers').mockResolvedValue(SUPPLIERS);
    const send = vi.spyOn(retail, 'createPurchase');
    open();
    await pickItem(ITEM);
    fireEvent.change(document.getElementById(`q-0-${branch}`) as HTMLInputElement, { target: { value: '2' } });
    await screen.findByRole('button', { name: /^Supplier/ });
    expect(screen.queryByText(CHOOSE_SUPPLIER)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Save the purchase/ }));
    await settle();
    expect(send).not.toHaveBeenCalled();
    const error = document.getElementById('supplier-error');
    expect(error?.textContent).toBe(CHOOSE_SUPPLIER);
    expect(error?.closest('.field')?.contains(field())).toBe(true);
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect(field().getAttribute('aria-describedby')).toContain('supplier-error');
    expect(document.activeElement).toBe(field());
  });

  it('names a chosen supplier the list no longer holds in plain words, and still saves its id (issue #1095)', async () => {
    // A draft that holds an offline supplier's temporary id after the outbox has sent it: the list carries the real id instead.
    vi.spyOn(retail, 'listSuppliers').mockResolvedValue(SUPPLIERS);
    const send = vi.spyOn(retail, 'createPurchase');
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <StaffContext.Provider value={{ me: admin, branch }}>
          <RestockForm draftName="restock-supplier-gone:test" initial={{ supplierId: 'tmp-gone', purchasedOn: businessToday(), method: 'cash', lines: [] }} />
        </StaffContext.Provider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(field().textContent).toBe('Supplier no longer listed'));
    expect(field().textContent).not.toContain('tmp-gone');
    await pickItem(ITEM);
    fireEvent.change(document.getElementById(`q-0-${branch}`) as HTMLInputElement, { target: { value: '2' } });
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /^Save the purchase/ }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0]).toMatchObject({ supplier_id: 'tmp-gone' });
  });

  it('offline, opens on the supplier list the phone kept, A to Z, and filters it', async () => {
    // The phone is offline: the read fails, and the list kept from the last read (read-cache.ts) is what the field has.
    vi.spyOn(retail, 'listSuppliers').mockRejectedValue(new TypeError('Failed to fetch'));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['retail', 'suppliers'], SUPPLIERS);
    open(client);
    await openPicker();
    expect(rows()).toEqual(['Alpha Depot', 'beta Wholesale', 'Zulu Traders', '+ Add a supplier']);
    fireEvent.change(screen.getByRole('combobox', { name: 'Supplier' }), { target: { value: 'zu' } });
    expect(rows()).toEqual(['Zulu Traders', '+ Add a supplier']);
    fireEvent.click(screen.getByRole('option', { name: 'Zulu Traders' }));
    expect(field().textContent).toBe('Zulu Traders');
  });
});
