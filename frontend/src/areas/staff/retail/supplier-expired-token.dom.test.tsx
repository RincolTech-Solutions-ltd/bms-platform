// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Issue #1347: the Add a supplier sheet over a purchasing form, saved while the access token has expired, goes through the
// real API client: it refreshes the session once, sends the supplier again and chooses it, and no "Your session has ended"
// is shown. Only when the refresh is refused does the sheet show the sign-in message. Fabricated suppliers and tokens.

const server = vi.hoisted(() => {
  const state = { refreshOk: true, refreshes: 0, supplierPosts: 0 };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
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
      return state.refreshOk ? json(200, { access_token: 'test-token-fresh' }) : json(401, { code: 'unauthenticated' });
    }
    if (request.headers.get('Authorization') !== 'Bearer test-token-fresh') return json(401, { code: 'token_expired' });
    if (path === '/api/v1/retail/suppliers' && request.method === 'POST') {
      state.supplierPosts += 1;
      return json(201, { id: 's7', name: 'Test Supplier 07', active: true });
    }
    if (path === '/api/v1/retail/suppliers') return json(200, { items: [{ id: 's1', name: 'Test Supplier 01', active: true }] });
    return json(200, { items: [] });
  }) as typeof fetch;
  return state;
});

const { setAccessToken } = await import('../../../auth/session');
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

async function addSupplier() {
  setAccessToken('test-token-fresh');
  const me = mockMe('admin');
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}><Harness /></StaffContext.Provider>
    </QueryClientProvider>,
  );
  await screen.findByRole('option', { name: 'Test Supplier 01' });
  // The access token expires while the form is open.
  setAccessToken('test-token-expired');
  fireEvent.change(screen.getByLabelText(/^Supplier/), { target: { value: ADD_CHOICE } });
  const sheet = await screen.findByRole('dialog', { name: 'Add a supplier' });
  fireEvent.change(within(sheet).getByLabelText(/^Name of the new supplier/), { target: { value: 'Test Supplier 07' } });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Add supplier' }));
  return sheet;
}

afterEach(() => {
  cleanup();
  setAccessToken(null);
  server.refreshOk = true;
  server.refreshes = 0;
  server.supplierPosts = 0;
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
});
