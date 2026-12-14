// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterContextProvider, RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// FR-TEN-14 (issue #1107, ADR-164): the public page that explains the app. It opens with no sign-in and asks nothing of any
// business's API, sign-in links to it as "What is this app?", Talk to us goes to WhatsApp, Try it yourself is hidden unless the
// build turns it on, the videos are the help's own block and nothing of them loads before a tap, and only the platform host may be
// indexed. The requests below are recorded by a stand-in fetch put in place before anything is imported.

const net = vi.hoisted(() => {
  const state = { seen: [] as string[], config: { tenantHostPattern: '{slug}.localhost', platformHost: 'localhost' } };
  globalThis.fetch = ((input: Request | string | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    state.seen.push(url);
    if (url.endsWith('/app-config.json')) return Promise.resolve(new Response(JSON.stringify(state.config), { status: 200 }));
    return Promise.resolve(new Response('{}', { status: 401 }));
  }) as typeof fetch;
  return state;
});

import { router as appRouter } from '../../app/router';
import { SignIn } from '../auth/sign-in';
import { ABOUT_DESCRIPTION, ABOUT_TITLE, ABOUT_VIDEOS, AboutTheApp, DEMO_SHOP_LINK, WHATSAPP_LINK, demoLinkOn } from './about-the-app';

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  net.seen = [];
  net.config = { tenantHostPattern: '{slug}.localhost', platformHost: 'localhost' };
  document.head.querySelectorAll('meta[name="robots"], meta[name="description"]').forEach((m) => m.remove());
});

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function openApp(path: string) {
  const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: [path] }) });
  render(
    <QueryClientProvider client={client()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

function page(demo?: boolean) {
  return render(
    <QueryClientProvider client={client()}>
      <AboutTheApp {...(demo === undefined ? {} : { demo })} />
    </QueryClientProvider>,
  );
}

describe('the public page that explains the app (FR-TEN-14)', () => {
  it('opens at /about with no sign-in, in the shared shell with the footer, and asks no API of any business', async () => {
    const router = openApp('/about');
    expect(await screen.findByRole('heading', { level: 1, name: 'Run your shop from your phone' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/about');
    expect(screen.queryByLabelText('Email or phone')).toBeNull();
    for (const name of ['What you can do', 'See it working', 'Want it for your business?']) {
      expect(screen.getByRole('heading', { level: 2, name })).toBeTruthy();
    }
    expect(screen.getByText(/Rincol Tech Solutions Ltd\. All rights reserved\./)).toBeTruthy();
    expect(net.seen.filter((url) => new URL(url, 'http://localhost').pathname.startsWith('/api/'))).toEqual([]);
  });

  it('is linked from the sign-in page with the plain link What is this app?', () => {
    const router = createRouter({ routeTree: appRouter.routeTree, history: createMemoryHistory({ initialEntries: ['/sign-in'] }) });
    render(
      <RouterContextProvider router={router}>
        <SignIn />
      </RouterContextProvider>,
    );
    const link = screen.getByRole('link', { name: 'What is this app?' });
    expect(link.getAttribute('href')).toBe('/about');
    expect(link.className).toBe('');
  });

  it('sends Talk to us on WhatsApp to the owner line', () => {
    page();
    const link = screen.getByRole('link', { name: 'Talk to us on WhatsApp' });
    expect(link.getAttribute('href')).toBe('https://wa.me/256775102684');
    expect(WHATSAPP_LINK).toBe('https://wa.me/256775102684');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('hides Try it yourself by default, and shows it with the demo shop link only when the build turns it on', () => {
    vi.stubEnv('VITE_BMS_DEMO_LINK', '');
    page();
    expect(screen.queryByRole('heading', { name: 'Try it yourself' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Open the demo shop' })).toBeNull();
    expect(demoLinkOn(undefined)).toBe(false);
    expect(demoLinkOn('yes')).toBe(false);
    expect(demoLinkOn(' ON ')).toBe(true);
    cleanup();
    page(true);
    const demo = screen.getByTestId('public-demo');
    expect(within(demo).getByRole('link', { name: 'Open the demo shop' }).getAttribute('href')).toBe(DEMO_SHOP_LINK);
    expect(DEMO_SHOP_LINK).toBe('https://demoshop-bms-staging.rincoltech.com/sign-in');
  });

  it('shows the three help videos as posters, tap to play, with nothing loaded before the tap', () => {
    const { container } = page();
    const videos = [...container.querySelectorAll('video')];
    expect(videos).toHaveLength(ABOUT_VIDEOS.length);
    expect(ABOUT_VIDEOS).toEqual(['record-a-sale', 'buy-stock', 'sell-packs-at-their-own-price']);
    for (const video of videos) {
      expect(video.getAttribute('preload')).toBe('none');
      expect(video.hasAttribute('autoplay')).toBe(false);
      expect(video.getAttribute('poster')).toMatch(/^\/help-videos\/.+\.jpg\?v=/);
    }
  });

  it('carries the approved words, with no dash in them', () => {
    const { container } = page(true);
    const text = container.textContent ?? '';
    expect(text).toContain('Sell: record each sale in seconds: cash, mobile money or credit.');
    expect(text).toContain('Works with poor network: keep selling when the internet goes.');
    expect(text).toContain("It's a made-up business, so nothing you do is real, and it starts fresh every night.");
    expect(text).not.toMatch(/[\u2013\u2014]/);
  });

  it('sets the title and description, says noindex on a business host and lets the platform host be indexed', async () => {
    net.config = { tenantHostPattern: '{slug}.localhost', platformHost: 'bms.example.test' };
    page();
    expect(document.title).toBe(ABOUT_TITLE);
    expect(document.head.querySelector('meta[name="description"]')?.getAttribute('content')).toBe(ABOUT_DESCRIPTION);
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex');
    cleanup();
    net.config = { tenantHostPattern: '{slug}.example.test', platformHost: 'localhost' };
    page();
    await vi.waitFor(() => expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('index, follow'));
  });
});
