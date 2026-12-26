// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, RouterProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemberHome } from '../areas/member/route';
import { FindSignIn } from '../areas/onboarding/find-sign-in';
import { NO_BRAND, PLATFORM_BRAND, type ShellBrand, appTitle, useShellBrand } from './branding';
import { TenantLanding } from './landing';
import { NotFound } from './not-found';
import { router as appRouter } from './router';

// The pages before sign in (issue #1515): an address with no page says so and has one way on, the maker's logo never stands in for a
// business's, the member area that is not open yet is a quiet link of a lender only, and no tour covers a form. Made up names.

const hosts = vi.hoisted(() => ({ kind: null as string | null }));
vi.mock('./hosts', async (original) => ({
  ...(await original<typeof import('./hosts')>()),
  loadHostConfig: () => (hosts.kind ? Promise.resolve({}) : new Promise(() => undefined)),
  classifyHost: () => ({ kind: hosts.kind }),
}));

afterEach(() => {
  cleanup();
  hosts.kind = null;
});

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });

function show(node: ReactElement, path = '/', queries = client()) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={queries}>{node}</QueryClientProvider>
    </RouterContextProvider>,
  );
}

describe('an address that has no page', () => {
  it('is said in plain words by the app itself, whatever the address', async () => {
    expect(appRouter.options.defaultNotFoundComponent).toBe(NotFound);
    const router = createRouter({ routeTree: createRootRoute(), defaultNotFoundComponent: NotFound, history: createMemoryHistory({ initialEntries: ['/no-such-page'] }) });
    render(<RouterProvider router={router as never} />);
    expect(await screen.findByRole('heading', { level: 1, name: 'This page is not here' })).toBeTruthy();
    expect(screen.getByText('The link may be old or typed wrong. Nothing you saved is lost.')).toBeTruthy();
  });

  it.each([
    ['/no-such-page', 'Go to the first page', '/'],
    ['/platform/no-such-page', 'Go to the first page', '/platform'],
    ['/staff/no-such-page', 'Go to Home', '/staff'],
  ])('%s has one way on: %s', (path, name, href) => {
    show(<NotFound />, path);
    const links = screen.getAllByRole('link').filter((a) => a.className.includes('btn'));
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([[name, href]]);
  });
});

describe('whose logo stands at the top', () => {
  let seen: ShellBrand | null = null;
  function Probe() {
    seen = useShellBrand();
    return <p>{`name:${seen.name}`}</p>;
  }

  it('nobody\'s while the address is not known yet', () => {
    show(<Probe />);
    expect(seen).toBe(NO_BRAND);
    expect(appTitle(NO_BRAND)).toBe('BMS');
  });

  it('the maker\'s on the maker\'s own pages', async () => {
    hosts.kind = 'platform';
    show(<Probe />);
    expect(await screen.findByText(`name:${PLATFORM_BRAND.name}`)).toBeTruthy();
  });

  it('nobody\'s at a business whose name could not be read, then its own', async () => {
    hosts.kind = 'tenant';
    const queries = client();
    queries.setQueryDefaults(['branding'], { enabled: false });
    show(<Probe />, '/', queries);
    expect(seen).toBe(NO_BRAND);
    cleanup();
    queries.setQueryData(['branding'], { display_name: 'Test Traders' });
    show(<Probe />, '/', queries);
    expect(await screen.findByText('name:Test Traders')).toBeTruthy();
  });
});

describe('the welcome page and the member area', () => {
  it('a lender has a quiet link to the member area, and Staff sign-in is the one button', () => {
    show(<TenantLanding modules={['lending']} />);
    expect(screen.getByRole('link', { name: 'Member area' }).className).toBe('');
    expect([...document.querySelectorAll('.btn')].map((b) => b.textContent)).toEqual(['Staff sign-in']);
  });

  it('a shop has no word about members or loans', () => {
    show(<TenantLanding modules={['retail']} />);
    expect(document.body.textContent).not.toMatch(/member|loan/i);
  });

  it('the member area says it is not open yet and has a way back', () => {
    show(<MemberHome />, '/member');
    expect(screen.getByText(/This page is not open yet/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to the first page' }).getAttribute('href')).toBe('/');
  });
});

it('finding a sign-in page opens on its form, with no tour over it', async () => {
  show(<FindSignIn />, '/find-sign-in');
  await new Promise((done) => setTimeout(done, 50));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByLabelText('Your work email')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Show me this page' })).toBeTruthy();
});
