// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { businessToday, retail } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { pickData, pickItem } from '../../../test-utils/item-picker';
import { StaffContext } from '../context';
import { Again, CHOOSE_SUPPLIER, RestockForm, RestockPage } from './restock';

// Buy stock with the supplier last (issue #1045, ADR-084 as amended, FR-RET-107): the items and their details come first and the
// Supplier is the last field, right before Save, which carries the live total (its move onto the shared data picker is #1049);
// the form is begun with no supplier and says nothing about it until Save is pressed, when it shows "Choose the supplier." under
// the field and takes the person there; the supplier chosen is kept in the draft and is never filled in from an earlier purchase;
// Edit of a delivery that named none asks for one. Since issue #1049 the field is the shared data picker (its button is
// `supplier-open`). The retail adapter is the fabricated mock.

vi.setConfig({ testTimeout: 20000 });

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, useRouterState: () => ({}), useNavigate: () => () => undefined, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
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

/** The query client of the form last opened, so a test can tell when the supplier list has been read. */
let client: QueryClient;

function open(node = <RestockForm draftName="restock-supplier-last:test" />) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me: admin, branch }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

const supplier = () => document.getElementById('supplier-open') as HTMLButtonElement;
const saveButton = () => screen.getByRole('button', { name: /^Save the purchase/ });
/** The supplier list has been read and the Supplier field is on the form (the field is drawn while the list loads, issue #1095). */
const suppliersRead = () => waitFor(() => {
  expect(client.getQueryState(['retail', 'suppliers'])?.status).toBe('success');
  expect(supplier()).toBeTruthy();
});
/** Chooses the mock's first supplier, as a person does in the picker. */
const chooseSupplier = () => pickData('Supplier', 'Test Supplier 01');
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
    const items = screen.getByRole('heading', { name: /^Items/ });
    const line = document.querySelector('.line-card');
    const paid = screen.getByRole('radiogroup', { name: /How is it paid/ });
    const total = screen.getByTestId('restock-total');
    const save = saveButton();
    for (const [a, b] of [[search, items], [items, line], [line, paid], [paid, total], [total, supplier()], [supplier(), save]] as const) expect(before(a, b)).toBe(true);
    // No field stands between the Supplier and Save: it is the last thing typed or chosen on the form.
    const form = save.closest('form') as HTMLFormElement;
    const fields = [...form.querySelectorAll('input, select, textarea, button[data-item-picker]')];
    expect(fields[fields.length - 1]).toBe(supplier());
    expect(supplier().closest('[data-tour="restock-supplier"]')?.nextElementSibling?.classList.contains('action-bar')).toBe(true);
    // Save carries the live total cost, as Record sale does (rule 6).
    expect(save.querySelector('.action-amount')?.textContent).toBe(total.querySelector('.num')?.textContent);
    expect(save.querySelector('.action-amount')?.textContent).toMatch(/^UGX [1-9]/);
  });

  it('lets the items go on with no supplier, and says nothing about it before Save', async () => {
    open();
    await pickItem(ITEM);
    fireEvent.change(document.getElementById(`q-0-${branch}`) as HTMLInputElement, { target: { value: '3' } });
    await suppliersRead();
    // Never filled in from the last purchase: the form opens on no supplier, and the field is marked needed.
    expect(supplier().textContent).toBe('Choose the supplier');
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
    await chooseSupplier();
    expect(screen.queryByText(CHOOSE_SUPPLIER)).toBeNull();
    await settle();
    fireEvent.click(saveButton());
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[0]).toMatchObject({ supplier_id: SUPPLIER, lines: [expect.objectContaining({ qty_by_branch: [{ branch_id: branch, qty: '3.000' }] })] });

    // Saved, the form that stays on screen says nothing about the supplier (review of #1046). The picker has no blank row
    // (issue #1049), so the supplier cannot be taken away by hand here; the reset of the message is proven by Clear this purchase
    // below and by Record another delivery offline. The mock answers after a short delay: wait for the save to be over first.
    await waitFor(() => expect(saveButton().getAttribute('aria-busy')).toBeNull());
    await settle();
    expect(screen.queryByText(CHOOSE_SUPPLIER)).toBeNull();
    expect(supplier().getAttribute('aria-invalid')).toBeNull();
  });

  it('after Clear this purchase starts again with no message, even when Save had asked for the supplier', async () => {
    open();
    await pickItem(ITEM);
    fireEvent.change(document.getElementById(`q-0-${branch}`) as HTMLInputElement, { target: { value: '3' } });
    await suppliersRead();
    fireEvent.click(saveButton());
    await settle();
    expect(screen.getByText(CHOOSE_SUPPLIER)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear this purchase' }));
    await waitFor(() => expect(document.querySelectorAll('.line-card')).toHaveLength(0));
    await pickItem(ITEM);
    expect(document.querySelectorAll('.line-card')).toHaveLength(1);
    expect(screen.queryByText(CHOOSE_SUPPLIER)).toBeNull();
    expect(supplier().getAttribute('aria-invalid')).toBeNull();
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
    await chooseSupplier();
    view.unmount();
    open(<RestockForm draftName="restock-supplier-last:draft" />);
    await suppliersRead();
    await waitFor(() => expect(supplier().textContent).toBe('Test Supplier 01'));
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
    await suppliersRead();
    await chooseSupplier();
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /^Save changes/ }));
    await waitFor(() => expect(edited).toHaveBeenCalledTimes(1));
    expect(replace.mock.calls[0]?.[1]).toMatchObject({ supplier_id: SUPPLIER });
  });
});

