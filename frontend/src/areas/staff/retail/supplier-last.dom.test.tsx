// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { businessToday, retail } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { pickData, pickItem } from '../../../test-utils/item-picker';
import { StaffContext } from '../context';
import { Again, CHOOSE_SUPPLIER, RestockForm } from './restock';

// Buy stock with the supplier last (issue #1045, ADR-084 as amended, FR-RET-107): the items and their details come first and the
// Supplier is the last field, right before Save, which carries the live total; the Supplier is the shared data picker (ADR-138);
// the form is begun with no supplier and says nothing about it until Save is pressed, when it shows "Choose the supplier." under
// the field and takes the person there; the supplier chosen is kept in the draft and is never filled in from an earlier purchase;
// Edit of a delivery that named none asks for one. The retail adapter is the fabricated mock.

vi.setConfig({ testTimeout: 20000 });

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const admin = mockMe('admin');
const branch = admin.branches?.[0]?.id ?? '';
const SUPPLIER = 's0000000-0000-4000-8000-000000000001';
const ITEM = 'LED bulb 9W screw';
const scrolled = vi.fn();

beforeEach(() => {
  Object.assign(retail, createMockRetail());
  Element.prototype.scrollIntoView = scrolled;
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  scrolled.mockReset();
  vi.restoreAllMocks();
});

function open(node = <RestockForm draftName="restock-supplier-last:test" />) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me: admin, branch }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

