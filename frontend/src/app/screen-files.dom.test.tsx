// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Component, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Issue #1670: a screen file that does not arrive is asked for again, past every cache, before anybody hears of it; "a new version" is said only
// when there is one; and the page never loads itself round and round. The browser, the server and every name are invented.

const OWN = '00000000000000a1';
const NEXT = '00000000000000b2';
const FILE = '/assets/home-1.js';
const REAL_LOCATION = Object.getOwnPropertyDescriptor(window, 'location')!;
const reload = vi.fn();
/** How the server answers for each path; a throw is a request that was lost. */
let server: Record<string, () => Response>;
let asked: [string, RequestInit | undefined][];

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  reload.mockReset();
  sessionStorage.clear();
  vi.spyOn(Math, 'random').mockReturnValue(0);
  document.head.innerHTML = `<meta name="bms-build" content="${OWN}">`;
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } });
  asked = [];
  server = { '/app-build.json': () => Response.json({ build: OWN }) };
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    asked.push([path, init]);
    return (server[path] ?? (() => new Response('', { status: 404 })))();
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  Object.defineProperty(window, 'location', REAL_LOCATION);
  Reflect.deleteProperty(window.navigator, 'onLine');
  Reflect.deleteProperty(window.navigator, 'serviceWorker');
});

const lost = () => {
  throw new TypeError('Load failed');
};
const whole = () => new Response('export {}', { headers: { 'Content-Type': 'text/javascript' } });
/** An import that fails until `works` says so, as the build writes it: the name of its file is in it. */
const importing = (works: () => boolean, words = 'Importing a module script failed.') => {
  const load = vi.fn(async () => {
    if (!works()) throw new TypeError(words);
    return { Route: 'the screen' };
  });
  load.toString = () => '()=>pre(()=>import("./home-1.js"),deps([0,1]))';
  return load;
};
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const files = () => asked.filter(([path]) => path.startsWith('/assets/'));

/** Opens the screen; what comes of it. */
async function open(load: () => Promise<unknown>) {
  const { openScreen } = await import('./screen-files');
  const end: { screen?: unknown; error?: unknown } = {};
  void openScreen(load).then((value) => (end.screen = value), (error: unknown) => (end.error = error));
  await pass(10_000);
  return end;
}
async function show(error: unknown) {
  const { RouteError } = await import('./stale-app');
  render(<RouteError {...({ error } as unknown as Parameters<typeof RouteError>[0])} />);
  await pass(0);
}

it.each([1, 2])('lost %i times: fetched again past the browser\'s cache, and the screen opens with nothing said and no page load', async (times) => {
  let left = times - 1;
  let here = false;
  server[FILE] = () => {
    if (left-- > 0) return lost();
    here = true;
    return whole();
  };
  expect(await open(importing(() => here))).toEqual({ screen: { Route: 'the screen' } });
  expect(files()).toHaveLength(times);
  for (const [, init] of files()) expect(init).toEqual({ cache: 'reload', headers: { 'Bms-Fresh': '1' } });
  expect(reload).not.toHaveBeenCalled();
});

it('always lost on the newest build: the true words, no page load, and Try again opens the screen where the person is', async () => {
  let here = false;
  server[FILE] = () => (here ? whole() : lost());
  const { error } = await open(importing(() => here));
  expect(error).toMatchObject({ update: false, file: { path: FILE, status: 0 } });
  await show(error);
  expect(screen.getByRole('alert').textContent).toBe('This page did not load. Check your internet, then try again.Try again');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await pass(10_000);
  // Still lost: the same words, the button free again, never the cover of an update.
  expect(screen.getByRole('button', { name: 'Try again' }).getAttribute('aria-busy')).toBeNull();
  expect(screen.queryByText('Updating the app')).toBeNull();
  here = true;
  const before = files().length;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await pass(1_000);
  expect(files().length).toBe(before + 1);
  expect(reload).not.toHaveBeenCalled();
});

const reports = () => asked.filter(([path]) => path === '/api/v1/app/lost-file').map(([, init]) => init!);

it('always lost: the server is told once which file, what it met and the two builds, and nothing of the person (#1672)', async () => {
  server[FILE] = lost;
  const { error } = await open(importing(() => false));
  expect(reports()).toEqual([
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file: FILE, status: 0, page: OWN, server: OWN, worker: false, lost: 1, of: 1, took: 0, said: null, around: 'no' }),
      credentials: 'omit',
      keepalive: true,
    },
  ]);
  await show(error);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await pass(10_000);
  expect(reports()).toHaveLength(1);
});

it('here and never run by the browser: told as such', async () => {
  const { setUnsavedWork } = await import('./unsaved-work');
  setUnsavedWork('cart', true);
  server[FILE] = whole;
  await open(importing(() => false));
  expect(reports().map(({ body }) => JSON.parse(body as string) as unknown)).toEqual([{ file: '', status: 200, page: OWN, server: OWN, worker: false, lost: 0, of: 1, took: null, said: null, around: 'no' }]);
  setUnsavedWork('cart', false);
});

it('nothing is told of a file that came in the end, one that a new version replaced, or with no internet', async () => {
  let here = false;
  server[FILE] = () => {
    here = true;
    return whole();
  };
  await open(importing(() => here));
  delete server[FILE];
  server['/app-build.json'] = () => Response.json({ build: NEXT });
  await open(importing(() => false));
  server['/app-build.json'] = () => Response.json({ build: OWN });
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
  await open(importing(() => false));
  expect(reports()).toEqual([]);
});

