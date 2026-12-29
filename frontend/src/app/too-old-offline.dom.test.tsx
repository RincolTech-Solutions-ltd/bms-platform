// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Issue #1715: the too-old screen comes up by itself, also on a phone that says wrongly that it is offline. It stood on "No internet" then, with no
// button. The server is asked before the phone is believed.

const REAL_LOCATION = Object.getOwnPropertyDescriptor(window, 'location')!;
const NO_INTERNET = 'No internet. The update goes on when the internet is back.';
const reload = vi.fn();
let healthz: () => Response | Promise<Response>;
let asked: number;
let stop: () => void;

const noLine = () => {
  throw new TypeError('Load failed');
};
const works = () => new Response('{}');
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const words = () => screen.getByRole('alertdialog').textContent;

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  reload.mockReset();
  sessionStorage.clear();
  asked = 0;
  healthz = works;
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } });
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
  vi.stubGlobal('fetch', async (path: string) => {
    if (path !== '/healthz') return noLine();
    asked++;
    return healthz();
  });
  const { AutoUpdateLayer, startAutoUpdate } = await import('./auto-update');
  render(<AutoUpdateLayer />);
  stop = startAutoUpdate();
});

afterEach(() => {
  stop();
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Object.defineProperty(window, 'location', REAL_LOCATION);
  Reflect.deleteProperty(window.navigator, 'onLine');
});

/** The server refuses the app as too old, as api/client.ts passes it on. */
const refused = async () => {
  const { forceUpdate } = await import('./auto-update');
  act(() => forceUpdate());
};

it('the phone says wrongly that it is offline: the update starts with no tap, and not a word of no internet', async () => {
  await refused();
  expect(words()).not.toContain('No internet');
  await pass(100);
  expect(words()).not.toContain('No internet');
  expect(reload).toHaveBeenCalledTimes(1);
});

