// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentType } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Issue #1607: a screen whose file does not come loaded the page by itself again and again, for as long as the server answered now and then.
// The builds and files are invented.

const OWN = '00000000000000a1';
const NEXT = '00000000000000b2';
const REAL_LOCATION = Object.getOwnPropertyDescriptor(window, 'location')!;
const WAITS = 'No internet, and this screen is not saved on this phone yet. It opens when the internet is back.Load the page again';
const BUTTON = 'This page did not load. Check your internet, then try again.Load the page again';
const reload = vi.fn();
let answers: boolean;
let served: string;

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const says = () => screen.queryByRole('alert')?.textContent;

/** A screen's import, as Vite writes it. */
const importing = <T,>(file: string, load: () => Promise<T>) => Object.assign(load, { toString: () => `()=>import("./${file}.js")` });
const never = () => new Promise<never>(() => undefined);

/** The page begins anew at the screen in `file`, which does not come while the server is silent: the screen that stands in. */
async function begins(file = 'sell-1', load: () => Promise<unknown> = () => never()) {
  cleanup();
  vi.resetModules();
  answers = false;
  const { screenFile } = await import('./stale-app');
  let module: unknown;
  void screenFile(importing(file, load)).then((m) => (module = m));
  await pass(20_000);
  const Screen = (module as { Route: { options: { component: ComponentType } } }).Route.options.component;
  render(<Screen />);
  await pass(0);
}
/** The same in a page whose screen comes. */
async function opens(file = 'sell-1') {
  cleanup();
  vi.resetModules();
  const { screenFile } = await import('./stale-app');
  await screenFile(importing(file, async () => ({ Route: {} })));
}
/** The server answers again, and two of the looks of every 30 seconds pass. */
const answersAgain = async () => {
  answers = true;
  await pass(61_000);
};

beforeEach(() => {
  vi.useFakeTimers();
  reload.mockReset();
  sessionStorage.clear();
  document.head.innerHTML = `<meta name="bms-build" content="${OWN}">`;
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } });
  served = OWN;
  vi.stubGlobal('fetch', async (path: string) => {
    if (!answers) return never();
    if (path === '/healthz') return new Response('{}');
    if (path === '/app-build.json') return Response.json({ build: served });
    throw new TypeError('Load failed');
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  Object.defineProperty(window, 'location', REAL_LOCATION);
});

it.each([
  ['this very build', OWN],
  ['another build', NEXT],
])('the page loads by itself once and comes back without its screen, the server has %s: then the button, however long it goes on', async (_what, build) => {
  served = build;
  await begins();
  expect(says()).toBe(WAITS);
  await answersAgain();
  expect(reload).toHaveBeenCalledTimes(1);
  for (let page = 0; page < 5; page++) {
    await begins();
    await answersAgain();
    window.dispatchEvent(new Event('online'));
    await pass(5_000);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(says()).toBe(BUTTON);
  }
  fireEvent.click(screen.getByRole('button', { name: 'Load the page again' }));
  await pass(5_000);
  expect(reload).toHaveBeenCalledTimes(2);
});

it('once the screen has opened, it may load the page by itself again; another screen may all along', async () => {
  await begins();
  await answersAgain();
  await begins('stock-1');
  expect(says()).toBe(WAITS);
  await answersAgain();
  expect(reload).toHaveBeenCalledTimes(2);
  await opens();
  await begins('stock-1');
  expect(says()).toBe(BUTTON);
  await begins();
  expect(says()).toBe(WAITS);
  await answersAgain();
  expect(reload).toHaveBeenCalledTimes(3);
});

it('a file that comes after the screen that stands in was shown has opened nothing: it does not count', async () => {
  await begins();
  await answersAgain();
  await begins('sell-1', () => new Promise((done) => setTimeout(() => done({ Route: {} }), 25_000)));
  await pass(10_000);
  await begins();
  expect(says()).toBe(BUTTON);
});

it('a load that did not happen, since something was typed while the server was asked, is not counted', async () => {
  await begins();
  let answer: (r: Response) => void = () => undefined;
  const usual = globalThis.fetch;
  vi.stubGlobal('fetch', (path: string) => (path === '/app-build.json' ? new Promise<Response>((done) => (answer = done)) : usual(path)));
  answers = true;
  await pass(31_000);
  await typed(true);
  answer(Response.json({ build: OWN }));
  await pass(61_000);
  expect(reload).not.toHaveBeenCalled();
  await typed(false);
  vi.stubGlobal('fetch', usual);
  await pass(31_000);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('a browser that keeps nothing: page loads cannot be counted, so the button from the start', async () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('no', 'QuotaExceededError');
  });
  await begins();
  expect(says()).toBe(BUTTON);
  await answersAgain();
  expect(reload).not.toHaveBeenCalled();
});

/** A storage with no room: it takes what is no longer than what it has, and refuses the rest aloud or without a word. */
function noRoom(silent: boolean) {
  const real = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (value.length <= (this.getItem(key) ?? '').length) return real.call(this, key, value);
    if (!silent) throw new DOMException('full', 'QuotaExceededError');
  });
}

