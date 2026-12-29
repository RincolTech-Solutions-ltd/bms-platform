// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Issue #1695: every button that loads the page says first that unsaved work may be lost. Issue #1696: a tap asks the server before it believes a
// phone that says it is offline. The builds are invented.

const OWN = '00000000000000a1';
const NEXT = '00000000000000b2';
const UNSAVED = 'The app must load again to open this page. Anything you have not saved may be lost.Load the page again';
const REAL_LOCATION = Object.getOwnPropertyDescriptor(window, 'location')!;
const reload = vi.fn();
let server: Record<string, () => Response | Promise<Response>>;

const phoneSaysOffline = () => Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  reload.mockReset();
  sessionStorage.clear();
  document.head.innerHTML = `<meta name="bms-build" content="${OWN}">`;
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  server = { '/app-build.json': () => Response.json({ build: OWN }), '/healthz': () => new Response('{}') };
  vi.stubGlobal('fetch', async (path: string) => {
    const answer = server[path];
    if (!answer) throw new TypeError('Load failed');
    return answer();
  });
});

afterEach(async () => {
  cleanup();
  (await import('./unsaved-work')).setUnsavedWork('cart', false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  Object.defineProperty(window, 'location', REAL_LOCATION);
  Reflect.deleteProperty(window.navigator, 'onLine');
  Reflect.deleteProperty(window.navigator, 'serviceWorker');
});

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const cart = async (on: boolean) => (await import('./unsaved-work')).setUnsavedWork('cart', on);
const alert = () => screen.getByRole('alert').textContent;
const tap = async (name = 'Load the page again', ms = 0) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await pass(ms);
};

const FIRST = {
  'not saved': 'No internet, and this screen is not saved on this phone yet. It opens when the internet is back.Load the page again',
  'any other fault': 'This screen could not open.Load the page again',
};
type Which = keyof typeof FIRST;
const BOTH = Object.keys(FIRST) as Which[];
async function show(which: Which) {
  const { RouteError, ScreenNotSaved } = await import('./stale-app');
  if (which === 'not saved') render(<ScreenNotSaved />);
  else render(<RouteError {...({ error: new Error('a fault') } as unknown as Parameters<typeof RouteError>[0])} />);
  await pass(0);
  expect(alert()).toBe(FIRST[which]);
}

it.each(BOTH)('%s, with something unsaved: the tap says what the page load can cost, a second one at once does nothing, the next one loads', async (which) => {
  await cart(true);
  await show(which);
  await tap();
  expect(alert()).toBe(UNSAVED);
  await tap(undefined, 900);
  expect(reload).not.toHaveBeenCalled();
  await pass(200);
  await tap();
  expect(reload).toHaveBeenCalledTimes(1);
});

it.each(BOTH)('%s: the work is saved after the warning, so the words go, and one tap loads the page', async (which) => {
  await cart(true);
  await show(which);
  await tap();
  await cart(false);
  await pass(400);
  expect(alert()).toBe(FIRST[which]);
  await tap();
  expect(reload).toHaveBeenCalledTimes(1);
});

/** A part of a screen whose file is lost: Try again, and then only a page load is left (FileLost). */
async function showPart() {
  const { RouteError } = await import('./stale-app');
  const error = new TypeError('Importing a module script failed.');
  render(<RouteError {...({ error } as unknown as Parameters<typeof RouteError>[0])} />);
}

it.each([...BOTH, 'a part of a screen'])('%s: a phone clock that is set back does not hold the button', async (which) => {
  await cart(true);
  if (which === 'a part of a screen') {
    await showPart();
    await tap('Try again');
  } else {
    await show(which as Which);
    await tap();
  }
  await pass(1_100);
  vi.spyOn(Date, 'now').mockReturnValue(0);
  await tap();
  expect(reload).toHaveBeenCalledTimes(1);
});

