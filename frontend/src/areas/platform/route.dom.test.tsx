// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { router as appRouter } from '../../app/router';
import { setAccessToken } from '../../auth/session';

// The operator portal when its profile cannot be read (review of #1813): the same words and Try again as the shop's pages, never
// "Sign in again" to a person who is signed in. The API is a stand-in; every name is invented.

// Node's Request takes no address without a host, which the real client uses; it keeps the class it finds when it is made, so before the imports.
vi.hoisted(() => {
  const Base = globalThis.Request;
  globalThis.Request = class extends Base {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(typeof input === 'string' ? new URL(input, 'http://platform.test') : input, init);
    }
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setAccessToken(null);
});

const headers = { 'Content-Type': 'application/json', 'Bms-Build': 'x' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
const part = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const token = (n: number | string) => `${part({ alg: 'none' })}.${part({ sub: 'operator-1', knd: 'platform' })}.sig${n}`;
const NOTICE = /^Your sign-in could not be checked\./;

function open(profile: 'refused' | 'lost') {
  const server = { profile: profile as 'refused' | 'lost' | 'taken', renewals: 0 };
  vi.stubGlobal('fetch', vi.fn((asked: RequestInfo | URL) => {
    const url = asked instanceof Request ? asked.url : String(asked);
    if (url.includes('/auth/refresh')) {
      server.renewals += 1;
      // The test's own stop, so a loop fails the test and never hangs it.
      return server.renewals > 40 ? new Promise(() => undefined) : Promise.resolve(json({ access_token: token(server.renewals) }));
    }
    if (!url.endsWith('/api/v1/platform/me')) return new Promise(() => undefined);
    if (server.profile === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    return Promise.resolve(server.profile === 'taken' ? json({ user_id: 'operator-1', full_name: 'Test Operator 01', permissions: [] }) : json({ code: 'unauthenticated', detail: 'Sign in again.' }, 401));
  }));
  setAccessToken(token('first'));
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/platform/outbox'] }) });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { server, path: () => router.state.location.pathname };
}

describe('the operator portal without its profile (issue #1539)', () => {
  it('says the sign-in could not be checked, and Try again opens it once the server takes the sign-in', async () => {
    const { server, path } = open('refused');
    expect(await screen.findByText(NOTICE, {}, { timeout: 10_000 })).toBeTruthy();
    expect(screen.queryByText(/Sign in again/)).toBeNull();
    expect(server.renewals).toBe(3);
    expect(path()).toBe('/platform/outbox');

    // Still refused: one renewal for one tap, and the same words.
    const again = () => screen.getByRole('button', { name: 'Try again' });
    const quiet = () => waitFor(() => expect(again().getAttribute('aria-busy')).toBeNull());
    await quiet();
    fireEvent.click(again());
    await act(() => new Promise<void>((done) => setTimeout(done, 300)));
    await quiet();
    expect(server.renewals).toBe(4);
    expect(screen.getByText(NOTICE)).toBeTruthy();

    server.profile = 'taken';
    fireEvent.click(again());
    expect(await screen.findByText('Test Operator 01', {}, { timeout: 5_000 })).toBeTruthy();
    expect(screen.queryByText(NOTICE)).toBeNull();
  }, 20_000);

  it('offers Try again when the profile got no answer, and never tells a signed-in person to sign in', async () => {
    const { server } = open('lost');
    expect(await screen.findByText('Could not load your profile.', {}, { timeout: 10_000 })).toBeTruthy();
    server.profile = 'taken';
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Test Operator 01', {}, { timeout: 5_000 })).toBeTruthy();
  }, 20_000);
});
