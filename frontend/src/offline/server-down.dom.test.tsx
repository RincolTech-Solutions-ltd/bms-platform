// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '../api/retail';
import type { OfflineStore } from './store';

// The server is off while the phone has internet (ADR-222): Cloudflare answers every address with 530 and an HTML page. A person
// signed in this morning opens the app cold, sells and buys stock as on any day, and both reach the server once when it is back.
// The real app: its router, session, client, outbox and connectivity; only the server and the device store are stand-ins. openapi-fetch
// keeps the fetch it finds, so the stand-in is put in place before anything is imported. Invented people, items and amounts.

vi.setConfig({ testTimeout: 90_000 });

const server = vi.hoisted(() => {
  const state = { answer: (_: Request): Promise<Response> => Promise.reject(new TypeError('no server yet')) };
  const Base = globalThis.Request;
  globalThis.Request = class extends Base {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input, init);
    }
  } as typeof Request;
  globalThis.fetch = ((input: Request | string, init?: RequestInit) =>
    state.answer(input instanceof Base ? input : new Request(String(input), init))) as typeof fetch;
  return state;
});
const device = vi.hoisted(() => ({ store: null as OfflineStore | null }));
vi.mock('./store', async (original) => {
  const real = await original<typeof import('./store')>();
  return { ...real, deviceStore: () => (device.store ??= real.memoryStore()) };
});

import { updatingRetry } from '../api/client';
import { mockMe } from '../api/retail-mock';
import { router as appRouter } from '../app/router';
import { getAccessToken, refreshSession, setAccessToken, signedOutOnPurpose } from '../auth/session';
import { lastProfile, useOfflineSupport } from './offline-context';
import { UNREACHABLE_WORDS } from './reach';

updatingRetry.delayMs = 0;