it('here, and the browser goes by what it remembers: one page load by itself for each build, then only on a tap', async () => {
  server[FILE] = whole;
  await open(importing(() => false));
  expect(files()).toHaveLength(1);
  expect(reload).toHaveBeenCalledTimes(1);
  await pass(60_000);
  // The page that comes back meets it again, more than a minute later.
  vi.resetModules();
  const { error } = await open(importing(() => false));
  expect(reload).toHaveBeenCalledTimes(1);
  await show(error);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await pass(1_000);
  expect(reload).toHaveBeenCalledTimes(2);
  expect(sessionStorage.getItem('bms.updateCover')).toBeNull();
});

it('here, remembered, with something unsaved: no page load by itself', async () => {
  const { setUnsavedWork } = await import('./unsaved-work');
  setUnsavedWork('cart', true);
  server[FILE] = whole;
  expect((await open(importing(() => false))).error).toMatchObject({ update: false });
  expect(reload).not.toHaveBeenCalled();
  setUnsavedWork('cart', false);
});

const UNSAVED = 'The app must load again to open this page. Anything you have not saved may be lost.Load the page again';
const NOT_READ = 'This page does not open in this browser. Try again. If it still does not open, update the browser.Try again';
const alert = () => screen.getByRole('alert').textContent;
const tap = () => fireEvent.click(screen.getByRole('button'));

it('here, remembered, with something unsaved: Try again says first what the page load can cost, and loads it at the next tap (#1677)', async () => {
  const { setUnsavedWork } = await import('./unsaved-work');
  setUnsavedWork('cart', true);
  server[FILE] = whole;
  await show((await open(importing(() => false))).error);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await pass(1_000);
  expect(reload).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toBe(UNSAVED);
  const before = files().length;
  fireEvent.click(screen.getByRole('button', { name: 'Load the page again' }));
  await pass(1_000);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(files()).toHaveLength(before);
  setUnsavedWork('cart', false);
});

it.each([
  ['a screen', async () => (await open(importing(() => false))).error],
  ['a part of one', async () => new TypeError('Importing a module script failed.')],
])('two quick taps on Try again load no page before the words can be read, and a key held down never does (#1677, %s)', async (_, error) => {
  const { setUnsavedWork } = await import('./unsaved-work');
  setUnsavedWork('cart', true);
  server[FILE] = whole;
  await show(await error());
  tap();
  await pass(0);
  expect(alert()).toBe(UNSAVED);
  tap();
  await pass(900);
  tap();
  await pass(50);
  expect(reload).not.toHaveBeenCalled();
  const button = screen.getByRole('button');
  expect([button.getAttribute('aria-disabled'), button.getAttribute('aria-busy'), button.hasAttribute('disabled')]).toEqual([null, null, false]);
  // The browser turns a key that is not prevented into a press: the first one counts, the repeats of a key held down do not.
  expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(true);
  expect(fireEvent.keyDown(button, { key: 'Enter', repeat: true })).toBe(false);
  await pass(100);
  tap();
  await pass(0);
  expect(reload).toHaveBeenCalledTimes(1);
  setUnsavedWork('cart', false);
});

it('the work is saved after the warning: the words go, and come again for new work (#1677)', async () => {
  const { setUnsavedWork } = await import('./unsaved-work');
  setUnsavedWork('cart', true);
  await show(new TypeError('Importing a module script failed.'));
  tap();
  await pass(2_000);
  expect(alert()).toBe(UNSAVED);
  setUnsavedWork('cart', false);
  await pass(400);
  expect(alert()).toBe('This page did not load. Check your internet, then try again.Try again');
  setUnsavedWork('cart', true);
  tap();
  await pass(0);
  expect(alert()).toBe(UNSAVED);
  expect(reload).not.toHaveBeenCalled();
  setUnsavedWork('cart', false);
});