it.each([...BOTH, 'a part of a screen'])('%s: something typed while the server is asked is not lost: the warning comes, and the page stays', async (which) => {
  let answer: (r: Response) => void = () => undefined;
  server['/app-build.json'] = () => new Promise<Response>((done) => (answer = done));
  if (which === 'a part of a screen') {
    await showPart();
    await tap('Try again', 500);
  } else {
    await show(which as Which);
    await tap(undefined, 500);
  }
  await cart(true);
  answer(Response.json({ build: OWN }));
  await pass(0);
  expect(reload).not.toHaveBeenCalled();
  expect(alert()).toBe(UNSAVED);
  await pass(1_100);
  server['/app-build.json'] = () => Response.json({ build: OWN });
  await tap();
  expect(reload).toHaveBeenCalledTimes(1);
});

it('not saved: it never loads by itself over unsaved work, and does once that is saved', async () => {
  await cart(true);
  await show('not saved');
  await pass(31_000);
  expect(reload).not.toHaveBeenCalled();
  await cart(false);
  await pass(31_000);
  expect(reload).toHaveBeenCalledTimes(1);
});

it.each(BOTH)('%s, no internet and something unsaved: nothing loads, so nothing is said of losing it', async (which) => {
  phoneSaysOffline();
  delete server['/healthz'];
  await cart(true);
  await show(which);
  await tap(undefined, 100);
  expect(alert()).not.toContain('may be lost');
  await pass(1_100);
  await tap(undefined, 100);
  expect(reload).not.toHaveBeenCalled();
});

it.each(BOTH)('%s: a key held down counts as one press', async (which) => {
  await show(which);
  const button = screen.getByRole('button');
  expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(true);
  expect(fireEvent.keyDown(button, { key: 'Enter', repeat: true })).toBe(false);
});

it('the internet goes during a try: the offline words stand, and the screen is asked for by itself when it is back', async () => {
  const { RouteError } = await import('./stale-app');
  const { ScreenFileLost } = await import('./screen-files');
  let end: () => void = () => undefined;
  const again = vi.fn((_: boolean) => new Promise<unknown>((_done, fail) => (end = () => fail(lost))));
  const lost = new ScreenFileLost(false, null, again);
  render(<RouteError {...({ error: lost } as unknown as Parameters<typeof RouteError>[0])} />);
  await tap('Try again');
  await act(async () => void window.dispatchEvent(new Event('offline')));
  await act(async () => end());
  expect(alert()).toContain('No internet');
  await act(async () => void window.dispatchEvent(new Event('online')));
  await pass(0);
  expect(again.mock.calls.map(([tapped]) => tapped)).toEqual([true, false]);
});

/** The places a newer version waits for a tap: its own words, the notice on a page with a cart, and the quiet notice of a version that is saved. */
async function waiting(where: string) {
  server['/app-build.json'] = () => Response.json({ build: NEXT });
  Object.defineProperty(window.navigator, 'serviceWorker', { configurable: true, value: { controller: {}, getRegistrations: async () => [], addEventListener: () => undefined } });
  const { RouteError } = await import('./stale-app');
  const { AutoUpdateLayer, reportPreloadError, updater, forceUpdate } = await import('./auto-update');
  const { ScreenFileLost } = await import('./screen-files');
  if (where === 'its own words') {
    const error = new ScreenFileLost(true, null, async () => undefined);
    render(<RouteError {...({ error } as unknown as Parameters<typeof RouteError>[0])} />);
  } else render(<AutoUpdateLayer />);
  if (where === 'the notice with a cart') {
    await cart(true);
    act(() => reportPreloadError());
  }
  if (where === 'the quiet notice') act(() => updater.workerChanged());
  if (where === 'the too-old screen') {
    Reflect.deleteProperty(window.navigator, 'onLine');
    act(() => forceUpdate(async () => 'waiting'));
    phoneSaysOffline();
  }
  await pass(0);
}
const PLACES = [
  ['its own words', 'Load the page again', 'You are offline. The app will update when you are back online.'],
  ['the notice with a cart', 'Load the page again', 'You are offline. Try again when you are back online.'],
  ['the quiet notice', 'Update now', 'You are offline. The app will update when you are back online.'],
  ['the too-old screen', 'Try again', 'No internet. The update goes on when the internet is back.'],
] as const;