const me = { ...mockMe('admin'), tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as ReturnType<typeof mockMe>;
const branch = me.branches?.[0]?.id ?? '';
const bulb = { id: 'p2', code: 'BLB-9', description: 'Test Bulb 9W', category: 'Test Lighting', unit: 'pc', sell_minor: 5000, cost_minor: 3000, qty: '20.000', active: true } as Product;
const part = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const token = `${part({ alg: 'none' })}.${part({ sub: me.user_id })}.sig`;

/** What Cloudflare says for a tunnel that is off. */
const cloudflare = (status = 530) => new Response('<!DOCTYPE html><title>Error 1033</title>', { status, headers: { 'content-type': 'text/html; charset=UTF-8' } });
const ours = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': status < 400 ? 'application/json' : 'application/problem+json', 'Bms-Build': 'test', Date: new Date().toUTCString() } });

/** The server when it is up: each write is recorded once by its key. `refresh`: what it says to this person's cookie. */
function up(refresh: 'ok' | 'refused' | 'failing' = 'ok') {
  const recorded = { sales: new Map<string, unknown>(), purchases: new Map<string, unknown>() };
  server.answer = async (request) => {
    const path = new URL(request.url).pathname;
    if (path === '/healthz') return ours(200, { status: 'UP' });
    if (path === '/api/v1/auth/refresh') return refresh === 'refused' ? ours(401, { code: 'unauthenticated' }) : refresh === 'failing' ? ours(500, { code: 'internal_error' }) : ours(200, { access_token: token });
    if (path === '/api/v1/me') return ours(200, me);
    const kind = path === '/api/v1/retail/sales' ? 'sales' : path === '/api/v1/retail/purchases' ? 'purchases' : null;
    if (kind && request.method === 'POST') {
      if (!request.headers.get('Authorization')) return ours(401, { code: 'unauthenticated' });
      recorded[kind].set(request.headers.get('Idempotency-Key') ?? '', await request.json());
      return ours(201, { id: `${kind}-1`, sale_no: 'RS00000042' });
    }
    if (path === '/api/v1/retail/products') return ours(200, { items: new URL(request.url).searchParams.get('branch_id') === branch ? [bulb] : [] });
    return ours(200, { items: [] });
  };
  return recorded;
}
const down = (status?: number) => {
  server.answer = async () => cloudflare(status);
};

/** Signed in this morning, with the server up: what the app saves on the phone by itself. */
async function morning() {
  up();
  await refreshSession(true);
  const { unmount } = renderHook(() => useOfflineSupport(me, true));
  await waitFor(async () => expect(await lastProfile()).not.toBeNull());
  unmount();
  // The app is closed: the token was in memory only.
  setAccessToken(null);
}

function open(path: string) {
  // As main.tsx: a save runs with no network too.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { networkMode: 'always' } } });
  client.setQueryData(['retail', 'suppliers'], [{ id: 's1', name: 'Test Supplier 01', active: true, version: 1 }]);
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const SLOW = { timeout: 30_000 };
const submit = (name: RegExp) => screen.getAllByRole('button', { name: typeof name === 'string' ? new RegExp(`^${name}`) : name }).find((b) => b.getAttribute('type') === 'submit') as HTMLButtonElement;

beforeEach(() => {
  device.store = null;
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  signedOutOnPurpose();
  setAccessToken(null);
});

async function sellBulb(press: string | RegExp) {
  fireEvent.change(await screen.findByRole('combobox', { name: 'Find an item by name, code or category' }, SLOW), { target: { value: 'bulb' } });
  fireEvent.click(await screen.findByRole('option', { name: /^Test Bulb 9W/ }));
  const save = screen.getByRole('button', { name: press });
  await waitFor(() => expect(save.getAttribute('data-not-ready')).not.toBe('true'));
  fireEvent.click(save);
}

describe('the server is off and the phone has internet', () => {
  it('opens cold, sells and buys stock, and both arrive once when the server is back', async () => {
    await morning();
    down();
    const router = open('/staff/retail/sale');

    // A sale, as on any day.
    await screen.findByTestId('offline-note', {}, SLOW);
    expect(router.state.location.pathname).toBe('/staff/retail/sale');
    await sellBulb(/^Save on this phone/);
    await screen.findByTestId('receipt-number', {}, SLOW);

    // Stock bought: the form left half filled in this tab, then saved.
    sessionStorage.setItem(`retail-draft:restock:${me.user_id}`, JSON.stringify({ key: 'k-buy', draft: { supplierId: 's1', purchasedOn: new Date().toISOString().slice(0, 10), method: 'cash', lines: [{ product: bulb, cost: '3000', sell: '5000', qtyByBranch: { [branch]: '5' } }] } }));
    act(() => void router.navigate({ to: '/staff/retail/restock' }));
    await screen.findByTestId('offline-form-note', {}, SLOW);
    fireEvent.click(submit(/^Save/));
    await screen.findByTestId('kept-on-phone', {}, SLOW);

    // The server is back: the next ping says so, and nobody presses anything.
    const recorded = up();
    await act(async () => { window.dispatchEvent(new Event('online')); });
    await waitFor(() => expect([recorded.sales.size, recorded.purchases.size]).toEqual([1, 1]), SLOW);
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    expect([recorded.sales.size, recorded.purchases.size]).toEqual([1, 1]);
    expect(recorded.purchases.has('k-buy')).toBe(true);
    expect(getAccessToken()).toBe(token);
    expect(router.state.location.pathname).toBe('/staff/retail/restock');
  });

  it('our server answers but cannot say whether the session lives: the sale stays on the phone and goes by itself', async () => {
    await morning();
    up('failing');
    const router = open('/staff/retail/sale');
    await sellBulb(/^(Record sale|Save on this phone)/);
    await screen.findByTestId('receipt-number', {}, SLOW);
    expect(screen.queryByText(/Your session has ended/)).toBeNull();
    expect(router.state.location.pathname).toBe('/staff/retail/sale');
    const recorded = up();
    await waitFor(() => expect(recorded.sales.size).toBe(1), { timeout: 45_000 });
  });

  it('a session the server ended meanwhile goes to Sign in once the server says so', async () => {
    await morning();
    down();
    const router = open('/staff/retail/sale');
    await screen.findByTestId('offline-note', {}, SLOW);
    up('refused');
    await act(async () => { window.dispatchEvent(new Event('online')); });
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'), SLOW);
  });

  it('nobody signed in on this phone: Sign in says the server cannot be reached, with no broken picture', async () => {
    down();
    const router = open('/staff');
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'), SLOW);
    expect(await screen.findByText(UNREACHABLE_WORDS, {}, SLOW)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Email or phone'), { target: { value: 'staff01@example.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'test-password-01' } });
    fireEvent.click(within(screen.getByRole('main')).getByRole('button', { name: 'Sign in' }));
    expect(await within(screen.getByRole('main')).findByRole('alert')).toBeTruthy();
    expect(screen.queryByText(/Something went wrong/)).toBeNull();
    expect(screen.getAllByText(UNREACHABLE_WORDS).length).toBeGreaterThan(0);
  });
});