it('a part of a screen whose file is lost, with something unsaved: the same words before the page loads (#1677)', async () => {
  const { setUnsavedWork } = await import('./unsaved-work');
  setUnsavedWork('cart', true);
  await show(new TypeError('Importing a module script failed.'));
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await pass(1_000);
  expect(reload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Load the page again' }));
  await pass(1_000);
  expect(reload).toHaveBeenCalledTimes(1);
  setUnsavedWork('cart', false);
});

/** A browser that cannot read the script, whole and fresh as it is. */
const unreadable = (words = "Unexpected token '{'") => {
  const load = importing(() => false);
  load.mockImplementation(() => Promise.reject(new SyntaxError(words)));
  return load;
};

it('a screen the browser cannot read: after one page load it says so, and a tap still loads the page (#1677)', async () => {
  server[FILE] = whole;
  // Not said yet: a bad copy that this page remembers looks the same.
  expect((await open(unreadable())).error).toBeUndefined();
  expect(reload).toHaveBeenCalledTimes(1);
  await pass(60_000);
  vi.resetModules();
  await show((await open(unreadable())).error);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(alert()).toBe(NOT_READ);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await pass(1_000);
  expect(reload).toHaveBeenCalledTimes(2);
});

it.each([
  ['a lost import', () => importing(() => false)],
  ['two files that do not belong together', () => unreadable("The requested module './a.js' does not provide an export named 'b'")],
  ['the same in an old Firefox', () => unreadable('import not found: b')],
])('the browser is not blamed for %s', async (_, load) => {
  server[FILE] = whole;
  for (let page = 0; page < 2; page++) {
    const { error } = await open(load());
    if (page === 1) expect(error).toMatchObject({ why: null });
    await pass(60_000);
    vi.resetModules();
  }
});

it('a server that keeps giving half a file: nothing is claimed about the browser\'s age, and the screen opens once the file is whole (#1677)', async () => {
  server[FILE] = () => new Response('export const a = {', { headers: { 'Content-Type': 'text/javascript' } });
  await open(unreadable('Unexpected end of input'));
  expect(reload).toHaveBeenCalledTimes(1);
  await pass(60_000);
  vi.resetModules();
  await show((await open(unreadable('Unexpected end of input'))).error);
  expect(alert()).toBe(NOT_READ);
  expect(alert()).not.toMatch(/too old/);
  tap();
  await pass(1_000);
  expect(reload).toHaveBeenCalledTimes(2);
  vi.resetModules();
  server[FILE] = whole;
  expect((await open(importing(() => true))).screen).toBeTruthy();
  expect(sessionStorage.getItem('bms.unreadScreen')).toBeNull();
});

it('the page load never happens: the page does not take its own mark for a page that began anew (#1677)', async () => {
  server[FILE] = whole;
  await open(unreadable());
  expect(reload).toHaveBeenCalledTimes(1);
  await pass(60_000);
  expect((await open(unreadable())).error).toMatchObject({ why: null });
});

it('the browser says wrongly that there is no internet: a tap asks the server and opens the screen (#1677)', async () => {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
  let here = false;
  const load = importing(() => here);
  await show((await open(load)).error);
  expect(asked).toEqual([]);
  server[FILE] = () => {
    here = true;
    return whole();
  };
  tap();
  await pass(100);
  // The server does not answer: the browser is believed.
  expect(files()).toEqual([]);
  expect(alert()).toBe(`${OFFLINE_WORDS}Try again`);
  server['/healthz'] = () => new Response('{}');
  tap();
  await pass(1_000);
  expect(files()).toHaveLength(1);
  expect(load).toHaveBeenCalledTimes(2);
});

it('the browser says wrongly that there is no internet, with something unsaved: a tap says what the page load can cost (#1677)', async () => {
  const { setUnsavedWork } = await import('./unsaved-work');
  setUnsavedWork('cart', true);
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
  await show(new TypeError('Importing a module script failed.'));
  tap();
  await pass(100);
  expect(alert()).toBe(`${OFFLINE_WORDS}Try again`);
  server['/healthz'] = () => new Response('{}');
  tap();
  await pass(100);
  expect(alert()).toBe(UNSAVED);
  expect(reload).not.toHaveBeenCalled();
  await pass(1_000);
  tap();
  await pass(100);
  expect(reload).toHaveBeenCalledTimes(1);
  setUnsavedWork('cart', false);
});

it.each([
  ['is done after 20 seconds: the page loads then', 20_000, 22_000],
  ['never ends, a worker that stands still: the page loads after 45 seconds', Number.POSITIVE_INFINITY, 47_000],
])('offline by the browser\'s word only, while a new version is being saved, and that %s (#1687)', async (_, ends, by) => {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const start = Date.now();
  const reg = { update: async () => undefined, get installing() { return Date.now() - start < ends ? { state: 'installing', addEventListener: () => undefined } : null; } };
  Object.defineProperty(window.navigator, 'serviceWorker', { configurable: true, value: { getRegistrations: async () => [reg], getRegistration: async () => reg, addEventListener: () => undefined } });
  server['/healthz'] = () => new Response('{}');
  server['/app-build.json'] = () => Response.json({ build: NEXT });
  const { AutoUpdateLayer } = await import('./auto-update');
  render(<AutoUpdateLayer />);
  await show(new Error('a fault of the screen'));
  tap();
  await pass(500);
  // Seen at once: the update screen with its moving bar, and not a word of no internet, since the server answers.
  const updating = screen.getByRole('alertdialog', { name: 'Updating the app' });
  expect(updating.querySelector('.update-bar')).toBeTruthy();
  expect(updating.textContent).not.toContain('No internet');
  await pass(Math.min(ends, 45_000) - 2_500);
  expect(screen.getByRole('alertdialog', { name: 'Updating the app' })).toBeTruthy();
  expect(reload).not.toHaveBeenCalled();
  await pass(by - Math.min(ends, 45_000) + 2_000);
  expect(reload).toHaveBeenCalledTimes(1);
  // The page never went: the screen goes, and the button is there again.
  await pass(20_000);
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(screen.getByRole('button', { name: 'Load the page again' })).toBeTruthy();
  Reflect.deleteProperty(window.navigator, 'serviceWorker');
});

it('any other fault, and the browser says wrongly that there is no internet: Load the page again loads it, also with another version (#1677)', async () => {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  server['/healthz'] = () => new Response('{}');
  await show(new Error('a fault of the screen'));
  tap();
  await pass(100);
  expect(reload).toHaveBeenCalledTimes(1);
  await pass(20_000);
  server['/app-build.json'] = () => Response.json({ build: NEXT });
  tap();
  await pass(100);
  expect(reload).toHaveBeenCalledTimes(2);
  expect(alert()).toBe('This screen could not open.Load the page again');
});

it('nothing is said of the browser for a bad copy that comes long after the screen opened', async () => {
  server[FILE] = whole;
  await open(unreadable());
  await pass(60_000);
  vi.resetModules();
  expect((await open(importing(() => true))).screen).toBeTruthy();
  vi.resetModules();
  expect((await open(unreadable())).error).toMatchObject({ why: null });
});

it('any other fault, with no internet: Load the page again says so at once and loads nothing (#1677)', async () => {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await show(new Error('a fault of the screen'));
  expect(screen.getByRole('alert').textContent).toBe('This screen could not open.Load the page again');
  const button = screen.getByRole('button', { name: 'Load the page again' });
  fireEvent.click(button);
  await pass(100);
  expect(screen.getByRole('alert').textContent).toBe('This screen could not open. You are offline. Try again when you are back online.Load the page again');
  expect(button.getAttribute('aria-busy')).toBeNull();
  expect(reload).not.toHaveBeenCalled();
  await act(async () => void window.dispatchEvent(new Event('online')));
  expect(screen.getByRole('alert').textContent).toBe('This screen could not open.Load the page again');
});

it.each([
  ['broken', "Unexpected token '}'", SyntaxError],
  ['the page in place of the script', "'text/html' is not a valid JavaScript MIME type.", TypeError],
])('a bad copy kept by the browser (%s) is replaced before anything else', async (_, words, Kind) => {
  let healed = false;
  server[FILE] = () => {
    healed = true;
    return whole();
  };
  const load = importing(() => healed);
  load.mockImplementationOnce(() => Promise.reject(new Kind(words)));
  expect((await open(load)).screen).toBeTruthy();
});

it('another build on the server, or a file gone while the server does not say: a new version; gone from the very build it serves: not', async () => {
  server[FILE] = lost;
  server['/app-build.json'] = () => Response.json({ build: NEXT });
  expect((await open(importing(() => false))).error).toMatchObject({ update: true });
  Reflect.deleteProperty(server, FILE);
  server['/app-build.json'] = lost;
  expect((await open(importing(() => false))).error).toMatchObject({ update: true, file: { path: FILE, status: 404 } });
  server['/app-build.json'] = () => Response.json({ build: OWN });
  expect((await open(importing(() => false))).error).toMatchObject({ update: false, file: { path: FILE, status: 404 } });
});

it('no internet: nothing is asked for, the offline words stand, and the screen opens by itself when it is back', async () => {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
  let here = false;
  const load = importing(() => here);
  const { error } = await open(load);
  expect(asked).toEqual([]);
  await show(error);
  expect(screen.getByText('No internet, and this screen is not saved on this phone yet. It opens when the internet is back.')).toBeTruthy();
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
  server['/healthz'] = () => new Response('{}');
  server[FILE] = () => {
    here = true;
    return whole();
  };
  window.dispatchEvent(new Event('online'));
  await pass(1_000);
  expect(load).toHaveBeenCalledTimes(2);
  expect(reload).not.toHaveBeenCalled();
});

it('a stylesheet that did not come is put into the page again before the screen opens: Vite does that only once', async () => {
  const css = '/assets/home-1.css';
  server[FILE] = whole;
  server[css] = () => new Response('a{}', { headers: { 'Content-Type': 'text/css' } });
  let first = true;
  const load = importing(() => true);
  load.mockImplementation(async () => {
    if (!first) return { Route: 'the screen' };
    first = false;
    const link = Object.assign(document.createElement('link'), { rel: 'stylesheet' });
    link.setAttribute('href', css);
    document.head.append(link);
    link.dispatchEvent(new Event('error'));
    throw new Error(`Unable to preload CSS for ${css}`);
  });
  const { openScreen } = await import('./screen-files');
  let opened = false;
  void openScreen(load).then(() => (opened = true));
  await pass(400);
  const links = document.querySelectorAll('link');
  expect(links).toHaveLength(1);
  expect(opened).toBe(false);
  links[0]!.dispatchEvent(new Event('load'));
  await pass(10);
  expect(opened).toBe(true);
});

/** Puts the link of a file fetched ahead into the page, as Vite does inside the import, and says whether it comes. */
const ahead = (path: string, comes: boolean) => {
  const link = Object.assign(document.createElement('link'), { rel: 'modulepreload' });
  link.setAttribute('href', path);
  document.head.append(link);
  if (!comes) link.dispatchEvent(new Event('error'));
};
/** A screen whose import names `own`, fetches `needs` ahead and opens when `works` says so. */
const screenOf = (own: string, needs: string[], works: () => boolean) => {
  let first = true;
  const load = vi.fn(() => {
    if (first) needs.forEach((path) => ahead(path, false));
    first = false;
    return works() ? Promise.resolve({ Route: own }) : Promise.reject(new TypeError('Importing a module script failed.'));
  });
  load.toString = () => `()=>pre(()=>import(".${own.replace('/assets', '')}"),deps([0]))`;
  return load;
};

it("another screen's lost file is not asked for, and keeps this one from nothing", async () => {
  const other = '/assets/other-dep.js';
  server['/assets/other-1.js'] = lost;
  server[other] = lost;
  await open(screenOf('/assets/other-1.js', [other], () => false));
  asked = [];
  let here = false;
  server[FILE] = () => {
    here = true;
    return whole();
  };
  expect((await open(screenOf(FILE, [], () => here))).screen).toEqual({ Route: FILE });
  expect(files().map(([path]) => path)).toEqual([FILE]);
});

it('a file named for another screen first is fetched again when this one asks for it too', async () => {
  const shared = '/assets/shared-1.js';
  server['/assets/other-1.js'] = lost;
  server[shared] = lost;
  await open(screenOf('/assets/other-1.js', [shared], () => false));
  let here = false;
  server[FILE] = () => new Response('import{a as b}from"./shared-1.js";export{b as Route}', { headers: { 'Content-Type': 'text/javascript' } });
  server[shared] = () => {
    here = true;
    return whole();
  };
  expect((await open(screenOf(FILE, [], () => here))).screen).toEqual({ Route: FILE });
});

it('its own script is here: the import is asked, whatever else did not come', async () => {
  const extra = '/assets/extra-1.js';
  let here = false;
  server[FILE] = () => {
    here = true;
    return whole();
  };
  server[extra] = lost;
  expect((await open(screenOf(FILE, [extra], () => here))).screen).toEqual({ Route: FILE });
  expect(files().filter(([path]) => path === extra)).toHaveLength(1);
});

const SIXTY = Array.from({ length: 60 }, (_, i) => `/assets/part-${i}.js`);
const never = () => new Promise<Response>(() => {}) as unknown as Response;
const busy = () => screen.getByRole('button', { name: 'Try again' }).getAttribute('aria-busy');
const OFFLINE_WORDS = 'No internet, and this screen is not saved on this phone yet. It opens when the internet is back.';

it.each([
  ['the server does not answer either', never, 18_500, OFFLINE_WORDS],
  ['the server answers all the same', () => new Response('{}'), 66_000, 'This page did not open, but the internet works. Tap Try again.'],
])('Try again with sixty files that never answer ends (%s)', async (_, healthz, ms, words) => {
  server[FILE] = lost;
  const { error } = await open(screenOf(FILE, SIXTY, () => false));
  await show(error);
  for (const path of [FILE, ...SIXTY]) server[path] = never;
  server['/healthz'] = healthz;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await pass(10_000);
  expect(busy()).toBe('true');
  await pass(ms - 10_000);
  expect(busy()).toBeNull();
  expect(screen.getByText(words)).toBeTruthy();
});

it('the internet goes while Try again is at work: nothing more is asked for, and the offline words stand', async () => {
  server[FILE] = lost;
  const { error } = await open(screenOf(FILE, SIXTY, () => false));
  await show(error);
  for (const path of [FILE, ...SIXTY]) server[path] = never;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await pass(100);
  const before = files().length;
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
  await pass(3_000);
  expect(busy()).toBeNull();
  expect(screen.getByText(OFFLINE_WORDS)).toBeTruthy();
  expect(files()).toHaveLength(before);
});

it('the page itself in place of the script did not come, and is no new version', async () => {
  server[FILE] = () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } });
  server['/app-build.json'] = lost;
  expect((await open(importing(() => false))).error).toMatchObject({ update: false, file: { path: FILE, status: 0 } });
});

