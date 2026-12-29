// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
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
  vi.useRealTimers();
  Object.defineProperty(window, 'location', REAL_LOCATION);
  Reflect.deleteProperty(window.navigator, 'onLine');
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
      body: JSON.stringify({ file: FILE, status: 0, page: OWN, server: OWN, worker: false }),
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
  expect(reports().map(({ body }) => JSON.parse(body as string) as unknown)).toEqual([{ file: '', status: 200, page: OWN, server: OWN, worker: false }]);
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

it('a fault of the screen itself is told at once and is no missing file', async () => {
  const error = new Error('a fault');
  expect(await open(() => Promise.reject(error))).toEqual({ error });
  await show(error);
  expect(screen.getByText('This screen could not open.')).toBeTruthy();
  expect(asked).toEqual([]);
});
