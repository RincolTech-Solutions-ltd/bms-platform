// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, type Me } from '../../api/client';
import { SENT_EARLIER_WORDS } from '../../api/sent-keys';
import { hearServerTime } from '../../api/server-time';
import { router as appRouter } from '../../app/router';
import { setAccessToken } from '../../auth/session';
import { UnsureEntry } from './retail/clear-form';

// Issue #1734 (ADR-251) in the staff shell: a save without an answer that a closed tab left is there before any screen opens, sign-out asks about it and
// keeps it for this person, and one that is too old says to check. Every name and figure is invented.

const seller = {
  user_id: '00000000-0000-4000-8000-0000000000b1', full_name: 'Test Seller 01', kind: 'staff', permissions: ['lending.loans.read'], modules: ['lending'], branches: [],
  tours: { 'tours-off': { status: 'dismissed', version: 1 } },
} as unknown as Me;
const LEFT = `bms-tab-work:${seller.user_id}|closed-tab`;
const left = (items: object[]) => localStorage.setItem(LEFT, JSON.stringify({ items }));
const item = (name: string, key: string, more: object = {}) => ({ name, key, draft: JSON.stringify({ key, draft: { amount: '500' } }), busy: true, at: Date.now(), ...more });

/** Every lock is free, and held until its holder is done. */
const locks = () => {
  const held = new Set<string>();
  return {
    query: async () => ({ held: [...held].map((name) => ({ name })) }),
    request: async (name: string, _options: object, run: (lock: object) => unknown) => {
      held.add(name);
      try {
        return await run({ name });
      } finally {
        held.delete(name);
      }
    },
  };
};

beforeEach(() => {
  window.scrollTo = vi.fn();
  localStorage.clear();
  sessionStorage.clear();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks() });
  setAccessToken('test-token-seller');
  vi.spyOn(api, 'GET').mockImplementation(((path: string) => (path === '/api/v1/me' ? Promise.resolve({ data: seller, response: new Response() }) : new Promise(() => undefined))) as never);
  vi.spyOn(api, 'POST').mockImplementation((() => Promise.resolve({ response: new Response(null, { status: 204 }) })) as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setAccessToken(null);
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
});

it('is asked about at sign-out, stays for this person, and what was only typed goes', async () => {
  left([item('expense:x', 'k-typed'), item('withdrawal:x', 'k-lost', { sent: [{ key: 'k-lost', mark: String(Date.now()) }] })]);
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/staff'] }) });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: /^Menu for / }, { timeout: 5000 }));
  expect(sessionStorage.getItem('retail-draft:withdrawal:x')).toContain('k-lost');
  expect(sessionStorage.getItem('retail-draft:expense:x')).toContain('k-typed');
  fireEvent.click(within(document.querySelector('.top-menu') as HTMLElement).getByRole('button', { name: 'Sign out' }));
  const dialog = await screen.findByTestId('sign-out-warning');
  await waitFor(() => expect(dialog.hasAttribute('open')).toBe(true));
  expect(router.state.location.pathname).toContain('/staff');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Sign out', hidden: true }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'));
  expect(Object.keys(sessionStorage).filter((k) => /^(retail-draft|bms-key)/.test(k))).toEqual([]);
  const kept = Object.keys(localStorage).filter((k) => k.startsWith('bms-tab-work:')).map((k) => localStorage.getItem(k)).join();
  expect(kept).toContain('k-lost');
  expect(kept).not.toContain('k-typed');
}, 20_000);

it('the form of one that is too old says to check it, and no longer that sending again is safe', () => {
  hearServerTime(new Date().toUTCString());
  sessionStorage.setItem('retail-draft:expense:x', JSON.stringify({ key: 'k-old', draft: {} }));
  sessionStorage.setItem('bms-key-sent:k-old', String(Date.now() - 6.1 * 86_400_000));
  render(<UnsureEntry save={{ isPending: false, error: null }} formKey="k-old" onClear={() => undefined} />);
  expect(screen.getByRole('status').textContent).toBe(SENT_EARLIER_WORDS);
  expect(document.body.textContent).not.toContain('never saved twice');
  // The way to a new entry asks first, as before.
  fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
  expect(screen.getByTestId('confirm-clear')).toBeTruthy();
});
