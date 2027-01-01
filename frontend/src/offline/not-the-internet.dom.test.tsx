// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mockMe } from '../api/retail-mock';
import { noInternetWords } from '../app/ui/EmptyChoice';
import { ScreenNotSaved } from '../app/stale-app';
import { UpdatingScreen } from '../app/updating-screen';
import { StaffContext } from '../areas/staff/context';
import { PhoneListNote } from '../areas/staff/retail/phone-items';
import { usePatientLabel } from '../areas/staff/route';
import { OfflineBanner } from '../areas/staff/top-bar';
import { createConnectivity, PING_TIMEOUT_MS } from './connectivity';
import { OfflineFormNote, useEntrySave } from './keep-entry';
import { Reach, notTheInternet, useBackWords } from './not-the-internet';
import { OfflineProvider } from './offline-context';
import { OfflineNote } from './offline-sale';
import { buildInCharge, lookAtWorker } from './readiness';
import { testOffline } from './test-kit';

// Issue #1760 (ADR-088 decision 16): with a dead worker nothing reaches the server though the internet works, so "No internet" is not said. It is
// said as before when the line is dead and the worker lives. What is kept on the phone is the same in both. Invented figures.

const NO_NET = /No internet|You are offline|internet is back|back online/;
let sw: EventTarget & { controller: unknown };
/** A worker in charge that answers at once, or never. */
const put = (alive: boolean) => {
  sw.controller = { scriptURL: 'https://shop.example/sw.js', postMessage: (_m: unknown, [port]: { postMessage: (d: unknown) => void }[]) => void (alive && port!.postMessage('00000000000000a1')) };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('MessageChannel', class {
    port1 = { onmessage: null as ((event: { data: unknown }) => void) | null, close: () => undefined };
    port2 = { postMessage: (data: unknown) => this.port1.onmessage?.({ data }) };
  });
  sw = Object.assign(new EventTarget(), { controller: null });
  Object.defineProperty(window.navigator, 'serviceWorker', { configurable: true, value: sw });
});
afterEach(async () => {
  cleanup();
  put(true);
  // Whatever still looks ends, and hears that the worker is there.
  await vi.advanceTimersByTimeAsync(10_000);
  await lookAtWorker();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window.navigator, 'serviceWorker');
});

const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
/** No request of the app gets an answer, as with a dead worker or a dead line; the browser says that there is a network. */
const cutOff = () => createConnectivity({ ping: () => new Promise(() => undefined), navigatorOnline: () => true, addListener: () => () => undefined, every: () => () => undefined });

it.each([['the worker is dead', false], ['the line is dead', true]])('%s: both are offline for what is kept on the phone, and only the second is said to be the internet', async (_, alive) => {
  put(alive);
  const connectivity = cutOff();
  const asked = connectivity.check();
  await later(2 * PING_TIMEOUT_MS + 100);
  expect(await asked).toBe(false);
  expect(connectivity.online()).toBe(false);
  // Known by the time that offline is believed.
  expect(notTheInternet()).toBe(!alive);

  const me = mockMe('sales');
  const offline = testOffline(me, { online: false })!;
  const branch = me.branches?.[0]?.id ?? '';
  render(
    <OfflineProvider value={offline}>
      <OfflineBanner me={me} />
      <OfflineNote branchId={branch} />
      <OfflineFormNote what="expense" />
      <PhoneListNote why="offline" at={Date.now()} onRetry={() => undefined} />
      <ScreenNotSaved />
      <UpdatingScreen state="offline" />
      <p>{noInternetWords('units')}</p>
    </OfflineProvider>,
  );
  const label = renderHook(() => usePatientLabel(true));
  await later(9_000);
  const said = `${document.body.textContent} ${label.result.current.label}`;
  if (alive) {
    expect(said).not.toContain('BMS cannot be reached');
    expect(said.match(/No internet/g)?.length).toBe(6);
    expect(said.match(/You are offline\./g)?.length).toBe(3);
  } else {
    expect(said).not.toMatch(NO_NET);
    expect(said.match(/BMS cannot be reached/g)?.length).toBe(9);
    expect(said).toContain('This expense is kept on this phone and sent when BMS answers again.');
    expect(said).toContain('This sale is kept on this phone and sent when BMS answers again.');
  }

  const { result } = renderHook(() => useEntrySave(), { wrapper: ({ children }) => <StaffContext.Provider value={{ me, branch }}><OfflineProvider value={offline}>{children}</OfflineProvider></StaffContext.Provider> });
  const send = vi.fn();
  await act(async () => void (await result.current.save({ kind: 'expense', key: 'k1', branchId: branch, detail: 'Test', body: { branch_id: branch, amount_minor: 500 } } as never, send)));
  expect(send).not.toHaveBeenCalled();
  expect((await offline.store.outbox(offline.scope)).map((i) => [i.id, i.state])).toEqual([['k1', 'queued']]);
});