it('the phone really is offline: it says so, loads nothing, and goes on by itself once the server answers, though the phone never says so', async () => {
  healthz = noLine;
  await refused();
  await pass(100);
  expect(words()).toContain(NO_INTERNET);
  await pass(35_000);
  expect(reload).not.toHaveBeenCalled();
  expect(words()).toContain(NO_INTERNET);
  healthz = works;
  await pass(11_000);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('a server that never answers: three seconds, then the words, and it is asked at most once every ten seconds', async () => {
  healthz = () => new Promise<Response>(() => undefined);
  await refused();
  await refused();
  await pass(2_900);
  expect(words()).not.toContain('No internet');
  await pass(200);
  expect(words()).toContain(NO_INTERNET);
  expect(asked).toBe(1);
  await pass(57_000);
  expect(asked).toBeLessThanOrEqual(7);
  expect(reload).not.toHaveBeenCalled();
});

it('the internet goes in the middle of an update: it goes on when the server answers, inside the same minute', async () => {
  const { forceUpdate } = await import('./auto-update');
  act(() => forceUpdate(async () => 'offline'));
  await pass(100);
  expect(words()).toContain(NO_INTERNET);
  await pass(11_000);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('still too old after the page loaded: the button comes, and the page does not load round and round', async () => {
  (await import('./stale-app')).claimReload();
  await refused();
  await pass(100);
  expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  healthz = noLine;
  await refused();
  await pass(100);
  expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  expect(reload).not.toHaveBeenCalled();
});

const phoneSays = (online: boolean) => Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: online });

/** What the too-old screen does with a cart on the page and a name half typed, and what is left of the draft that the form kept. */
async function withWork(online: boolean) {
  const { setUnsavedWork } = await import('./unsaved-work');
  phoneSays(online);
  setUnsavedWork('cart', true);
  sessionStorage.setItem('a-kept-draft', 'half a name');
  const field = document.body.appendChild(document.createElement('input'));
  field.value = 'half a name';
  field.focus();
  await refused();
  await pass(100);
  const seen = { loads: reload.mock.calls.length, says: words(), typed: field.value, draft: sessionStorage.getItem('a-kept-draft') };
  field.remove();
  setUnsavedWork('cart', false);
  return seen;
}

it('something typed: a phone that is wrong about its line gets just what a phone online gets, and the kept draft stays', async () => {
  const wrong = await withWork(false);
  stop();
  cleanup();
  vi.resetModules();
  reload.mockReset();
  sessionStorage.clear();
  const { AutoUpdateLayer, startAutoUpdate } = await import('./auto-update');
  render(<AutoUpdateLayer />);
  stop = startAutoUpdate();
  expect(wrong).toEqual(await withWork(true));
  expect(wrong).toMatchObject({ loads: 1, typed: 'half a name', draft: 'half a name' });
});

it('something typed and no line: nothing loads while it waits', async () => {
  healthz = noLine;
  expect(await withWork(false)).toMatchObject({ loads: 0, typed: 'half a name', draft: 'half a name' });
});

it('the asking ends when the update starts', async () => {
  healthz = noLine;
  await refused();
  await pass(100);
  healthz = works;
  await pass(11_000);
  expect(reload).toHaveBeenCalledTimes(1);
  const before = asked;
  await pass(60_000);
  expect(asked).toBe(before);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('the asking ends when the app goes away', async () => {
  healthz = noLine;
  await refused();
  await pass(100);
  stop();
  const before = asked;
  await pass(60_000);
  expect(asked).toBe(before);
  expect(reload).not.toHaveBeenCalled();
});

it.each([
  ['wrongly', works, 'Updating the app'],
  ['rightly', noLine, NO_INTERNET],
])('a new version is in charge under the button, and the phone says %s that it is offline (#1709)', async (_how, line, then) => {
  (await import('./stale-app')).claimReload();
  await refused();
  await pass(100);
  expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  healthz = line;
  const seen: string[] = [];
  const layer = new MutationObserver(() => void seen.push(words() ?? ''));
  layer.observe(document.body, { childList: true, subtree: true, characterData: true });
  await act(async () => (await import('./auto-update')).workerTookOver());
  await pass(1_000);
  layer.disconnect();
  expect(words()).toContain(then);
  expect(seen.some((w) => w.includes('No internet'))).toBe(line === noLine);
  expect(reload).toHaveBeenCalledTimes(line === works ? 1 : 0);
});

it('one question at a time: a refusal, the ten second look and the browser\'s own event meet while it is asked', async () => {
  healthz = noLine;
  await refused();
  await pass(100);
  let answer: (r: Response) => void = () => undefined;
  healthz = () => new Promise<Response>((done) => (answer = done));
  const before = asked;
  await pass(10_000);
  expect(asked).toBe(before + 1);
  await refused();
  window.dispatchEvent(new Event('online'));
  await pass(1_000);
  expect(asked).toBe(before + 1);
  healthz = works;
  answer(works());
  await pass(100);
  expect(reload).toHaveBeenCalledTimes(1);
});

it('an answer that comes once the update has begun changes nothing: "Updating the app" stays', async () => {
  healthz = noLine;
  await refused();
  await pass(100);
  let answer: (r: Response) => void = () => undefined;
  healthz = () => new Promise<Response>((done) => (answer = done));
  const before = asked;
  await pass(10_000);
  expect(asked).toBe(before + 1);
  const late = answer;
  // The line is back meanwhile, and a load begins that does not end.
  phoneSays(true);
  const { forceUpdate } = await import('./auto-update');
  const load = vi.fn(() => new Promise<never>(() => undefined));
  act(() => forceUpdate(load, () => true));
  expect(load).toHaveBeenCalledTimes(1);
  late(works());
  await pass(100);
  expect(words()).toContain('Updating the app');
  expect(words()).not.toContain('No internet');
  expect(load).toHaveBeenCalledTimes(1);
  expect(reload).not.toHaveBeenCalled();
});
