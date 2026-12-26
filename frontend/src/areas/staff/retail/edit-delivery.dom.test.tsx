// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RetailError, businessToday, retail, type Purchase } from '../../../api/retail';
import { keepSent, markSent } from '../../../api/sent-keys';
import { loadDraft } from './idempotency';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';

// Edit a delivery as in the owner's old app (issue #830): Past purchases offers Edit to whoever may correct the purchase; it opens
// Buy stock filled in with that delivery; Save changes is one call (POST /retail/purchases/{id}/replace) that voids the old one and
// saves the new one naming it, in one transaction, with the toast "Delivery updated". A refusal (here an item switched off since)
// changes nothing: the old delivery stays recorded and the person stays on the edit form with the reason. The retail adapter is the
// fabricated mock.

vi.setConfig({ testTimeout: 20000 });

const navigate = vi.fn();
vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, useNavigate: () => navigate, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const { RestockCard } = await import('./restocks');
const { Again } = await import('./restock');
const { DoneToast, doneToasts } = await import('./toast');
const { editNote } = await import('./restock-correct-state');

const admin = mockMe('admin');
const seller = mockMe('sales');
const branch = admin.branches?.[0]?.id ?? '';

beforeEach(() => {
  Object.assign(retail, createMockRetail());
});

afterEach(() => {
  cleanup();
  navigate.mockReset();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

function screenOf(me: ReturnType<typeof mockMe>, node: ReactElement) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } }, mutationCache: doneToasts() })}>
      <StaffContext.Provider value={{ me, branch }}>{node}</StaffContext.Provider>
      <DoneToast />
    </QueryClientProvider>,
  );
}

const toastText = () => document.querySelector('.toast-success')?.textContent ?? null;

/** The mock's first supplier: every delivery names one, so an edit opens with it chosen (issue #1045). */
const SUPPLIER = 's0000000-0000-4000-8000-000000000001';

/** A fabricated delivery of 4 of the first mock item at the first branch from the mock's first supplier, saved through the mock. */
async function delivery(): Promise<Purchase> {
  const [item] = await retail.listProducts({});
  return retail.createPurchase({ supplier_id: SUPPLIER, purchased_on: businessToday(), payment_method: 'cash', lines: [{ product_id: item?.id ?? '', cost_minor: 1000, qty_by_branch: [{ branch_id: branch, qty: '4' }] }] }, 'k-edit-delivery');
}

