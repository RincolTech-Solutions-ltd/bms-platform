// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Issue #1142 (ADR-169): the money list pages lost their forms. An entry refused while kept on the phone before that still
// names its old list address for Fix; Fix opens the form's own page, never a list with no form, so the entry is not lost.
// Fabricated shop, amounts and words.

const navigate = vi.fn();
vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, useRouter: () => ({ navigate, state: { location: { search: {} } } }) };
});

const { mockMe } = await import('../api/retail-mock');
const { businessToday } = await import('../api/retail');
const { StaffContext } = await import('../areas/staff/context');
const { EntryState, fixTarget } = await import('./entry-state');
const { offlineEntry } = await import('./entries');
const { OfflineProvider } = await import('./offline-context');
const { testOffline } = await import('./test-kit');

const admin = mockMe('admin');
const uid = admin.user_id ?? '';
const branch = admin.branches?.[0]?.id ?? '';

afterEach(() => {
  cleanup();
  navigate.mockReset();
  sessionStorage.clear();
});

describe('Fix of an entry kept before the forms moved (issue #1142)', () => {
  it.each([
    ['/staff/retail/expenses', '/staff/retail/expenses/new'],
    ['/staff/retail/savings', '/staff/retail/savings/new'],
    ['/staff/retail/banking', '/staff/retail/banking/new'],
    ['/staff/retail/withdrawals', '/staff/retail/withdrawals/new'],
  ])('sends %s to %s', (old, now) => {
    expect(fixTarget({ to: old })).toEqual({ to: now });
  });

  it('sends an advance and a repayment to their own pages, and leaves a current address alone', () => {
    expect(fixTarget({ to: '/staff/retail/advances', search: { show: 'new' } })).toEqual({ to: '/staff/retail/advances/new' });
    expect(fixTarget({ to: '/staff/retail/advances', search: { show: 'repay' } })).toEqual({ to: '/staff/retail/advances/repay' });
    expect(fixTarget({ to: '/staff/retail/accounts/c1' })).toEqual({ to: '/staff/retail/credit-sales/pay/c1' });
    expect(fixTarget({ to: '/staff/retail/expenses/new' })).toEqual({ to: '/staff/retail/expenses/new' });
    expect(fixTarget({ to: '/staff/retail/restock', search: { again: 'r1' } })).toEqual({ to: '/staff/retail/restock', search: { again: 'r1' } });
  });

  it('opens the Add withdrawal page for a refused withdrawal stored with the old list address', async () => {
    const offline = testOffline(admin, { online: true });
    const name = `withdrawal:${uid}:${branch}`;
    const refused = {
      ...offlineEntry({ kind: 'withdrawal', key: 'k-old', scope: offline?.scope ?? '', branchId: branch, branchName: 'Test Shop A', body: {}, now: new Date(), fix: { to: '/staff/retail/withdrawals', draftName: name, draft: { date: businessToday(), amount: '700', purpose: 'Test fix' } } }),
      state: 'failed' as const,
      error: { message: 'Check the amount.' },
    };
    await offline?.engine.queue(refused);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <StaffContext.Provider value={{ me: admin, branch }}>
          <OfflineProvider value={offline}><EntryState item={refused} /></OfflineProvider>
        </StaffContext.Provider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Fix' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/staff/retail/withdrawals/new' }));
    // Its draft is back under the form's name, so the form page opens on it.
    expect(JSON.parse(sessionStorage.getItem(`retail-draft:${name}`) ?? '{}').draft.purpose).toBe('Test fix');
  });
});
