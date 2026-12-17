// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemPhotoList } from '../../../api/retail';

// Item photos like a marketplace listing (issue #1196, ADR-184, FR-RET-129): the list of an item's photos (add, make main, move,
// take off, the limit), a photo per colour, the full-screen viewer (swipe, the arrows, zoom, one tap to close) and the colour
// switch of the item's page. Every item and photo is made up; the images are drawn in code.

const listPhotos = vi.fn();
const addPhoto = vi.fn();
const removePhoto = vi.fn();
const reorderPhotos = vi.fn();
const setMainPhoto = vi.fn();

vi.mock('../../../api/retail', async (original) => {
  const real = await original<typeof import('../../../api/retail')>();
  return {
    ...real,
    retail: {
      ...real.retail,
      listPhotos: (...a: unknown[]) => listPhotos(...a),
      addPhoto: (...a: unknown[]) => addPhoto(...a),
      removePhoto: (...a: unknown[]) => removePhoto(...a),
      reorderPhotos: (...a: unknown[]) => reorderPhotos(...a),
      setMainPhoto: (...a: unknown[]) => setMainPhoto(...a),
      photo: (id: string, _signal?: AbortSignal, small?: boolean) => Promise.resolve(new Blob([`${id}:${small ? 's' : 'f'}`], { type: 'image/png' })),
    },
  };
});

const { PhotoGallery, PhotoViewer, ItemPhotoHero, colourPhoto, groupOf, moved } = await import('./item-gallery');
const { fitWithin, shrinkPhoto } = await import('./photo-shrink');

const three: ItemPhotoList = {
  limit: 8,
  photos: [
    { photo_id: 'd1', main: true },
    { photo_id: 'd2', main: false },
    { photo_id: 'd3', colour: 'Red', main: false },
  ],
};

/** A real little PNG made here, so nothing is read from disk. */
function picture(name = 'sheet.png'): File {
  const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
  return new File([bytes], name, { type: 'image/png' });
}

let n = 0;
beforeEach(() => {
  n = 0;
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => `blob:${(n += 1)}-${b.size}`, revokeObjectURL: () => undefined }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  for (const f of [listPhotos, addPhoto, removePhoto, reorderPhotos, setMainPhoto]) f.mockReset();
});

function open(node: JSX.Element) {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
}

describe('the rules of a photo list', () => {
  it('shows a colour its own first photo, else the main photo', () => {
    expect(colourPhoto(three.photos ?? [], 'red')).toBe('d3');
    expect(colourPhoto(three.photos ?? [], 'Blue')).toBe('d1');
    expect(colourPhoto(three.photos ?? [], null)).toBe('d1');
    expect(colourPhoto([], 'Red')).toBeUndefined();
  });

  it('moves a photo one step within its own group, past the photos of another colour', () => {
    const list = [{ photo_id: 'a' }, { photo_id: 'r1', colour: 'Red' }, { photo_id: 'b' }, { photo_id: 'r2', colour: 'Red' }];
    expect(moved(list, 'b', -1)).toEqual(['b', 'r1', 'a', 'r2']);
    expect(moved(list, 'r1', 1)).toEqual(['a', 'r2', 'b', 'r1']);
    // At the edge of its group nothing moves.
    expect(moved(list, 'a', -1)).toEqual(['a', 'r1', 'b', 'r2']);
    expect(moved(list, 'r2', 1)).toEqual(['a', 'r1', 'b', 'r2']);
  });

  it('puts a photo in its colour whatever the case, and one of a colour no size has in the whole item', () => {
    expect(groupOf({ photo_id: 'a', colour: 'red' }, ['Red', 'Blue'])).toBe('Red');
    expect(groupOf({ photo_id: 'b', colour: 'Crimson' }, ['Red', 'Blue'])).toBeNull();
    expect(groupOf({ photo_id: 'c' }, ['Red'])).toBeNull();
    // Moving within the whole item passes the Red photo and lands next to the lost colour's photo.
    const list = [{ photo_id: 'a' }, { photo_id: 'r', colour: 'RED' }, { photo_id: 'x', colour: 'Crimson' }];
    expect(moved(list, 'x', -1, ['Red'])).toEqual(['x', 'r', 'a']);
  });

  it('shrinks a picture to fit 1600 px on its long edge and leaves a small one alone', async () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(900, 3600)).toEqual({ width: 400, height: 1600 });
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
    // A phone that cannot draw it (no createImageBitmap here) sends the file as chosen.
    const file = picture();
    expect(await shrinkPhoto(file)).toBe(file);
  });
});