it('a slow start of the worker is put right by itself, and a new worker too', async () => {
  put(false);
  render(<PhoneListNote why="offline" at={Date.now()} onRetry={() => undefined} />);
  await later(1_600);
  expect(screen.getByRole('status').textContent).toMatch(/^BMS cannot be reached, so this is the list saved on this phone/);
  put(true);
  await later(3_100);
  expect(screen.getByRole('status').textContent).toMatch(/^No internet, so this is the list/);
  put(false);
  void lookAtWorker();
  await later(20_000);
  expect(notTheInternet()).toBe(true);
  put(true);
  act(() => void sw.dispatchEvent(new Event('controllerchange')));
  await later(10);
  expect(notTheInternet()).toBe(false);
});

it('a worker that goes silent again and again is listened for once (issue #1770)', async () => {
  const add = vi.spyOn(sw, 'addEventListener');
  for (let times = 0; times < 3; times += 1) {
    put(false);
    void lookAtWorker();
    await later(10_000);
    expect(notTheInternet()).toBe(true);
    put(true);
    await lookAtWorker();
    expect(notTheInternet()).toBe(false);
  }
  const heard = add.mock.calls.filter(([of]) => of === 'controllerchange').map(([, by]) => by);
  expect(heard.length).toBeGreaterThan(0);
  // The same listener added twice is one listener.
  expect(new Set(heard).size).toBe(1);
});

it('a phone that itself says that it has no network has no internet, whatever the worker does', async () => {
  put(false);
  void lookAtWorker();
  await later(1_600);
  expect(noInternetWords('units')).toMatch(/^BMS cannot be reached/);
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  expect(noInternetWords('units')).toMatch(/^No internet/);
});

// Issue #1766.
it('a worker that takes over during the last look is asked too, and what the old one said, or did not, does not count', async () => {
  put(false);
  void lookAtWorker();
  await later(4_600);
  expect(notTheInternet()).toBe(true);
  // In the fourth look, the last one.
  put(true);
  act(() => void sw.dispatchEvent(new Event('controllerchange')));
  await later(1_500);
  expect(notTheInternet()).toBe(false);
});

it('an old worker that answers as a silent one takes over does not speak for it', async () => {
  let answer: (d: unknown) => void = () => undefined;
  sw.controller = { scriptURL: 'https://shop.example/sw.js', postMessage: (_m: unknown, [port]: { postMessage: (d: unknown) => void }[]) => void (answer = (d) => port!.postMessage(d)) };
  void lookAtWorker();
  await later(100);
  put(false);
  answer('00000000000000a1');
  await later(1_600);
  expect(notTheInternet()).toBe(true);
});

it('a browser that refuses a message to a replaced worker gets no answer, and leaves no error', async () => {
  sw.controller = { postMessage: () => { throw new DOMException('replaced', 'InvalidStateError'); } };
  await expect(buildInCharge()).resolves.toBe('');
});

it('the sentences of the screens change with the worker, and what comes back is said in the words before it', async () => {
  put(false);
  const Both = ({ back }: { back: boolean }) => { const words = useBackWords(back); return <p role="note">{back ? words : <Reach>You are offline. It is sent when the phone is back online.</Reach>}</p>; };
  const view = render(<Both back={false} />);
  const said = () => screen.getByRole('note').textContent;
  expect(said()).toBe('You are offline. It is sent when the phone is back online.');
  await later(1_600);
  expect(said()).toBe('BMS cannot be reached. It is sent when BMS answers again.');
  put(true);
  await later(3_100);
  // The worker is there before the server has answered.
  expect(said()).toMatch(/^You are offline/);
  view.rerender(<Both back />);
  expect(said()).toBe('BMS answers again.');
  // The next cut is the internet's own.
  view.rerender(<Both back={false} />);
  view.rerender(<Both back />);
  expect(said()).toBe('The internet is back.');
});