it('not there, and there a second later: the screen opens', async () => {
  let asks = 0;
  server[FILE] = () => (++asks > 1 ? whole() : new Response('', { status: 404 }));
  expect((await open(importing(() => asks > 1))).screen).toBeTruthy();
});

it.each([503, 520, 530])('a server in trouble (%i, the tunnel\'s own errors too) is not asked for the rest of the files until the next pause is over', async (status) => {
  for (const path of [FILE, ...SIXTY]) server[path] = () => new Response('', { status });
  const { openScreen } = await import('./screen-files');
  void openScreen(screenOf(FILE, SIXTY, () => false)).catch(() => null);
  await pass(400);
  expect(files().length).toBeLessThanOrEqual(6);
  await pass(10_000);
  expect(files().length).toBeLessThanOrEqual(18);
});

it('Try again keeps what has come, asks for everything the second time, and what the browser said is in the log', async () => {
  const part = '/assets/part-1.js';
  server[FILE] = lost;
  server[part] = whole;
  const { error } = await open(screenOf(FILE, [part], () => false));
  expect((error as Error).cause).toMatchObject({ message: 'Importing a module script failed.' });
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await show(error);
  expect(log).toHaveBeenCalledWith('Screen error', error, (error as Error).cause);
  const parts = () => files().filter(([path]) => path === part).length;
  expect(parts()).toBe(1);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await pass(10_000);
  expect(parts()).toBe(1);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await pass(10_000);
  expect(parts()).toBe(2);
});

