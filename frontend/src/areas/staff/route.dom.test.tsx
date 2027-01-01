// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, type Me } from '../../api/client';
import { mockMe } from '../../api/retail-mock';
import { router as appRouter } from '../../app/router';
import { saveBranch } from '../../auth/branch';
import { endMainEntry, markLogoutPending, openMainAddress, setAccessToken } from '../../auth/session';
import { noteLineMoved } from '../../offline/connectivity';
import { storedOrDefaultBranch } from './branch-picker';
import { PATIENT_LOADING_MS, PATIENT_SIGNING_OUT_LABEL, usePatientFallbackProfile, usePatientLabel, useSessionRestore } from './route';

// Issue #1032's must-fix: a refresh that itself succeeded, with the profile read or the stock read still hanging
// past the patient backstop, must go on with what this phone already has, not only relabel the loader forever.
// `usePatientLabel`'s own timing is `connectivity.test.ts`'s and `session.test.ts`'s pattern (fake timers, the exact
// boundary); the real gate (StaffLayout, route.tsx) and the fixture that drives it in a real browser
// (offline-start.layout.test.ts) both call these same two hooks, so this proves the piece a Playwright wait cannot
// without spending real seconds on it.

// Node's Request takes no address without a host, which the real client uses; it keeps the class it finds when it is made, so before the imports.
vi.hoisted(() => {
  const Base = globalThis.Request;
  globalThis.Request = class extends Base {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(typeof input === 'string' ? new URL(input, 'http://shop.test') : input, init);
    }
  };
});

