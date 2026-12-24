// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Issue #1505: the operator's page of one application has a title while it loads and when it could not be read, and never the word
// "undefined" in it. The API is replaced and the reference is invented.

const getApplication = vi.fn<() => Promise<unknown>>();
vi.mock('../../api/onboarding', async (original) => ({ ...(await original<typeof import('../../api/onboarding')>()), getApplication: () => getApplication() }));
const { Route } = await import('./application');

function open() {
  const root = createRootRoute();
  const page = createRoute({ getParentRoute: () => root, path: '/platform/applications/$applicationId' }).lazy(() => Promise.resolve(Route as never));
  const router = createRouter({ routeTree: root.addChildren([page]), history: createMemoryHistory({ initialEntries: ['/platform/applications/a-1'] }) });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}
const title = () => screen.getByRole('heading', { level: 1 }).textContent;

afterEach(cleanup);

describe('the title of an application', () => {
  it('is Application while the page loads', async () => {
    getApplication.mockReturnValue(new Promise(() => undefined));
    open();
    await screen.findByText('Loading');
    expect(title()).toBe('Application');
  });

  it('is Application when it could not be read', async () => {
    getApplication.mockRejectedValue(new Error('Could not load the application.'));
    open();
    await screen.findByRole('alert');
    expect(title()).toBe('Application');
  });

  it('has the reference once it is read', async () => {
    getApplication.mockResolvedValue({ application: { reference: 'TEST-0001', status: 'submitted' }, documents: [], duplicates: [], events: [] });
    open();
    await waitFor(() => expect(title()).toBe('Application TEST-0001'));
  });
});