/** The Supplier field: the shared data picker's button (ADR-138). */
const supplier = () => document.getElementById('supplier-open') as HTMLButtonElement;
const saveButton = () => screen.getByRole('button', { name: /^Save the purchase/ });
/** The mock's suppliers have been read: the field is the picker, not the loading or empty state. */
const suppliersRead = () => waitFor(() => expect(supplier()).toBeTruthy());
/** The save button holds itself for two ticks after a press (BusyButton's double press guard); a person is slower than that. */
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
const before = (a: Element | null, b: Element | null) => Boolean(a && b && a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('Buy stock asks for the supplier last (issue #1045)', () => {
  it('puts the items first and the Supplier last, right before Save, which carries the total', async () => {
    open();
    await pickItem(ITEM);
    fireEvent.change(document.getElementById(`q-0-${branch}`) as HTMLInputElement, { target: { value: '3' } });
    await suppliersRead();
    const search = screen.getAllByRole('combobox', { name: /Find an item/ })[0] ?? null;
    const items = screen.getByRole('heading', { name: 'Items' });
    const line = document.querySelector('.line-card');
    const paid = screen.getByRole('group', { name: /Paid how/ });
    const total = screen.getByTestId('restock-total');
    const save = saveButton();
    for (const [a, b] of [[search, items], [items, line], [line, paid], [paid, total], [total, supplier()], [supplier(), save]] as const) expect(before(a, b)).toBe(true);
    // No field stands between the Supplier and Save: it is the last thing typed or chosen on the form.
    const form = save.closest('form') as HTMLFormElement;
    const fields = [...form.querySelectorAll('input, select, textarea, [aria-haspopup="dialog"]')];
    expect(fields[fields.length - 1]).toBe(supplier());
    expect(supplier().closest('[data-tour="restock-supplier"]')?.nextElementSibling?.classList.contains('action-bar')).toBe(true);
    // Save carries the live total cost, as Record sale does (rule 6).
    expect(save.querySelector('.sale-bar-amount')?.textContent).toBe(total.querySelector('.num')?.textContent);
    expect(save.querySelector('.sale-bar-amount')?.textContent).toMatch(/^UGX [1-9]/);
  });

  it('is the shared data picker: every supplier to search, and + Add a supplier at the end', async () => {
    open();
    await suppliersRead();
    fireEvent.click(supplier());
    const box = await screen.findByRole('combobox', { name: 'Supplier' });
    expect(box).toBeTruthy();
    expect(await screen.findByRole('option', { name: /^Test Supplier 01$/ })).toBeTruthy();
    const options = screen.getAllByRole('option');
    expect(options[options.length - 1]?.textContent).toBe('+ Add a supplier');
  });

  it('lets the items go on with no supplier, and says nothing about it before Save', async () => {
    open();
    await pickItem(ITEM);
    fireEvent.change(document.getElementById(`q-0-${branch}`) as HTMLInputElement, { target: { value: '3' } });
    await suppliersRead();
    // Never filled in from the last purchase: the form opens on no supplier, and the field is marked needed.
    expect(supplier().textContent).toContain('Choose the supplier');
    expect(supplier().getAttribute('aria-required')).toBe('true');
    expect(supplier().getAttribute('aria-invalid')).toBeNull();
    expect(screen.queryByText(CHOOSE_SUPPLIER)).toBeNull();
    expect(document.querySelectorAll('.line-card')).toHaveLength(1);
  });

  it('on Save with no supplier sends nothing, says "Choose the supplier." under the field and takes the person there', async () => {
    const create = vi.spyOn(retail, 'createPurchase');
    open();
    await pickItem(ITEM);
    fireEvent.change(document.getElementById(`q-0-${branch}`) as HTMLInputElement, { target: { value: '3' } });
    await suppliersRead();
    fireEvent.click(saveButton());
    await settle();
    expect(create).not.toHaveBeenCalled();
    expect(document.getElementById('supplier-error')?.textContent).toBe(CHOOSE_SUPPLIER);
    expect(supplier().getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(supplier());
    expect(scrolled.mock.contexts).toContain(supplier());
    // The line and what was typed on it stay.
    expect((document.getElementById(`q-0-${branch}`) as HTMLInputElement).value).toBe('3');

    // Chosen, the message goes and Save sends the purchase with it.
    await pickData('Supplier', 'Test Supplier 01');
    expect(screen.queryByText(CHOOSE_SUPPLIER)).toBeNull();
    await settle();
    fireEvent.click(saveButton());
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[0]).toMatchObject({ supplier_id: SUPPLIER, lines: [expect.objectContaining({ qty_by_branch: [{ branch_id: branch, qty: '3.000' }] })] });
  });

  it('on Enter in a field shows the message, focuses the field and scrolls to it, as a press of Save does', async () => {
    const create = vi.spyOn(retail, 'createPurchase');
    open();
    await pickItem(ITEM);
    fireEvent.change(document.getElementById(`q-0-${branch}`) as HTMLInputElement, { target: { value: '3' } });
    await suppliersRead();
    expect(screen.queryByText(CHOOSE_SUPPLIER)).toBeNull();
    fireEvent.submit(saveButton().closest('form') as HTMLFormElement);
    expect(await screen.findByText(CHOOSE_SUPPLIER)).toBeTruthy();
    expect(document.activeElement).toBe(supplier());
    expect(scrolled.mock.contexts).toContain(supplier());
    expect(create).not.toHaveBeenCalled();
  });

  it('keeps the supplier chosen in the draft, with the lines, when the form opens again', async () => {
    const view = open(<RestockForm draftName="restock-supplier-last:draft" />);
    await pickItem(ITEM);
    await suppliersRead();
    await pickData('Supplier', 'Test Supplier 01');
    view.unmount();
    open(<RestockForm draftName="restock-supplier-last:draft" />);
    await waitFor(() => expect(supplier()?.textContent).toContain('Test Supplier 01'));
    expect(document.querySelectorAll('.line-card')).toHaveLength(1);
  });

  it('asks for a supplier on Edit of a delivery that named none, and sends nothing until one is chosen', async () => {
    const [item] = await retail.listProducts({});
    const old = await retail.createPurchase({ purchased_on: businessToday(), payment_method: 'cash', lines: [{ product_id: item?.id ?? '', cost_minor: 1000, qty_by_branch: [{ branch_id: branch, qty: '4' }] }] }, 'k-no-supplier');
    const replace = vi.spyOn(retail, 'replacePurchase');
    const edited = vi.fn();
    open(<Again purchaseId={old.id ?? ''} edit onEdited={edited} onSaved={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: /^Save changes/ }));
    await settle();
    expect(replace).not.toHaveBeenCalled();
    expect(await screen.findByText(CHOOSE_SUPPLIER)).toBeTruthy();
    await pickData('Supplier', 'Test Supplier 01');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /^Save changes/ }));
    await waitFor(() => expect(edited).toHaveBeenCalledTimes(1));
    expect(replace.mock.calls[0]?.[1]).toMatchObject({ supplier_id: SUPPLIER });
  });
});