it('a fault of the screen itself is told at once and is no missing file', async () => {
  const error = new Error('a fault');
  expect(await open(() => Promise.reject(error))).toEqual({ error });
  await show(error);
  expect(screen.getByText('This screen could not open.')).toBeTruthy();
  expect(asked).toEqual([]);
});

/** Two screens that share one file, spoilt in the browser's own cache: named for the frame only, and without an error of its own. */
function sharing() {
  const HOME = '/assets/home-2.js';
  const SHARED = '/assets/shared-1.js';
  const importsShared = () => new Response('import{a}from"./shared-1.js";export{a as Route}', { headers: { 'Content-Type': 'text/javascript' } });
  let healed = false;
  server[FILE] = importsShared;
  server[HOME] = importsShared;
  server[SHARED] = () => {
    healed = true;
    return whole();
  };
  // Both browsers remember for as long as the page lives that the import failed.
  const frame = importing(() => false);
  frame.mockImplementationOnce(() => {
    const link = Object.assign(document.createElement('link'), { rel: 'modulepreload' });
    link.setAttribute('href', SHARED);
    document.head.append(link);
    return Promise.reject(new SyntaxError('Unexpected end of script'));
  });
  const home = importing(() => false);
  home.toString = () => '()=>pre(()=>import("./home-2.js"),deps([0,2]))';
  return { frame, home, SHARED, healed: () => healed, times: () => files().filter(([path]) => path === SHARED).length };
}

