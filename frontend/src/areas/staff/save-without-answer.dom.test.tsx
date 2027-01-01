// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, type Me } from '../../api/client';
import { mockMe } from '../../api/retail-mock';
import { keyMayBeRecorded, markSent, SENT_EARLIER, SENT_EARLIER_WORDS, somethingUnanswered } from '../../api/sent-keys';
import { hearServerTime } from '../../api/server-time';
import { router as appRouter } from '../../app/router';
import { setAccessToken } from '../../auth/session';
import { useEntrySave } from '../../offline/keep-entry';
import { OfflineProvider } from '../../offline/offline-context';
import { testOffline } from '../../offline/test-kit';
import { StaffContext } from './context';
import { SentEarlier, UnsureEntry } from './retail/clear-form';
import { usePersistedDraft } from './retail/idempotency';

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
  fireEvent.click(await screen.findByRole('button', { name: /^Me, menu for / }, { timeout: 5000 }));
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
  expect(screen.getByRole('status').textContent).toMatch(/^This was sent on \d+ [A-Z][a-z]+\. Check whether it was recorded before you enter it again\.$/);
  expect(document.body.textContent).not.toContain('never saved twice');
  // The way to a new entry asks first, as before.
  fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
  expect(screen.getByTestId('confirm-clear')).toBeTruthy();
});

it('a form cleared by the person forgets its key: nothing waits for its answer any more', async () => {
  const { result } = renderHook(() => usePersistedDraft('expense:x', { amount: '' }));
  act(() => result.current.setDraft({ amount: '500' }));
  const { key } = result.current;
  await markSent(key, () => Promise.reject(new TypeError('lost'))).catch(() => undefined);
  expect(keyMayBeRecorded(key)).toBe(true);
  act(() => result.current.discard());
  expect(result.current.key).not.toBe(key);
  expect(keyMayBeRecorded(key)).toBe(false);
  expect(somethingUnanswered()).toBe(false);
});

it('what is typed beside the note of an earlier save is an entry of its own, and stays when the person has looked', () => {
  sessionStorage.setItem('retail-draft:sent-earlier:k-old:expense:x', JSON.stringify({ key: 'k-old' }));
  sessionStorage.setItem('bms-key-sent:k-old', String(-(Date.now() - 7 * 86_400_000)));
  function Form() {
    const { key, draft, setDraft, discard } = usePersistedDraft('expense:x', { amount: '' });
    return <><SentEarlier formKey={key} /><input aria-label="Amount" value={draft.amount} onChange={(e) => setDraft({ amount: e.target.value })} /><UnsureEntry save={{ isPending: false, error: null }} formKey={key} onClear={discard} /></>;
  }
  render(<Form />);
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '700' } });
  const stored = JSON.parse(sessionStorage.getItem('retail-draft:expense:x') ?? '{}') as { key: string; draft: object };
  expect(stored.draft).toEqual({ amount: '700' });
  expect(stored.key).not.toBe('k-old');
  expect(screen.getByRole('status').textContent).toMatch(/^An expense was sent on \d+ [A-Z][a-z]+\. Check whether it was recorded before you enter it again\.$/);
  fireEvent.click(screen.getByRole('button', { name: 'Remove this note' }));
  fireEvent.click(screen.getByRole('button', { name: 'Yes, remove this note' }));
  expect(screen.queryByTestId('maybe-saved')).toBeNull();
  expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('700');
  expect(keyMayBeRecorded('k-old')).toBe(false);
});

it.each([[5, 1], [6.1, 0]])('with no internet, one sent %s days ago: %s of it goes to the outbox', async (days, entries) => {
  const me = mockMe('admin');
  const branchId = me.branches?.[0]?.id ?? '';
  const offline = testOffline(me, { online: false })!;
  const { result } = renderHook(() => useEntrySave(), {
    wrapper: ({ children }) => (
      <StaffContext.Provider value={{ me, branch: branchId }}><OfflineProvider value={offline}>{children}</OfflineProvider></StaffContext.Provider>
    ),
  });
  hearServerTime(new Date().toUTCString());
  sessionStorage.setItem('bms-key-sent:k-old', String(Date.now() - days * 86_400_000));
  const send = vi.fn();
  const saved = result.current.save({ kind: 'withdrawal', body: { branch_id: branchId, amount_minor: 500 }, key: 'k-old', branchId, detail: 'Test' } as never, send);
  if (entries > 0) await act(async () => void (await saved));
  else await expect(saved).rejects.toMatchObject({ code: SENT_EARLIER, message: SENT_EARLIER_WORDS });
  expect(offline.engine.snapshot().items).toHaveLength(entries);
  expect(send).not.toHaveBeenCalled();
});