const saved = vi.hoisted(() => ({ profile: null as Me | null }));
vi.mock('../../offline/offline-context', async (original) => ({
  ...(await original<typeof import('../../offline/offline-context')>()),
  lastProfile: async () => saved.profile,
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks(); // Before the real timers: the spy on the faked clock goes back first.
  vi.useRealTimers();
  vi.unstubAllGlobals();
  saved.profile = null;
  window.localStorage.clear();
  endMainEntry();
  setAccessToken(null);
});

/** Fake timers, with the app opened this long before the loader first showed. */
function fakeTimers(openFor = 0): void {
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockReturnValue(openFor);
}

function Harness({ blocked, have }: { blocked: boolean; have: boolean }) {
  const { label, patient } = usePatientLabel(blocked);
  const fallback = usePatientFallbackProfile(patient, have);
  return <div data-testid="state">{JSON.stringify({ label, patient, fallback: fallback?.user_id ?? null })}</div>;
}

const state = () => JSON.parse(screen.getByTestId('state').textContent ?? '{}') as { label: string; patient: boolean; fallback: string | null };

/** A token `signedInUser()` reads back as `userId`, the same shape session.test.ts's own token-reading test builds. */
function tokenFor(userId: string): string {
  const part = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${part({ alg: 'none' })}.${part({ sub: userId, knd: 'staff' })}.sig`;
}

describe('the patient backstop goes on with what is saved, not only a new label (issue #1032)', () => {
  it('asks for the saved profile only once patient, and only while there still is none', async () => {
    fakeTimers();
    saved.profile = mockMe('sales');
    render(<Harness blocked have={false} />);
    expect(state()).toMatchObject({ label: 'Loading', patient: false, fallback: null });
    await act(() => vi.advanceTimersByTimeAsync(PATIENT_LOADING_MS - 1));
    expect(state().patient).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(state().patient).toBe(true);
    expect(state().label).toBe('No internet. Opening what is saved on this phone.');
    expect(state().fallback).toBe(saved.profile.user_id);
  });

  it.each([
    [0, 8_000],
    [1_700, 6_300],
    [2_000, 6_000],
    // A phone that needed longer to start still gives one request its whole time.
    [5_000, 6_000],
  ])('counts from opening the app (issue #1587): open for %i ms already and nothing answered, it goes on after %i ms', async (openFor, wait) => {
    fakeTimers(openFor);
    saved.profile = mockMe('sales');
    render(<Harness blocked have={false} />);
    await act(() => vi.advanceTimersByTimeAsync(wait - 1));
    expect(state().patient).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(state().fallback).toBe(saved.profile.user_id);
  });

  it('a slow line that answers keeps the whole wait, however long the app took to start', async () => {
    fakeTimers(5_000);
    render(<Harness blocked have={false} />);
    for (let i = 0; i < 2; i++) {
      await act(() => vi.advanceTimersByTimeAsync(2_600));
      act(() => noteLineMoved());
    }
    await act(() => vi.advanceTimersByTimeAsync(PATIENT_LOADING_MS - 5_200 - 1));
    expect(state().patient).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(state().patient).toBe(true);
  });

  it('never asks once a real profile already arrived', async () => {
    fakeTimers();
    saved.profile = mockMe('sales');
    render(<Harness blocked have={true} />);
    await act(() => vi.advanceTimersByTimeAsync(PATIENT_LOADING_MS));
    expect(state().fallback).toBeNull();
  });

  it('clears back to "Loading" and drops the fallback the moment blocked clears', async () => {
    fakeTimers();
    saved.profile = mockMe('sales');
    const { rerender } = render(<Harness blocked have={false} />);
    await act(() => vi.advanceTimersByTimeAsync(PATIENT_LOADING_MS));
    expect(state().patient).toBe(true);
    rerender(<Harness blocked={false} have={false} />);
    expect(state()).toMatchObject({ label: 'Loading', patient: false, fallback: null });
  });

  it('has nothing to go on with when this device never saved one: the fallback stays null', async () => {
    fakeTimers();
    saved.profile = null;
    render(<Harness blocked have={false} />);
    await act(() => vi.advanceTimersByTimeAsync(PATIENT_LOADING_MS));
    expect(state().fallback).toBeNull();
  });

  // JUSTIFICATION-A3: three narrow new cases the review of this PR raised (a different person's saved data under a
  // live token for someone else, that same data still offered to its own person, and a profile revived mid an
  // offline sign-out); none has a smaller home than this describe block's own fallback tests above.
  it("never offers a different person's saved profile under a live token for someone else", async () => {
    fakeTimers();
    setAccessToken(tokenFor('00000000-0000-4000-8000-00000000000b'));
    saved.profile = { ...mockMe('sales'), user_id: '00000000-0000-4000-8000-00000000000a' };
    render(<Harness blocked have={false} />);
    await act(() => vi.advanceTimersByTimeAsync(PATIENT_LOADING_MS));
    expect(state().fallback).toBeNull();
  });

  it("still offers the saved profile once it is the live token's own person", async () => {
    fakeTimers();
    setAccessToken(tokenFor('00000000-0000-4000-8000-00000000000a'));
    saved.profile = { ...mockMe('sales'), user_id: '00000000-0000-4000-8000-00000000000a' };
    render(<Harness blocked have={false} />);
    await act(() => vi.advanceTimersByTimeAsync(PATIENT_LOADING_MS));
    expect(state().fallback).toBe('00000000-0000-4000-8000-00000000000a');
  });

  it('never offers a saved profile while an offline sign-out is still ending its session', async () => {
    fakeTimers();
    markLogoutPending();
    saved.profile = mockMe('sales');
    render(<Harness blocked have={false} />);
    await act(() => vi.advanceTimersByTimeAsync(PATIENT_LOADING_MS));
    expect(state().fallback).toBeNull();
  });

  // Review of this PR: a late, abandoned rotation (ADR-146 decision 1) can land under a different person's cookie
  // at any time, including between renders; the check must run fresh on every render, not only once some effect
  // next happens to catch up, or a render on the stale fallback under the new token would still go out.
  it("re-checks on every render with no asynchronous lag, dropping a fallback that is no longer that person's", async () => {
    fakeTimers();
    saved.profile = { ...mockMe('sales'), user_id: '00000000-0000-4000-8000-00000000000a' };
    const { rerender } = render(<Harness blocked have={false} />);
    await act(() => vi.advanceTimersByTimeAsync(PATIENT_LOADING_MS));
    expect(state().fallback).toBe('00000000-0000-4000-8000-00000000000a');
    setAccessToken(tokenFor('00000000-0000-4000-8000-00000000000b'));
    // No timer advance at all: a plain rerender must already drop it, since the check is made inline at render time.
    rerender(<Harness blocked have={false} />);
    expect(state().fallback).toBeNull();
  });
});

describe('the branch to go on with once patient and the stock read still has not answered (issue #1032)', () => {
  const me = mockMe('sales');

  it('is the stored choice when there is one', () => {
    saveBranch(me.user_id ?? '', me.branches?.[1]?.id ?? '');
    expect(storedOrDefaultBranch(me)).toBe(me.branches?.[1]?.id);
  });

  it('is the same best guess initialBranch already makes with no stock information, with none stored', () => {
    expect(storedOrDefaultBranch(me)).toBe(me.default_branch_id);
  });
});

function RestoreHarness({ token, seed }: { token: string | null; seed: Me | null }) {
  const { offlineMe, setOfflineMe } = useSessionRestore(token, true, async () => undefined);
  // mock=true: the hook's own restore effect never touches offlineMe, isolating the token-mismatch effect under test.
  useEffect(() => {
    setOfflineMe(seed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <div data-testid="restore-state">{offlineMe?.user_id ?? 'null'}</div>;
}

describe('a late, abandoned rotation never leaves offlineMe under a token that is no longer its own (issue #1032)', () => {
  it('drops a stale offlineMe once a live token for a different person arrives', () => {
    const seed = { ...mockMe('sales'), user_id: '00000000-0000-4000-8000-00000000000a' } as Me;
    const { rerender } = render(<RestoreHarness token={null} seed={seed} />);
    expect(screen.getByTestId('restore-state').textContent).toBe('00000000-0000-4000-8000-00000000000a');
    const tokenB = tokenFor('00000000-0000-4000-8000-00000000000b');
    setAccessToken(tokenB);
    rerender(<RestoreHarness token={tokenB} seed={seed} />);
    expect(screen.getByTestId('restore-state').textContent).toBe('null');
  });

  it('keeps offlineMe once the live token is its own person', () => {
    const seed = { ...mockMe('sales'), user_id: '00000000-0000-4000-8000-00000000000a' } as Me;
    const { rerender } = render(<RestoreHarness token={null} seed={seed} />);
    const tokenA = tokenFor('00000000-0000-4000-8000-00000000000a');
    setAccessToken(tokenA);
    rerender(<RestoreHarness token={tokenA} seed={seed} />);
    expect(screen.getByTestId('restore-state').textContent).toBe('00000000-0000-4000-8000-00000000000a');
  });
});

// JUSTIFICATION-A3: the review's own M1 scenario (opening stuck on a hung /me past the patient backstop) is only
// provable by mounting the real StaffLayout gate through the real router, the smallest harness for that being
// sign-out-offline.dom.test.tsx's own proven pattern; nothing smaller already covers `opening`.
describe('the real StaffLayout gate gets past opening too, not only profileNow and ready (issue #1032)', () => {
  // modules: ['lending'], never 'retail', so worksOffline(me) is false and mounting never starts the real
  // browserServices (IndexedDB, connectivity) this test has no need of (sign-out-offline.dom.test.tsx's own pattern).
  const stuck: Me = {
    user_id: '00000000-0000-4000-8000-0000000000c1',
    full_name: 'Test Seller 02',
    kind: 'staff',
    permissions: [],
    modules: ['lending'],
    branches: [],
    tours: { 'tours-off': { status: 'dismissed', version: 1 } },
  } as unknown as Me;

  it('opens on the saved profile even with a main-address opening still stuck on a hung /me', async () => {
    // Real timers (unlike the hook-level tests above): the router's own lazy route module and the 8 second
    // backstop both need real wall-clock time to settle, the same as sign-out-offline.dom.test.tsx's own real mount.
    saved.profile = stuck;
    setAccessToken('test-token-1032');
    // Sets mainEntryPending() true before StaffLayout's useMainEntry reads it on mount, the same as the shop's own
    // main address does (ADR-132): opening then only ever clears once useMainEntry sees a live, non-fallback profile.
    void openMainAddress(async () => undefined);
    vi.spyOn(api, 'GET').mockImplementation((() => new Promise(() => undefined)) as never);
    const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff'] }) });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('button', { name: /^Me, menu for / }, { timeout: 10_000 })).toBeTruthy();
    expect(screen.queryByText('Could not load your profile.')).toBeNull();
  }, 15_000);

  // Issue #1032 review, nice-to-have: usePatientFallbackProfile already refuses a saved profile while an offline
  // sign-out is still ending its session, so nothing is about to open; the label past 8 seconds must say so plainly,
  // never the "opening what is saved" words that promise a screen this case never reaches.
  it('says it is finishing the sign-out, never "opening what is saved", while one is still ending offline', async () => {
    markLogoutPending();
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)));
    const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff'] }) });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText(PATIENT_SIGNING_OUT_LABEL, {}, { timeout: 10_000 })).toBeTruthy();
  }, 15_000);
});

// The real shell, the real client and the real timers: only the network is the test's own. The app has been open for five seconds already, so
// six seconds of silence would open what is saved.
describe('a slow line that does answer opens the live profile, never the saved one (issue #1587)', () => {
  const A = '00000000-0000-4000-8000-0000000000a1';
  const person = (full_name: string) => ({
    user_id: A, full_name, kind: 'staff', permissions: [], modules: ['lending'], branches: [], tours: { 'tours-off': { status: 'dismissed', version: 1 } },
  } as unknown as Me);
  const after = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
  const headers = { 'Content-Type': 'application/json', 'Bms-Build': 'x' };
  const live = JSON.stringify(person('Test Seller Live'));

  it.each([
    ['its headers come after 3 s and its body after 7', () => after(3_000).then(() => new Response(new ReadableStream({
      start: (body) => void after(4_000).then(() => {
        body.enqueue(new TextEncoder().encode(live));
        body.close();
      }),
    }), { headers }))],
    ['the first try is lost at once and the second is answered after 5.5 s', (tried: number) => (tried === 1
      ? Promise.reject(new TypeError('Failed to fetch'))
      : after(5_500).then(() => new Response(live, { headers })))],
  ])('%s', async (_, answer) => {
    const now = performance.now.bind(performance);
    vi.spyOn(performance, 'now').mockImplementation(() => now() + 5_000);
    saved.profile = person('Test Seller Saved');
    let tried = 0;
    vi.stubGlobal('fetch', vi.fn((asked: RequestInfo | URL) => {
      const url = asked instanceof Request ? asked.url : String(asked);
      if (url.includes('/auth/refresh')) return Promise.resolve(new Response(JSON.stringify({ access_token: tokenFor(A) }), { headers }));
      return url.endsWith('/api/v1/me') ? answer(++tried) : new Promise(() => undefined);
    }));
    const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/more'] }) });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: 1 } } })}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    const menu = await screen.findByRole('button', { name: /^Me, menu for / }, { timeout: 12_000 });
    expect(menu.getAttribute('aria-label')).toContain('Test Seller Live');
    expect(tried).toBeGreaterThan(0);
  }, 20_000);
});

describe('a renewed sign-in keeps the page (issue #1537)', () => {
  const A = '00000000-0000-4000-8000-0000000000a1';
  const B = '00000000-0000-4000-8000-0000000000b1';
  const person = (user_id: string, full_name: string): Me => ({
    user_id, full_name, kind: 'staff', permissions: [], modules: ['lending'], branches: [], tours: { 'tours-off': { status: 'dismissed', version: 1 } },
  } as unknown as Me);
  /** Another token of the same person: what a renewal gives. */
  const renewed = (userId: string) => tokenFor(userId).replace(/sig$/, 'sig2');

  /** Opens the staff area as `first`; every later read of the profile waits until `answer` is called. */
  async function open(first: Me) {
    const waiting: ((me: Me) => void)[] = [];
    let asked = 0;
    let settings = 0;
    vi.spyOn(api, 'GET').mockImplementation(((path: string) => {
      if (path === '/api/v1/settings') settings += 1;
      if (path !== '/api/v1/me') return new Promise(() => undefined);
      const reply = (me: Me) => ({ data: me, response: new Response(null, { status: 200 }) });
      asked += 1;
      return asked === 1 ? Promise.resolve(reply(first)) : new Promise((resolve) => waiting.push((me) => resolve(reply(me))));
    }) as never);
    setAccessToken(tokenFor(first.user_id ?? ''));
    const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff'] }) });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    const menu = await screen.findByRole('button', { name: /^Me, menu for / }, { timeout: 10_000 });
    return { menu, asked: () => asked, settings: () => settings, answer: (me: Me) => waiting.splice(0).forEach((w) => w(me)) };
  }

  it('for the same person: nothing on screen is built again, and the profile is read again behind it', async () => {
    const shop = await open(person(A, 'Test Seller 02'));
    act(() => setAccessToken(renewed(A)));
    // The new read has no answer yet: the very same button is still on the page.
    await waitFor(() => expect(shop.asked()).toBe(2));
    expect(shop.menu.isConnected).toBe(true);
    await act(async () => shop.answer(person(A, 'Test Seller 03')));
    await waitFor(() => expect(shop.menu.getAttribute('aria-label') ?? shop.menu.textContent).toContain('Test Seller 03'));
    expect(shop.menu.isConnected).toBe(true);
    expect(shop.asked()).toBe(2);
  }, 15_000);

  it('for another person: the last one is gone at once, before the new profile has answered', async () => {
    const shop = await open(person(A, 'Test Seller 02'));
    act(() => setAccessToken(tokenFor(B)));
    expect(shop.menu.isConnected).toBe(false);
    expect(document.body.textContent).not.toContain('Test Seller 02');
    await waitFor(() => expect(shop.asked()).toBe(2));
    await act(async () => shop.answer(person(B, 'Test Seller 04')));
    expect((await screen.findByRole('button', { name: /^Me, menu for / })).getAttribute('aria-label') ?? '').toContain('Test Seller 04');
  }, 15_000);

  it('with a right taken away meanwhile: what is on screen is read again, and with the same rights it is not', async () => {
    const manager = (permissions: string[]) => ({ ...person(A, 'Test Seller 02'), permissions }) as Me;
    const shop = await open(manager(['core.settings.manage', 'lending.loan.read']));
    await waitFor(() => expect(shop.settings()).toBe(1));
    act(() => setAccessToken(renewed(A)));
    await waitFor(() => expect(shop.asked()).toBe(2));
    await act(async () => shop.answer(manager(['core.settings.manage', 'lending.loan.read'])));
    expect(shop.settings()).toBe(1);

    act(() => setAccessToken(tokenFor(A)));
    await waitFor(() => expect(shop.asked()).toBe(3));
    await act(async () => shop.answer(manager(['core.settings.manage'])));
    await waitFor(() => expect(shop.settings()).toBe(2));
    expect(shop.menu.isConnected).toBe(true);
  }, 15_000);
});

describe('opened on what is saved, and the internet comes back (issue #1622)', () => {
  it('the screen stays while the profile is read again: "Loading" never comes back over it', async () => {
    const A = '00000000-0000-4000-8000-0000000000a1';
    const seller = { ...mockMe('sales'), user_id: A, full_name: 'Test Seller 05', tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;
    saved.profile = seller;
    let up = false;
    let asked = 0;
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (!up) return Promise.reject(new TypeError('Failed to fetch'));
      const body = String(url).includes('/auth/refresh') ? { access_token: tokenFor(A) } : { status: 'UP' };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json', 'Bms-Build': 'x' } }));
    }));
    let answer: (() => void) | undefined;
    vi.spyOn(api, 'GET').mockImplementation(((path: string) => new Promise((resolve) => {
      if (path !== '/api/v1/me') return;
      asked += 1;
      answer = () => resolve({ data: { ...seller, full_name: 'Test Seller 06' }, response: new Response(null, { status: 200 }) });
    })) as never);
    const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/more'] }) });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    const menu = await screen.findByRole('button', { name: /^Me, menu for / }, { timeout: 10_000 });
    // The first check of the connection says there is none.
    await screen.findByText(/^You are offline/, {}, { timeout: 5_000 });
    up = true;
    act(() => void window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(asked).toBeGreaterThan(0), { timeout: 5_000 });
    expect(menu.isConnected).toBe(true);
    expect(document.querySelector('.brand-loader')).toBeNull();
    await act(async () => answer?.());
    await waitFor(() => expect(menu.getAttribute('aria-label')).toContain('Test Seller 06'));
    expect(menu.isConnected).toBe(true);
  }, 25_000);
});

// The real shell, client and session: only the network is the test's own. The server gives out tokens it then refuses.
describe('the profile refused although the sign-in is renewed (issue #1539)', () => {
  const A = '00000000-0000-4000-8000-0000000000a1';
  const headers = { 'Content-Type': 'application/json', 'Bms-Build': 'x' };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
  const seller = { user_id: A, full_name: 'Test Seller 07', kind: 'staff', permissions: [], modules: ['lending'], branches: [], tours: { 'tours-off': { status: 'dismissed', version: 1 } } };
  const NOTICE = /^Your sign-in could not be checked\./;

  function open(first: 'taken' | 'refused') {
    const shop = { takes: first === 'taken', renewals: 0, asked: 0 };
    vi.stubGlobal('fetch', vi.fn((asked: RequestInfo | URL) => {
      const url = asked instanceof Request ? asked.url : String(asked);
      if (url.includes('/auth/refresh')) {
        shop.renewals += 1;
        // The test's own stop, so a loop fails the test and never hangs it.
        return shop.renewals > 40 ? new Promise(() => undefined) : Promise.resolve(json({ access_token: tokenFor(A).replace(/sig$/, `sig${shop.renewals}`) }));
      }
      if (!url.endsWith('/api/v1/me')) return new Promise(() => undefined);
      shop.asked += 1;
      return Promise.resolve(shop.takes ? json(seller) : json({ code: 'unauthenticated', detail: 'Sign in again.' }, 401));
    }));
    const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff/more'] }) });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: 1 } } })}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    return { shop, path: () => router.state.location.pathname };
  }
  /** Until the profile is no longer being asked for (a failed read is tried once more, a second later), and a moment past it. */
  const quiet = async () => {
    await act(() => new Promise<void>((done) => setTimeout(done, 500)));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' }).getAttribute('aria-busy')).toBeNull(), { timeout: 5_000 });
    await act(() => new Promise<void>((done) => setTimeout(done, 200)));
  };

  it('stops after a few renewals, keeps the page and the person signed in, and Try again asks once more', async () => {
    const { shop, path } = open('taken');
    const menu = await screen.findByRole('button', { name: /^Me, menu for / }, { timeout: 10_000 });
    shop.takes = false;
    act(() => setAccessToken(tokenFor(A).replace(/sig$/, 'later')));
    await act(() => new Promise<void>((done) => setTimeout(done, 1_000)));
    expect(shop.renewals).toBeLessThanOrEqual(4);
    await quiet();
    expect(shop.renewals).toBeLessThanOrEqual(4);
    expect(screen.getByText(NOTICE)).toBeTruthy();
    expect(menu.isConnected).toBe(true);
    expect(path()).toBe('/staff/more');

    // Still refused: one more renewal for one tap, never a new run of them.
    const before = shop.renewals;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await quiet();
    expect(shop.renewals).toBe(before + 1);
    expect(screen.getByText(NOTICE)).toBeTruthy();

    shop.takes = true;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText(NOTICE)).toBeNull());
    expect(menu.isConnected).toBe(true);
  }, 20_000);

  it('at the start, with nothing saved on the phone: the same plain words, never the sign-in page', async () => {
    const { shop, path } = open('refused');
    expect(await screen.findByText(NOTICE, {}, { timeout: 5_000 })).toBeTruthy();
    await quiet();
    expect(shop.renewals).toBeLessThanOrEqual(4);
    expect(path()).toBe('/staff/more');
    shop.takes = true;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: /^Me, menu for / }, { timeout: 5_000 })).toBeTruthy();
  }, 20_000);
});
