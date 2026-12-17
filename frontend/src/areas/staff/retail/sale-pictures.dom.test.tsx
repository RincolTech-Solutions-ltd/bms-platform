// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '../../../api/retail';

// Sell by picture (issue #1196, ADR-184 decision 7, FR-RET-129): the grid of item photo cards with name and price, an item with
// sizes and colours as one card that asks for the size and colour as chips (each colour with its photo, the photo on top
// following the colour), cards drawn 24 at a time, and Search or Pictures remembered on the phone. Every item is made up.

const listAllProducts = vi.fn();
const photo = vi.fn((id: string) => Promise.resolve(new Blob([id], { type: 'image/png' })));

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail,
      listAllProducts: (...a: unknown[]) => listAllProducts(...a),
      photo: (id: string) => photo(id),
    },
  };
});

const { PictureGrid, PickViewSwitch, cardsOf, optionsOf, variantFor, rememberedView, usePickView, PICK_VIEW_KEY, CARDS_AT_ONCE } = await import('./sale-pictures');

const variant = (id: string, size: string, colour: string, position: number, sell = 25_000, photos: Partial<Product> = {}): Product => ({
  id, code: `TBS-${size}-${colour}`, description: `Test Bed Sheet (${size}, ${colour})`, sell_minor: sell, active: true, qty: '5.000',
  variant: { family_id: 'f1', family_name: 'Test Bed Sheet', size, colour, position }, ...photos,
});
const sheets: Product[] = [
  variant('v1', 'Single', 'Red', 0, 25_000, { item_photo_id: 'red-photo' }),
  variant('v2', 'Single', 'Blue', 1, 25_000, { item_photo_id: 'main-photo' }),
  variant('v3', 'Double', 'Red', 2, 30_000, { item_photo_id: 'red-photo' }),
];
const pillow: Product = { id: 'p1', code: 'TP-1', description: 'Test Pillow', sell_minor: 12_000, active: true, qty: '3.000', photo_id: 'pillow-photo' };
const towel: Product = { id: 'p2', code: 'TT-1', description: 'Test Towel', sell_minor: 8_000, active: false, qty: '1.000' };

beforeEach(() => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:fake', revokeObjectURL: () => undefined }));
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  listAllProducts.mockReset();
  photo.mockClear();
  window.history.replaceState(null, '', '/');
});

function open(node: JSX.Element) {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
}

describe('the cards', () => {
  it('makes one card per item and one per item with sizes and colours, priced from its lowest price, A to Z, on sale only', () => {
    const cards = cardsOf([pillow, ...sheets, towel]);
    expect(cards.map((c) => c.name)).toEqual(['Test Bed Sheet', 'Test Pillow']);
    expect(cards[0]).toMatchObject({ key: 'family:f1', priceMinor: 25_000, from: true, photoId: 'red-photo' });
    expect(cards[0]?.items.map((p) => p.id)).toEqual(['v1', 'v2', 'v3']);
    expect(cards[1]).toMatchObject({ key: 'p1', priceMinor: 12_000, from: false, photoId: 'pillow-photo' });
  });

  it('knows the sizes and colours in the item order and finds the one chosen', () => {
    expect(optionsOf(sheets)).toEqual({ sizes: ['Single', 'Double'], colours: ['Red', 'Blue'] });
    expect(variantFor(sheets, 'Double', 'Red')?.id).toBe('v3');
    expect(variantFor(sheets, 'Double', 'Blue')).toBeUndefined();
  });
});

