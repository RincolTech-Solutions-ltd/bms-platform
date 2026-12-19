// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockMe } from '../../../api/retail-mock';
import { StaffContext } from '../context';
import { chooseCategory } from '../../../test-utils/category-picker';

// Issue #1286: the other names of an item are typed in one box with commas between them and sent as a list. Fabricated items.

vi.setConfig({ testTimeout: 20000 });

const similarProducts = vi.fn();
const createProduct = vi.fn();

// The item form links to its help (issue #630); these tests draw it without a router.
vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, Link: ({ children, to, className }: { children: unknown; to: string; className?: string }) => <a href={to} className={className}>{children as never}</a> };
});

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail,
      listCategories: () => Promise.resolve([{ id: 'c1', name: 'Fittings', active: true, product_count: 1, version: 1 }]),
      listUnits: () => Promise.resolve([{ id: 'u1', name: 'piece', active: true, product_count: 1, version: 1 }]),
      similarProducts: (...a: unknown[]) => similarProducts(...a),
      createProduct: (...a: unknown[]) => createProduct(...a),
    },
  };
});

const { ProductForm, namesOf } = await import('./catalogue-products');

afterEach(() => {
  cleanup();
  similarProducts.mockReset();
  createProduct.mockReset();
});

const admin = mockMe('admin');
const branch = admin.branches?.[0]?.id ?? '';

function screenOf(me: ReturnType<typeof mockMe>, node: ReactElement) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch }}>{node}</StaffContext.Provider>
    </QueryClientProvider>,
  );
}

async function fillIn(description: string) {
  fireEvent.change(screen.getByLabelText(/^Description/), { target: { value: description } });
  await screen.findByRole('option', { name: 'piece' });
  await chooseCategory(screen.getByLabelText(/^Category/), 'Fittings');
  fireEvent.change(screen.getByLabelText(/^Single unit/), { target: { value: 'u1' } });
  fireEvent.change(screen.getByLabelText(/Selling price/), { target: { value: '12000' } });
  // Issue #1161 (ADR-174): a new item is added with its buying price.
  if (document.getElementById('item-cost')) fireEvent.change(document.getElementById('item-cost') as HTMLInputElement, { target: { value: '1000' } });
}

const addButton = () => screen.getByRole('button', { name: /^Add item/ }) as HTMLButtonElement;

describe('other names', () => {
  it('splits the box into names, drops blanks and repeats', () => {
    expect(namesOf(' Test Kifuba, test kifuba ;Test Gogo / ,')).toEqual(['Test Kifuba', 'Test Gogo']);
  });

  it('drops the repeats the server drops: another accent, and the item itself', () => {
    expect(namesOf('Test Gögo, test gogo, TEST  CHAIN cover', 'Test Chain Cover')).toEqual(['Test Gögo']);
  });

  // Review of #1288: a size or colour takes its name from its item, so the box is not offered where a save would drop it.
  it('offers no other names on one size of an item', () => {
    const size = { id: 's1', code: 'ROMP-S', description: 'Test Romper (S)', category: 'Fittings', category_id: 'c1', unit: 'piece', unit_id: 'u1', active: true, version: 1, variant: { family_id: 'f9', family_name: 'Test Romper', size: 'S', position: 0 } };
    screenOf(admin, <ProductForm product={size as never} onSaved={() => undefined} onCancel={() => undefined} />);
    expect(screen.getByLabelText('Size')).toBeTruthy();
    expect(screen.queryByLabelText(/^Also called/)).toBeNull();
  });

  it('refuses a name over 120 letters before anything is sent', async () => {
    screenOf(admin, <ProductForm onSaved={() => undefined} onCancel={() => undefined} />);
    fireEvent.change(screen.getByLabelText(/^Also called/), { target: { value: 'a'.repeat(121) } });
    fireEvent.blur(screen.getByLabelText(/^Also called/));
    expect(await screen.findByText(/Use at most 120 letters/)).toBeTruthy();
  });

  it('sends the typed names with a new item', async () => {
    similarProducts.mockResolvedValue({ exact: [], similar: [] });
    createProduct.mockResolvedValue({ id: 'p9', code: 'FIT-0009', description: 'Test Chain Cover', version: 1 });
    screenOf(admin, <ProductForm onSaved={() => undefined} onCancel={() => undefined} />);
    await fillIn('Test Chain Cover');
    fireEvent.change(screen.getByLabelText(/^Also called/), { target: { value: 'Test Kifuba, Test Gogo' } });
    fireEvent.click(addButton());
    await waitFor(() => expect(createProduct).toHaveBeenCalledTimes(1));
    expect(createProduct.mock.calls[0]?.[0]).toMatchObject({ also_called: ['Test Kifuba', 'Test Gogo'] });
  });

  it('refuses more than five names before anything is sent', async () => {
    similarProducts.mockResolvedValue({ exact: [], similar: [] });
    screenOf(admin, <ProductForm onSaved={() => undefined} onCancel={() => undefined} />);
    await fillIn('Test Chain Cover');
    fireEvent.change(screen.getByLabelText(/^Also called/), { target: { value: 'a1, a2, a3, a4, a5, a6' } });
    fireEvent.blur(screen.getByLabelText(/^Also called/));
    expect(await screen.findByText(/At most 5 other names/)).toBeTruthy();
    fireEvent.click(addButton());
    await new Promise((r) => setTimeout(r, 50));
    expect(createProduct).not.toHaveBeenCalled();
  });
});
