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
  const typed = async (on: boolean) => (await import('./unsaved-work')).setUnsavedWork('a form', on);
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
