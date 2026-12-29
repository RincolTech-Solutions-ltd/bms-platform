// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// A worker in charge that answers nothing at all gets a new one in its place (issue #1747, ADR-088 decision 16), on the word of the worker alone.

type Worker = { scriptURL: string; says: number | null; asked: number; postMessage: (message: { type: string }, ports: { postMessage: (data: unknown) => void }[]) => void };
/** `says`: after how many ms it answers, null for never. */
const aWorker = (says: number | null, script = '/sw.js'): Worker => {
  const worker: Worker = {
    scriptURL: `https://shop.example${script}`,
    says,
    asked: 0,
    postMessage: (_message, [port]) => {
      worker.asked += 1;
      if (worker.says !== null) setTimeout(() => port!.postMessage('00000000000000a1'), worker.says);
    },
  };
  return worker;
};
let sw: EventTarget & { controller: Worker | null; register: ReturnType<typeof vi.fn> };
const put = (worker: Worker | null) => {
  sw.controller = worker;
  sw.dispatchEvent(new Event('controllerchange'));
};
const readiness = () => import('./readiness');

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal('MessageChannel', class {
    port1 = { onmessage: null as ((event: { data: unknown }) => void) | null, close: () => undefined };
    port2 = { postMessage: (data: unknown) => this.port1.onmessage?.({ data }) };
  });
  sw = Object.assign(new EventTarget(), { controller: null, register: vi.fn(async (script: string) => (put(aWorker(0, script)), {})) });
  Object.defineProperty(window.navigator, 'serviceWorker', { configurable: true, value: sw });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window.navigator, 'serviceWorker');
});

it.each([['/sw.js', '/sw.js?again'], ['/sw.js?again', '/sw.js']])('nothing for 4 seconds from the worker of %s: %s is registered, in the same scope', async (old, script) => {
  sw.controller = aWorker(null, old);
  const { reviveWorker } = await readiness();
  const done = reviveWorker();
  await vi.advanceTimersByTimeAsync(3_990);
  expect(sw.register).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(20);
  expect(sw.register.mock.calls).toEqual([[script, { scope: '/' }]]);
  expect(await done).toBe(true);
});

it('a worker that answers late on a slow phone is left alone, and asked again another time', async () => {
  const worker = (sw.controller = aWorker(3_500));
  const { reviveWorker } = await readiness();
  const first = reviveWorker();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await first).toBe(false);
  // It dies later in the life of the page.
  worker.says = null;
  const second = reviveWorker();
  await vi.advanceTimersByTimeAsync(4_010);
  expect(await second).toBe(true);
  expect(sw.register).toHaveBeenCalledTimes(1);
});

it('once in the life of a page: the new worker is not blamed for the old one, nor replaced itself', async () => {
  sw.controller = aWorker(null);
  const { reviveWorker } = await readiness();
  const both = Promise.all([reviveWorker(), reviveWorker()]);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await both).toEqual([true, true]);
  put(aWorker(null, '/sw.js?again'));
  const later = reviveWorker();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(await later).toBe(false);
  expect(sw.register).toHaveBeenCalledTimes(1);
});

it('another tab was first: this one registers nothing', async () => {
  sw.controller = aWorker(null);
  const { reviveWorker } = await readiness();
  const done = reviveWorker();
  await vi.advanceTimersByTimeAsync(2_000);
  put(aWorker(0, '/sw.js?again'));
  await vi.advanceTimersByTimeAsync(3_000);
  expect(await done).toBe(true);
  expect(sw.register).not.toHaveBeenCalled();
});

it.each([
  ['cannot be fetched', async () => Promise.reject(new TypeError('Load failed'))],
  ['does not take over', async () => ({})],
])('the new worker %s: said within 10 seconds, and not tried again', async (_words, register) => {
  sw.controller = aWorker(null);
  sw.register.mockImplementation(register);
  const { reviveWorker } = await readiness();
  const done = reviveWorker();
  await vi.advanceTimersByTimeAsync(14_010);
  expect(await done).toBe(false);
  expect(await reviveWorker()).toBe(false);
  expect(sw.register).toHaveBeenCalledTimes(1);
});

it('a browser that keeps the installed worker waiting, as Chromium does: 3 seconds after it is installed nobody waits for it', async () => {
  sw.controller = aWorker(null);
  const next = Object.assign(new EventTarget(), { state: 'installing' });
  sw.register.mockImplementation(async () => ({ installing: next }));
  const { reviveWorker } = await readiness();
  const ended = vi.fn();
  void reviveWorker().then(ended);
  await vi.advanceTimersByTimeAsync(5_000);
  next.state = 'installed';
  next.dispatchEvent(new Event('statechange'));
  await vi.advanceTimersByTimeAsync(2_900);
  expect(ended).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  expect(ended.mock.calls).toEqual([[false]]);
});

it('no worker in charge: nothing to do, now or once there is one', async () => {
  const { reviveWorker } = await readiness();
  expect(await reviveWorker()).toBe(false);
  sw.controller = aWorker(null);
  const done = reviveWorker();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await done).toBe(true);
});
