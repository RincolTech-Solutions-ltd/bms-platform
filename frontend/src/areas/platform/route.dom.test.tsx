// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { router as appRouter } from '../../app/router';
import { setAccessToken } from '../../auth/session';

// Issue #1032 review: the operator console has no saved profile to fall back to as the staff shell does, so a
// refresh that merely timed out on a slow link must never read the same as the server actually refusing the
// cookie (`refreshSession(true)`'s own timed-out `false`, decision 7): it must not send a signed-in operator to
// /platform/sign-in while the real rotation may still land.

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setAccessToken(null);
});

describe('the operator portal never sends a slow-but-working refresh to sign-in (issue #1032 review)', () => {
  it('says it could not reach the server, never navigating to sign-in, while the refresh only timed out', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)));
    const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/platform'] }) });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Could not reach the server. Check your connection and reload the page.', {}, { timeout: 10_000 })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/platform');
  }, 15_000);
});