it.each([
  ['refuses only what is longer', () => noRoom(false)],
  ['refuses it without a word', () => noRoom(true)],
  ['drops every write without a word', () => void vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => undefined)],
])('a storage that %s, page after page: never a load by itself, the button from the start, and a tap loads', async (_what, fill) => {
  // Every tab has the key from the first screen that opened, on main and here before.
  sessionStorage.setItem('bms.notSavedLoad', '[]');
  fill();
  for (let page = 0; page < 6; page++) {
    await begins();
    expect(says()).toBe(BUTTON);
    await answersAgain();
    expect(reload).not.toHaveBeenCalled();
  }
  await tap();
  expect(reload).toHaveBeenCalledTimes(1);
});

it('the storage fills up while the screen stands: it is not loaded, and the button stays', async () => {
  await begins();
  expect(says()).toBe(WAITS);
  noRoom(false);
  await answersAgain();
  expect(reload).not.toHaveBeenCalled();
  expect(says()).toBe(BUTTON);
});

it.each(['before the internet is back', 'while the server is asked'])('a save without an answer, sent %s: no load by itself, the words say to tap; once it is answered the page opens by itself', async (when) => {
  await begins();
  const { markSent } = await import('../api/sent-keys');
  let answered: (a: unknown) => void = () => undefined;
  const send = () => void markSent('key-1', () => new Promise((done) => (answered = done)));
  const usual = globalThis.fetch;
  let build: (r: Response) => void = () => undefined;
  if (when === 'before the internet is back') send();
  else vi.stubGlobal('fetch', (path: string) => (path === '/app-build.json' ? new Promise<Response>((done) => (build = done)) : usual(path)));
  answers = true;
  await pass(31_000);
  if (when === 'while the server is asked') {
    send();
    vi.stubGlobal('fetch', usual);
    build(Response.json({ build: OWN }));
  }
  await pass(1_000);
  expect(says()).toBe(BACK);
  await pass(61_000);
  expect(reload).not.toHaveBeenCalled();
  expect(says()).toBe(BACK);
  answered({ response: new Response('{}') });
  await pass(61_000);
  expect(reload).toHaveBeenCalledTimes(1);
});

const BACK = 'The internet is back. Tap Load the page again.Load the page again';
const UNSAVED = 'The app must load again to open this page. Anything you have not saved may be lost.Load the page again';
const typed = async (on: boolean) => (await import('./unsaved-work')).setUnsavedWork('a form', on);
const tap = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Load the page again' }));
  await pass(1_100);
};

it('something unsaved is on the page as the internet comes back: it says to tap, and no longer that it opens by itself; the taps open it', async () => {
  await begins();
  await typed(true);
  answers = true;
  window.dispatchEvent(new Event('online'));
  await pass(0);
  expect(says()).toBe(BACK);
  await pass(61_000);
  expect(reload).not.toHaveBeenCalled();
  await tap();
  expect(says()).toBe(UNSAVED);
  await tap();
  expect(reload).toHaveBeenCalledTimes(1);
});

it.each(['the browser says so', 'the server is silent'])('and it goes again (%s): the first words come back; the work is saved, the internet too: it opens by itself', async (how) => {
  await begins();
  await typed(true);
  answers = true;
  await pass(31_000);
  expect(says()).toBe(BACK);
  answers = false;
  if (how === 'the browser says so') window.dispatchEvent(new Event('offline'));
  else await pass(35_000);
  await pass(0);
  expect(says()).toBe(WAITS);
  await typed(false);
  await answersAgain();
  expect(reload).toHaveBeenCalledTimes(1);
});

// Every limit on what the app does by itself is about just that: the minute between two loads, one for each build, one for each screen. None may add
// up with the others to a screen that nobody gets out of.
it.each([
  ['the screen that is not saved', undefined, false],
  ['the screen that is not saved', undefined, true],
  ['a file that is lost', 'Failed to fetch dynamically imported module', false],
  ['a file that is lost', 'Failed to fetch dynamically imported module', true],
  ['another fault', 'a fault', false],
  ['another fault', 'a fault', true],
])('every limit is used up at once, %s (%s), something unsaved: %s: a few taps load the page', async (_what, fault, unsaved) => {
  await begins();
  await answersAgain();
  expect(reload).toHaveBeenCalledTimes(1);
  for (const key of ['bms.staleReloadAt', 'bms.newVersionLoad', 'bms.filePageLoad']) sessionStorage.setItem(key, key === 'bms.staleReloadAt' ? String(Date.now()) : `${OWN} ${NEXT}`);
  await begins();
  answers = true;
  await typed(unsaved);
  if (fault) {
    cleanup();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { RouteError } = await import('./stale-app');
    render(<RouteError {...({ error: new Error(fault) } as unknown as Parameters<typeof RouteError>[0])} />);
    await pass(0);
  }
  let taps = 0;
  while (reload.mock.calls.length < 2 && taps < 4) {
    const button = screen.getByRole('button');
    expect(button.hasAttribute('disabled')).toBe(false);
    fireEvent.click(button);
    taps += 1;
    await pass(5_000);
  }
  expect(reload).toHaveBeenCalledTimes(2);
  expect(taps).toBeLessThanOrEqual(2);
  await typed(false);
});