describe('Edit a delivery (issue #830)', () => {
  it('opens with the supplier of the delivery shown on the Supplier field (issue #1095, FR-RET-107)', async () => {
    const purchase = await delivery();
    screenOf(admin, <Again purchaseId={purchase.id ?? ''} edit onEdited={() => undefined} onSaved={() => undefined} />);
    await waitFor(() => expect(document.getElementById('supplier-open')?.textContent).toBe('Test Supplier 01'));
  });

  it('opens with a supplier switched off since shown as switched off, still chosen (issue #1095, FR-RET-119)', async () => {
    const purchase = await delivery();
    vi.spyOn(retail, 'listSuppliers').mockResolvedValue([{ id: SUPPLIER, name: 'Test Supplier 01', active: false, version: 2 }]);
    const replace = vi.spyOn(retail, 'replacePurchase');
    screenOf(admin, <Again purchaseId={purchase.id ?? ''} edit onEdited={() => undefined} onSaved={() => undefined} />);
    await waitFor(() => expect(document.getElementById('supplier-open')?.textContent).toBe('Test Supplier 01 (switched off)'));
    fireEvent.click(screen.getByRole('button', { name: /^Save changes/ }));
    await waitFor(() => expect(replace).toHaveBeenCalledTimes(1));
    expect(replace.mock.calls[0]?.[1]).toMatchObject({ supplier_id: SUPPLIER });
  });

  it('offers Edit beside Correct this purchase, and opens Buy stock with that delivery', async () => {
    const purchase = await delivery();
    screenOf(admin, <ul><RestockCard purchase={purchase} onDone={() => undefined} /></ul>);
    fireEvent.click(screen.getByRole('button', { name: /^Edit this purchase/ }));
    expect(navigate).toHaveBeenCalledWith({ to: '/staff/retail/restock', search: { edit: purchase.id } });
    expect(screen.getByRole('button', { name: 'Correct this purchase' })).toBeTruthy();
  });

  it('offers no Edit to someone who may not correct the purchase, nor on a voided one', async () => {
    const purchase = await delivery();
    const noBuy = { ...seller, permissions: (seller.permissions ?? []).filter((p) => p !== 'retail.purchase.create'), permission_scopes: {} };
    screenOf(noBuy, <ul><RestockCard purchase={purchase} onDone={() => undefined} /></ul>);
    expect(screen.queryByRole('button', { name: /^Edit this purchase/ })).toBeNull();
    cleanup();
    screenOf(admin, <ul><RestockCard purchase={{ ...purchase, status: 'voided' }} onDone={() => undefined} /></ul>);
    expect(screen.queryByRole('button', { name: /^Edit this purchase/ })).toBeNull();
  });

  it('fills the form in; Save changes is one call that voids the old delivery and saves the new one naming it, with one toast', async () => {
    const purchase = await delivery();
    const replaceSpy = vi.spyOn(retail, 'replacePurchase');
    const voidSpy = vi.spyOn(retail, 'voidPurchase');
    const createSpy = vi.spyOn(retail, 'createPurchase');
    const edited = vi.fn();
    screenOf(admin, <Again purchaseId={purchase.id ?? ''} edit onEdited={edited} onSaved={() => undefined} />);
    expect(await screen.findByText(new RegExp(`You are editing delivery ${purchase.purchase_no ?? ''}`))).toBeTruthy();
    fireEvent.change((await screen.findByDisplayValue('4')) as HTMLInputElement, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes UGX 3,000' }));
    await waitFor(() => expect(edited).toHaveBeenCalledTimes(1));
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(replaceSpy.mock.calls[0]?.[0]).toBe(purchase.id);
    expect(replaceSpy.mock.calls[0]?.[1]).toMatchObject({ lines: [expect.objectContaining({ qty_by_branch: [{ branch_id: branch, qty: '3.000' }] })] });
    // The screen never voids or creates on its own: the server does both in one transaction.
    expect(voidSpy).not.toHaveBeenCalled();
    expect(createSpy).not.toHaveBeenCalled();
    await waitFor(() => expect(toastText()).toBe('Delivery updated'));
    const old = await retail.getPurchase(purchase.id ?? '');
    expect(old.status).toBe('voided');
    expect(old.void_reason).toBe('Edited: entered again with the changes');
    expect(edited.mock.calls[0]?.[0]?.note).toBe(editNote(purchase));
  });

  it('keeps the receipt photo of the delivery it replaces when no new one is chosen (issue #819, review of #846)', async () => {
    const purchase = await delivery();
    const photo = new File([new Uint8Array([137, 80, 78, 71])], 'receipt.png', { type: 'image/png' });
    await retail.addReceiptPhoto('delivery', purchase.id ?? '', photo);
    vi.spyOn(retail, 'getPurchase').mockResolvedValue({ ...purchase, has_receipt_photo: true });
    const replaceSpy = vi.spyOn(retail, 'replacePurchase');
    const addSpy = vi.spyOn(retail, 'addReceiptPhoto');
    const edited = vi.fn();
    screenOf(admin, <Again purchaseId={purchase.id ?? ''} edit onEdited={edited} onSaved={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: /^Save changes/ }));
    await waitFor(() => expect(addSpy).toHaveBeenCalledTimes(1));
    const made = await replaceSpy.mock.results[0]?.value;
    expect(addSpy.mock.calls[0]?.[0]).toBe('delivery');
    expect(addSpy.mock.calls[0]?.[1]).toBe(made.id);
    expect(addSpy.mock.calls[0]?.[1]).not.toBe(purchase.id);
    expect(addSpy.mock.calls[0]?.[2]).toBeInstanceOf(File);
  });

  it('changes nothing when the new delivery is refused, and keeps the person on the edit form with the reason', async () => {
    const purchase = await delivery();
    // The review of #830: the item was deleted (switched off) after the delivery, so a new delivery of it is refused.
    const item = await retail.getProduct(purchase.lines?.[0]?.product_id ?? '');
    await retail.updateProduct(item.id ?? '', item.version ?? 1, { active: false });
    const edited = vi.fn();
    screenOf(admin, <Again purchaseId={purchase.id ?? ''} edit onEdited={edited} onSaved={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: /^Save changes/ }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/switched off/);
    expect(edited).not.toHaveBeenCalled();
    expect((await retail.getPurchase(purchase.id ?? '')).status).toBe('posted');
    expect(screen.getByText(new RegExp(`You are editing delivery ${purchase.purchase_no ?? ''}`))).toBeTruthy();
    expect(toastText()).toBeNull();
  });

  it('enters a delivery found voided already again, ending in the saved screen rather than as an edit', async () => {
    const purchase = await delivery();
    await retail.voidPurchase(purchase.id ?? '', 'Voided by a colleague', 'k-colleague');
    const edited = vi.fn();
    const saved = vi.fn();
    screenOf(admin, <Again purchaseId={purchase.id ?? ''} edit onEdited={edited} onSaved={saved} />);
    expect(await screen.findByText(/which you voided/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Save the purchase/ }));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect(edited).not.toHaveBeenCalled();
  });

  it('keeps what was typed and its key when the edit went through but its answer was lost, so a second save is never a second delivery (review of #1567)', async () => {
    const purchase = await delivery();
    const real = retail.replacePurchase.bind(retail);
    const replace = vi.spyOn(retail, 'replacePurchase').mockImplementation(async (...args) => {
      await real(...args);
      throw new Error('The answer was lost.');
    });
    const create = vi.spyOn(retail, 'createPurchase');
    const open = () => screenOf(admin, <Again purchaseId={purchase.id ?? ''} edit onEdited={() => undefined} onSaved={() => undefined} />);
    open();
    fireEvent.change((await screen.findByDisplayValue('4')) as HTMLInputElement, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save changes/ }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/lost/);
    // The page is loaded again: the delivery is found voided, by the edit itself.
    cleanup();
    open();
    expect(await screen.findByText(/which you voided/)).toBeTruthy();
    expect(screen.getByDisplayValue('3')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Save the purchase/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    // The server refuses a key it has seen with another request, so nothing is recorded twice.
    expect(create.mock.calls[0]?.[1]).toBe(replace.mock.calls[0]?.[2]);
  });

  // Issue #1604: as the API client does, the key is marked when the request goes and the answer is a 500.
  const lost = async (key: string): Promise<never> => {
    await markSent(key, async () => ({ response: new Response(null, { status: 500 }) }));
    throw new RetailError('Something went wrong.', 500);
  };

  it('sent again unchanged after its answer was lost, goes to the same route with the same body, so the server finds it, and keeps the photo', async () => {
    const purchase = { ...(await delivery()), has_receipt_photo: true };
    await retail.addReceiptPhoto('delivery', purchase.id ?? '', new File([new Uint8Array([137, 80, 78, 71])], 'receipt.png', { type: 'image/png' }));
    vi.spyOn(retail, 'getPurchase').mockResolvedValue(purchase);
    const replace = vi.spyOn(retail, 'replacePurchase').mockImplementationOnce((_id, _body, key) => lost(key)).mockResolvedValue({ ...purchase, id: 'new-1', purchase_no: 'PUR-2' });
    const create = vi.spyOn(retail, 'createPurchase');
    const photo = vi.spyOn(retail, 'addReceiptPhoto').mockResolvedValue(undefined as never);
    const saved = vi.fn();
    const open = () => screenOf(admin, <Again purchaseId={purchase.id ?? ''} edit onEdited={() => undefined} onSaved={saved} />);
    open();
    fireEvent.change((await screen.findByDisplayValue('4')) as HTMLInputElement, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save changes/ }));
    await screen.findByTestId('maybe-saved');
    cleanup();
    vi.spyOn(retail, 'getPurchase').mockResolvedValue({ ...purchase, status: 'voided' });
    open();
    expect(await screen.findByText(/which you voided/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Save the purchase/ }));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect(create).not.toHaveBeenCalled();
    expect(replace.mock.calls).toHaveLength(2);
    expect(replace.mock.calls[1]).toEqual(replace.mock.calls[0]);
    await waitFor(() => expect(photo.mock.calls[0]?.slice(0, 2)).toEqual(['delivery', 'new-1']));
  });

  it('is entered again when the lost edit was never saved and someone else voided the delivery meanwhile', async () => {
    const purchase = await delivery();
    const replace = vi.spyOn(retail, 'replacePurchase').mockImplementationOnce((_id, _body, key) => lost(key)).mockRejectedValue(new RetailError('This purchase has been voided already.', 409, 'purchase_voided'));
    const create = vi.spyOn(retail, 'createPurchase');
    const saved = vi.fn();
    const open = () => screenOf(admin, <Again purchaseId={purchase.id ?? ''} edit onEdited={() => undefined} onSaved={saved} />);
    open();
    fireEvent.click(await screen.findByRole('button', { name: /^Save changes/ }));
    await screen.findByTestId('maybe-saved');
    cleanup();
    await retail.voidPurchase(purchase.id ?? '', 'Voided by a colleague', 'k-colleague');
    open();
    fireEvent.click(await screen.findByRole('button', { name: /^Save the purchase/ }));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect(create.mock.calls.map((c) => c[1])).toEqual([replace.mock.calls[0]?.[2]]);
  });

  it('entered again with that answer lost too, is found under its key and never called another entry', async () => {
    const purchase = await delivery();
    // As the server does: the key is held by the entry made as a new delivery, so the edit's own route calls it used.
    const replace = vi.spyOn(retail, 'replacePurchase').mockImplementationOnce((_id, _body, key) => lost(key))
      .mockRejectedValueOnce(new RetailError('This purchase has been voided already.', 409, 'purchase_voided'))
      .mockRejectedValue(new RetailError('This Idempotency-Key was used for a different request.', 422, 'idempotency_key_reused'));
    const create = vi.spyOn(retail, 'createPurchase').mockImplementationOnce((_body, key) => lost(key)).mockResolvedValue({ ...purchase, id: 'new-1', purchase_no: 'PUR-2' });
    const saved = vi.fn();
    const open = () => screenOf(admin, <Again purchaseId={purchase.id ?? ''} edit onEdited={() => undefined} onSaved={saved} />);
    open();
    fireEvent.click(await screen.findByRole('button', { name: /^Save changes/ }));
    await screen.findByTestId('maybe-saved');
    cleanup();
    await retail.voidPurchase(purchase.id ?? '', 'Voided by a colleague', 'k-colleague');
    open();
    fireEvent.click(await screen.findByRole('button', { name: /^Save the purchase/ }));
    await screen.findByRole('alert');
    cleanup();
    open();
    fireEvent.click(await screen.findByRole('button', { name: /^Save the purchase/ }));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect(create.mock.calls).toHaveLength(2);
    expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
    expect(new Set([...create.mock.calls.map((c) => c[1]), ...replace.mock.calls.map((c) => c[2])]).size).toBe(1);
  });

  it('found recorded, then refused before the server looks at the key, still asks before it is cleared', async () => {
    const purchase = { ...(await delivery()), status: 'voided' as const };
    vi.spyOn(retail, 'getPurchase').mockResolvedValue(purchase);
    // As the API client does, each answer settles the key's mark.
    const answered = (key: string, status: number, code: string) => markSent(key, async () => ({ response: new Response(null, { status }), error: { code } }))
      .then(() => { throw new RetailError('Test refusal.', status, code); });
    vi.spyOn(retail, 'replacePurchase').mockImplementation((_id, _body, key) => answered(key, 422, 'idempotency_key_reused'));
    const create = vi.spyOn(retail, 'createPurchase').mockImplementation((_body, key) => answered(key, 429, 'too_many_requests'));
    const open = () => screenOf(admin, <Again purchaseId={purchase.id ?? ''} edit onEdited={() => undefined} onSaved={() => undefined} />);
    open();
    await screen.findByRole('button', { name: /^Save the purchase/ });
    // The edit went before, and its answer was lost.
    const name = `restock-edit:${admin.user_id ?? ''}:${purchase.id ?? ''}`;
    const { key, draft } = loadDraft<Record<string, unknown>>(sessionStorage, name, {});
    cleanup();
    keepSent(key, { ...draft, edits: purchase.id }, { payment_method: 'cash', lines: [] });
    await lost(key).catch(() => undefined);
    open();
    fireEvent.click(await screen.findByRole('button', { name: /^Save the purchase/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    await screen.findByText('Test refusal.');
    expect(screen.getByTestId('maybe-saved')).toBeTruthy();
    // Sent again it is still the same body.
    fireEvent.click(screen.getByRole('button', { name: /^Save the purchase/ }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
  });
});
