// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Issue #1709: every case of the button of "A new version of the app is ready.", and of Try again on the update screen over it, as in the table of the
// pull request. The builds are invented.

const OWN = '00000000000000a1';
const NEXT = '00000000000000b2';
const REAL_LOCATION = Object.getOwnPropertyDescriptor(window, 'location')!;
const LOAD = 'Load the page again';
const UPDATING = 'Updating the app';
const FAILED = 'The app could not finish updating';
const READY = `A new version of the app is ready.${LOAD}`;
const OFFLINE = `You are offline. The app will update when you are back online.${LOAD}`;
const UNSAVED = `The app must load again to open this page. Anything you have not saved may be lost.${LOAD}`;
const reload = vi.fn();
let line: boolean;

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const phoneSays = (online: boolean) => Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: online });
const PHONE = {
  online: () => void ((line = true), phoneSays(true)),
  offline: () => void ((line = false), phoneSays(false)),
  'wrongly offline': () => void ((line = true), phoneSays(false)),
};
type Phone = keyof typeof PHONE;
const text = async (on: boolean) => (await import('./unsaved-work')).setUnsavedWork('a form', on);
/** What stands: the words of the screen with its button, or the title of the update screen. */
const sees = () => screen.queryByRole('alertdialog')?.querySelector('p')?.textContent ?? screen.queryByRole('alert')?.textContent;
const tap = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await pass(100);
};
const internetBack = async () => {
  PHONE.online();
  window.dispatchEvent(new Event('online'));
  await pass(100);
};
/** The next page load does not go: the update screen offers Try again. */
const loadFails = () =>
  reload.mockImplementationOnce(() => {
    throw new Error('the page did not go');
  });

async function newVersion(loadsByItself: boolean) {
  // Its one load by itself is used up, unless the case is about that.
  if (!loadsByItself) sessionStorage.setItem('bms.newVersionLoad', OWN);
  const { RouteError } = await import('./stale-app');
  const { ScreenFileLost } = await import('./screen-files');
  const error = new ScreenFileLost(true, null, async () => undefined);
  render(<RouteError {...({ error } as unknown as Parameters<typeof RouteError>[0])} />);
  await pass(100);
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  reload.mockReset();
  sessionStorage.clear();
  document.head.innerHTML = `<meta name="bms-build" content="${OWN}">`;
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  PHONE.online();
  vi.stubGlobal('fetch', async (path: string) => {
    if (!line) throw new TypeError('Load failed');
    return path === '/app-build.json' ? Response.json({ build: NEXT }) : new Response('{}');
  });
});

afterEach(async () => {
  cleanup();
  await text(false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  Object.defineProperty(window, 'location', REAL_LOCATION);
  Reflect.deleteProperty(window.navigator, 'onLine');
});

/** The phone, then what the tap shows and how often it loads, then the same once the internet is back (only for a phone that was offline). */
type Row = [phone: Phone, after: string, loads: number, back?: [string, number]];
const check = async ([phone, after, loads, back]: Row, tapNow: () => Promise<void>) => {
  PHONE[phone]();
  const before = reload.mock.calls.length;
  await tapNow();
  expect(sees()).toBe(after);
  expect(reload.mock.calls.length - before).toBe(loads);
  if (!back) return;
  await internetBack();
  expect([sees(), reload.mock.calls.length - before]).toEqual(back);
};

describe('Load the page again', () => {
  it.each<Row>([
    ['online', UPDATING, 1],
    ['wrongly offline', UPDATING, 1],
    ['offline', OFFLINE, 0, [UPDATING, 1]],
  ])('no text on the page, the phone is %s', async (...row) => {
    await newVersion(false);
    await check(row, () => tap(LOAD));
  });

  it.each<Row>([
    ['online', UNSAVED, 0],
    ['wrongly offline', UNSAVED, 0],
    ['offline', OFFLINE, 0, [READY, 0]],
  ])('text, and nothing said yet, the phone is %s', async (...row) => {
    await newVersion(false);
    await text(true);
    await check(row, () => tap(LOAD));
  });

  it.each<Row>([
    ['online', UPDATING, 1],
    ['wrongly offline', UPDATING, 1],
    ['offline', OFFLINE, 0, [READY, 0]],
  ])('text, and the words were read, the phone is %s', async (...row) => {
    await newVersion(false);
    await text(true);
    await tap(LOAD);
    await pass(1_100);
    await check(row, () => tap(LOAD));
  });
});

describe('Try again on the update screen, after a load that did not go', () => {
  /** What brought the update screen: a load by the app, a tap with no text on the page, or one after the words were read. */
  const begun = {
    'the app itself': () => newVersion(true),
    'a tap': async () => {
      await newVersion(false);
      await tap(LOAD);
    },
    'a tap that agreed': async () => {
      await newVersion(false);
      await text(true);
      await tap(LOAD);
      await pass(1_100);
      await tap(LOAD);
    },
  };
  type From = keyof typeof begun;
  const fails = async (from: From) => {
    loadFails();
    await begun[from]();
    expect(sees()).toBe(FAILED);
  };
  const again = () => tap('Try again');
  const each = (froms: From[], rows: Row[]) => froms.flatMap((from) => rows.map((row) => [from, ...row] as [From, ...Row]));

  it.each(each(['the app itself', 'a tap'], [
    ['online', UPDATING, 1],
    ['wrongly offline', UPDATING, 1],
    ['offline', OFFLINE, 0, [UPDATING, 1]],
  ]))('no text, begun by %s, the phone is %s', async (from, ...row) => {
    await fails(from);
    await check(row, again);
  });

  it.each(each(['a tap that agreed'], [
    ['online', UPDATING, 1],
    ['wrongly offline', UPDATING, 1],
    ['offline', OFFLINE, 0, [READY, 0]],
  ]))('text, begun by %s, the phone is %s', async (from, ...row) => {
    await fails(from);
    await check(row, again);
  });

  it.each(each(['the app itself', 'a tap'], [
    ['online', UNSAVED, 0],
    ['wrongly offline', UNSAVED, 0],
    ['offline', OFFLINE, 0, [READY, 0]],
  ]))('text typed behind it, begun by %s, the phone is %s', async (from, ...row) => {
    await fails(from);
    await text(true);
    await check(row, again);
    if (row[0] === 'offline') return;
    // The words are read now: the next tap loads.
    await pass(1_100);
    await tap(LOAD);
    expect(sees()).toBe(UPDATING);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('the same on a screen that could not open: text typed behind it is not lost, and no internet is said', async () => {
    const { RouteError } = await import('./stale-app');
    render(<RouteError {...({ error: new Error('a fault') } as unknown as Parameters<typeof RouteError>[0])} />);
    loadFails();
    await tap(LOAD);
    expect(sees()).toBe(FAILED);
    await text(true);
    await check(['online', UNSAVED, 0], again);
    // The first load, which waited to see the page go, ends only now.
    await pass(16_000);
    expect(sees()).toBe(UNSAVED);
    await text(false);
    await pass(400);
    loadFails();
    await tap(LOAD);
    await check(['offline', `This screen could not open. You are offline. Try again when you are back online.${LOAD}`, 0], again);
  });
});