it.each(PLACES)('%s: the phone says wrongly that it is offline, and a tap loads the new version, over a cart the second one (#1696)', async (where, button) => {
  phoneSaysOffline();
  await waiting(where);
  await tap(button, 2_000);
  if (where === 'the notice with a cart') await tap(button, 2_000);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).not.toMatch(/offline|No internet/);
});

it.each(PLACES)('%s: a phone that really is offline gets the offline words, and nothing loads (#1696)', async (where, button, words) => {
  phoneSaysOffline();
  delete server['/healthz'];
  await waiting(where);
  await tap(button, 2_000);
  expect(reload).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain(words);
});

it('a server that never answers holds the button three seconds, and the quiet notice says that it works meanwhile (#1696)', async () => {
  phoneSaysOffline();
  server['/healthz'] = () => new Promise<Response>(() => undefined);
  await waiting('the quiet notice');
  await tap('Update now', 1_000);
  expect(screen.getByRole('button').getAttribute('aria-busy')).toBe('true');
  await pass(2_100);
  expect(document.body.textContent).toContain('You are offline. The app will update when you are back online.');
});

it.each(PLACES.slice(1, 3))('%s: a second tap while the first one\'s words still stand asks again, and loads once the server answers (#1696)', async (where, button) => {
  phoneSaysOffline();
  delete server['/healthz'];
  await waiting(where);
  await tap(button, 1_000);
  server['/healthz'] = () => new Promise<Response>((done) => setTimeout(() => done(new Response('{}')), 2_500));
  await tap(button, 5_000);
  if (where === 'the notice with a cart') await tap(button, 5_000);
  expect(reload).toHaveBeenCalledTimes(1);
});

/** The notice of a screen that could not open, with a cart on the page and a newer version out. */
const notice = () => document.querySelector('.toast')?.textContent;

it('the notice with a cart: the tap says what the page load can cost, a second one at once does nothing, the next one loads (#1695)', async () => {
  await waiting('the notice with a cart');
  await tap();
  expect(notice()).toBe(UNSAVED);
  await tap(undefined, 900);
  expect(reload).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(screen.getByRole('button'), { key: 'Enter', repeat: true })).toBe(false);
  await pass(200);
  await tap();
  expect(reload).toHaveBeenCalledTimes(1);
});

it('the notice with a cart: the cart is sold after the warning, so the words go, and one tap loads (#1695)', async () => {
  await waiting('the notice with a cart');
  await tap();
  await cart(false);
  await pass(400);
  expect(notice()).toBe('This screen could not open.Load the page again');
  await tap();
  expect(reload).toHaveBeenCalledTimes(1);
});

it('the notice with a cart, just after a reload: it says so, and warns of nothing that would not happen (#1695)', async () => {
  await waiting('the notice with a cart');
  (await import('./stale-app')).claimReload();
  await tap();
  expect(notice()).toContain('Just updated a moment ago.');
  expect(reload).not.toHaveBeenCalled();
});

it('text in a form that does not register: no warning comes that nobody asked for, and nobody is said to have agreed (#1695)', async () => {
  phoneSaysOffline();
  const { startAutoUpdate } = await import('./auto-update');
  const stop = startAutoUpdate();
  const field = document.body.appendChild(document.createElement('input'));
  field.value = 'half a name';
  fireEvent.input(field);
  expect((await import('./screen-files')).pageHoldsWork()).toBe(true);
  await show('not saved');
  Reflect.deleteProperty(window.navigator, 'onLine');
  const seen: (string | null)[] = [];
  for (let i = 0; i < 31; i++) {
    await pass(1_000);
    seen.push(screen.queryByRole('alert')?.textContent ?? null);
  }
  expect(seen).not.toContain(UNSAVED);
  field.remove();
  stop();
});

it('by itself the app still goes by the phone\'s word, and asks the server nothing (#1696)', async () => {
  phoneSaysOffline();
  const asked = vi.fn(() => new Response('{}'));
  server['/healthz'] = asked;
  const { loadFreshApp } = await import('./stale-app');
  expect(await loadFreshApp(reload)).toBe('offline');
  expect(asked).not.toHaveBeenCalled();
});
