// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Issue #1433: Load the page again did nothing with no network, although the phone may hold another build whole. An old page kept open over
// later updates can ask for a screen file that is gone; the worker in charge then opens every screen of its own build. Builds are invented.

const PAGE = '0000000000000001';
const SAVED = '0000000000000002';
const REAL_LOCATION = Object.getOwnPropertyDescriptor(window, 'location')!;
const reload = vi.fn();

function phoneHolds(build: string, marked = build) {
  const files: Record<string, unknown> = {
    '/__bms-offline-active': { build }, '/__bms-offline-ready': { build: marked }, '/index.html': {}, '/offline-files.json': { build, shell: [], required: [] },
  };
  const match = async (path: string) => (path in files ? new Response(JSON.stringify(files[path])) : undefined);
  vi.stubGlobal('caches', { match, has: async () => true, open: async () => ({ match }) });
}

beforeEach(() => {
  vi.resetModules();
  reload.mockReset();
  sessionStorage.clear();
  document.head.innerHTML = `<meta name="bms-build" content="${PAGE}">`;
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } });
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
  Object.defineProperty(window.navigator, 'serviceWorker', { configurable: true, value: { controller: {} } });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Object.defineProperty(window, 'location', REAL_LOCATION);
  Reflect.deleteProperty(window.navigator, 'onLine');
  Reflect.deleteProperty(window.navigator, 'serviceWorker');
});

/** The file is gone since a newer version came (issue #1670). */
const gone = async () => new (await import('./screen-files')).ScreenFileLost(true, null, async () => undefined);
/** The three places the button is: a file that never came, one that failed, and the notice while a cart is in progress. */
async function show(where: string) {
  const { ScreenNotSaved, RouteError } = await import('./stale-app');
  const { AutoUpdateLayer, reportPreloadError } = await import('./auto-update');
  if (where === 'never came') render(<ScreenNotSaved />);
  if (where === 'failed') render(<RouteError {...({ error: await gone() } as unknown as Parameters<typeof RouteError>[0])} />);
  if (where === 'with a cart') {
    const { setUnsavedWork } = await import('./unsaved-work');
    setUnsavedWork('cart', true);
    render(<AutoUpdateLayer />);
    act(() => reportPreloadError());
  }
  fireEvent.click(screen.getByRole('button', { name: 'Load the page again' }));
  await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
}
const PLACES = ['never came', 'failed', 'with a cart'];

it.each(PLACES)('a file that %s: offline, the build saved whole on the phone opens', async (where) => {
  phoneHolds(SAVED);
  await show(where);
  // With a cart the first tap says what the page load can cost (issue #1695); the next one, a second later, opens it.
  if (where === 'with a cart') {
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByText('The app must load again to open this page. Anything you have not saved may be lost.')).toBeTruthy();
    await act(async () => void (await new Promise((done) => setTimeout(done, 1_050))));
    fireEvent.click(screen.getByRole('button', { name: 'Load the page again' }));
    await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
  }
  expect(reload).toHaveBeenCalledTimes(1);
});

it.each(PLACES)('a file that %s: nothing reloads when the phone holds this very build, one half saved, or no worker', async (where) => {
  for (const none of [() => phoneHolds(PAGE), () => phoneHolds(SAVED, PAGE), () => void Reflect.deleteProperty(window.navigator, 'serviceWorker')]) {
    none();
    await show(where);
    expect(reload).not.toHaveBeenCalled();
    if (where === 'with a cart') expect(screen.getByText('You are offline. Try again when you are back online.')).toBeTruthy();
    cleanup();
  }
});

it('the notice\'s button says it is working while the saved files are looked at', async () => {
  phoneHolds(SAVED);
  let found: () => void = () => undefined;
  const real = caches.match.bind(caches);
  vi.stubGlobal('caches', { ...caches, match: async (path: string) => { await new Promise<void>((done) => (found = done)); return real(path); } });
  await show('with a cart');
  expect(screen.getByRole('button', { name: /Load the page again/ }).getAttribute('aria-busy')).toBe('true');
  expect(reload).not.toHaveBeenCalled();
  found();
});

it('nothing opens the saved build by itself: the network coming back while the app still counts as offline changes nothing', async () => {
  phoneHolds(SAVED);
  const { RouteError } = await import('./stale-app');
  render(<RouteError {...({ error: await gone() } as unknown as Parameters<typeof RouteError>[0])} />);
  await act(async () => {
    window.dispatchEvent(new Event('online'));
    await new Promise((done) => setTimeout(done, 20));
  });
  expect(reload).not.toHaveBeenCalled();
});

it('Try again with no internet, something unsaved and another build saved whole: the offline words at every tap, and nothing loads', async () => {
  phoneHolds(SAVED);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const { RouteError } = await import('./stale-app');
  const { setUnsavedWork } = await import('./unsaved-work');
  setUnsavedWork('cart', true);
  render(<RouteError {...({ error: new TypeError('Importing a module script failed.') } as unknown as Parameters<typeof RouteError>[0])} />);
  for (let i = 0; i < 2; i++) {
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await act(async () => void (await new Promise((done) => setTimeout(done, 1_050))));
    expect(screen.getByRole('alert').textContent).toContain('No internet, and this screen is not saved on this phone yet.');
  }
  expect(reload).not.toHaveBeenCalled();
  setUnsavedWork('cart', false);
});
