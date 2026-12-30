// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Issue #1347: the Add a supplier sheet over a purchasing form, saved while the access token has expired, goes through the
// real API client: it refreshes the session once, sends the supplier again and chooses it, and no "Your session has ended"
// is shown. Only when the refresh is refused does the sheet show the sign-in message. Fabricated suppliers and tokens.

const server = vi.hoisted(() => {
  const state = { refreshOk: true, refreshes: 0, supplierPosts: 0, held: null as Promise<void> | null };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'Bms-Build': 'test' } });
  const Base = globalThis.Request;
  globalThis.Request = class extends Base {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input, init);
    }
  } as typeof Request;
  globalThis.fetch = (async (input: Request | string, init?: RequestInit) => {
    const request = input instanceof Base ? input : new Request(new URL(String(input), 'http://localhost'), init);
    const path = new URL(request.url).pathname;
    if (path === '/api/v1/auth/refresh') {
      state.refreshes += 1;
      return state.refreshOk ? json(200, { access_token: 'h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.s' }) : json(401, { code: 'unauthenticated' });
    }
    if (request.headers.get('Authorization') !== 'Bearer h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.s') return json(401, { code: 'token_expired' });
    if (path === '/api/v1/retail/suppliers' && request.method === 'POST') {
      state.supplierPosts += 1;
      if (state.held) await state.held;
      return json(201, { id: 's7', name: 'Test Supplier 07', active: true });
    }
    if (path === '/api/v1/retail/suppliers') return json(200, { items: [{ id: 's1', name: 'Test Supplier 01', active: true }] });
    return json(200, { items: [] });
  }) as typeof fetch;
  return state;
});

const { getAccessToken, openMainAddress, sentToSignIn, setAccessToken, signedOutOnPurpose } = await import('../../../auth/session');
const { backFromSignIn, movedTo } = await import('../../../auth/return-to');
const { forgetEveryAddName, setKeptAddPolicy } = await import('../../../app/ui/EmptyChoice');
// The staff shell's policy (areas/staff/route.tsx): kept past the sheet only when the session ended, opened again only on the
// return from a sign-in.
setKeptAddPolicy({ reopen: backFromSignIn, keepOnLeave: () => getAccessToken() === null });
const { mockMe } = await import('../../../api/retail-mock');
const { ADD_CHOICE } = await import('../../../app/ui/PickerWithAdd');
const { StaffContext } = await import('../context');
const { SupplierField, useSuppliers } = await import('./purchasing-ui');

function Harness() {
  const [value, setValue] = useState('');
  const list = useSuppliers(value);
  return (
    <>
      <SupplierField id="po-supplier" value={value} suppliers={list} required onChange={setValue} />
      <output data-testid="chosen">{value}</output>
    </>
  );
}

function openForm(me = mockMe('admin')) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}><Harness /></StaffContext.Provider>
    </QueryClientProvider>,
  );
}

async function addSupplier() {
  setAccessToken('h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.s');
  openForm();
  await screen.findByRole('option', { name: 'Test Supplier 01' });
  // The access token expires while the form is open.
  setAccessToken('h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImV4cGlyZWQifQ.s');
  fireEvent.change(screen.getByLabelText(/^Supplier/), { target: { value: ADD_CHOICE } });
  const sheet = await screen.findByRole('dialog', { name: 'Add a supplier' });
  fireEvent.change(within(sheet).getByLabelText(/^Name of the new supplier/), { target: { value: 'Test Supplier 07' } });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Add supplier' }));
  return sheet;
}

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  // The person moves on from the screen a sign-in brought them back to.
  movedTo('/staff/elsewhere');
  setAccessToken(null);
  server.refreshOk = true;
  server.refreshes = 0;
  server.supplierPosts = 0;
  server.held = null;
});