it('two screens share one spoilt file: it is fetched anew once, before the page loads by itself for either', async () => {
  const { frame, home, SHARED, healed, times } = sharing();
  // The shared file comes slowly, and the first screen has nothing else to wait for.
  const answers = globalThis.fetch;
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path === SHARED) await new Promise((done) => setTimeout(done, 2_000));
    return answers(path, init);
  });
  reload.mockImplementation(() => expect(healed()).toBe(true));
  const { openScreen } = await import('./screen-files');
  void openScreen(frame).catch(() => null);
  void openScreen(home).catch(() => null);
  await pass(1_500);
  expect(reload).not.toHaveBeenCalled();
  await pass(8_000);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(times()).toBe(1);
});

it('the page does not load by itself while another screen still asks for a file, and does once that one has given up', async () => {
  const OTHER = '/assets/other-1.js';
  server[FILE] = whole;
  server[OTHER] = lost;
  const other = importing(() => false);
  other.toString = () => '()=>pre(()=>import("./other-1.js"),deps([3]))';
  const { openScreen } = await import('./screen-files');
  void openScreen(other).catch(() => null);
  void openScreen(importing(() => false)).catch(() => null);
  await pass(4_000);
  expect(reload).not.toHaveBeenCalled();
  await pass(1_000);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('the page has already loaded by itself once: one tap on Try again fetches the shared spoilt file and loads the page', async () => {
  const { home, healed, times } = sharing();
  sessionStorage.setItem('bms.filePageLoad', OWN);
  const answers = globalThis.fetch;
  // The bad copy is still there when the person taps: the file did not come before.
  let lineBack = false;
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => (path.endsWith('shared-1.js') && !lineBack ? Promise.reject(new TypeError('Load failed')) : answers(path, init)));
  const { error } = await open(home);
  expect(error).toMatchObject({ update: false, file: { path: '/assets/shared-1.js', status: 0 } });
  expect(reload).not.toHaveBeenCalled();
  await show(error);
  lineBack = true;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await pass(1_000);
  expect(healed()).toBe(true);
  expect(times()).toBe(1);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('another version is there: the page loads it by itself, also when React draws the screen after an error twice', async () => {
  server['/app-build.json'] = () => Response.json({ build: NEXT });
  const { error } = await open(importing(() => false));
  const { RouteError } = await import('./stale-app');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // As the router shows it: the screen throws while it is drawn, and the boundary around it draws RouteError.
  class Boundary extends Component<{ children: ReactNode }> {
    state = { failed: false };
    static getDerivedStateFromError = () => ({ failed: true });
    render() {
      return this.state.failed ? <RouteError {...({ error } as unknown as Parameters<typeof RouteError>[0])} /> : this.props.children;
    }
  }
  const Screen = () => {
    throw error;
  };
  render(<Boundary><Screen /></Boundary>);
  expect(screen.queryByRole('button', { name: 'Load the page again' })).toBeNull();
  await pass(10_000);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('the page comes back as the same build while the server goes on naming another: the button, and no load by itself a second time', async () => {
  server['/app-build.json'] = () => Response.json({ build: NEXT });
  // The one load for a file that did not run is used up: that keeps no update back.
  sessionStorage.setItem('bms.filePageLoad', OWN);
  await show((await open(importing(() => false))).error);
  await pass(10_000);
  expect(reload).toHaveBeenCalledTimes(1);
  cleanup();
  await pass(120_000);
  vi.resetModules();
  await show((await open(importing(() => false))).error);
  await pass(10_000);
  expect(reload).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Load the page again' }));
  await pass(10_000);
  expect(reload).toHaveBeenCalledTimes(2);
});

it('two builds that a server gives in turn load the page once each, and not every minute', async () => {
  const { claimOncePerBuild } = await import('./screen-files');
  const claims = (build: string) => {
    document.head.innerHTML = `<meta name="bms-build" content="${build}">`;
    vi.advanceTimersByTime(61_000);
    return claimOncePerBuild('test-mark');
  };
  expect([OWN, NEXT, OWN, NEXT, OWN].map(claims)).toEqual([true, true, false, false, false]);
  // The list stays small, whatever comes.
  for (let i = 0; i < 20; i++) expect(claims(String(i).padStart(16, '0'))).toBe(true);
  expect(sessionStorage.getItem('test-mark')!.split(' ')).toHaveLength(8);
});

it('an old request that ends late leaves the one asked for since alone: another screen still waits for that one', async () => {
  let line = false;
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    asked.push([path, init]);
    return line && !path.startsWith('/assets/') ? Promise.resolve(new Response('{}')) : new Promise<Response>(() => {});
  });
  const { openScreen, ScreenFileLost } = await import('./screen-files');
  let error: unknown;
  void openScreen(importing(() => false)).catch((e: unknown) => (error = e));
  let at = 0;
  for (; at < 29_000 && !error; at += 500) await pass(500);
  // Its try is over, and its request, which ends after 30 seconds, is not.
  expect(error).toBeInstanceOf(ScreenFileLost);
  expect(files()).toHaveLength(1);
  line = true;
  void (error as InstanceType<typeof ScreenFileLost>).again(true).catch(() => null);
  await pass(0);
  expect(files()).toHaveLength(2);
  await pass(31_000 - at);
  const other = importing(() => false);
  other.toString = () => '()=>pre(()=>import("./home-1.js"),deps([7]))';
  void openScreen(other).catch(() => null);
  await pass(1_000);
  expect(files()).toHaveLength(2);
});

it('a request that hangs when its try is over is not waited for by the next one', async () => {
  let hangs = true;
  const answers = globalThis.fetch;
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    // The line is gone and the browser does not know: nothing answers and nothing fails.
    if (hangs) return new Promise<Response>(() => {});
    return answers(path, init);
  });
  let here = false;
  server['/healthz'] = () => new Response('{}');
  server[FILE] = () => {
    here = true;
    return whole();
  };
  const { openScreen, ScreenFileLost } = await import('./screen-files');
  let error: unknown;
  void openScreen(importing(() => here)).catch((e: unknown) => (error = e));
  for (let i = 0; i < 60 && !error; i++) await pass(500);
  expect(error).toBeInstanceOf(ScreenFileLost);
  hangs = false;
  let screenHere: unknown;
  void (error as InstanceType<typeof ScreenFileLost>).again(true).then((value) => (screenHere = value));
  await pass(500);
  expect(screenHere).toEqual({ Route: 'the screen' });
});

/** A worker in charge through which nothing comes until it stands aside; `answers`: it says so when asked. */
function stuckWorker(answers = true) {
  const worker = {
    aside: false,
    controller: {
      postMessage: ({ type }: { type: string }, ports?: MessagePort[]) => {
        if (type !== 'BMS_STEP_ASIDE' || !answers) return;
        worker.aside = true;
        ports?.[0]?.postMessage(OWN);
      },
    },
    getRegistration: async () => null,
    getRegistrations: async () => [],
  };
  // Answers at once: a real port brings them outside the clock of these tests.
  vi.stubGlobal('MessageChannel', class {
    port1 = { onmessage: null as ((event: { data: unknown }) => void) | null, close: () => undefined };
    port2 = { postMessage: (data: unknown) => this.port1.onmessage?.({ data }) };
  });
  Object.defineProperty(window.navigator, 'serviceWorker', { configurable: true, value: worker });
  server['/healthz'] = () => new Response('{}');
  return worker;
}
const bodies = () => reports().map(({ body }) => JSON.parse(body as string) as Record<string, unknown>);

it('nothing comes through the worker although the server answers: it stands aside, the screen opens by itself, and the server hears that it helped (#1747)', async () => {
  const worker = stuckWorker();
  server[FILE] = () => (worker.aside ? whole() : lost());
  expect(await open(importing(() => worker.aside && files().length > 1))).toEqual({ screen: { Route: 'the screen' } });
  expect(files()).toHaveLength(2);
  expect(reload).not.toHaveBeenCalled();
  expect(bodies()).toEqual([{ file: FILE, status: 0, page: OWN, server: OWN, worker: true, lost: 1, of: 1, took: 0, said: 0, around: 'helped' }]);
});

it('going round the worker, the page loads by itself only with nothing unsaved and no save without an answer (#1747)', async () => {
  const worker = stuckWorker();
  server[FILE] = () => (worker.aside ? whole() : lost());
  const { setUnsavedWork } = await import('./unsaved-work');
  const { markSent } = await import('../api/sent-keys');
  setUnsavedWork('cart', true);
  await open(importing(() => false));
  expect(reload).not.toHaveBeenCalled();
  setUnsavedWork('cart', false);
  // A sale went out and no answer came.
  await markSent('key-1', async () => ({ response: undefined }));
  await open(importing(() => false));
  expect(reload).not.toHaveBeenCalled();
  await markSent('key-1', async () => ({ response: { ok: true } as Response }));
  await open(importing(() => false));
  expect(reload).toHaveBeenCalledTimes(1);
});

it('a worker that does not answer, and a file that never comes: true words, and the report says so (#1747)', async () => {
  stuckWorker(false);
  server[FILE] = lost;
  const { error } = await open(importing(() => false));
  await show(error);
  expect(screen.getByRole('alert').textContent).toBe('This page did not open, but the internet works. Tap Try again.Try again');
  expect(bodies()).toMatchObject([{ said: null, around: 'failed' }]);
});

/** A worker that is dead until a new one is registered; the import asked for before never ends, as in WebKit. */
function deadWorker(answers = false) {
  const say = (alive: boolean, script: string) => ({ scriptURL: `https://shop.example${script}`, postMessage: (_message: unknown, ports?: MessagePort[]) => void (alive && ports?.[0]?.postMessage(OWN)) });
  const sw = Object.assign(new EventTarget(), {
    controller: say(answers, '/sw.js'),
    register: vi.fn(async (script: string) => {
      sw.controller = say(true, script);
      sw.dispatchEvent(new Event('controllerchange'));
      return {};
    }),
    getRegistration: async () => null,
    getRegistrations: async () => [],
  });
  stuckWorker();
  Object.defineProperty(window.navigator, 'serviceWorker', { configurable: true, value: sw });
  return sw;
}
const hanging = () => {
  const load = importing(() => true);
  load.mockImplementation(() => new Promise(() => {}));
  return load;
};

it('the worker is dead: a new one comes, the file with it, and the page loads once by itself, for the import never ends (#1747)', async () => {
  const sw = deadWorker();
  server[FILE] = whole;
  const load = hanging();
  await open(load);
  await pass(5_000);
  expect(sw.register).toHaveBeenCalledTimes(1);
  expect(load).toHaveBeenCalledTimes(1);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('the worker is dead and something is unsaved: no page load by itself, true words, and the second tap loads it (#1747)', async () => {
  const sw = deadWorker();
  server[FILE] = whole;
  const { setUnsavedWork } = await import('./unsaved-work');
  setUnsavedWork('cart', true);
  let error: unknown;
  const { openScreen } = await import('./screen-files');
  void openScreen(hanging()).catch((e: unknown) => (error = e));
  await pass(20_000);
  expect(sw.register).toHaveBeenCalledTimes(1);
  expect(reload).not.toHaveBeenCalled();
  await show(error);
  expect(screen.getByRole('alert').textContent).toBe('This page did not open, but the internet works. Tap Try again.Try again');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await pass(5_000);
  expect(reload).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toMatch(/not saved|unsaved/i);
  fireEvent.click(screen.getByRole('alert').querySelector('button')!);
  await pass(5_000);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('a slow line and a worker that answers: nothing is registered or loaded, however long the screen takes (#1747)', async () => {
  const sw = deadWorker(true);
  await open(hanging());
  await pass(60_000);
  expect(sw.register).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
  expect(files()).toHaveLength(0);
});

it.each([11_000, 30_000])('the new worker takes over %i ms after it was asked for: the page loads once by itself then (#1747)', async (late) => {
  const sw = deadWorker();
  server[FILE] = whole;
  const takeOver = sw.register.getMockImplementation()!;
  sw.register.mockImplementation(async (script: string) => (setTimeout(() => void takeOver(script), late), {}) as never);
  await open(hanging());
  await pass(9_000);
  expect(reload).not.toHaveBeenCalled();
  await pass(late + 10_000);
  expect(sw.register).toHaveBeenCalledTimes(1);
  expect(reload).toHaveBeenCalledTimes(1);
});

it.each([1_000, 4_000, 6_000])('another tab puts a new worker there %i ms after the tap: this page loads once too, and registers none (#1747)', async (ms) => {
  const sw = deadWorker();
  server[FILE] = whole;
  const { openScreen } = await import('./screen-files');
  void openScreen(hanging()).catch(() => null);
  await pass(ms);
  await sw.register.getMockImplementation()!('/sw.js?again');
  await pass(20_000);
  expect(sw.register).not.toHaveBeenCalled();
  expect(reload).toHaveBeenCalledTimes(1);
});

it('no internet as the new worker is asked for: Try again asks for it once more, and the page loads (#1747)', async () => {
  const sw = deadWorker();
  sw.register.mockRejectedValueOnce(new TypeError('Load failed'));
  const { openScreen } = await import('./screen-files');
  let error: unknown;
  // A file that failed, so that there is a Try again while the worker is still the dead one.
  void openScreen(importing(() => false)).catch((e: unknown) => (error = e));
  void openScreen(hanging()).catch(() => null);
  await pass(60_000);
  expect(sw.register).toHaveBeenCalledTimes(1);
  expect(reload).not.toHaveBeenCalled();
  server[FILE] = whole;
  await show(error);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await pass(10_000);
  expect(sw.register).toHaveBeenCalledTimes(2);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('the app took the internet for gone, for nothing came through the dead worker: once the new one is there the server has the last word (#1747)', async () => {
  deadWorker();
  server[FILE] = whole;
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
  await open(hanging());
  await pass(20_000);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('an import that never ends although the worker lives is waited for 5 minutes, and not for ever (#1747)', async () => {
  const sw = deadWorker(true);
  server[FILE] = whole;
  await open(hanging());
  await pass(280_000);
  expect(reload).not.toHaveBeenCalled();
  await pass(40_000);
  expect(sw.register).not.toHaveBeenCalled();
  expect(reload).toHaveBeenCalledTimes(1);
});

it('a part of a page whose import never ends: no page load by itself, it is said, and never joined again (#1747)', async () => {
  deadWorker();
  server[FILE] = whole;
  const { openScreen } = await import('./screen-files');
  const load = hanging();
  const ends: unknown[] = [];
  void openScreen(load, false).catch((e: unknown) => ends.push(e));
  await pass(20_000);
  void openScreen(load, false).catch((e: unknown) => ends.push(e));
  await pass(3_000);
  expect(ends).toMatchObject([{ why: 'part' }, { why: 'part' }]);
  expect(load).toHaveBeenCalledTimes(1);
  expect(reload).not.toHaveBeenCalled();
});

it('a screen slow to come after a new worker took over is only slow (#1747)', async () => {
  const sw = deadWorker();
  server[FILE] = whole;
  await open(hanging());
  await pass(20_000);
  expect(reload).toHaveBeenCalledTimes(1);
  const next = hanging();
  next.toString = () => '()=>pre(()=>import("./other-1.js"),deps([3]))';
  await open(next);
  await pass(60_000);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(sw.register).toHaveBeenCalledTimes(1);
});

it('the server does not answer either: the worker is not asked to stand aside, for the internet may be gone (#1747)', async () => {
  const worker = stuckWorker();
  server['/healthz'] = lost;
  server[FILE] = lost;
  await open(importing(() => false));
  expect(files().length).toBeGreaterThan(1);
  expect(worker.aside).toBe(false);
});