describe('Sell by picture', () => {
  it('adds an item at one tap, and asks the size and colour of a bed sheet with chips that show each colour', async () => {
    listAllProducts.mockResolvedValue([pillow, ...sheets]);
    const onAdd = vi.fn();
    open(<PictureGrid branchId="b1" onAdd={onAdd} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test Pillow, UGX 12,000' }));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd.mock.calls[0]?.[0]).toMatchObject({ id: 'p1' });
    expect(listAllProducts).toHaveBeenCalledWith(expect.objectContaining({ branchId: 'b1' }));

    fireEvent.click(screen.getByRole('button', { name: 'Test Bed Sheet, from UGX 25,000, choose size and colour' }));
    const chooser = await screen.findByTestId('variant-chooser');
    const colours = within(chooser).getByRole('group', { name: 'Colour' });
    const sizes = within(chooser).getByRole('group', { name: 'Size' });
    // Each colour chip carries that colour's photo.
    await waitFor(() => expect(photo).toHaveBeenCalledWith('main-photo'));
    expect(photo).toHaveBeenCalledWith('red-photo');
    expect(within(colours).getAllByRole('button').map((b) => b.textContent)).toEqual(['Red', 'Blue']);

    // Add before a choice says what is missing and adds nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(within(chooser).getByRole('alert').textContent).toBe('Choose a size and a colour first.');
    expect(onAdd).toHaveBeenCalledTimes(1);

    // Blue comes in Single only: Double is not offered with it.
    fireEvent.click(within(colours).getByRole('button', { name: 'Blue' }));
    await waitFor(() => expect(chooser.querySelector('.pic-choose-photo img')?.getAttribute('data-photo')).toBe('main-photo'));
    expect((within(sizes).getByRole('button', { name: 'Double' }) as HTMLButtonElement).disabled).toBe(true);
    // Red shows the red photo on top.
    fireEvent.click(within(colours).getByRole('button', { name: 'Red' }));
    await waitFor(() => expect(chooser.querySelector('.pic-choose-photo img')?.getAttribute('data-photo')).toBe('red-photo'));
    fireEvent.click(within(sizes).getByRole('button', { name: 'Double' }));
    expect(within(chooser).getByText('UGX 30,000')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add Test Bed Sheet (Double, Red)' }));
    expect(onAdd).toHaveBeenCalledTimes(2);
    expect(onAdd.mock.calls[1]?.[0]).toMatchObject({ id: 'v3' });
    await waitFor(() => expect(screen.queryByTestId('variant-chooser')).toBeNull());
  });

  it('draws 24 cards at a time and asks for no photo before its card is near the screen', async () => {
    const many: Product[] = Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, code: `M-${i}`, description: `Test Item ${String(i).padStart(2, '0')}`, sell_minor: 1_000, active: true, photo_id: `ph${i}` }));
    listAllProducts.mockResolvedValue(many);
    const watched: Element[] = [];
    class Watch {
      observe = (el: Element) => watched.push(el);
      disconnect = () => undefined;
    }
    vi.stubGlobal('IntersectionObserver', Watch);
    open(<PictureGrid branchId="b1" onAdd={() => undefined} />);
    await screen.findByRole('button', { name: 'Test Item 00, UGX 1,000' });
    expect(screen.getAllByRole('listitem')).toHaveLength(CARDS_AT_ONCE);
    expect(watched).toHaveLength(CARDS_AT_ONCE);
    expect(photo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Show more (6 more)' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(30);
    expect(screen.queryByRole('button', { name: /Show more/ })).toBeNull();
  });

  it('says so when the shop has nothing on sale', async () => {
    listAllProducts.mockResolvedValue([towel]);
    open(<PictureGrid branchId="b1" onAdd={() => undefined} />);
    expect(await screen.findByText('No items on sale here yet.')).toBeTruthy();
  });
});

describe('Search or Pictures', () => {
  function Switch() {
    const [view, setView] = usePickView();
    return (
      <>
        <PickViewSwitch view={view} onChange={setView} />
        <p data-testid="view">{view}</p>
      </>
    );
  }

  it('starts on Search, remembers Pictures on the phone, and puts the choice in the address', async () => {
    expect(rememberedView()).toBe('search');
    open(<Switch />);
    expect(screen.getByTestId('view').textContent).toBe('search');
    fireEvent.click(screen.getByRole('radio', { name: 'Pictures' }));
    expect(screen.getByTestId('view').textContent).toBe('pictures');
    expect(localStorage.getItem(PICK_VIEW_KEY)).toBe('pictures');
    expect(new URLSearchParams(window.location.search).get('pick')).toBe('pictures');
    cleanup();
    window.history.replaceState(null, '', '/');
    // The next visit on this phone opens on Pictures.
    open(<Switch />);
    expect(screen.getByTestId('view').textContent).toBe('pictures');
  });

  it('keeps Search when the phone holds a value it does not know', () => {
    localStorage.setItem(PICK_VIEW_KEY, 'grid');
    expect(rememberedView()).toBe('search');
  });
});