describe('the photos of an item', () => {
  it('marks the first Main, and Make main, Earlier, Later and Take off send the change', async () => {
    // The server's list: each change answers it and a read after it finds it.
    let current: ItemPhotoList = three;
    const answer = (next: ItemPhotoList) => () => { current = next; return Promise.resolve(next); };
    listPhotos.mockImplementation(() => Promise.resolve(current));
    setMainPhoto.mockImplementation(answer({ limit: 8, photos: [{ photo_id: 'd2', main: true }, { photo_id: 'd1', main: false }, { photo_id: 'd3', colour: 'Red', main: false }] }));
    open(<PhotoGallery owner="family" id="f1" label="Test Bed Sheet" colours={['Red', 'Blue']} canManage />);
    const items = await screen.findAllByTestId('photo-item');
    expect(items).toHaveLength(3);
    expect(within(items[0] as HTMLElement).getByText('Main')).toBeTruthy();
    expect(within(items[1] as HTMLElement).queryByText('Main')).toBeNull();
    // The Red photo stands in the group of Red.
    expect(within(screen.getByTestId('photo-group-Red')).getAllByTestId('photo-item')).toHaveLength(1);
    expect(screen.getByText('3 of 8 photos. The first is the main photo: it shows in the item list and on Sell.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Make photo 2 the main photo' }));
    await waitFor(() => expect(setMainPhoto).toHaveBeenCalledWith('family', 'f1', 'd2'));
    await waitFor(() => expect(within(screen.getAllByTestId('photo-item')[0] as HTMLElement).getByText('Main')).toBeTruthy());
    expect(screen.getAllByTestId('photo-item')[0]?.getAttribute('data-photo')).toBe('d2');

    reorderPhotos.mockImplementation(answer(three));
    fireEvent.click(screen.getByRole('button', { name: 'Move photo 2 earlier' }));
    await waitFor(() => expect(reorderPhotos).toHaveBeenCalledWith('family', 'f1', ['d1', 'd2', 'd3']));

    await waitFor(() => expect(screen.getAllByTestId('photo-item')[0]?.getAttribute('data-photo')).toBe('d1'));
    removePhoto.mockImplementation(answer({ limit: 8, photos: [{ photo_id: 'd1', main: true }, { photo_id: 'd3', colour: 'Red', main: false }] }));
    fireEvent.click(screen.getByRole('button', { name: 'Take photo 2 off' }));
    await waitFor(() => expect(removePhoto).toHaveBeenCalledWith('family', 'f1', 'd2'));
    await waitFor(() => expect(screen.getAllByTestId('photo-item')).toHaveLength(2));
  });

  it('adds a photo of the whole item, or of one colour, and refuses a file that is not a picture in words', async () => {
    listPhotos.mockResolvedValue({ limit: 8, photos: [] });
    addPhoto.mockResolvedValue({ limit: 8, photos: [{ photo_id: 'd9', colour: 'Red', main: true }] });
    const said = vi.fn();
    open(<PhotoGallery owner="family" id="f1" label="Test Bed Sheet" colours={['Red']} canManage onSaved={said} />);
    await screen.findByText('0 of 8 photos. The first is the main photo: it shows in the item list and on Sell.');
    fireEvent.change(screen.getByLabelText('Add a photo of Red'), { target: { files: [picture()] } });
    await waitFor(() => expect(addPhoto).toHaveBeenCalled());
    expect(addPhoto.mock.calls[0]?.slice(0, 2)).toEqual(['family', 'f1']);
    expect((addPhoto.mock.calls[0]?.[2] as File).name).toBe('sheet.png');
    expect(addPhoto.mock.calls[0]?.[3]).toBe('Red');
    await waitFor(() => expect(said).toHaveBeenCalledWith('Added a photo of Test Bed Sheet, Red.'));

    fireEvent.change(screen.getByLabelText('Add a photo'), { target: { files: [new File(['<svg/>'], 'x.svg', { type: 'image/svg+xml' })] } });
    expect(screen.getByRole('alert').textContent).toBe('Choose a photo: a PNG, JPEG or WebP picture.');
    expect(addPhoto).toHaveBeenCalledTimes(1);
  });

  it('shows a photo of a colour no size has any longer with the whole item, so it can be taken off', async () => {
    listPhotos.mockResolvedValue({ limit: 8, photos: [{ photo_id: 'd1', main: true }, { photo_id: 'd2', colour: 'Crimson', main: false }, { photo_id: 'd3', colour: 'red', main: false }] });
    open(<PhotoGallery owner="family" id="f1" label="Test Bed Sheet" colours={['Red']} canManage />);
    await screen.findAllByTestId('photo-item');
    expect(within(screen.getByTestId('photo-group-all')).getAllByTestId('photo-item').map((li) => li.getAttribute('data-photo'))).toEqual(['d1', 'd2']);
    expect(within(screen.getByTestId('photo-group-Red')).getAllByTestId('photo-item').map((li) => li.getAttribute('data-photo'))).toEqual(['d3']);
    expect(screen.getByRole('button', { name: 'Take photo 2, Crimson off' })).toBeTruthy();
  });

  it('stops adding at the limit and says why', async () => {
    listPhotos.mockResolvedValue({ limit: 8, photos: Array.from({ length: 8 }, (_, i) => ({ photo_id: `d${i}`, main: i === 0 })) });
    open(<PhotoGallery owner="product" id="p1" label="Test Pillow" canManage />);
    await screen.findByText('An item has at most 8 photos. Take one off to add another.');
    expect((screen.getByLabelText('Add a photo') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText('Take a picture') as HTMLInputElement).disabled).toBe(true);
  });

  it('only shows the photos to someone who may not change the items', async () => {
    listPhotos.mockResolvedValue(three);
    open(<PhotoGallery owner="product" id="p1" label="Test Pillow" canManage={false} />);
    await screen.findAllByTestId('photo-item');
    expect(screen.queryByLabelText('Add a photo')).toBeNull();
    expect(screen.queryByRole('button', { name: /Take photo/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open Test Pillow, photo 1 full screen' })).toBeTruthy();
  });
});

describe('the full-screen viewer', () => {
  const shown = [{ id: 'd1', label: 'Test Pillow' }, { id: 'd2', label: 'Test Pillow' }, { id: 'd3', label: 'Test Pillow, Red' }];

  it('opens a tapped photo full screen, swipes and steps between photos, zooms and closes in one tap', async () => {
    listPhotos.mockResolvedValue(three);
    open(<PhotoGallery owner="product" id="p1" label="Test Pillow" canManage={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Test Pillow, photo 2 full screen' }));
    const viewer = await screen.findByTestId('photo-viewer');
    expect(within(viewer).getByText('2 of 3')).toBeTruthy();
    const image = await within(viewer).findByRole('img');
    expect(image.getAttribute('alt')).toBe('Photo 2 of Test Pillow');

    // A swipe to the left goes on to the next photo.
    const stage = within(viewer).getByTestId('photo-viewer-stage');
    fireEvent.pointerDown(stage, { pointerId: 1, clientX: 300, clientY: 200 });
    fireEvent.pointerMove(stage, { pointerId: 1, clientX: 150, clientY: 205 });
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 150, clientY: 205 });
    expect(within(viewer).getByText('3 of 3')).toBeTruthy();
    expect((within(viewer).getByRole('button', { name: 'Next photo' }) as HTMLButtonElement).disabled).toBe(true);
    // A short move is no swipe.
    fireEvent.pointerDown(stage, { pointerId: 2, clientX: 200, clientY: 200 });
    fireEvent.pointerUp(stage, { pointerId: 2, clientX: 220, clientY: 200 });
    expect(within(viewer).getByText('3 of 3')).toBeTruthy();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Previous photo' }));
    expect(within(viewer).getByText('2 of 3')).toBeTruthy();

    // A double tap zooms in and out again.
    fireEvent.doubleClick(stage);
    expect((await within(viewer).findByRole('img')).getAttribute('data-zoom')).toBe('2');
    fireEvent.doubleClick(stage);
    expect(within(viewer).getByRole('img').getAttribute('data-zoom')).toBe('1');

    fireEvent.click(within(viewer).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByTestId('photo-viewer')).toBeNull());
  });

  it('zooms with two fingers, between 1 and 4 times', async () => {
    const onClose = vi.fn();
    open(<PhotoViewer open photos={shown} start={0} onClose={onClose} />);
    const stage = await screen.findByTestId('photo-viewer-stage');
    await screen.findByRole('img');
    fireEvent.pointerDown(stage, { pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerDown(stage, { pointerId: 2, clientX: 200, clientY: 100 });
    fireEvent.pointerMove(stage, { pointerId: 2, clientX: 400, clientY: 100 });
    expect(screen.getByRole('img').getAttribute('data-zoom')).toBe('3');
    fireEvent.pointerMove(stage, { pointerId: 2, clientX: 2000, clientY: 100 });
    expect(screen.getByRole('img').getAttribute('data-zoom')).toBe('4');
    fireEvent.pointerUp(stage, { pointerId: 2, clientX: 2000, clientY: 100 });
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 100, clientY: 100 });
    // Zoomed in, a swipe pans the photo and never changes it.
    expect(screen.queryByText('2 of 3')).toBeNull();
    expect(screen.getByText('1 of 3')).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId('photo-viewer'), { key: 'ArrowRight' });
    expect(screen.getByText('2 of 3')).toBeTruthy();
    expect(screen.getByRole('img').getAttribute('data-zoom')).toBe('1');
    fireEvent.keyDown(screen.getByTestId('photo-viewer'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});

describe('the colour switch on the item page', () => {
  it('shows the chosen colour its own photo, else the main photo, and opens it full screen', async () => {
    listPhotos.mockResolvedValue(three);
    open(<ItemPhotoHero owner="family" id="f1" label="Test Bed Sheet" colours={['Red', 'Blue']} />);
    const hero = await screen.findByTestId('photo-hero');
    await waitFor(() => expect(hero.querySelector('img')?.getAttribute('data-photo')).toBe('d1'));
    fireEvent.click(within(hero).getByRole('button', { name: 'Red' }));
    expect(within(hero).getByRole('button', { name: 'Red' }).getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(hero.querySelector('img')?.getAttribute('data-photo')).toBe('d3'));
    fireEvent.click(within(hero).getByRole('button', { name: 'Blue' }));
    await waitFor(() => expect(hero.querySelector('img')?.getAttribute('data-photo')).toBe('d1'));
    fireEvent.click(within(hero).getByRole('button', { name: 'Red' }));
    fireEvent.click(within(hero).getByRole('button', { name: 'Open the photo of Test Bed Sheet, Red full screen' }));
    const viewer = await screen.findByTestId('photo-viewer');
    expect(within(viewer).getByText('3 of 3')).toBeTruthy();
  });

  it('draws nothing for an item without photos', async () => {
    listPhotos.mockResolvedValue({ limit: 8, photos: [] });
    open(<ItemPhotoHero owner="product" id="p1" label="Test Pillow" />);
    await waitFor(() => expect(listPhotos).toHaveBeenCalled());
    expect(screen.queryByTestId('photo-hero')).toBeNull();
  });
});
