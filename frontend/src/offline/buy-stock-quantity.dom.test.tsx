// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Product } from '../api/retail';
import { memoryStore } from './store';

// A person opens the app online, loses the network, opens Buy stock and chooses an item: the quantity last saved on the phone is
// said with its time, never as the quantity now. Every request fails, as with no network. Invented names and quantities.

vi.setConfig({ testTimeout: 20000 });
vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));

const { mockMe } = await import('../api/retail-mock');
const { StaffContext } = await import('../areas/staff/context');
const { RestockForm } = await import('../areas/staff/retail/restock');
const { OfflineProvider, useOfflineSupport } = await import('./offline-context');
const { testConnectivity } = await import('./test-kit');

const me = mockMe('admin');
const branch = me.branches?.[0]?.id ?? '';
const cable = { id: 'p1', code: 'TST-1', description: 'Test Cable 1', category: 'Test Wiring', unit: 'pc', qty: '12.000', active: true } as Product;

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
});

it('opened online, then offline: Buy stock says the last quantity of the chosen item and its time', async () => {
  const connectivity = testConnectivity(true);
  const products = vi.fn(async (branchId: string) => ({ items: branchId === branch ? [cable] : [], serverTime: new Date().toUTCString() }));
  const services = {
    store: memoryStore(),
    connectivity,
    host: 'test.example',
    now: () => new Date(),
    source: { products, customers: async () => [] },
    reportWaiting: async () => {},
    engineDeps: (store: ReturnType<typeof memoryStore>, scope: string) => ({
      store, scope, send: async () => ({ status: 503, body: {} }), refreshSession: async () => false,
      report: async (i: { id: string }) => ({ id: i.id, client_sale_id: i.id, status: 'open' as const }), decisions: async () => [], now: () => Date.now(), later: () => () => {},
    }),
  };
  const make = () => services as never;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function App({ buying }: { buying: boolean }) {
    const offline = useOfflineSupport(me, true, make);
    return (
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me, branch }}>
          <OfflineProvider value={offline}>{buying ? <RestockForm /> : <p>{offline?.catalogue ? 'Items saved' : 'Home'}</p>}</OfflineProvider>
        </StaffContext.Provider>
      </QueryClientProvider>
    );
  }
  const { rerender } = render(<App buying={false} />);
  await screen.findByText('Items saved');
  act(() => connectivity.set(false));
  rerender(<App buying />);
  await screen.findByTestId('offline-form-note');

  const search = document.getElementById('restock-search') as HTMLInputElement;
  fireEvent.focus(search);
  fireEvent.change(search, { target: { value: 'Cable' } });
  fireEvent.click(await screen.findByRole('option', { name: /Test Cable 1/ }));
  const text = () => screen.queryByTestId(`branch-stock-0-${branch}`)?.textContent ?? '';
  await waitFor(() => expect(text()).toMatch(/^In stock 12 pieces, as of \d\d:\d\d (today|on \d+ \w+) · after this 12$/));
  expect(text()).not.toContain('now');
});