describe('Add a supplier with an expired access token (issue #1347)', () => {
  it('refreshes once, adds and chooses the supplier, and shows no session message', async () => {
    await addSupplier();
    await waitFor(() => expect(screen.getByTestId('chosen').textContent).toBe('s7'));
    expect(screen.queryByText(/session has ended/i)).toBeNull();
    expect(server.refreshes).toBe(1);
    expect(server.supplierPosts).toBe(1);
  });

  it('shows the sign-in message only when the refresh is refused', async () => {
    server.refreshOk = false;
    const sheet = await addSupplier();
    expect(await within(sheet).findByText('Your session has ended. Sign in again.')).toBeTruthy();
    expect(screen.getByTestId('chosen').textContent).toBe('');
    expect(server.refreshes).toBe(1);
  });

  // Issue #1348: the name typed in the sheet is kept for this person in this tab, so a sign-in in the middle loses nothing.
  it('keeps the typed name through a sign-in: the sheet opens again with it for the same person, never for another', async () => {
    server.refreshOk = false;
    await addSupplier();
    expect(await screen.findByText('Your session has ended. Sign in again.')).toBeTruthy();
    // The shell sends the person to sign in and the form leaves the screen with the session ended.
    sentToSignIn({ to: '/staff/retail/purchase-orders', search: {} });
    cleanup();
    // Signed in again as the same person, the sign-in brings them back and the sheet opens with the name still typed.
    server.refreshOk = true;
    setAccessToken('h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.s');
    await openMainAddress(async () => undefined);
    openForm();
    const sheet = await screen.findByRole('dialog', { name: 'Add a supplier' });
    expect((within(sheet).getByLabelText(/^Name of the new supplier/) as HTMLInputElement).value).toBe('Test Supplier 07');
    cleanup();
    // Another person on the same tab sees no sheet and no name.
    openForm({ ...mockMe('admin'), user_id: '00000000-0000-4000-8000-0000000000f9' });
    await screen.findByRole('option', { name: 'Test Supplier 01' });
    expect(screen.queryByRole('dialog', { name: 'Add a supplier' })).toBeNull();
  });

  // Issue #1771: the session ends while the add is on its way, and the answer comes after the screen has gone.
  it.each([['the name that was sent, whose supplier was made', false], ['another name typed since, which is still kept', true]])('back from a sign-in, %s', async (_what, typedSince) => {
    let answer: () => void = () => undefined;
    server.held = new Promise((yes) => { answer = yes; });
    const sheet = await addSupplier();
    await waitFor(() => expect(server.supplierPosts).toBe(1));
    if (typedSince) fireEvent.change(within(sheet).getByLabelText(/^Name of the new supplier/), { target: { value: 'Test Supplier 08' } });
    sentToSignIn({ to: '/staff/retail/purchase-orders', search: {} });
    setAccessToken(null);
    cleanup();
    expect(Object.values({ ...sessionStorage })).toContain(typedSince ? 'Test Supplier 08' : 'Test Supplier 07');
    await act(async () => { answer(); await new Promise((r) => setTimeout(r, 20)); });
    setAccessToken('h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.s');
    await openMainAddress(async () => undefined);
    openForm();
    await screen.findByRole('option', { name: 'Test Supplier 01', hidden: true });
    if (!typedSince) return expect(screen.queryByRole('dialog', { name: 'Add a supplier' })).toBeNull();
    const again = await screen.findByRole('dialog', { name: 'Add a supplier' });
    expect((within(again).getByLabelText(/^Name of the new supplier/) as HTMLInputElement).value).toBe('Test Supplier 08');
  });

  it('never opens the sheet by itself without a sign-in, and forgets a stale name', async () => {
    server.refreshOk = false;
    await addSupplier();
    await screen.findByText('Your session has ended. Sign in again.');
    cleanup();
    // The session comes back with no sign-in that brought the person back (a reload, say): the form opens plainly.
    server.refreshOk = true;
    setAccessToken('h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.s');
    openForm();
    await screen.findByRole('option', { name: 'Test Supplier 01' });
    expect(screen.queryByRole('dialog', { name: 'Add a supplier' })).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });

  // Issue #1344 (review of #1350): a deliberate sign-out with the sheet open leaves no name in the tab, and the same person
  // signing in again finds no sheet.
  it('keeps nothing after a deliberate sign-out with the sheet open', async () => {
    setAccessToken('h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.s');
    openForm();
    await screen.findByRole('option', { name: 'Test Supplier 01' });
    fireEvent.change(screen.getByLabelText(/^Supplier/), { target: { value: ADD_CHOICE } });
    const sheet = await screen.findByRole('dialog', { name: 'Add a supplier' });
    fireEvent.change(within(sheet).getByLabelText(/^Name of the new supplier/), { target: { value: 'Test Supplier 07' } });
    sessionStorage.setItem('unrelated', 'kept');
    // What the shell's sign-out does, in its order; then the screen goes.
    signedOutOnPurpose();
    forgetEveryAddName();
    act(() => setAccessToken(null));
    cleanup();
    expect(Object.keys(sessionStorage).filter((k) => k.startsWith('bms.add-by-name:'))).toEqual([]);
    expect(sessionStorage.getItem('unrelated')).toBe('kept');
    setAccessToken('h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.s');
    await openMainAddress(async () => undefined);
    openForm();
    await screen.findByRole('option', { name: 'Test Supplier 01' });
    expect(screen.queryByRole('dialog', { name: 'Add a supplier' })).toBeNull();
  });
});

// Review of #1350: a kept name must never pop the sheet open again after the person closed it, however they closed it.
describe('closing the Add a supplier sheet forgets its name (review of #1350)', () => {
  const typeName = async () => {
    setAccessToken('h.eyJzdWIiOiJ0ZXN0LXBlcnNvbi1hIiwibiI6ImZyZXNoIn0.s');
    openForm();
    await screen.findByRole('option', { name: 'Test Supplier 01' });
    fireEvent.change(screen.getByLabelText(/^Supplier/), { target: { value: ADD_CHOICE } });
    const sheet = await screen.findByRole('dialog', { name: 'Add a supplier' });
    fireEvent.change(within(sheet).getByLabelText(/^Name of the new supplier/), { target: { value: 'Test Supplier 08' } });
    expect(sessionStorage.length).toBe(1);
    return sheet;
  };
  const scrim = async () => {
    await act(() => new Promise((done) => setTimeout(done, 0)));
    const layer = document.querySelector('.sheet-scrim') as Element;
    fireEvent.pointerDown(layer);
    fireEvent.pointerUp(layer);
    fireEvent.click(layer);
  };
  const ways: [string, (sheet: HTMLElement) => unknown][] = [
    ['Cancel', (sheet) => fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))],
    ['its X', (sheet) => fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }))],
    ['Escape', (sheet) => fireEvent.keyDown(sheet, { key: 'Escape' })],
    ['the backdrop', () => scrim()],
    ['leaving the screen', () => cleanup()],
  ];

  for (const [way, close] of ways) {
    it(`forgets it when closed by ${way}, so the form opens again with no sheet, even back from a sign-in`, async () => {
      const sheet = await typeName();
      await close(sheet);
      await waitFor(() => expect(sessionStorage.length).toBe(0));
      cleanup();
      // Even a return from a sign-in finds nothing to open again.
      sentToSignIn({ to: '/staff/retail/purchase-orders', search: {} });
      await openMainAddress(async () => undefined);
      openForm();
      await screen.findByRole('option', { name: 'Test Supplier 01' });
      expect(screen.queryByRole('dialog', { name: 'Add a supplier' })).toBeNull();
    });
  }
});
