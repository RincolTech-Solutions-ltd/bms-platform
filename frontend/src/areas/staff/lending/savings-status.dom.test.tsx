// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { useSyncExternalStore, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../api/client';
import type { SavingsAccount } from '../../../api/savings';
import { StaffContext } from '../context';

// Walkthrough suite slice 3 (#1197), review of #1294: Freeze and then Unfreeze on the same account page, with no reload. The
// status form of the freeze stayed in its saved state when the action turned into Unfreeze, so Unfreeze showed no form; each
// change now gets a form of its own. The savings client is replaced; every figure is invented.

vi.setConfig({ testTimeout: 20000 });

const { setStatus, listTransactions } = vi.hoisted(() => ({ setStatus: vi.fn(), listTransactions: vi.fn() }));
vi.mock('../../../api/savings', async (original) => {
  const real = await original<typeof import('../../../api/savings')>();
  const replaced = new Proxy({}, { get: (_t, name: string) => (name === 'setStatus' ? setStatus : name === 'listTransactions' ? listTransactions : (real.savings as Record<string, unknown>)[name]) });
  return { ...real, savings: replaced };
});

const { AccountView } = await import('./savings-account');

afterEach(() => {
  cleanup();
  setStatus.mockReset();
  listTransactions.mockReset();
});

const me = {
  user_id: '00000000-0000-4000-8000-0000000000f2',
  full_name: 'Test Manager 01',
  kind: 'staff',
  permissions: ['lending.savings.read', 'lending.savings.deposit', 'lending.savings.withdraw', 'lending.savings.withdraw_approve'],
  all_branches: true,
  branches: [{ id: '00000000-0000-4000-8000-0000000000b1', code: 'BR1', name: 'Test Branch A', is_head_office: true }],
} as Me;

const active: SavingsAccount = {
  id: '00000000-0000-4000-8000-0000000000d1', account_no: 'SV000001', member_name: 'Test Saver 01', member_no: 'M000001', currency: 'UGX',
  status: 'active', balance_minor: 150_000, available_minor: 144_000, min_balance_minor: 5_000,
};

/**
 * The page in a memory router (it links to the member and the statement). `now` gives the same mounted page the account as the
 * server answers it after a change, as the refetch does: nothing is mounted again, so a form left in its saved state would show.
 */
async function show(account: SavingsAccount) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let current = account;
  const listeners = new Set<() => void>();
  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
  };
  function Page(): ReactElement {
    const shown = useSyncExternalStore(subscribe, () => current);
    return (
      <QueryClientProvider client={client}>
        <StaffContext.Provider value={{ me, branch: null }}>
          <AccountView account={shown} />
        </StaffContext.Provider>
      </QueryClientProvider>
    );
  }
  const router = createRouter({ routeTree: createRootRoute({ component: Page }), history: createMemoryHistory({ initialEntries: ['/'] }) });
  await router.load();
  render(<RouterProvider router={router} />);
  return {
    now(next: SavingsAccount) {
      act(() => {
        current = next;
        listeners.forEach((l) => l());
      });
    },
  };
}

describe('freezing and unfreezing a savings account on the same page', () => {
  it('offers the Unfreeze form right after a freeze, with no reload', async () => {
    listTransactions.mockResolvedValue({ items: [] });
    setStatus.mockResolvedValueOnce({ ...active, status: 'frozen' }).mockResolvedValueOnce({ ...active, status: 'active' });
    const page = await show(active);

    fireEvent.click(await screen.findByRole('button', { name: 'Freeze' }));
    fireEvent.change(screen.getByLabelText('Why freeze this account?'), { target: { value: 'Passbook lost.' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Freeze' }).at(-1)!);
    await waitFor(() => expect(setStatus).toHaveBeenCalledWith(active.id, 'freeze', 'Passbook lost.'));

    page.now({ ...active, status: 'frozen' });
    fireEvent.click(await screen.findByRole('button', { name: 'Unfreeze' }));
    const why = await screen.findByLabelText('Why unfreeze this account?');
    fireEvent.change(why, { target: { value: 'Came with her ID.' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Unfreeze' }).at(-1)!);
    await waitFor(() => expect(setStatus).toHaveBeenLastCalledWith(active.id, 'unfreeze', 'Came with her ID.'));
  });
});