describe('Buy stock on a phone starts with the item search (issue #1407)', () => {
  const phone = (is: boolean) => vi.stubGlobal('matchMedia', (media: string) => ({ matches: is && media === '(max-width: 719px)', media, addEventListener: () => undefined, removeEventListener: () => undefined }));
  const search = () => document.querySelector('[data-tour="restock-search"]');
  const paid = () => document.querySelector('[data-tour="restock-paid"]');
  const day = () => document.getElementById('bought-on');
  const prices = () => screen.getByText(/^Saving a purchase changes the buying and selling price/);
  const owner = { ...admin, is_owner: true } as typeof admin;
  const form = (again = false) => <StaffContext.Provider value={{ me: owner, branch }}><RestockForm draftName={`restock-phone:${again}`} again={again} /></StaffContext.Provider>;
  afterEach(() => vi.unstubAllGlobals());

  it('has the day before how it is paid and what saving changes over Save', () => {
    phone(true);
    open(form());
    expect(before(search(), day())).toBe(true);
    expect(before(day(), paid())).toBe(true);
    expect(before(supplier(), prices())).toBe(true);
    expect(before(prices(), saveButton())).toBe(true);
  });

  it('keeps the day at the top of a purchase entered again', () => {
    phone(true);
    open(form(true));
    expect(before(day(), search())).toBe(true);
  });

  it('keeps the day at the top of a draft of an earlier day, and does not move it while it is edited', () => {
    phone(true);
    const key = 'draft-of-yesterday';
    const show = () => open(<StaffContext.Provider value={{ me: owner, branch }}><RestockForm draftName={key} /></StaffContext.Provider>);
    const change = (value: string) => fireEvent.change(day() as HTMLInputElement, { target: { value } });
    const today = businessToday();
    const yesterday = new Date(Date.parse(`${today}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    show();
    change(yesterday);
    expect(before(search(), day())).toBe(true);
    cleanup();
    show();
    expect((day() as HTMLInputElement).value).toBe(yesterday);
    expect(before(day(), search())).toBe(true);
    change(today);
    expect(before(day(), search())).toBe(true);
  });

  // Issue #1876: moved, not added: one Past purchases, beside the title, over the form on a phone and on a laptop.
  it.each([['on a phone', true], ['on a laptop', false]])('has Past purchases once, beside the title, %s', async (_where, is) => {
    phone(is);
    open(<StaffContext.Provider value={{ me: owner, branch }}><RestockPage /></StaffContext.Provider>);
    const past = screen.getAllByRole('link', { name: /^Past purchases/ });
    expect(past).toHaveLength(1);
    expect(past[0]?.closest('.page-title')).not.toBeNull();
    expect(past[0]?.getAttribute('href')).toBe('/staff/retail/restocks');
    expect(before(past[0] as HTMLElement, search())).toBe(true);
    expect(before(past[0] as HTMLElement, saveButton())).toBe(true);
  });

  it('leaves a laptop as it was', () => {
    phone(false);
    open(form());
    expect(before(prices(), day())).toBe(true);
    expect(before(day(), search())).toBe(true);
  });
});
