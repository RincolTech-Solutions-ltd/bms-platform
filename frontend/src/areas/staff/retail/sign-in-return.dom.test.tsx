// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RetailError, retail } from '../../../api/retail';
import { createMockRetail, mockMe } from '../../../api/retail-mock';
import { openMainAddress, sentToSignIn, setAccessToken, signedOutOnPurpose } from '../../../auth/session';
import { pickData, pickItem } from '../../../test-utils/item-picker';
import { StaffContext } from '../context';
import { RestockForm } from './restock';

// Back to Buy stock after a sign-in (issue #1348). The session really ends while the purchase is saved (the refresh is
// refused): the person signs in again and the app opens the screen they were on, with the lines they had typed. The draft and
// the screen are kept for this tab and this person only, so another person signing in on the same tab sees neither. The retail
// adapter is the fabricated mock.

vi.setConfig({ testTimeout: 20000 });

vi.mock('@tanstack/react-router', async (original) => {
  const real = await original<typeof import('@tanstack/react-router')>();
  return { ...real, useNavigate: () => vi.fn(), Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> };
});

const owner = mockMe('admin');
const other = { ...owner, user_id: '00000000-0000-4000-8000-0000000000f9' };
const branch = owner.branches?.[0]?.id ?? '';
const ITEM = 'LED bulb 9W screw';
const tokenFor = (sub: string) => `h.${btoa(JSON.stringify({ sub })).replace(/=+$/, '')}.s`;
const SESSION_ENDED = 'Your session has ended. Sign in again.';

beforeEach(() => {
  Object.assign(retail, createMockRetail());
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  setAccessToken(null);
  vi.restoreAllMocks();
});

function open(me = owner) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <StaffContext.Provider value={{ me, branch }}><RestockForm /></StaffContext.Provider>
    </QueryClientProvider>,
  );
  return client;
}

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });

describe('a session that ends during Save the purchase (issue #1348)', () => {
  it('opens Buy stock again with its lines for the same person, and never shows them to another', async () => {
    setAccessToken(tokenFor(owner.user_id ?? ''));
    const client = open();
    await pickItem(ITEM);
    fireEvent.change(document.getElementById(`q-0-${branch}`) as HTMLInputElement, { target: { value: '3' } });
    await waitFor(() => expect(client.getQueryState(['retail', 'suppliers'])?.status).toBe('success'));
    await pickData('Supplier', 'Test Supplier 01');
    // The refresh is refused: the save fails with the sign-in message and the session ends.
    vi.spyOn(retail, 'createPurchase').mockRejectedValue(new RetailError(SESSION_ENDED, 401, 'unauthenticated'));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /^Save the purchase/ }));
    expect(await screen.findByText(SESSION_ENDED)).toBeTruthy();
    sentToSignIn({ to: '/staff/retail/restock', search: {} });
    setAccessToken(null);
    cleanup();

    // The same person signs in again: the sign-in ends on Buy stock, which still holds the line.
    setAccessToken(tokenFor(owner.user_id ?? ''));
    const navigate = vi.fn(() => Promise.resolve());
    await openMainAddress(navigate);
    expect(navigate).toHaveBeenLastCalledWith({ to: '/staff/retail/restock', search: {} });
    open();
    await waitFor(() => expect(document.querySelectorAll('.line-card')).toHaveLength(1));
    expect((document.getElementById(`q-0-${branch}`) as HTMLInputElement).value).toBe('3');
    cleanup();

    // Another person signing in on this tab opens the main address and an empty Buy stock.
    setAccessToken(tokenFor(other.user_id ?? ''));
    open(other);
    await settle();
    expect(document.querySelectorAll('.line-card')).toHaveLength(0);
  });
});

describe('the screen kept for the sign-in (issue #1348)', () => {
  it('opens only for the person it was kept for, once, and never after a sign-out on purpose', async () => {
    const navigate = vi.fn(() => Promise.resolve());
    setAccessToken(tokenFor('test-person-a'));
    sentToSignIn({ to: '/staff/retail/sales', search: { q: 'test' } });
    setAccessToken(tokenFor('test-person-b'));
    await openMainAddress(navigate);
    expect(navigate).toHaveBeenLastCalledWith({ to: '/staff' });

    // Kept for A, opened once for A.
    setAccessToken(tokenFor('test-person-a'));
    sentToSignIn({ to: '/staff/retail/sales', search: { q: 'test' } });
    await openMainAddress(navigate);
    expect(navigate).toHaveBeenLastCalledWith({ to: '/staff/retail/sales', search: { q: 'test' } });
    await openMainAddress(navigate);
    expect(navigate).toHaveBeenLastCalledWith({ to: '/staff' });

    // A sign-out on purpose keeps nothing, and forgets whose the tab was.
    sentToSignIn({ to: '/staff/retail/sales', search: {} });
    signedOutOnPurpose();
    sentToSignIn({ to: '/staff/retail/sales', search: {} });
    setAccessToken(tokenFor('test-person-a'));
    await openMainAddress(navigate);
    expect(navigate).toHaveBeenLastCalledWith({ to: '/staff' });
  });

  it('keeps nothing outside the staff area', async () => {
    const navigate = vi.fn(() => Promise.resolve());
    setAccessToken(tokenFor('test-person-a'));
    for (const to of ['/sign-in', '//elsewhere.test/staff', 'https://elsewhere.test/staff', '/staffing']) {
      sentToSignIn({ to, search: {} });
      await openMainAddress(navigate);
      expect(navigate).toHaveBeenLastCalledWith({ to: '/staff' });
    }
  });
});
