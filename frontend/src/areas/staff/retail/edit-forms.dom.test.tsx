// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { says } from '../../../components/amounts-test-kit';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockMe } from '../../../api/retail-mock';
import { chooseCategory } from '../../../test-utils/category-picker';
import { StaffContext } from '../context';

// Issue #1436: a form that is open while a colleague changes the same record never undoes what the colleague saved. The stand-in server
// keeps one record with its version and refuses a save over an older one, as the real one does; the app reads the record again by
// itself while the form is open, as when the person comes back to it. Every name, number and price is invented.

vi.setConfig({ testTimeout: 20000 });

type Row = Record<string, unknown> & { version: number };
let kept: Row;
let sent: { version: number; body: Record<string, unknown> }[] = [];
const { RetailError } = await vi.importActual<typeof import('../../../api/retail')>('../../../api/retail');
const refusal = () => new RetailError('This was changed by someone else a moment ago.', 409, 'version_conflict');
const save = async (_id: string, version: number, body: Record<string, unknown>) => {
  sent.push({ version, body });
  if (version !== kept.version) throw refusal();
  const { details, ...rest } = body;
  kept = { ...kept, ...rest, ...(details ? { details: { ...(kept.details as object), ...(details as object) } } : {}), version: kept.version + 1 };
  return { ...kept };
};
let slowRead: () => Promise<void> = async () => undefined;
const read = async () => {
  await slowRead();
  return { ...kept };
};

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a>, useRouter: () => null };
});

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail,
      getSupplier: () => read(), updateSupplier: (...a: Parameters<typeof save>) => save(...a), listSupplierTypes: async () => [], listSupplierDeliveries: async () => ({ items: [] }),
      getProduct: () => read(), updateProduct: (...a: Parameters<typeof save>) => save(...a), editPrices: (...a: Parameters<typeof save>) => save(...a), priceHistory: async () => [],
      getFamily: () => read(), updateFamily: (...a: Parameters<typeof save>) => save(...a),
      similarProducts: async () => ({ exact: [], similar: [] }),
      listCategories: async () => [{ id: 'c1', name: 'Fittings', active: true, version: 1 }, { id: 'c2', name: 'Paint', active: true, version: 1 }],
      listUnits: async () => [{ id: 'u1', name: 'piece', active: true, version: 1 }],
    },
  };
});

const { SupplierPage } = await import('./suppliers');
const { Editing } = await import('./catalogue-products');
const { FamilyScreen } = await import('./catalogue-family');

const admin = mockMe('admin');
let client: QueryClient;
function shell(ui: ReactElement) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me: admin, branch: admin.branches?.[0]?.id ?? '' } as never}>{ui}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}
/** A colleague saves, and the app reads the record again under the open form. */
async function colleague(change: Record<string, unknown>) {
  kept = { ...kept, ...change, version: kept.version + 1 };
  await act(async () => {
    await client.refetchQueries({ queryKey: ['retail'] });
    await new Promise((done) => setTimeout(done, 20)); // the screen draws it
  });
}
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const REFUSED = /while this form was open, so nothing was saved/;

beforeEach(() => {
  sent = [];
  slowRead = async () => undefined;
});
afterEach(cleanup);

describe('a supplier', () => {
  beforeEach(async () => {
    kept = { id: 's1', name: 'Test Supplier 01', contact: '+256700000101', active: true, version: 3, details: { bank_account: '0000111122', email: 'orders@supplier-test.example' } };
    shell(<SupplierPage supplierId="s1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Test Supplier 01' }));
  });

  it('a colleague\'s new bank account number stands when only the phone is changed here', async () => {
    type(/^Phone or other contact/, '+256700000199');
    await colleague({ details: { bank_account: '0000999988', email: 'orders@supplier-test.example' } });
    press(/^Save$/);
    await waitFor(() => expect(sent.length).toBeGreaterThan(0));
    await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
    expect((kept.details as { bank_account: string }).bank_account).toBe('0000999988');
    expect(kept.contact).toBe('+256700000101');
    // The form starts again from what the colleague saved, and says what was typed here.
    expect(await screen.findByText(REFUSED)).toBeTruthy();
    expect(screen.getByText(/You had chosen: phone or other contact \+256700000199\./)).toBeTruthy();
    expect((screen.getByLabelText(/^Bank account number/) as HTMLInputElement).value).toBe('0000999988');
    type(/^Phone or other contact/, '+256700000199');
    press(/^Save$/);
    await waitFor(() => expect(kept.contact).toBe('+256700000199'));
    expect((kept.details as { bank_account: string }).bank_account).toBe('0000999988');
    await waitFor(() => expect(screen.queryByText(REFUSED)).toBeNull());
  });
});

describe('after a refusal (review of #1424)', () => {
  const refused = async () => {
    kept = { id: 's1', name: 'Test Supplier 01', contact: '+256700000101', active: true, version: 3, details: { bank_account: '0000111122' } };
    shell(<SupplierPage supplierId="s1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Test Supplier 01' }));
    type(/^Phone or other contact/, '+256700000199');
    await colleague({ details: { bank_account: '0000999988' } });
  };

  it('Save tapped straight away says that nothing is saved and keeps the form; Cancel closes it', async () => {
    await refused();
    press(/^Save$/);
    await screen.findByText(REFUSED);
    press(/^Save$/);
    expect(await screen.findByText('Nothing is saved yet.')).toBeTruthy();
    expect(screen.getByRole('form', { name: 'Save' })).toBeTruthy();
    expect(sent).toHaveLength(1);
    press(/^Cancel$/);
    expect(screen.queryByRole('form', { name: 'Save' })).toBeNull();
  });

  it('Cancel tapped while the newest details are being read: the form stays closed and nothing is sent again', async () => {
    await refused();
    let answer: () => void = () => undefined;
    const wait = new Promise<void>((done) => (answer = done));
    slowRead = () => wait;
    press(/^Save$/);
    await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
    press(/^Cancel$/);
    answer();
    await act(async () => void (await new Promise((done) => setTimeout(done, 30))));
    expect(screen.queryByRole('form', { name: 'Save' })).toBeNull();
    expect(screen.queryByText(REFUSED)).toBeNull();
    expect(sent).toHaveLength(1);
  });
});

describe('an item', () => {
  const ITEM = { id: 'p1', code: 'FIT-0001', description: 'Test bulb', category_id: 'c1', category: 'Fittings', unit_id: 'u1', unit: 'piece', sell_minor: 5000, cost_minor: 3000, also_called: ['glow'], active: true, version: 4 };
  const open = async (mode: 'edit' | 'price') => {
    kept = { ...ITEM };
    shell(<Editing id="p1" mode={mode} onSaved={() => undefined} onCancel={() => undefined} onOpen={() => undefined} />);
    await screen.findByRole('button', { name: mode === 'edit' ? /^Save changes/ : /^Save the new price/ });
    if (mode === 'edit') await screen.findByRole('option', { name: 'piece' });
  };

  it('a colleague\'s new category stands when only the name is changed here', async () => {
    await open('edit');
    type(/^Description/, 'Test bulb 9W');
    await colleague({ category_id: 'c2', category: 'Paint' });
    press(/^Save changes/);
    await waitFor(() => expect(sent.length).toBeGreaterThan(0));
    await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
    expect(kept.category_id).toBe('c2');
    expect(await screen.findByText(REFUSED)).toBeTruthy();
    expect(screen.getByText(/You had chosen: name Test bulb 9W\./)).toBeTruthy();
    type(/^Description/, 'Test bulb 9W');
    press(/^Save changes/);
    await waitFor(() => expect(kept.description).toBe('Test bulb 9W'));
    expect(kept.category_id).toBe('c2');
  });

  it('only what was changed is sent', async () => {
    await open('edit');
    await chooseCategory(screen.getByLabelText(/^Category/), 'Paint');
    press(/^Save changes/);
    await waitFor(() => expect(kept.category_id).toBe('c2'));
    expect(sent).toEqual([{ version: 4, body: { category_id: 'c2' } }]);
  });

  it('a change that is not in the form, a photo or a delivery, does not stop the save', async () => {
    await open('edit');
    type(/^Description/, 'Test bulb 9W');
    await colleague({ photo_id: 'd9', cost_minor: 3100 });
    press(/^Save changes/);
    await waitFor(() => expect(kept.description).toBe('Test bulb 9W'));
    expect(kept.cost_minor).toBe(3100);
    expect(screen.queryByText(REFUSED)).toBeNull();
  });

  it('a colleague\'s new buying price stands when only the selling price is changed here', async () => {
    await open('price');
    type(/^New selling price/, '5500');
    type(/^Why is the price changing/, 'Test reason');
    await colleague({ cost_minor: 4200 });
    press(/^Save the new price/);
    await waitFor(() => expect(sent.length).toBeGreaterThan(0));
    await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
    expect(kept.cost_minor).toBe(4200);
    expect(await screen.findByText(REFUSED)).toBeTruthy();
    expect(screen.getByText(says(/You had chosen: selling price UGX 5,500\./))).toBeTruthy();
    type(/^New selling price/, '5500');
    type(/^Why is the price changing/, 'Test reason');
    press(/^Save the new price/);
    await waitFor(() => expect(kept.sell_minor).toBe(5500));
    expect(kept.cost_minor).toBe(4200);
  });
});

describe('Cancel tapped while the newest details are being read (review of #1441)', () => {
  it.each(['edit', 'price'] as const)('the %s form: what was cancelled is never saved', async (mode) => {
    kept = { id: 'p1', code: 'FIT-0001', description: 'Test bulb', category_id: 'c1', category: 'Fittings', unit_id: 'u1', unit: 'piece', sell_minor: 5000, cost_minor: 3000, active: true, version: 4 };
    const said = vi.fn();
    function Page() {
      const [open, setOpen] = useState(true);
      return open ? <Editing id="p1" mode={mode} onSaved={said} onCancel={() => setOpen(false)} onOpen={() => undefined} /> : <p>The list</p>;
    }
    shell(<Page />);
    await screen.findByRole('button', { name: mode === 'edit' ? /^Save changes/ : /^Save the new price/ });
    if (mode === 'edit') type(/^Description/, 'Test bulb 9W');
    else {
      type(/^New selling price/, '5500');
      type(/^Why is the price changing/, 'Test reason');
    }
    // Only a photo moved: without Cancel the save would go once more by itself.
    kept = { ...kept, photo_id: 'd9', version: 5 };
    let answer: () => void = () => undefined;
    const wait = new Promise<void>((done) => (answer = done));
    slowRead = () => wait;
    press(mode === 'edit' ? /^Save changes/ : /^Save the new price/);
    await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
    expect(sent).toHaveLength(1);
    press(/^Cancel$/);
    expect(screen.getByText('The list')).toBeTruthy();
    answer();
    await act(async () => void (await new Promise((done) => setTimeout(done, 30))));
    expect(sent).toHaveLength(1);
    expect(said).not.toHaveBeenCalled();
    expect(kept).toMatchObject({ description: 'Test bulb', sell_minor: 5000 });
  });
});

describe('an item with sizes', () => {
  it('a colleague\'s new category stands when only the name is changed here', async () => {
    kept = { id: 'f1', name: 'Test shirt', category_id: 'c1', category: 'Fittings', unit: 'piece', variants: [], version: 2 };
    shell(<FamilyScreen familyId="f1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Change the name or category' }));
    type(/^Name/, 'Test polo shirt');
    await colleague({ category_id: 'c2', category: 'Paint' });
    press(/^Save$/);
    await waitFor(() => expect(sent.length).toBeGreaterThan(0));
    await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
    expect(kept.category_id).toBe('c2');
    expect(await screen.findByText(REFUSED)).toBeTruthy();
    type(/^Name/, 'Test polo shirt');
    press(/^Save$/);
    await waitFor(() => expect(kept.name).toBe('Test polo shirt'));
    expect(kept.category_id).toBe('c2');
  });
});
